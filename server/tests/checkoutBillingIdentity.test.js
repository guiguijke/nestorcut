import { createHmac } from 'node:crypto'
import { createServer } from 'node:http'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { ofetch } from 'ofetch'
import './helpers/h3Shims'
import { fakeDb } from './helpers/fakeMongo'

const state = vi.hoisted(() => ({ db: null }))
vi.mock('~~/server/db/mongo', () => ({ connectDB: async () => state.db }))

import subscribe from '../api/payment/subscribe.get'
import webhook from '../api/stripe/webhook.post'

const requests = []
let server, origin
const amount = 19000
beforeAll(async () => {
    server = createServer(async (req, res) => {
        let wire = ''
        for await (const chunk of req) wire += chunk
        const url = new URL(req.url, 'http://localhost')
        const body = req.headers['content-type']?.startsWith('application/json')
            ? JSON.parse(wire) : Object.fromEntries(new URLSearchParams(wire))
        requests.push({ path: url.pathname, method: req.method, headers: req.headers, body })
        const replies = {
            '/v1/customers': { id: 'cus_created' },
            '/v1/subscriptions': { data: [] },
            '/v1/checkout/sessions': { id: 'cs_fixture', url: 'https://checkout.invalid/fixture' },
            '/v1/invoice_payments': { has_more: false, data: [{ amount_paid: amount, currency: 'eur', payment: { type: 'charge', charge: 'ch_fixture' } }] },
            '/incomeBook': { _id: 'receipt_fixture' },
        }
        res.writeHead(replies[url.pathname] ? 200 : 404, { 'content-type': 'application/json' })
        res.end(JSON.stringify(replies[url.pathname] ?? {}))
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${server.address().port}`
})
afterAll(() => new Promise(resolve => server.close(resolve)))
afterEach(() => vi.unstubAllGlobals())
beforeEach(() => {
    requests.length = 0
    vi.stubGlobal('useRuntimeConfig', () => ({ stripeSecretKey: 'fixture', stripeWebhookSecret: 'wh_fixture',
        abbyApiKey: 'fixture', public: { baseUrl: 'https://app.test' } }))
    vi.stubGlobal('$fetch', (target, options) => {
        const url = new URL(target)
        expect(['api.stripe.com', 'api.app-abby.com']).toContain(url.host)
        return ofetch(origin + url.pathname, options)
    })
})

it.each([
    ['month', false], ['year', false], ['month', true], ['year', true],
])('enables Managed Payments and omits forbidden MoR params on hosted Checkout (%s, returning customer %s)', async (interval, returning) => {
    const user = { id: 'u', email: 'buyer@example.test' }
    if (returning) Object.assign(user, { stripeCustomerId: 'cus_saved', subscription: {
        stripeSubscriptionId: 'sub_old', status: 'canceled',
    } })
    state.db = fakeDb({ users: [user], subscription_plan: [{
        id: 'subscription', priceId: 'price_month', prices: { eur: 1900 },
        annual: { interval: 'year', priceId: 'price_year', prices: { eur: amount } },
    }] })
    vi.stubGlobal('getQuery', () => ({ interval }))
    vi.stubGlobal('getHeader', () => 'FR')
    await subscribe({ context: { auth: { userId: 'u' } } })
    expect(requests.map(r => [r.method, r.path])).toEqual([
        returning ? ['GET', '/v1/subscriptions'] : ['POST', '/v1/customers'], ['POST', '/v1/checkout/sessions'],
    ])
    const session = requests.at(-1)
    expect(session.headers['stripe-version']).toBe('2025-10-29.clover')
    expect(session.body).toMatchObject({
        customer: returning ? 'cus_saved' : 'cus_created', mode: 'subscription',
        'managed_payments[enabled]': 'true',
        'line_items[0][price]': `price_${interval}`, currency: 'eur',
    })
    const forbiddenPrefixes = [
        'automatic_tax', 'tax_id_collection', 'customer_update', 'adaptive_pricing',
        'payment_method_types', 'payment_method_configuration', 'invoice_creation',
        'billing_address_collection', 'name_collection',
    ]
    expect(Object.keys(session.body).some(k =>
        forbiddenPrefixes.some(p => k.startsWith(p)) || k.includes('tax_rates') || k.includes('invoice_settings'),
    )).toBe(false)
    expect(Boolean(session.body['subscription_data[trial_period_days]'])).toBe(!returning)
})

it.each([
    ['Atelier Exemple', 'contact@example.test', 'Atelier Exemple', [{ type: 'eu_vat', value: 'FR-FIXTURE' }]],
    ['Atelier Exemple', 'contact@example.test', 'Atelier Exemple', []],
    ['Camille Exemple', 'personal@example.test', 'Camille Exemple', []],
    [null, 'legacy@example.test', 'legacy@example.test', []],
    [' ', null, 'Client Stripe', []],
])('writes one Abby receipt using the identity frozen on the paid invoice (%s)', async (name, email, client, taxIds) => {
    state.db = fakeDb()
    const invoice = { id: 'in_fixture', number: 'INV-FIXTURE', status: 'paid', currency: 'eur', amount_paid: amount,
        customer: 'cus_fixture', customer_name: name, customer_email: email,
        customer_address: { country: 'FR', line1: 'Adresse de test' }, customer_tax_ids: taxIds,
        status_transitions: { paid_at: Date.parse('2026-03-16T12:00:00Z') / 1000 },
    }
    const now = Math.floor(Date.now() / 1000)
    const raw = JSON.stringify({ id: 'evt_fixture', type: 'invoice.payment_succeeded', created: now,
        livemode: true, data: { object: invoice } })
    const sig = createHmac('sha256', 'wh_fixture').update(`${now}.${raw}`).digest('hex')
    vi.stubGlobal('getHeader', () => `t=${now},v1=${sig}`)
    vi.stubGlobal('readRawBody', () => Buffer.from(raw))
    await webhook({})
    await webhook({})
    expect(requests.map(r => [r.method, r.path])).toEqual([['GET', '/v1/invoice_payments'], ['POST', '/incomeBook']])
    expect(requests.at(-1).body).toEqual({ client, reference: 'INV-FIXTURE', priceWithoutTax: amount,
        priceTotalTax: amount, vatAmount: 0, productType: 3, paymentMethodUsed: { value: 9 },
        paidAt: '2026-03-16', isTaxIncluded: false })
})
