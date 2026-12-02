const STRIPE_BASE = 'https://api.stripe.com/v1'
// Version d'API épinglée sur celle du compte et de l'endpoint webhook de
// production : le comportement ne change plus si Stripe bouge la version par défaut.
export const STRIPE_API_VERSION = '2025-10-29.clover'

function authHeaders(contentType) {
    const stripeSecretKey = useRuntimeConfig().stripeSecretKey
    const headers = {
        'Authorization': `Bearer ${stripeSecretKey}`,
        'Stripe-Version': STRIPE_API_VERSION,
    }
    if (contentType) {
        headers['Content-Type'] = contentType
    }
    return headers
}

/**
 * Creates (or returns) a Stripe customer for the given user.
 * @param {{email: string, userId: string}} user
 * @returns {Promise<string>} the Stripe customer id
 */
export async function createCustomer({ email, userId }) {
    const params = new URLSearchParams()
    if (email) {
        params.append('email', email)
    }
    params.append('metadata[userId]', userId)

    const response = await $fetch(`${STRIPE_BASE}/customers`, {
        method: 'POST',
        headers: authHeaders('application/x-www-form-urlencoded'),
        body: params,
    })
    return response.id
}

/**
 * Creates a Stripe Checkout session in subscription mode with a free trial.
 * @param {{
 *   customerId: string,
 *   priceId: string,
 *   currency: string,
 *   trialDays: number,
 *   userId: string,
 *   internalId: string,
 *   successUrl: string,
 *   cancelUrl: string,
 * }} options
 * @returns {Promise<{id: string, url: string}>}
 */
export async function createSubscriptionCheckout({
    customerId,
    priceId,
    currency,
    trialDays,
    userId,
    internalId,
    successUrl,
    cancelUrl,
}) {
    const params = new URLSearchParams()
    params.append('mode', 'subscription')
    params.append('customer', customerId)
    params.append('success_url', successUrl)
    params.append('cancel_url', cancelUrl)
    params.append('line_items[0][price]', priceId)
    params.append('line_items[0][quantity]', '1')
    if (currency) {
        params.append('currency', currency)
    }
    if (trialDays > 0) {
        params.append('subscription_data[trial_period_days]', String(trialDays))
    }
    params.append('client_reference_id', userId)
    params.append('metadata[userId]', userId)
    params.append('metadata[internalId]', internalId)
    params.append('allow_promotion_codes', 'true')

    const response = await $fetch(`${STRIPE_BASE}/checkout/sessions`, {
        method: 'POST',
        headers: authHeaders('application/x-www-form-urlencoded'),
        body: params,
    })
    return { id: response.id, url: response.url }
}

/**
 * Reads a checkout session, expanding the created subscription.
 * @param {string} checkoutId
 * @returns {Promise<any>}
 */
export async function getCheckoutSession(checkoutId) {
    return await $fetch(`${STRIPE_BASE}/checkout/sessions/${checkoutId}`, {
        method: 'GET',
        headers: authHeaders('application/x-www-form-urlencoded'),
        query: {
            'expand[]': 'subscription',
        },
    })
}

/**
 * Reads the current state of a subscription from Stripe.
 * @param {string} subscriptionId
 * @returns {Promise<any>}
 */
export async function getSubscription(subscriptionId) {
    return await $fetch(`${STRIPE_BASE}/subscriptions/${subscriptionId}`, {
        method: 'GET',
        headers: authHeaders('application/x-www-form-urlencoded'),
    })
}

/**
 * Lists the subscriptions of a customer (all statuses, newest first).
 * @param {string} customerId
 * @returns {Promise<any[]>}
 */
export async function listCustomerSubscriptions(customerId) {
    const response = await $fetch(`${STRIPE_BASE}/subscriptions`, {
        method: 'GET',
        headers: authHeaders('application/x-www-form-urlencoded'),
        query: { customer: customerId, status: 'all', limit: 10 },
    })
    return response?.data || []
}

/**
 * Reads a charge with its balance transaction expanded. The balance
 * transaction carries the amount actually settled in the account currency
 * (EUR for a French account) — used to record non-EUR payments in the
 * income book at their real EUR value.
 * @param {string} chargeId
 * @returns {Promise<any>}
 */
export async function getChargeBalanceTransaction(chargeId) {
    return await $fetch(`${STRIPE_BASE}/charges/${chargeId}`, {
        method: 'GET',
        headers: authHeaders(),
        query: {
            'expand[]': 'balance_transaction',
        },
    })
}

/**
 * Finds the charge that paid an invoice. Since API version basil the Invoice
 * no longer carries `charge`: the link goes through Invoice Payments
 * (GET /v1/invoice_payments), whose payment_intent holds `latest_charge`.
 * Returns null when no paid PaymentIntent payment exists (out-of-band, credit).
 * @param {string} invoiceId
 * @returns {Promise<string|null>}
 */
export async function getInvoiceChargeId(invoiceId) {
    const response = await $fetch(`${STRIPE_BASE}/invoice_payments`, {
        method: 'GET',
        headers: authHeaders(),
        query: { invoice: invoiceId, status: 'paid', 'expand[]': 'data.payment.payment_intent' },
    })
    for (const ip of response?.data || []) {
        if (ip?.payment?.type !== 'payment_intent') continue
        const latest = ip.payment.payment_intent?.latest_charge
        const id = typeof latest === 'string' ? latest : latest?.id
        if (id) return id
    }
    return null
}

