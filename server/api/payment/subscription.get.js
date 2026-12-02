import { connectDB } from '~~/server/db/mongo'
import { getCurrencyByCountry } from '~~/server/utils/currency'
import { getEntitlement } from '~~/server/utils/entitlement'
import { displayOffer, selectOffer, subscriptionInterval } from '~~/server/features/payment/catalog'
import { isTrialEligible } from '~~/server/features/payment/eligibility'

export default defineEventHandler(async (event) => {
    const userId = event.context?.auth?.userId
    if (!userId) {
        throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })
    }

    const db = await connectDB()
    const plan = await db.collection('subscription_plan').findOne({ id: 'subscription' })
    const privacyPlan = await db.collection('subscription_plan').findOne({ id: 'subscription:privacy' })

    const country = getHeader(event, 'cf-ipcountry')
    const currency = getCurrencyByCountry(country)

    const entitlement = await getEntitlement(userId)

    const user = await db.collection('users').findOne(
        { id: userId },
        { projection: { subscription: 1, stripeCustomerId: 1 } }
    )
    const subscription = user?.subscription
    const subscribedPlan = subscription?.priceId
        ? await db.collection('subscription_plan').findOne({ priceId: subscription.priceId }) : null
    const billingInterval = subscriptionInterval(subscription, subscribedPlan)
    const mapPlan = (plan) => {
        const format = (interval) => {
            const offer = selectOffer(plan, interval)
            const displayed = displayOffer(offer, currency)
            return displayed && { ...displayed, priceId: offer.priceId }
        }
        const monthly = format('month')
        return monthly && { ...monthly, annual: format('year') }
    }
    return {
        plan: mapPlan(plan),
        privacyPlan: mapPlan(privacyPlan),
        billingInterval,
        isPrivacyTier: subscribedPlan?.tier === 'privacy' || Boolean(privacyPlan?.priceId && subscription?.priceId === privacyPlan.priceId),
        // Essai gratuit une seule fois : false dès qu'un abonnement a existé.
        trialEligible: isTrialEligible(user),
        // Portail de facturation : il faut un customer ET un abonnement.
        canManageBilling: Boolean(
            user?.stripeCustomerId && user?.subscription?.stripeSubscriptionId
        ),
        // Surface the cancellation schedule so the UI can show "will end on…"
        // after a self-serve unsubscribe, without waiting for the polling sync.
        cancelAtPeriodEnd: Boolean(user?.subscription?.cancelAtPeriodEnd),
        currentPeriodEnd: user?.subscription?.currentPeriodEnd || null,
        ...entitlement,
    }
})
