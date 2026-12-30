import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hydrateLocalItem, invalidateLocalRecords, loadLocalRecords } from '../composables/localHydrate'
import { listLocalResults } from '../composables/localResultsStore'
import {
    compareOrders, currentOrderOwner, latestOrderJob, orderCompatibilityKey,
    orderResultFields, previousOrderResult, quantityChanged,
} from '../composables/orderComparison'

vi.mock('../composables/localResultsStore', () => ({
    listLocalResults: vi.fn(),
    latestLocalResult: async (project, accepts) => (await listLocalResults(project))
        .filter(accepts).sort((a, b) => b.createdAt - a.createdAt)[0] ?? null,
}))
const ownerId = 'a'
const projectSlug = 'p'
const auth = id => vi.stubGlobal('authStore', { getters: { user: { id } } })
const files = (count = 90) => [{ slug: 'x', count, rotations: [0, 90] }]
const command = (items, exact = false) => ({
    mode: 'client-built', files: items, params: {
        sheets: [{ width: 900, height: 600, count: 2 }],
        maxFill: { exact },
    },
})
const plan = (slugs, report = {}) => ({
    layoutCount: slugs.length, svgSlugs: slugs,
    svgPoses: slugs.map(sheet => sheet.map((_, i) => i)),
    report,
})
const poses = n => plan([Array(n).fill('x')])
function record(slug, fetched, alternatives, previous = null) {
    return {
        slug, projectSlug, createdAt: (previous?.createdAt || 0) + 1,
        alternatives,
        ...orderResultFields({
            fetched, alternatives, projectSlug, jobSlug: slug, previous, ownerId,
            fileNames: { x: 'Plate.dxf', y: 'Plate.dxf', z: 'Disk.dxf' },
        }),
    }
}
const job = rec => hydrateLocalItem({ slug: rec.slug, projectSlug, status: 'done' }, rec)
const prior = () => previousOrderResult({ projectSlug, jobSlug: 'next', ownerId })

beforeEach(() => {
    auth(ownerId)
    listLocalResults.mockReset().mockResolvedValue([])
})
afterEach(() => {
    invalidateLocalRecords()
    vi.unstubAllGlobals()
})

