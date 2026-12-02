import crypto from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import './helpers/h3Shims'
import { fakeDb as accountingDb } from './helpers/fakeMongo'

// Groupe payments : API Stripe épinglée 2025-10-29.clover, champs clover
// (webhook), mois gratuit admin (discounts) et santé comptable. Aucun appel
// réseau : $fetch et Mongo sont simulés.

const state = vi.hoisted(() => ({ db: null, abbyCalls: [] }))

vi.mock('~~/server/db/mongo', () => ({ connectDB: async () => state.db }))
vi.mock('../../admin/server/db/mongo', () => ({
    connectDB: async () => state.db,
    COL: { users: 'users', subscriptionCheckouts: 'subscription_checkouts', paymentFailures: 'payment_failures' },
}))
vi.mock('../../admin/server/utils/auth', () => ({ requireAdmin: () => {} }))
vi.mock('~~/server/features/accounting/abby', () => ({
    abbyConfigured: () => true,
    createIncomeEntry: vi.fn(async (e) => {
        state.abbyCalls.push(e)
        return 'abby_1'
    }),
}))

const VERSION = '2025-10-29.clover'
let fetchCalls
let fetchImpl

beforeEach(() => {
    fetchCalls = []
    fetchImpl = async () => ({})
    globalThis.$fetch = async (url, opts) => {
        fetchCalls.push({ url, opts })
        return fetchImpl(url, opts)
    }
    globalThis.useRuntimeConfig = () => ({ stripeSecretKey: 'sk_test_x', stripeWebhookSecret: 'whsec_t', public: {} })
    state.abbyCalls = []
})
afterEach(() => {
    delete globalThis.$fetch
})

describe('Stripe-Version épinglée', () => {
    it('server/features/payment/stripe.js envoie Stripe-Version', async () => {
        const { createCustomer, STRIPE_API_VERSION } = await import('~~/server/features/payment/stripe')
        fetchImpl = async () => ({ id: 'cus_1' })
        await createCustomer({ email: 'a@b.c', userId: 'u1' })
        expect(STRIPE_API_VERSION).toBe(VERSION)
        expect(fetchCalls[0].opts.headers['Stripe-Version']).toBe(VERSION)
    })

    it('admin utils/stripe getSubscription envoie Stripe-Version', async () => {
        const { getSubscription } = await import('../../admin/server/utils/stripe')
        await getSubscription('sub_1')
        expect(fetchCalls[0].opts.headers['Stripe-Version']).toBe(VERSION)
    })
})

it('reads paid invoice payments with pagination evidence and the pinned API version', async () => {
    const { getPaidInvoicePayments } = await import('~~/server/features/payment/stripe')
    const page = { data: [], has_more: true }
    fetchImpl = async () => page
    expect(await getPaidInvoicePayments('in_1')).toBe(page)
    expect(fetchCalls[0].url).toBe('https://api.stripe.com/v1/invoice_payments')
    expect(fetchCalls[0].opts.query).toMatchObject({ invoice: 'in_1', status: 'paid' })
    expect(fetchCalls[0].opts.headers['Stripe-Version']).toBe(VERSION)
})

function fakeDb() {
    const cols = {}
    const col = (name) =>
        (cols[name] ||= {
            docs: [],
            async updateOne(filter, update, opts) {
                this.docs.push({ filter, update, opts })
            },
            async insertOne(doc) {
                this.docs.push({ inserted: doc })
            },
            async findOne() {
                return null
            },
        })
    return { collection: col, cols }
}

async function postWebhook(type, object, livemode = true) {
    const handler = (await import('~~/server/api/stripe/webhook.post.js')).default
    const body = JSON.stringify({ id: 'evt_1', livemode, created: 1800000000, type, data: { object } })
    const t = Math.floor(Date.now() / 1000)
    const sig = crypto.createHmac('sha256', 'whsec_t').update(`${t}.${body}`).digest('hex')
    const headers = { 'stripe-signature': `t=${t},v1=${sig}` }
    globalThis.getHeader = (_e, n) => headers[n]
    globalThis.readRawBody = async () => Buffer.from(body)
    return handler({})
}