/**
 * Maps a raw Stripe subscription object to the fields we persist on the user.
 * @param {any} subscription
 * @returns {{stripeSubscriptionId: string, status: string, currentPeriodEnd: Date, cancelAtPeriodEnd: boolean, priceId: string, updatedAt: Date}}
 */
export function mapSubscription(subscription) {
    const item = subscription?.items?.data?.[0]
    // Since API version 2025-03-31 (basil) Stripe carries the period on the
    // subscription ITEM; the top-level field is gone on this account, which
    // left currentPeriodEnd null (blank "ends on" date, no expiry safety net).
    const periodEnd = subscription.current_period_end ?? item?.current_period_end
    return {
        stripeSubscriptionId: subscription.id,
        status: subscription.status,
        currentPeriodEnd: periodEnd ? new Date(periodEnd * 1000) : null,
        cancelAtPeriodEnd: Boolean(subscription.cancel_at_period_end),
        priceId: item?.price?.id || null,
        interval: item?.price?.recurring?.interval || null,
        updatedAt: new Date(),
    }
}

/**
 * Schedules a subscription to be canceled at the end of the current billing
 * period. The user keeps access until currentPeriodEnd; status stays
 * 'active'/'trialing'. This is the self-serve "unsubscribe" path — it never
 * revokes access mid-cycle.
 * @param {string} subscriptionId
 * @returns {Promise<any>} the updated Stripe subscription object
 */
export async function cancelSubscriptionAtPeriodEnd(subscriptionId) {
    const params = new URLSearchParams()
    params.append('cancel_at_period_end', 'true')
    return await $fetch(`${STRIPE_BASE}/subscriptions/${subscriptionId}`, {
        method: 'POST',
        headers: authHeaders('application/x-www-form-urlencoded'),
        body: params,
    })
}

/**
 * Cancels a subscription IMMEDIATELY (DELETE revokes access at once, no end
 * of period). Only used on account deletion, where keeping access until the
 * period end is meaningless — the account is gone.
 * @param {string} subscriptionId
 * @returns {Promise<any>} the canceled Stripe subscription object
 */
export async function cancelSubscriptionImmediately(subscriptionId) {
    return await $fetch(`${STRIPE_BASE}/subscriptions/${subscriptionId}`, {
        method: 'DELETE',
        headers: authHeaders(),
    })
}

/**
 * Deletes a Stripe customer (cancels any remaining subscription and detaches
 * payment methods). Best-effort on account deletion: without it, a late
 * webhook addressed to the orphan customer would keep hitting our API.
 * @param {string} customerId
 * @returns {Promise<any>}
 */
export async function deleteCustomer(customerId) {
    return await $fetch(`${STRIPE_BASE}/customers/${customerId}`, {
        method: 'DELETE',
        headers: authHeaders(),
    })
}

/**
 * Switches an existing subscription to a different price IN PLACE (Stripe
 * subscription update), with proration (`create_prorations`) — the upgrade
 * difference is NOT invoiced right away: it becomes pending invoice items
 * billed with the next invoice. A trialing subscription keeps its trial. This is the proper upgrade path: creating a new Checkout session
 * for an existing subscriber would stack a SECOND subscription on the same
 * customer (double billing).
 * @param {string} subscriptionId
 * @param {string} newPriceId
 * @param {string} expectedInterval the billing period shown before confirmation
 * @returns {Promise<any>} the updated Stripe subscription object
 */
export async function changeSubscriptionPrice(subscriptionId, newPriceId, expectedInterval) {
    const subscription = await getSubscription(subscriptionId)
    const item = subscription?.items?.data?.[0]
    const itemId = item?.id
    if (!itemId) {
        throw createError({ statusCode: 502, statusMessage: 'Subscription has no item to update' })
    }
    // A portal change can arrive before its webhook. An interval change can bill
    // immediately in Stripe, whereas the upgrade confirmation promises proration.
    if (item.price?.recurring?.interval !== expectedInterval || item.price.recurring.interval_count !== 1) {
        throw createError({ statusCode: 409, statusMessage: 'subscription_changed' })
    }
    const params = new URLSearchParams()
    params.append('items[0][id]', itemId)
    params.append('items[0][price]', newPriceId)
    params.append('proration_behavior', 'create_prorations')
    return await $fetch(`${STRIPE_BASE}/subscriptions/${subscriptionId}`, {
        method: 'POST',
        headers: authHeaders('application/x-www-form-urlencoded'),
        body: params,
    })
}

/**
 * Creates a Stripe Billing Portal session (update card, invoices, cancel).
 * Requires the Customer portal to be configured and saved in the Stripe
 * dashboard (per mode, test/live) — otherwise Stripe answers 400.
 * @param {{customerId: string, returnUrl: string}} options
 * @returns {Promise<{url: string}>}
 */
export async function createBillingPortalSession({ customerId, returnUrl }) {
    const params = new URLSearchParams()
    params.append('customer', customerId)
    params.append('return_url', returnUrl)
    const response = await $fetch(`${STRIPE_BASE}/billing_portal/sessions`, {
        method: 'POST',
        headers: authHeaders('application/x-www-form-urlencoded'),
        body: params,
    })
    return { url: response.url }
}

/**
 * Subscription statuses that grant access to nesting.
 */
export const ACTIVE_SUBSCRIPTION_STATUSES = ['trialing', 'active']
