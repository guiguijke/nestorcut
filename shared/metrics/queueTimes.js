/**
 * The public plans and admin dashboard measure queue and wall time only for
 * native solves. A hosted project solved in the browser may also have a
 * worker startAt: its worker prepared the input, then the browser took over.
 */
import { DEMO_OWNER_ID, DEMO_PROJECT_SLUG } from '../constants/demo.constants.js'

export const QUEUE_TIMES_WINDOW_DAYS = 30

const TIERS = ['free', 'standard', 'privacy']

/**
 * Percentile with linear interpolation between closest ranks (numpy 'linear'
 * method) on an already-sorted array.
 */
function percentile(sorted, p) {
    if (sorted.length === 1) return sorted[0]
    const idx = (p / 100) * (sorted.length - 1)
    const lo = Math.floor(idx)
    const hi = Math.ceil(idx)
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo)
}

/**
 * Pure aggregation. rows = [{ tier, waitSec, wallSec }]; returns per-tier
 * { jobs, waitP50Sec, waitP95Sec, wallP50Sec, wallP95Sec } or null when the
 * tier has no usable job. Structurally aberrant values (negative wait —
 * clock skew between API and worker — or non-positive wall) are dropped.
 */
export function summarizeQueueTimes(rows) {
    const byTier = { free: [], standard: [], privacy: [] }
    for (const row of rows || []) {
        if (!byTier[row?.tier]) continue
        const waitSec = Number(row.waitSec)
        const wallSec = Number(row.wallSec)
        if (!Number.isFinite(waitSec) || !Number.isFinite(wallSec)) continue
        if (waitSec < 0 || wallSec <= 0) continue
        byTier[row.tier].push({ waitSec, wallSec })
    }
    const tiers = {}
    for (const tier of TIERS) {
        const list = byTier[tier]
        if (!list.length) {
            tiers[tier] = null
            continue
        }
        const waits = list.map((r) => r.waitSec).sort((a, b) => a - b)
        const walls = list.map((r) => r.wallSec).sort((a, b) => a - b)
        tiers[tier] = {
            jobs: list.length,
            waitP50Sec: percentile(waits, 50),
            waitP95Sec: percentile(waits, 95),
            wallP50Sec: percentile(walls, 50),
            wallP95Sec: percentile(walls, 95),
        }
    }
    return tiers
}

function resolveTier(doc) {
    for (const level of [doc.params?.computeLevel, doc.compute?.level]) {
        if (TIERS.includes(level)) return level
    }
    const vcores = Number(doc?.params?.vcores)
    if (vcores >= 8) return 'privacy'
    if (vcores >= 4) return 'standard'
    return 'free'
}

function executionMode(doc) {
    // Only private device projects receive localConfig at enqueue.
    if (doc.localConfig) return 'device'
    const location = doc.params?.computeLocation ?? doc.computeLocation
    if (location === 'local' || doc.localOnly === true || doc.params?.computeLevel === 'browser') {
        return doc.startAt instanceof Date ? 'browserWithPreparation' : 'unknown'
    }
    // Before computeLocation existed, the worker timestamp identified a native run.
    if (location === 'server' || (location == null && doc.startAt instanceof Date)) return 'native'
    return 'unknown'
}

export async function getQueueTimes(db, { includeExecutionCounts = false } = {}) {
    const now = new Date()
    const since = new Date(now.getTime() - QUEUE_TIMES_WINDOW_DAYS * 24 * 60 * 60 * 1000)
    const docs = await db
        .collection('nesting_jobs')
        .find({
            status: 'done',
            createdAt: { $gte: since, $lte: now },
            ...(!includeExecutionCounts && { startAt: { $exists: true }, finishedAt: { $exists: true } }),
            ownerId: { $ne: DEMO_OWNER_ID },
            projectSlug: { $ne: DEMO_PROJECT_SLUG },
            'params.computeLevel': { $ne: 'demo' },
            'charge.type': { $ne: 'demo' },
        })
        .project({
            'compute.level': 1,
            'params.computeLevel': 1,
            'params.vcores': 1,
            'params.computeLocation': 1,
            computeLocation: 1,
            localOnly: 1,
            localConfig: 1,
            createdAt: 1,
            startAt: 1,
            finishedAt: 1,
        })
        .toArray()
    const executionCounts = { native: 0, browserWithPreparation: 0, device: 0, unknown: 0 }
    const rows = []
    for (const doc of docs) {
        const mode = executionMode(doc)
        executionCounts[mode]++
        if (mode !== 'native' || !(doc.startAt instanceof Date) || !(doc.finishedAt instanceof Date)) continue
        rows.push({
            tier: resolveTier(doc),
            waitSec: (doc.startAt - doc.createdAt) / 1000,
            wallSec: (doc.finishedAt - doc.startAt) / 1000,
        })
    }
    return {
        windowDays: QUEUE_TIMES_WINDOW_DAYS,
        generatedAt: now.toISOString(),
        tiers: summarizeQueueTimes(rows),
        ...(includeExecutionCounts && { executionCounts }),
    }
}
