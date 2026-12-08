// A receipt may exist in Abby even after a timeout or a lost Mongo write.
// Only a row created by this protocol in "ready" can authorize a POST.
import { abbyConfigured, createIncomeEntry } from './abby'
import { getChargeBalanceTransaction, getPaidInvoicePayments } from '../payment/stripe'

const durable = { writeConcern: { w: 'majority', j: true } }
const protocol = 2

function objectId(value) {
    return typeof value === 'string' ? value : value?.id
}

async function receiptAmount(invoice) {
    const expected = invoice.amount_paid
    let chargeId = objectId(invoice.charge)
    if (!chargeId) {
        const payments = await getPaidInvoicePayments(invoice.id)
        if (!payments?.data?.length) throw new Error('Stripe payment not available')
        const [paid] = payments.data
        if (payments.has_more || payments.data.length !== 1 || paid.amount_paid !== expected ||
            paid.currency !== invoice.currency) {
            return { review: 'multiple_or_unmatched_payments' }
        }
        chargeId = paid.payment?.type === 'charge'
            ? objectId(paid.payment.charge)
            : objectId(paid.payment?.payment_intent?.latest_charge)
        if (!chargeId) return { review: 'unsupported_payment' }
        if (invoice.currency === 'eur') return { amountCents: expected }
    }

    // One charge can cover more than this invoice. Never enter its entire
    // settlement in that case. Fees are not deducted from the gross receipt.
    const charge = await getChargeBalanceTransaction(chargeId)
    if (!charge || charge.amount_captured == null) throw new Error('Stripe charge not available')
    if (charge.amount_captured !== expected || charge.currency !== invoice.currency) {
        return { review: 'charge_amount_mismatch' }
    }
    if (invoice.currency === 'eur') return { amountCents: expected }
    const balance = charge.balance_transaction
    if (!balance || typeof balance === 'string') throw new Error('EUR settlement not available')
    if (balance.currency !== 'eur' || !Number.isSafeInteger(balance.amount) || balance.amount <= 0) {
        return { review: 'unsupported_settlement' }
    }
    return { amountCents: balance.amount }
}

export async function recordPaidInvoice(db, invoice, eventCreated) {
    if (!invoice?.id) throw new Error('Missing Stripe invoice')
    if (invoice.amount_paid === 0) return
    const entries = db.collection('accounting_entries')
    const stripeInvoiceId = invoice.id
    // The historical documents have ObjectId keys. An _id derived from the
    // invoice alone would not prevent a second entry alongside an old row.
    await entries.createIndex({ stripeInvoiceId: 1 }, { name: 'uniq.stripeInvoiceId', unique: true })
    try {
        await entries.updateOne({ stripeInvoiceId }, {
            $setOnInsert: { stripeInvoiceId, protocol, status: 'ready', createdAt: new Date() },
        }, { ...durable, upsert: true })
    } catch (err) {
        if (err?.code !== 11000 || !await entries.findOne({ stripeInvoiceId })) throw err
    }
    const ready = { stripeInvoiceId, protocol, status: 'ready' }
    if (!await entries.findOne(ready)) return
    const update = (filter, fields) => entries.updateOne(filter, { $set: { ...fields, updatedAt: new Date() } }, durable)
    // Under Stripe Managed Payments (Merchant of Record), Stripe invoices the
    // end customer and withholds indirect taxes; never book individual
    // end-customer invoices directly into Abby (reconcile against MoR payouts).
    if (invoice.managed_payments?.enabled === true) {
        await update(ready, { status: 'manual_review', error: 'managed_payments_mor' })
        return
    }
    const paidTimestamp = invoice.status_transitions?.paid_at || eventCreated
    const paidAt = new Date(paidTimestamp * 1000)
    if (!Number.isSafeInteger(invoice.amount_paid) || invoice.amount_paid <= 0 ||
        !invoice.currency || !Number.isFinite(paidAt.getTime()) || !paidTimestamp ||
        invoice.status !== 'paid' || invoice.paid_out_of_band || invoice.amount_overpaid > 0 ||
        (invoice.total_taxes || invoice.total_tax_amounts || []).some(tax => tax.amount > 0) || invoice.tax > 0) {
        await update(ready, { status: 'manual_review', error: 'invoice_requires_review' })
        return
    }

    if (!abbyConfigured()) {
        await update(ready, { error: 'missing_abby_key' })
        throw new Error('Abby not configured')
    }

    let amount
    try {
        amount = await receiptAmount(invoice)
    } catch {
        await update(ready, { error: 'stripe_payment_unavailable' })
        throw new Error('Stripe payment not ready')
    }
    if (amount.review) {
        await update(ready, { status: 'manual_review', error: amount.review })
        return
    }

    const reference = invoice.number || stripeInvoiceId
    const claim = await update(ready, {
        status: 'sending', amountCents: amount.amountCents, currency: 'eur', paidAt, reference, error: null,
    })
    if (!claim.modifiedCount) return
    const sending = { stripeInvoiceId, protocol, status: 'sending' }
    let abbyIncomeId
    try {
        abbyIncomeId = await createIncomeEntry({
            // Clover freezes Customer.name (business name first) on finalization.
            // Use the invoice identity even if the customer edits their profile later.
            client: invoice.customer_name?.trim() || invoice.customer_email?.trim() || 'Client Stripe',
            amountCents: amount.amountCents, paidAt, reference,
        })
    } catch {
        await update(sending, { status: 'manual_review', error: 'abby_delivery_unconfirmed' })
        return
    }
    // If Mongo fails after the POST, leave the durable "sending" guard.
    // Redelivery must never post again, even if the successful response is lost.
    await update(sending, { status: 'sent', abbyIncomeId })
}

export async function recordRefundForReview(db, charge) {
    if (!charge?.id || !Number.isSafeInteger(charge.amount_refunded) || charge.amount_refunded <= 0 ||
        !charge.currency) throw new Error('Invalid Stripe refund')
    // Track the cumulative amount per charge. Reordered events and duplicate
    // deliveries cannot create another task for the same amount. An auditor
    // records reviewedAmountCents after reconciliation of this charge.
    await db.collection('accounting_refunds').updateOne({ _id: charge.id }, {
        $setOnInsert: { currency: charge.currency, reviewedAmountCents: 0, createdAt: new Date() },
        $max: { amountRefundedCents: charge.amount_refunded },
    }, { ...durable, upsert: true })
}
