import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeDb } from './helpers/fakeMongo'
import { recordPaidInvoice, recordRefundForReview } from '../features/accounting/receipts'

let client, db, key, page, charge, deliver, posts
const invoice = {
    id: 'in_synthetic', number: 'TEST-001', amount_paid: 1900, currency: 'eur', status: 'paid',
    status_transitions: { paid_at: Date.parse('2026-02-01T23:30:00Z') / 1000 },
}
const forward = (extra = {}) => recordPaidInvoice(db, { ...invoice, ...extra })
const row = (stripeInvoiceId = invoice.id) => db.collection('accounting_entries').findOne({ stripeInvoiceId })

beforeAll(async () => {
    if (process.env.ABBY_QA_LOCAL_MONGO === '1') {
        const { MongoClient } = await import('mongodb')
        client = new MongoClient('mongodb://127.0.0.1:27017', { serverSelectionTimeoutMS: 3000 })
        await client.connect()
    }
})
afterAll(async () => { await client?.close() })
beforeEach(() => {
    db = client ? client.db('abby_test_' + randomUUID().replaceAll('-', '')) : fakeDb()
    key = 'synthetic'
    posts = []
    deliver = async () => ({ _id: 'receipt_synthetic' })
    page = { data: [{ amount_paid: 1900, currency: 'eur', payment: { type: 'payment_intent',
        payment_intent: { latest_charge: 'ch_synthetic' } } }], has_more: false }
    charge = { amount_captured: 1900, currency: 'eur' }
    globalThis.useRuntimeConfig = () => ({ abbyApiKey: key, stripeSecretKey: 'synthetic' })
    globalThis.$fetch = async (url, opts) => {
        if (url.endsWith('/invoice_payments') && opts.method === 'GET') return page
        if (url.includes('/charges/') && opts.method === 'GET') return charge
        if (url === 'https://api.app-abby.com/incomeBook' && opts.method === 'POST') {
            posts.push(opts)
            return deliver()
        }
        throw new Error('Unexpected request')
    }
})