describe('saved orders', () => {
    it('skips an unconfirmed plan when resuming, including after reload', async () => {
        const first = record('first', command(files(90)), [poses(90)])
        const second = { ...record('second', command(files(89)), [poses(89)], first), quotaPending: true }
        listLocalResults.mockResolvedValue([first, second])
        expect(await prior()).toBe(first)
        listLocalResults.mockResolvedValue([second])
        expect(await prior()).toBeNull()
        second.quotaPending = false
        expect(await prior()).toBe(second)
    })

    it.each(['late', 'failed'])('ignores a %s read completed after cache invalidation', async mode => {
        let finish
        listLocalResults.mockImplementationOnce(() => new Promise((resolve, reject) => {
            finish = () => mode === 'late' ? resolve([{ slug: 'stale' }]) : reject(new Error('late'))
        }))
        const stale = loadLocalRecords()
        invalidateLocalRecords()
        listLocalResults.mockResolvedValueOnce([{ slug: 'new' }])
        const fresh = await loadLocalRecords()
        finish()
        expect(await stale).toBe(fresh)
        expect(await loadLocalRecords()).toEqual({ new: { slug: 'new' } })
        expect(listLocalResults).toHaveBeenCalledTimes(2)
    })

    it('compares 90 → 89 after reload and keeps both when 91 is refused', async () => {
        const request = command(files(90))
        const first = record('first', request, [poses(90)])
        request.files[0].count = 89
        const second = record('second', request, [poses(89)], first)
        const failed = { ...job(second), status: 'failed' }
        request.files[0].count = 91
        listLocalResults.mockResolvedValue(structuredClone([second, first]))
        const records = await loadLocalRecords()
        const result = job(records.second)
        expect(latestOrderJob([failed, job(records.first), result], projectSlug)).toBe(result)
        expect(await prior()).toEqual(second)
        expect(quantityChanged(result, JSON.stringify(request))).toBe(true)
        expect(quantityChanged(result, JSON.stringify(command(files(89))))).toBe(false)
        expect(compareOrders(result)).toMatchObject({
            previousSlug: 'first', previousAltId: 0, previousAltCount: 1,
            before: { requested: 90, placed: 90 }, after: { requested: 89, placed: 89 },
            rows: [{ name: 'Plate.dxf', before: { requested: 90 }, after: { requested: 89 } }],
        })
        expect(compareOrders(job(first))).toBeNull()
        expect(compareOrders(failed)).toBeNull()
        expect(first.orderSnapshot.files[0].requested).toBe(90)
        expect(first.alternatives[0].svgPoses[0]).toHaveLength(90)
    })

    it('preserves every choice of maximum, priorities and exact lots independently of row order', async () => {
        const requests = [
            { slug: 'x', ratio: 2, count: 2, maxFillPriority: 1 }, { slug: 'y', ratio: 1, count: 1 },
            { slug: 'z', count: 3 },
        ]
        const fixed = Array(3).fill('z')
        const max = { maxFill: { lots: 1, fiches: [
            { slug: 'x', posees: 3, enPlus: 1 }, { slug: 'y', posees: 1, enPlus: 0 },
        ] } }
        const old = record('a', command(requests), [
            plan([['x', 'x', 'x', 'y', ...fixed]], max), poses(1),
        ])
        const previous = job(old)
        expect(quantityChanged(previous, command(requests.toReversed()))).toBe(false)
        expect(quantityChanged(previous, command(requests, true))).toBe(true)
        expect(quantityChanged(previous, command([{ ...requests[0], maxFillPriority: 2 }, ...requests.slice(1)]))).toBe(true)
        expect(quantityChanged(previous, command([{ ...requests[0], ratio: 3 }, ...requests.slice(1)]))).toBe(true)
        expect(quantityChanged(previous, command([{ slug: 'x', count: 2 }, ...requests.slice(1)]))).toBe(true)
        const exact = { maxFill: { lots: 1, fiches: [
            { slug: 'x', posees: 2, enPlus: 0 }, { slug: 'y', posees: 1, enPlus: 0 },
        ] } }
        const next = record('b', command(requests.toReversed(), true), [plan([['x', 'x', 'y', ...fixed]], exact)], old)
        listLocalResults.mockResolvedValue([old, next])
        await loadLocalRecords()
        const comparison = compareOrders(job(next))
        expect(comparison).toMatchObject({
            previousAltCount: 2, before: { requested: 3, placed: 7, lots: 1, extra: 1 },
            after: { requested: 3, placed: 6, lots: 1, extra: 0 },
        })
        expect(comparison.rows.map(r => r.key)).toEqual(['z', 'y', 'x'])
        expect(comparison.rows[2]).toMatchObject({
            before: { mode: 'max', placed: 3, ratio: 2, priority: 1, requested: null, extra: 1 },
            after: { mode: 'exact', placed: 2, ratio: 2, priority: null, requested: null, extra: 0 },
        })
    })

    it('keeps missing fixed pieces visible even when the surplus exceeds them', async () => {
        const old = record('a', command(files(2)), [poses(1)])
        const request = command([{ slug: 'x', count: 4 }, { slug: 'y', count: 1, ratio: 1 }])
        const partial = plan([['x', 'x', 'y', 'y', 'y']], {
            unplaced: 2, maxFill: { lots: 0, unplaced: 2, fiches: [{ slug: 'y', posees: 3, enPlus: 3 }] },
        })
        const next = record('b', request, [partial], old)
        listLocalResults.mockResolvedValue([old])
        await loadLocalRecords()
        expect(compareOrders(job(next))).toMatchObject({
            before: { requested: 2, placed: 1, unplaced: 1 },
            after: { requested: 4, placed: 5, extra: 3, unplaced: 2 },
        })
    })

    it('compares the selected alternative, counts rigid blocks once and never guesses material usage', async () => {
        const old = record('a', command(files(2)), [poses(2)])
        const block = plan([['x', 'x', 'x', 'x'], ['x', 'x']], {
            totals: { densityPct: 31.7 },
            sheets: [
                { supply: 'stock', offcut: { reusable: false, areaMm2: 10020 } },
                { supply: 'new', offcut: { reusable: true, areaMm2: 10000 } },
            ],
        })
        block.svgPoses = [[0, 0, 1, 1], [0, 0]]
        block.density = 0.9
        const next = record('b', command(files(3)), [poses(3), block], old)
        listLocalResults.mockResolvedValue([old])
        await loadLocalRecords()
        expect(compareOrders(job(next), 1)).toMatchObject({
            before: { newSheets: null, offcutMm2: null, densityPct: null },
            after: { placed: 3, sheets: 2, newSheets: 1, offcutMm2: 10000, densityPct: 31.7 },
        })
        expect(compareOrders(job(next), 0).after.sheets).toBe(1)
        expect(compareOrders(job(next), 2)).toBeNull()
        block.report.sheets[1].shaped = true
        expect(compareOrders(job(next), 1).after.offcutMm2).toBeNull()
        block.svgPoses[0] = null
        expect(compareOrders(job(next), 1)).toBeNull()
    })

    it('never pairs a removed block and a new drawing just because the filenames match', async () => {
        const old = record('a', command(files(1)), [poses(1)])
        const current = command([{ slug: 'x', count: 0 }, { slug: 'y', count: 2 }])
        const after = plan([['y', 'y', 'y', 'y', 'y', 'y']])
        after.svgPoses = [[0, 0, 0, 1, 1, 1]]
        const next = record('b', current, [after], old)
        listLocalResults.mockResolvedValue([old])
        await loadLocalRecords()
        expect(quantityChanged(job(next), current)).toBe(false)
        const comparison = compareOrders(job(next))
        expect(comparison.rows).toMatchObject([
            { key: 'y', name: 'Plate.dxf', before: null, after: { placed: 2 } },
            { key: 'x', name: 'Plate.dxf', before: { placed: 1 }, after: null },
        ])
    })

    it('ignores historical records, expired links, changed owners, unrelated projects and incomplete records', async () => {
        const old = record('a', command(files(1)), [poses(1)])
        const next = record('b', command(files(2)), [poses(2)], old)
        const legacy = { ...old, orderSnapshot: undefined }
        expect(compareOrders(job(next))).toBeNull()
        expect(quantityChanged(job(legacy), 'invalid')).toBe(false)
        expect(latestOrderJob([job(legacy)], projectSlug)).toBeNull()
        expect(latestOrderJob([job(old)], 'other')).toBeNull()
        listLocalResults.mockResolvedValue([{ ...old, projectSlug: 'other' }])
        await loadLocalRecords()
        expect(compareOrders(job(next))).toBeNull()
        expect(await prior()).toBeNull()
        listLocalResults.mockResolvedValue([old])
        await loadLocalRecords(true)
        auth('b')
        expect(compareOrders(job(next))).toBeNull()
        expect(quantityChanged(job(old), command(files(2)))).toBe(false)
        expect(await prior()).toBeNull()
        auth(null)
        expect(currentOrderOwner()).toBeNull()
        expect(record('c', command(files(1)), [poses(1)]).orderSnapshot).toBeUndefined()
    })

    it('keeps only identical file, rotation and stock constraints eligible for a prior layout', () => {
        const key = orderCompatibilityKey(command(files(90)))
        expect(orderCompatibilityKey(command(files(89), true))).toBe(key)
        expect(orderCompatibilityKey(command([{ ...files()[0], rotations: [0] }]))).not.toBe(key)
        const other = command(files())
        other.params.sheets[0].count = 1
        expect(orderCompatibilityKey(other)).not.toBe(key)
    })
})
