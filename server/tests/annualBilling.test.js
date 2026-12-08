import { beforeEach, describe, expect, it, vi } from 'vitest'
import './helpers/h3Shims'
import { fakeDb } from './helpers/fakeMongo'

const state = vi.hoisted(() => ({ db: null }))
vi.mock('~~/server/db/mongo', () => ({ connectDB: async () => state.db }))
vi.mock('~~/server/features/payment/stripe', async (importOriginal) => ({
    ...await importOriginal(),
    createCustomer: vi.fn(async () => 'cus_fixture'),
    createSubscriptionCheckout: vi.fn(async () => ({ id: 'cs_fixture', url: 'https://checkout.test/' })),
    changeSubscriptionPrice: vi.fn(),
    listCustomerSubscriptions: vi.fn(async () => []),
}))
import { annualLookupKeys } from '../features/payment/catalog'
import { getSubscriptionTier } from '../utils/entitlement'
import { changeSubscriptionPrice, createSubscriptionCheckout, mapSubscription } from '../features/payment/stripe'
import subscribe from '../api/payment/subscribe.get'
import plans from '../api/payment/plans.get'
import subscriptionInfo from '../api/payment/subscription.get'
import change from '../api/payment/subscription/change.post'

const price = (tier, interval, amount) => ({
    id: `price_${tier}_${interval}`, currency: 'eur', product: `prod_${tier}`,
    tax_behavior: 'inclusive', lookup_key: interval === 'year' ? annualLookupKeys[tier] : null,
    recurring: { interval, interval_count: 1 }, active: true, unit_amount: amount,
})
const monthly = [price('standard', 'month', 1900), price('privacy', 'month', 3900)]
const yearly = [price('standard', 'year', 19000), price('privacy', 'year', 39000)]
const event = { context: { auth: { userId: 'u' } }, _body: { targetTier: 'privacy' } }
const subscriptionFor = (p) => ({
    id: 'sub_fixture', status: 'active', items: { data: [{ id: 'si_fixture', price: p }] },
})
let user, annualResponse, monthlyResponse
let sync

beforeEach(async () => {
    vi.clearAllMocks()
    event._body = { targetTier: 'privacy' }
    user = { id: 'u', email: 'user@example.test' }
    state.db = fakeDb({ users: [user], subscription_plan: [], subscription_checkouts: [] })
    annualResponse = structuredClone(yearly)
    monthlyResponse = structuredClone(monthly)
    vi.stubGlobal('getQuery', () => ({}))
    vi.stubGlobal('getHeader', () => 'FR')
    vi.stubGlobal('useRuntimeConfig', () => ({ stripeSecretKey: 'fixture', public: { baseUrl: 'https://app.test' } }))
    vi.stubGlobal('defineNitroPlugin', (handler) => handler)
    vi.stubGlobal('$fetch', async (url, opts) => {
        if (url.endsWith('/products')) return { data: monthlyResponse.map((p, index) => ({
            id: p.product, name: index ? 'Pro' : 'Unlimited',
            metadata: { tier: index ? 'privacy' : 'standard' }, default_price: p,
        })) }
        if (url.endsWith('/prices')) {
            expect(opts.query['lookup_keys[0]']).toBe(annualLookupKeys.standard)
            expect(opts.query['lookup_keys[1]']).toBe(annualLookupKeys.privacy)
            if (!annualResponse) throw new Error('Stripe unavailable')
            return { data: annualResponse }
        }
        const p = monthlyResponse.find(p => url.endsWith('/' + p.id))
        if (p) return p
        throw new Error('Unexpected request in fixture')
    })
    sync = (await import('../plugins/6_subscription_plan_sync')).default
    await sync()
})

