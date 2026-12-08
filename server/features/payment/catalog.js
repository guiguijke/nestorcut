import { TRIAL_DAYS } from './const'

export const annualLookupKeys = {
    standard: 'nestorcut_unlimited_year_eur',
    privacy: 'nestorcut_pro_year_eur',
}

// The advertised EUR prices are ten months for a year, tax included (Stripe Managed Payments).
const annualAmount = { standard: 19_000, privacy: 39_000 }

export function annualOffer(prices, productId, tier) {
    const price = prices.find(p => p.lookup_key === annualLookupKeys[tier]
        && p.product === productId && p.active && p.currency === 'eur'
        && p.recurring?.interval === 'year' && p.recurring.interval_count === 1
        && p.unit_amount === annualAmount[tier] && p.tax_behavior === 'inclusive')
    if (!price) return null
    return { priceId: price.id, interval: 'year', prices: { eur: price.unit_amount } }
}

export function selectOffer(plan, interval) {
    if (!plan) return null
    if (interval === 'month') return (plan.interval || 'month') === 'month' ? plan : null
    if (interval === 'year' && plan.annual?.priceId) return { ...plan, ...plan.annual }
    return null
}

export function displayOffer(doc, currency) {
    if (!doc?.priceId) return null
    const code = doc.prices?.[currency] != null ? currency : Object.keys(doc.prices || {})[0]
    if (!code || !Number.isFinite(doc.prices[code])) return null
    return {
        title: doc.title,
        description: doc.description,
        interval: doc.interval || 'month',
        amount: doc.prices[code] / 100,
        currency: code,
        trialDays: TRIAL_DAYS,
    }
}

export function subscriptionInterval(subscription, subscribedPlan) {
    // All subscriptions predating stored recurrence and annual offers were monthly.
    return subscription?.interval ?? subscribedPlan?.interval ?? 'month'
}
