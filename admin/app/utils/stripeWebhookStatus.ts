type StripeHealth = {
    stripeConfigured: boolean
    lastWebhook: { eventId?: string | null } | null
    stripe: { lastEvent?: { id: string; created: string } | null; error?: string | null } | null
}

const DELIVERY_GRACE_MS = 10 * 60 * 1000

export function stripeWebhookStatus(health: StripeHealth, now = Date.now()) {
    if (!health.stripeConfigured) return 'unconfigured'
    if (!health.stripe || health.stripe.error) return 'unavailable'

    const { lastWebhook, stripe: { lastEvent } } = health
    if (!lastEvent) return lastWebhook ? 'quiet' : 'no-event'

    if (lastEvent.id === lastWebhook?.eventId) return 'received'

    const created = new Date(lastEvent.created).getTime()
    return now - created < DELIVERY_GRACE_MS ? 'waiting' : 'review'
}
