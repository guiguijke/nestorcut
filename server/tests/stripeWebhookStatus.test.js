import { describe, expect, it } from 'vitest'
import { stripeWebhookStatus } from '../../admin/app/utils/stripeWebhookStatus'

const now = Date.parse('2026-12-10T12:00:00Z')
const received = {
    stripeConfigured: true,
    lastWebhook: { eventId: 'evt_previous', receivedAt: '2026-12-08T10:00:01Z' },
    stripe: { lastEvent: { id: 'evt_previous', created: '2026-12-08T10:00:00Z' } },
}

describe('admin Stripe webhook status', () => {
    it('does not turn a received event into an alert during quiet periods', () => {
        expect(stripeWebhookStatus(received, now)).toBe('received')
        expect(stripeWebhookStatus({ ...received, stripe: { lastEvent: null } }, now)).toBe('quiet')
    })

    it('gives a recent event time to arrive and flags an older missing event', () => {
        const lastEvent = { id: 'evt_next', created: '2026-12-10T11:58:00Z' }
        const status = (created) => stripeWebhookStatus({ ...received, stripe: { lastEvent: { ...lastEvent, created } } }, now)
        expect(status(lastEvent.created)).toBe('waiting')
        expect(status('2026-12-10T11:40:00Z')).toBe('review')
    })

    it('flags a mismatch even when another event was received later', () => {
        const lastWebhook = { eventId: 'evt_other', receivedAt: '2026-12-10T11:59:00Z' }
        expect(stripeWebhookStatus({ ...received, lastWebhook }, now)).toBe('review')
    })

    it('distinguishes missing data and Stripe access errors', () => {
        expect(stripeWebhookStatus({ ...received, stripeConfigured: false }, now)).toBe('unconfigured')
        expect(stripeWebhookStatus({ ...received, stripe: { error: 'Unavailable' } }, now)).toBe('unavailable')
        expect(stripeWebhookStatus({ ...received, lastWebhook: null, stripe: { lastEvent: null } }, now)).toBe('no-event')
    })
})
