import { getQueueTimes } from '../../../../shared/metrics/queueTimes.js'
import { requireAdmin } from '../../utils/auth'
import { connectDB } from '../../db/mongo'

export default defineEventHandler(async (event) => {
    requireAdmin(event)
    return getQueueTimes(await connectDB(), { includeExecutionCounts: true })
})
