import { connectDB } from '~~/server/db/mongo'
import { getComputeTier } from '~~/server/utils/entitlement'
import { normalizeReportTemplate } from '~~/server/utils/reportTemplate'

export default defineEventHandler(async (event) => {
    const userId = event.context?.auth?.userId
    if (!userId) throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })
    const body = await readBody(event)
    if (body?.mode === 'advanced' && (await getComputeTier(userId, null)) === 'free') {
        throw createError({ statusCode: 403, statusMessage: 'upgrade_required' })
    }
    const template = normalizeReportTemplate(body)
    const db = await connectDB()
    await db.collection('report_templates').updateOne({ _id: userId }, { $set: { template } }, { upsert: true })
    setResponseHeader(event, 'Cache-Control', 'private, no-store')
    return template
})
