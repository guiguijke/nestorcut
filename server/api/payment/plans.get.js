import { connectDB } from '~~/server/db/mongo'
import { getCurrencyByCountry } from '~~/server/utils/currency'
import { displayOffer, selectOffer } from '~~/server/features/payment/catalog'

/**
 * Public catalog of subscription plans (standard + privacy), as synced from
 * Stripe by 6_subscription_plan_sync.ts. Lets the landing and the profile
 * page activate the Pro tier automatically once the product exists in
 * Stripe — no code change needed.
 */
export default defineEventHandler(async (event) => {
    const db = await connectDB()
    const docs = await db.collection('subscription_plan').find({ id: { $in: ['subscription', 'subscription:privacy'] } }).toArray()

    const country = getHeader(event, 'cf-ipcountry')
    const currency = getCurrencyByCountry(country)

    function tierOffers(id) {
        const plan = docs.find(doc => doc.id === id)
        const offer = displayOffer(selectOffer(plan, 'month'), currency)
        if (!offer) return { available: false }
        const annual = displayOffer(selectOffer(plan, 'year'), currency)
        return { available: true, ...offer, annual: annual ? { available: true, ...annual } : null }
    }

    return { standard: tierOffers('subscription'), privacy: tierOffers('subscription:privacy') }
})