describe('synced Stripe catalog and local subscription contracts', () => {
    it('offers the two annual EUR prices and the unchanged monthly defaults', async () => {
        const result = await plans(event)
        expect(result.standard).toMatchObject({ amount: 19, interval: 'month', annual: { amount: 190, currency: 'eur', interval: 'year' } })
        expect(result.privacy).toMatchObject({ amount: 39, interval: 'month', annual: { amount: 390, currency: 'eur', interval: 'year' } })
        for (const [tier, p] of [['standard', yearly[0]], ['privacy', yearly[1]]]) {
            vi.stubGlobal('getQuery', () => ({ tier, interval: 'year', priceId: 'untrusted' }))
            await subscribe(event)
            expect(createSubscriptionCheckout).toHaveBeenLastCalledWith(expect.objectContaining({ priceId: p.id, currency: 'eur' }))
        }
        vi.stubGlobal('getQuery', () => ({}))
        user.stripeCustomerId = null
        await subscribe(event)
        expect(createSubscriptionCheckout).toHaveBeenLastCalledWith(expect.objectContaining({ priceId: monthly[0].id }))
    })

    it.each([{ active: false }, { product: 'prod_standard' }, { currency: 'usd' }, { unit_amount: 3900 }, { tax_behavior: 'exclusive' },
        { recurring: { interval: 'month', interval_count: 12 } }, { recurring: { interval: 'year', interval_count: 2 } }])(
        'withholds an incorrect annual offer %j without falling through to a monthly charge', async (invalid) => {
            Object.assign(annualResponse[1], invalid)
            await sync()
            expect((await plans(event)).privacy.annual).toBeNull()
            vi.stubGlobal('getQuery', () => ({ tier: 'privacy', interval: 'year' }))
            await expect(subscribe(event)).rejects.toMatchObject({ statusCode: 503 })
            expect(createSubscriptionCheckout).not.toHaveBeenCalled()
        },
    )
    it('retains the last good annual offers while continuing monthly sync during a lookup outage', async () => {
        annualResponse = null
        monthlyResponse[0].unit_amount = 2100
        await sync()
        expect((await plans(event)).standard).toMatchObject({ amount: 21, annual: { amount: 190 } })
    })
    it('rejects invalid client recurrence', async () => {
        vi.stubGlobal('getQuery', () => ({ interval: 'week' }))
        await expect(subscribe(event)).rejects.toMatchObject({ statusCode: 400 })
        expect(createSubscriptionCheckout).not.toHaveBeenCalled()
    })
    it.each([[monthly[0], monthly[1]], [yearly[0], yearly[1]]])(
        'upgrades the existing subscription on its original interval and grants Pro', async (oldPrice, newPrice) => {
            user.subscription = mapSubscription(subscriptionFor(oldPrice))
            // Legacy subscriptions have only a priceId. Webhooks and account sync now store both.
            delete user.subscription.interval
            const info = await subscriptionInfo(event)
            expect(info.billingInterval).toBe(oldPrice.recurring.interval)
            if (oldPrice.recurring.interval === 'year') event._body.interval = 'year'
            changeSubscriptionPrice.mockResolvedValue(subscriptionFor(newPrice))
            await change(event)
            expect(changeSubscriptionPrice).toHaveBeenCalledWith('sub_fixture', newPrice.id, oldPrice.recurring.interval)
            expect(user.subscription.interval).toBe(newPrice.recurring.interval)
            expect(await getSubscriptionTier(user)).toBe('privacy')
            expect((await subscriptionInfo(event)).isPrivacyTier).toBe(true)
            expect(createSubscriptionCheckout).not.toHaveBeenCalled()
        },
    )
    it('preserves active Pro entitlements after either price rotates', async () => {
        monthlyResponse[1].id += '_v2'
        annualResponse[1].id += '_v2'
        await sync()
        for (const previous of [monthly[1], yearly[1]]) {
            user.subscription = mapSubscription(subscriptionFor(previous))
            expect(await getSubscriptionTier(user)).toBe('privacy')
            expect((await subscriptionInfo(event)).isPrivacyTier).toBe(true)
        }
    })
    it('refuses a stale monthly confirmation when the customer and webhook have already moved to annual', async () => {
        user.subscription = mapSubscription(subscriptionFor(yearly[0]))
        event._body = { targetTier: 'privacy', interval: 'month', quotedPriceId: monthly[1].id }
        await expect(change(event)).rejects.toMatchObject({ statusCode: 409 })
        expect(changeSubscriptionPrice).not.toHaveBeenCalled()
        event._body = { targetTier: 'privacy', interval: 'year', quotedPriceId: 'stale-pro' }
        await expect(change(event)).rejects.toMatchObject({ statusCode: 409 })
        expect(changeSubscriptionPrice).not.toHaveBeenCalled()
    })
    it('refuses to move an annual subscriber to monthly Pro when annual Pro closes', async () => {
        annualResponse = []
        await sync()
        user.subscription = mapSubscription(subscriptionFor(yearly[0]))
        event._body.interval = 'year'
        await expect(change(event)).rejects.toMatchObject({ statusCode: 503 })
        expect(changeSubscriptionPrice).not.toHaveBeenCalled()
    })
})
