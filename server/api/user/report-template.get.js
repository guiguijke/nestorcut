import { reportAccount } from '~~/server/utils/reportTemplate'
import { connectDB } from '~~/server/db/mongo'

export default defineEventHandler(async (event) => {
    const userId = reportAccount(event)
    setResponseHeader(event, 'Cache-Control', 'private, no-store')
    const db = await connectDB()
    const doc = await db.collection('report_templates').findOne({ _id: userId }, { projection: { template: 1 } })
    return doc?.template || { mode: 'basic' }
})