describe('livre des recettes', () => {
    it('réserve une facture pour tous les événements simultanés et inscrit aussi le renouvellement', async () => {
        await Promise.all(Array.from({ length: 16 }, () => forward()))
        await forward({ id: 'in_renewal', number: 'TEST-002', billing_reason: 'subscription_cycle' })
        expect(posts).toHaveLength(2)
        expect(posts[0]).toMatchObject({ retry: 0, redirect: 'error', body: { reference: 'TEST-001',
            paidAt: '2026-02-02', priceTotalTax: 1900, vatAmount: 0, productType: 3, paymentMethodUsed: { value: 9 } } })
        expect(await row()).toMatchObject({ status: 'sent', abbyIncomeId: 'receipt_synthetic' })
    })

    it('retente après la configuration de la clé ou après une lecture Stripe indisponible', async () => {
        key = ''
        await expect(forward()).rejects.toThrow()
        expect(await row()).toMatchObject({ status: 'ready', error: 'missing_abby_key' })
        key = 'synthetic'
        const original = page
        page = { data: [] }
        await expect(forward()).rejects.toThrow()
        expect(posts).toHaveLength(0)
        page = original
        await forward()
        expect(posts).toHaveLength(1)
    })

    it.each(['timeout', 'sans identifiant'])('préserve une livraison ambiguë (%s)', async (mode) => {
        deliver = async () => { if (mode === 'timeout') throw new Error('timeout'); return {} }
        await forward()
        await forward()
        expect(posts).toHaveLength(1)
        expect(await row()).toMatchObject({ status: 'manual_review', error: 'abby_delivery_unconfirmed' })
    })

    it.each(['failed', 'skipped_no_key', 'processing', 'sent'])('préserve un état historique %s', async (status) => {
        await db.collection('accounting_entries').insertOne({ stripeInvoiceId: invoice.id, status })
        await forward()
        expect(posts).toHaveLength(0)
        expect(await row()).toMatchObject({ status })
    })

    it('garde le verrou après un crash entre le POST réussi et la confirmation Mongo', async () => {
        const collection = db.collection('accounting_entries')
        const update = collection.updateOne.bind(collection)
        vi.spyOn(collection, 'updateOne').mockImplementation(async (filter, patch, options) => {
            if (patch.$set?.status === 'sent') throw new Error('disk unavailable')
            return await update(filter, patch, options)
        })
        const original = db
        db = { collection: () => collection }
        await expect(forward()).rejects.toThrow('disk unavailable')
        db = original
        await forward()
        expect(posts).toHaveLength(1)
        expect(await row()).toMatchObject({ status: 'sending' })
    })

    it('refuse tout envoi si l’index unique ne peut pas être vérifié', async () => {
        db = { collection: () => ({ createIndex: async () => { throw new Error('index conflict') } }) }
        await expect(forward()).rejects.toThrow('index conflict')
        expect(posts).toHaveLength(0)
    })

    it.each(['multiples', 'pagination', 'partiel', 'devise', 'externe'])('place le paiement %s en vérification', async mode => {
        if (mode === 'multiples') page.data.push(page.data[0])
        if (mode === 'pagination') page.has_more = true
        if (mode === 'partiel') page.data[0].amount_paid = 1899
        if (mode === 'devise') page.data[0].currency = 'usd'
        if (mode === 'externe') page.data[0].payment = { type: 'payment_record' }
        await forward()
        expect(await row()).toMatchObject({ status: 'manual_review' })
        expect(posts).toHaveLength(0)
    })

    it.each([{ status: 'open' }, { total_taxes: [{ amount: 10 }] }, { paid_out_of_band: true }])(
        'conserve le cas particulier pour rapprochement', async extra => {
            await forward(extra)
            expect(await row()).toMatchObject({ status: 'manual_review' })
            expect(posts).toHaveLength(0)
        })
    it('place une facture Managed Payments (MoR) en vérification manuelle même sans taxe', async () => {
        await forward({ managed_payments: { enabled: true }, total_taxes: [] })
        expect(await row()).toMatchObject({ status: 'manual_review', error: 'managed_payments_mor' })
        expect(posts).toHaveLength(0)
    })
    it('ignore les factures à zéro', async () => {
        await forward({ amount_paid: 0 })
        expect(await row()).toBeNull()
        expect(posts).toHaveLength(0)
    })
    it('ne confond pas brut en devise, net après frais et brut en EUR', async () => {
        charge = { amount_captured: 1900, currency: 'usd', balance_transaction: { amount: 1750, net: 1630, currency: 'gbp' } }
        await forward({ currency: 'usd', charge: 'ch_legacy' })
        expect(await row()).toMatchObject({ status: 'manual_review' })
        charge.balance_transaction.currency = 'eur'
        await forward({ id: 'in_fx', currency: 'usd', charge: 'ch_legacy' })
        expect(posts[0].body.priceTotalTax).toBe(1750)
    })
    it('préserve le montant à rapprocher après remboursements partiels désordonnés ou dupliqués', async () => {
        const charge = { id: 'ch_review', currency: 'eur' }
        for (const amount of [400, 900, 400, 900]) {
            await recordRefundForReview(db, { ...charge, amount_refunded: amount })
        }
        const refunds = db.collection('accounting_refunds')
        expect(await refunds.findOne({ _id: charge.id })).toMatchObject({ amountRefundedCents: 900, reviewedAmountCents: 0 })
        await refunds.updateOne({ _id: charge.id }, { $set: { reviewedAmountCents: 900 } })
        await recordRefundForReview(db, { ...charge, amount_refunded: 1900 })
        expect(await refunds.findOne({ _id: charge.id })).toMatchObject({ amountRefundedCents: 1900, reviewedAmountCents: 900 })
        expect(posts).toHaveLength(0)
    })
})