describe('webhook clover', () => {
    it('invoice.payment_failed : abonnement via parent.subscription_details', async () => {
        state.db = fakeDb()
        await postWebhook('invoice.payment_failed', {
            id: 'in_1',
            customer: 'cus_1',
            attempt_count: 1,
            parent: { subscription_details: { subscription: 'sub_clover' } },
        })
        const doc = state.db.cols.payment_failures.docs[0].update.$setOnInsert
        expect(doc.stripeSubscriptionId).toBe('sub_clover')
    })

    it("invoice.payment_failed : repli sur l'ancien champ invoice.subscription", async () => {
        state.db = fakeDb()
        await postWebhook('invoice.payment_failed', { id: 'in_2', customer: 'cus_1', subscription: 'sub_old' })
        expect(state.db.cols.payment_failures.docs[0].update.$setOnInsert.stripeSubscriptionId).toBe('sub_old')
    })

    it('ne transfère aucun paiement ni remboursement Stripe de test au livre réel', async () => {
        state.db = fakeDb()
        await postWebhook('invoice.payment_succeeded', { id: 'in_test', amount_paid: 1900 }, false)
        await postWebhook('charge.refunded', { id: 'ch_test', amount_refunded: 400 }, false)
        expect(Object.keys(state.db.cols)).toEqual(['stripe_status'])
        expect(state.abbyCalls).toHaveLength(0)
    })

    it('conserve le remboursement réel pour vérification manuelle et refuse un acquittement si Mongo échoue', async () => {
        state.db = accountingDb()
        const charge = { id: 'ch_review', currency: 'eur', amount_refunded: 100 }
        await postWebhook('charge.refunded', charge)
        const refunds = state.db.collection('accounting_refunds')
        expect(await refunds.findOne({ _id: charge.id })).toMatchObject({ amountRefundedCents: 100 })
        vi.spyOn(refunds, 'updateOne').mockRejectedValueOnce(new Error('disk unavailable'))
        await expect(postWebhook('charge.refunded', charge)).rejects.toMatchObject({ statusCode: 503 })
        expect(state.abbyCalls).toHaveLength(0)
    })

    it('facture non-EUR : montant brut de la charge réellement réglé en EUR', async () => {
        state.db = accountingDb()
        fetchImpl = async (url) => {
            if (url.endsWith('/invoice_payments')) {
                return { data: [{ amount_paid: 2000, currency: 'usd', payment: { type: 'payment_intent',
                    payment_intent: { latest_charge: 'ch_1' } } }] }
            }
            if (url.endsWith('/charges/ch_1')) return { currency: 'usd', amount_captured: 2000, balance_transaction: { amount: 1850, currency: 'eur' } }
            throw new Error(`url inattendue ${url}`)
        }
        await postWebhook('invoice.payment_succeeded', { id: 'in_3', status: 'paid', amount_paid: 2000, currency: 'usd', number: 'N-1' })
        expect(state.abbyCalls[0].amountCents).toBe(1850)
    })

    it('une lecture Stripe indisponible rend 503 avant tout envoi à Abby', async () => {
        state.db = accountingDb()
        fetchImpl = async () => ({ data: [] })
        await expect(postWebhook('invoice.payment_succeeded', {
            id: 'in_4', status: 'paid', amount_paid: 2000, currency: 'usd',
        })).rejects.toMatchObject({ statusCode: 503 })
        expect(state.abbyCalls).toHaveLength(0)
        expect(await state.db.collection('accounting_entries').findOne({ stripeInvoiceId: 'in_4' }))
            .toMatchObject({ status: 'ready', error: 'stripe_payment_unavailable' })
    })

})

describe('grantStripeFreeMonth (clover)', () => {
    const bodyOf = (call) => Object.fromEntries(call.opts.body.entries())

    async function run(existing, { couponError } = {}) {
        const { grantStripeFreeMonth } = await import('../../admin/server/utils/stripe')
        fetchImpl = async (url, opts) => {
            if (opts.method === 'GET') return existing
            if (url.endsWith('/coupons') && couponError) throw couponError
            return {}
        }
        return grantStripeFreeMonth('sub_1')
    }

    it('GET avec expand discounts, coupon sans redeem_by, update par discounts[]', async () => {
        await run({ discounts: [] })
        expect(fetchCalls[0].opts.query['expand[]']).toBe('discounts')
        const coupon = bodyOf(fetchCalls[1])
        expect(coupon.id).toBe('aplasma_free_month')
        expect(coupon).not.toHaveProperty('redeem_by')
        const update = bodyOf(fetchCalls[2])
        expect(update).toEqual({ 'discounts[0][coupon]': 'aplasma_free_month' })
        expect(update).not.toHaveProperty('coupon')
        expect(fetchCalls[2].opts.headers['Stripe-Version']).toBe(VERSION)
    })

    it('conserve les remises existantes (di_) et ajoute le coupon', async () => {
        await run({ discounts: [{ id: 'di_1', source: { type: 'coupon', coupon: 'other' } }, 'di_2'] })
        expect(bodyOf(fetchCalls[2])).toEqual({
            'discounts[0][discount]': 'di_1',
            'discounts[1][discount]': 'di_2',
            'discounts[2][coupon]': 'aplasma_free_month',
        })
    })

    it.each([
        ['source.coupon (id)', { id: 'di_1', source: { coupon: 'aplasma_free_month' } }],
        ['source.coupon (objet développé)', { id: 'di_1', source: { coupon: { id: 'aplasma_free_month' } } }],
        ['ancienne forme coupon.id', { id: 'di_1', coupon: { id: 'aplasma_free_month' } }],
    ])('409 si déjà appliqué : %s', async (_n, discount) => {
        await expect(run({ discounts: [discount] })).rejects.toMatchObject({ statusCode: 409 })
        expect(fetchCalls).toHaveLength(1)
    })

    it('tolère resource_already_exists mais pas les autres erreurs de création du coupon', async () => {
        const exists = Object.assign(new Error('x'), { data: { error: { code: 'resource_already_exists' } } })
        await run({ discounts: [] }, { couponError: exists })
        expect(fetchCalls.at(-1).opts.method).toBe('POST')
        fetchCalls.length = 0
        const auth = Object.assign(new Error('auth'), { data: { error: { code: 'api_key_invalid' } } })
        await expect(run({ discounts: [] }, { couponError: auth })).rejects.toThrow('auth')
        expect(fetchCalls).toHaveLength(2) // GET + coupon, pas d'update
    })

    it('ne masque plus un échec de lecture', async () => {
        const { grantStripeFreeMonth } = await import('../../admin/server/utils/stripe')
        fetchImpl = async () => {
            throw new Error('stripe down')
        }
        await expect(grantStripeFreeMonth('sub_1')).rejects.toThrow('stripe down')
    })
})

