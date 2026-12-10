import { requireAdmin } from '../../utils/auth'
import { connectDB } from '../../db/mongo'
import { STRIPE_API_VERSION } from '../../utils/stripe'

// Stripe health panel data.
//
//   1. LOCAL heartbeat: the main app's webhook upserts stripe_status
//      .last_webhook on every verified request, before processing.
//   2. LIVE Stripe views: last events seen by Stripe and the account balance,
//      for cross-checking when the heartbeat looks stale.
//
//   3. ACCOUNTING failures: accounting_entries stuck in 'failed' or in
//      'processing' for over an hour (Abby push). No automatic replay — the
//      owner decides; this only makes them visible. No personal data: invoice
//      id, status, truncated error, date.
//
// Failures against the Stripe API degrade gracefully (error string) so the
// page still renders with the local heartbeat.

// Compare Stripe activity only for events handled by the app. A successful
// signature alone does not establish that the business handler completed.
const WEBHOOK_EVENT_TYPES = [
    'checkout.session.completed',
    'checkout.session.expired',
    'invoice.payment_succeeded',
    'charge.refunded',
    'invoice.payment_failed',
    'customer.subscription.created',
    'customer.subscription.updated',
    'customer.subscription.deleted',
]

const ACCOUNTING_STUCK_MS = 60 * 60 * 1000
const ACCOUNTING_ERROR_MAX = 160

async function accountingHealth(db: any) {
    const entries = db.collection('accounting_entries')
    const stuckBefore = new Date(Date.now() - ACCOUNTING_STUCK_MS)
    const stuckFilter = { $or: [
        { status: 'processing', createdAt: { $lt: stuckBefore } },
        { status: 'sending', updatedAt: { $lt: stuckBefore } },
    ] }
    const reviewFilter = { status: { $in: ['manual_review', 'skipped_no_key'] } }
    const refundFilter = { $expr: { $gt: ['$amountRefundedCents', '$reviewedAmountCents'] } }
    const refunds = db.collection('accounting_refunds')
    const [failed, stuckProcessing, pending, manualReview, refundCount, recentRefunds, recent] = await Promise.all([
        entries.countDocuments({ status: 'failed' }),
        entries.countDocuments(stuckFilter),
        entries.countDocuments({ status: 'ready' }),
        entries.countDocuments(reviewFilter),
        refunds.countDocuments(refundFilter),
        refunds.find(refundFilter).project({ _id: 1, currency: 1, amountRefundedCents: 1, reviewedAmountCents: 1 })
            .sort({ createdAt: -1 }).limit(10).toArray(),
        entries
            .find({ $or: [{ status: { $in: ['failed', 'ready'] } }, reviewFilter, stuckFilter] })
            .project({ stripeInvoiceId: 1, status: 1, error: 1, createdAt: 1, updatedAt: 1 })
            .sort({ createdAt: -1 })
            .limit(10)
            .toArray(),
    ])
    return {
        failed, stuckProcessing, pending, manualReview, refundCount, recentRefunds,
        recent: recent.map((e: any) => ({
            stripeInvoiceId: e.stripeInvoiceId,
            status: e.status,
            error: e.error ? String(e.error).slice(0, ACCOUNTING_ERROR_MAX) : null,
            at: e.updatedAt || e.createdAt || null,
        })),
    }
}

export default defineEventHandler(async (event) => {
    requireAdmin(event)
    const db = await connectDB()

    const heartbeat = await db.collection('stripe_status').findOne({ _id: 'last_webhook' })

    const key = useRuntimeConfig().stripeSecretKey as string
    let stripe: any = null
    if (key) {
        const headers = { Authorization: `Bearer ${key}`, 'Stripe-Version': STRIPE_API_VERSION }
        // Stripe list filter: types[]=… (repeated key, not a comma list).
        const eventsQuery = new URLSearchParams({ limit: '8' })
        for (const t of WEBHOOK_EVENT_TYPES) eventsQuery.append('types[]', t)
        type Balance = { currency: string; amount: number }
        const [events, balance] = await Promise.allSettled([
            $fetch<{ data: Array<{ id: string; type: string; created: number }> }>(
                `https://api.stripe.com/v1/events?${eventsQuery}`, { headers },
            ),
            $fetch<{ available: Balance[]; pending: Balance[] }>('https://api.stripe.com/v1/balance', { headers }),
        ])
        const lastEvent = events.status === 'fulfilled'
            ? events.value.data.find((event) => WEBHOOK_EVENT_TYPES.includes(event.type))
            : null
        stripe = {
            lastEvent: lastEvent
                ? { id: lastEvent.id, type: lastEvent.type, created: new Date(lastEvent.created * 1000) }
                : null,
            error: events.status === 'rejected' ? 'Événements Stripe indisponibles' : null,
            balanceUnavailable: balance.status === 'rejected',
            balance: balance.status === 'fulfilled' ? [
                ...balance.value.available.map((entry) => ({ ...entry, pending: false })),
                ...balance.value.pending.map((entry) => ({ ...entry, pending: true })),
            ] : [],
        }
    }

    // Degrades to null: a Mongo hiccup on this block must not hide the rest.
    const accounting = await accountingHealth(db).catch(() => null)

    return {
        stripeConfigured: Boolean(key),
        lastWebhook: heartbeat
            ? { type: heartbeat.type, eventId: heartbeat.eventId, receivedAt: heartbeat.receivedAt }
            : null,
        stripe,
        accounting,
    }
})
