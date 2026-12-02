import { connectDB } from '~~/server/db/mongo'
import { annualLookupKeys, annualOffer } from '../features/payment/catalog'
import { STRIPE_API_VERSION } from '../features/payment/stripe'

/**
 * Syncs the subscription plans from Stripe into the `subscription_plan`
 * collection (one document per plan). Plans are identified as Products whose
 * default price is recurring or marked metadata.type=subscription.
 *
 * Tiers come from product metadata.tier:
 *   - missing / 'standard' → the base unlimited-nesting plan (document id
 *     'subscription' for backwards compatibility)
 *   - 'privacy' → the "Confidentialité+" plan unlocking the zero-knowledge
 *     vault (document id 'subscription:privacy')
 *
 * The tier is what entitlement.js maps a user's subscription.priceId to.
 */
export default defineNitroPlugin(async () => {
    const config = useRuntimeConfig()
    const stripeSecretKey = config.stripeSecretKey

    if (!stripeSecretKey) {
        console.warn('[subscription-plan-sync] No Stripe secret key, skipping.')
        return
    }

    // Stripe injoignable / clé invalide au boot : on log et on garde les plans
    // déjà en base (toujours valides) — pas de rejet non géré dans le plugin.
    try {
        console.log('Starting Stripe subscription plan sync...')

        const productResponse = await $fetch<{ data: any[] }>('https://api.stripe.com/v1/products', {
            method: 'GET',
            headers: {
                'Authorization': `Bearer ${stripeSecretKey}`,
                'Stripe-Version': STRIPE_API_VERSION,
            },
            query: {
                active: 'true',
                limit: 100,
                'expand[]': 'data.default_price',
            },
        })

        const candidates = productResponse.data.filter((product: any) => {
            if (product.metadata?.type === 'subscription') {
                return true
            }
            const price = product.default_price
            return typeof price === 'object' && price?.recurring != null
        })

        if (candidates.length === 0) {
            console.warn('[subscription-plan-sync] No subscription product found in Stripe.')
            return
        }

        const annualPrices = await $fetch<{ data: any[] }>('https://api.stripe.com/v1/prices', {
            headers: { Authorization: `Bearer ${stripeSecretKey}`, 'Stripe-Version': STRIPE_API_VERSION },
            query: {
                active: 'true',
                'lookup_keys[0]': annualLookupKeys.standard,
                'lookup_keys[1]': annualLookupKeys.privacy,
            },
        }).catch(() => {
            console.warn('[subscription-plan-sync] Annual price lookup unavailable; retaining previous annual offers.')
            return null
        })

        const db = await connectDB()
        const plans = db.collection('subscription_plan')
        let standardClaimed = false

        for (const product of candidates) {
            const tier = product.metadata?.tier === 'privacy' ? 'privacy' : 'standard'

            const defaultPriceId =
                typeof product.default_price === 'object'
                    ? product.default_price.id
                    : product.default_price

            let priceData = product.default_price
            if (defaultPriceId) {
                priceData = await $fetch(`https://api.stripe.com/v1/prices/${defaultPriceId}`, {
                    method: 'GET',
                    headers: {
                        'Authorization': `Bearer ${stripeSecretKey}`,
                        'Stripe-Version': STRIPE_API_VERSION,
                    },
                    query: {
                        'expand[]': 'currency_options',
                    },
                })
            }

            if (!priceData?.id || priceData.recurring?.interval !== 'month'
                || priceData.recurring.interval_count !== 1 || priceData.active === false) continue

            const prices: Record<string, number> = {}
            if (priceData?.currency_options) {
                for (const [currency, option] of Object.entries(priceData.currency_options)) {
                    prices[currency] = (option as any).unit_amount
                }
            }
            if (priceData?.currency && !prices[priceData.currency]) {
                prices[priceData.currency] = priceData.unit_amount
            }

            // The first standard plan keeps the legacy document id so existing
            // readers (subscribe/subscription endpoints) keep working.
            const docId = tier === 'privacy'
                ? 'subscription:privacy'
                : !standardClaimed
                    ? 'subscription'
                    : `subscription:${priceData?.id}`
            if (tier === 'standard') standardClaimed = true

            const previous = await plans.findOne({ id: docId })
            const annual = annualPrices ? annualOffer(annualPrices.data, product.id, tier)
                : previous?.productId === product.id ? previous.annual ?? null : null
            const plan = {
                id: docId,
                productId: product.id,
                priceId: priceData?.id,
                tier,
                title: product.name,
                description: product.description,
                interval: priceData?.recurring?.interval || 'month',
                prices,
                annual,
                updatedAt: new Date(),
            }

            // Keep historical prices resolvable for webhooks, upgrades and active entitlements.
            if (previous?.priceId && previous.priceId !== plan.priceId) {
                const { _id, annual, ...old } = previous
                const id = `subscription:price:${previous.priceId}`
                await plans.updateOne({ id }, { $set: { ...old, id } }, { upsert: true })
            }
            if (plan.annual) {
                const { annual, ...base } = plan
                const id = `subscription:price:${annual.priceId}`
                await plans.updateOne({ id }, { $set: { ...base, ...annual, id } }, { upsert: true })
            }
            await plans.updateOne({ id: docId }, { $set: plan }, { upsert: true })

            console.log(`[subscription-plan-sync] Synced ${tier} plan`, plan.priceId)
        }
    } catch (err) {
        console.error('[subscription-plan-sync] Sync failed, keeping existing plans:', err)
    }
})