describe('stripe-health : comptabilité', () => {
    it('compte failed / processing > 1 h et tronque les erreurs', async () => {
        const seen = {}
        const entries = {
            countDocuments: async (f) => (f.status === 'failed' ? 3 : 1),
            find: () => {
                const chain = {
                    project: () => chain,
                    sort: () => chain,
                    limit: (n) => {
                        seen.limit = n
                        return chain
                    },
                    toArray: async () => [
                        { stripeInvoiceId: 'in_1', status: 'failed', error: 'x'.repeat(500), createdAt: new Date(1), updatedAt: new Date(2) },
                        { stripeInvoiceId: 'in_2', status: 'processing', createdAt: new Date(3) },
                    ],
                }
                return chain
            },
        }
        state.db = {
            collection: (n) => (n.startsWith('accounting_') ? entries : { findOne: async () => null }),
        }
        globalThis.useRuntimeConfig = () => ({ stripeSecretKey: '' })
        const handler = (await import('../../admin/server/api/payments/stripe-health.get.ts')).default
        const res = await handler({})
        expect(res.accounting.failed).toBe(3)
        expect(res.accounting.stuckProcessing).toBe(1)
        expect(seen.limit).toBe(10)
        expect(res.accounting.recent[0].error).toHaveLength(160)
        expect(res.accounting.recent[0].at).toEqual(new Date(2))
        expect(res.accounting.recent[1]).toEqual({ stripeInvoiceId: 'in_2', status: 'processing', error: null, at: new Date(3) })
        expect(Object.keys(res.accounting.recent[0]).sort()).toEqual(['at', 'error', 'status', 'stripeInvoiceId'])
    })
})

describe('in-place upgrade against the current Stripe item', () => {
    it.each(['month', 'year'])('keeps the existing %s item and defers proration', async (interval) => {
        const { changeSubscriptionPrice } = await import('~~/server/features/payment/stripe')
        fetchImpl = async () => ({ items: { data: [{ id: 'si_existing', price: { recurring: { interval, interval_count: 1 } } }] } })
        await changeSubscriptionPrice('sub_original', 'price_pro', interval)
        expect(fetchCalls.map(c => c.opts.method)).toEqual(['GET', 'POST'])
        expect(Object.fromEntries(fetchCalls[1].opts.body)).toEqual({
            'items[0][id]': 'si_existing', 'items[0][price]': 'price_pro', proration_behavior: 'create_prorations',
        })
    })
    it('sends no update if the live billing interval differs from the quote', async () => {
        const { changeSubscriptionPrice } = await import('~~/server/features/payment/stripe')
        fetchImpl = async () => ({ items: { data: [{ id: 'si_existing', price: { recurring: { interval: 'year', interval_count: 1 } } }] } })
        await expect(changeSubscriptionPrice('sub_original', 'price_pro_month', 'month')).rejects.toMatchObject({ statusCode: 409 })
        expect(fetchCalls.map(c => c.opts.method)).toEqual(['GET'])
    })
})

it('converts an annual subscription to monthly recurring revenue without counting trials or changing the invoiced amount', async () => {
    const { default: overview } = await import('../../admin/server/api/payments/index.get')
    const subscriptions = [
        { status: 'active', interval: 'year', planPriceEur: 390, tier: 'privacy' },
        { status: 'active', interval: 'month', planPriceEur: 19, tier: 'standard' },
        { status: 'trialing', interval: 'year', planPriceEur: 190, tier: 'standard' },
    ]
    const emptyCursor = { sort() { return this }, limit() { return this }, toArray: async () => [] }
    state.db = { collection: () => ({
        aggregate: pipeline => {
            const projection = pipeline.find(stage => stage.$project).$project
            expect(projection.interval.$ifNull).toEqual(['$plan.interval', 'month'])
            return { toArray: async () => subscriptions }
        },
        find: () => emptyCursor,
    }) }
    const result = await overview({})
    expect(result.kpis).toMatchObject({ mrrEur: 51.5, activeSubscribers: 3, trialing: 1 })
    expect(result.subscriptions[0].planPriceEur).toBe(390)
})
