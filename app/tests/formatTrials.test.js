import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, reactive, ref } from 'vue'
import { formatRequest } from '../utils/formatRequest'
import { assessFormat, useFormatTrials } from '../composables/useFormatTrials'
import { ensureJob, cancelJob } from '../composables/localSolverRegistry'
import { getLocalResult } from '../composables/localResultsStore'

vi.mock('../composables/localSolverRegistry', () => ({ ensureJob: vi.fn(), cancelJob: vi.fn() }))
vi.mock('../composables/localResultsStore', () => ({ getLocalResult: vi.fn() }))

const files = [{ slug: 'x', count: 2, rotation: '[90]' }, { slug: 'y', count: 1, rotation: '[0]' }]
const formats = [{ width: 100, height: 200 }, { width: 110, height: 220 }]
const scope = { projectSlug: 'p', owner: 'u', slug: 'a', format: formats[0], files }
const body = JSON.stringify({ files, params: {
    width: 150, height: 300, sheets: [{ width: 150, height: 300, count: 1, unlimited: true }],
    space: 3, edgeDistance: 4, fillHoles: true, directions: ['bottom'],
} })
function alt(groups, report = {}) {
    return {
        layoutCount: groups.length, svgSlugs: groups, svgPoses: groups.map(row => row.map((_, i) => i)),
        report: { insideSheet: true, overlapFree: true, spacingOk: true, edgeOk: true, unplaced: 0, ...report },
    }
}
function record({ slug, format } = scope) {
    return {
        slug, projectSlug: 'p', sheets: [[format.width, format.height]],
        orderSnapshot: { version: 1, ownerId: 'u', jobSlug: slug, projectSlug: 'p',
            files: files.map(f => ({ slug: f.slug, requested: f.count, mode: 'fixed' })) },
        alternatives: [alt([['x'], ['x'], ['y']]), alt([['x', 'y'], ['x']])],
    }
}

describe('format selection', () => {
    it('sends one plain format with identical order, rotations, direction and margins', () => {
        const input = JSON.parse(body)
        const request = JSON.parse(formatRequest(body, { ...formats[0], price: 250, stock: 1 }))
        expect(request).toEqual({ files, params: {
            ...input.params, ...formats[0], sheetCount: 3, sheets: [{ ...formats[0], count: 3 }],
        } })
        expect(() => formatRequest(body, { width: 0, height: 60 })).toThrow()
        for (const edit of [r => r.params.maxFill = {}, r => r.files[0].ratio = 1, r => r.params.sheets[0].shapeId = 'import']) {
            const r = JSON.parse(body)
            edit(r)
            expect(() => formatRequest(JSON.stringify(r), formats[0])).toThrow()
        }
    })
    it('selects the fewest sheets across directions, returning the original index', () => {
        const r = record()
        r.alternatives[0].report.totals = { partsAreaMm2: 17000 }
        r.alternatives[1].report.totals = { partsAreaMm2: 17000.4, densityPct: 42.5 }
        expect(assessFormat(r, scope)).toMatchObject({
            sheets: 2, placed: 3, option: 1, complete: true, partsAreaMm2: 17000.4,
        })
        r.alternatives.unshift(alt([['x', 'x']], { unplaced: 1 }))
        r.unfit = { missing: 1 }
        expect(assessFormat(r, scope)).toMatchObject({ sheets: 2, option: 2, complete: true })
    })
    it('counts rigid assemblies once and never compensates missing references with extras', () => {
        const r = record()
        r.alternatives = [alt([['x', 'x', 'x']])]
        expect(assessFormat(r, scope).complete).toBe(false)
        r.alternatives = [alt([['x', 'x', 'x', 'y']])]
        r.alternatives[0].svgPoses = [[0, 0, 1, 2]]
        expect(assessFormat(r, scope)).toMatchObject({ complete: true, placed: 3 })
    })
    it.each([{ insideSheet: false }, { spacingOk: false }, { edgeOk: false }, { overlapFree: false },
        { duplicatePoses: 1 }, { verifyStatus: 'skipped' }, { spacingOk: undefined }])('excludes unsafe plans %j', flags => {
        const r = record()
        Object.assign(r.alternatives[1].report, flags)
        expect(assessFormat(r, scope).option).toBe(0)
        r.alternatives.shift()
        expect(assessFormat(r, scope)).toEqual({ complete: false, unverified: true })
    })
    it('rejects stale or incomplete identities, order or sizes', () => {
        for (const patch of [{ owner: 'b' }, { projectSlug: 'q' }, { slug: 'z' }, { format: formats[1] },
            { files: [{ ...files[0], count: 4 }, files[1]] }]) {
            expect(assessFormat(record(), { ...scope, ...patch })).toBeNull()
        }
        expect(assessFormat({ ...record(), sheets: [[]] }, scope)).toBeNull()
    })
})

let effects
afterEach(() => {
    effects?.stop()
    vi.unstubAllGlobals()
    vi.resetAllMocks()
})
function setup() {
    const user = reactive({ id: 'u' })
    vi.stubGlobal('authStore', { getters: { user } })
    const project = ref('p'), request = ref(body), geometry = ref(1)
    const submit = vi.fn().mockResolvedValueOnce('a').mockResolvedValueOnce('b')
    ensureJob.mockReturnValue({ phase: 'done', ok: true })
    getLocalResult.mockImplementation(async slug => record({ slug, format: formats[slug === 'a' ? 0 : 1] }))
    effects = effectScope()
    const trials = effects.run(() => useFormatTrials({
        project, request: () => request.value, geometry, unit: ref('mm'), disabled: () => false,
        concurrency: () => 1, errorText: code => code || 'unavailable', attempted: new Set(), submit,
    }))
    return { ...trials, submit, user, project, request, geometry }
}
describe('sequential browser trials', () => {
    it('keeps elapsed time separate from the initial search budget, including a reused job', async () => {
        const t = setup()
        ensureJob.mockReturnValueOnce({ phase: 'done', ok: true, startedAt: 123, finishedAt: 15243 })
        getLocalResult.mockResolvedValueOnce({ ...record(), meta: { searchBudgetSec: 13 } })
        await t.start(formats)
        expect(t.results.value[0]).toMatchObject({ elapsedMs: 15120, budgetSec: 13, option: 1 })
        expect(t.results.value[1].elapsedMs).toBeUndefined()
        expect(t.results.value[1].budgetSec).toBeUndefined()
    })
    it('does not infer elapsed time after a wall clock change or invent a missing budget', async () => {
        const t = setup()
        ensureJob.mockReturnValueOnce({ phase: 'done', ok: true, startedAt: 12345, finishedAt: 456 })
        getLocalResult.mockResolvedValueOnce({ ...record(), meta: { searchBudgetSec: -10 } })
        await t.start(formats)
        expect(t.results.value[0].elapsedMs).toBeUndefined()
        expect(t.results.value[0].budgetSec).toBeUndefined()
    })
    it.each([
        ['part_too_large', 'geometry'], ['edge_too_large', 'geometry'],
        ['item_unplaceable', 'search'], ['capacity_exceeded', 'search'],
        ['crash', 'interrupted'],
    ])('distinguishes %s from other failures', async (error, reason) => {
        const t = setup()
        ensureJob.mockReturnValueOnce({ phase: 'error', ok: false, error })
        await t.start(formats)
        expect(t.results.value[0]).toMatchObject({ reason, error })
        expect(t.submit).toHaveBeenCalledTimes(reason === 'interrupted' ? 1 : 2)
    })
    it('marks a cancelled calculation without submitting another format', async () => {
        const t = setup()
        ensureJob.mockReturnValueOnce({ phase: 'cancelled', ok: false })
        await t.start(formats)
        expect(t.results.value).toEqual([{ index: 0, reason: 'interrupted' }])
        expect(t.submit).toHaveBeenCalledOnce()
    })
    it('requires the matching hydrated SSE result on each click, including after deletion', async () => {
        const t = setup()
        await t.start(formats)
        const rec = { ...record(), createdAt: 12 }
        const item = { slug: 'a', projectSlug: 'p', status: 'done' }
        const done = { ...item, isLocal: true, localRecord: rec, alternatives: rec.alternatives }
        const jobs = [item]
        expect(t.resolveTrial('a', jobs)).toBeNull()
        jobs.push({ ...done, slug: 'old' })
        expect(t.resolveTrial('a', jobs)).toBeNull()
        jobs[0] = done
        expect(t.resolveTrial('a', jobs)).toEqual({ job: done, option: 1 })
        expect(t.resolveTrial('a', [{ ...done, wasCancelled: true }])).toBeNull()
        expect(t.resolveTrial('a', [{ ...done, alternatives: [rec.alternatives[0]] }])).toBeNull()
        jobs.shift()
        expect(t.resolveTrial('a', jobs)).toBeNull()
        t.user.id = 'other'
        expect(t.resolveTrial('a', [done])).toBeNull()
    })

    it('does not charge twice on repeat click and discards results after rescaling', async () => {
        const t = setup()
        await Promise.all([t.start(formats), t.start(formats)])
        expect(t.results.value.map(r => r.slug)).toEqual(['a', 'b'])
        expect(t.submit).toHaveBeenCalledTimes(2)
        expect(ensureJob).toHaveBeenCalledWith({ slug: 'a' }, expect.objectContaining({ reuseTerminal: true }))
        t.geometry.value++
        expect(t.results.value).toEqual([])
    })
    it.each(['project', 'request', 'geometry', 'user'])('does not continue on a changed %s', async key => {
        const t = setup()
        const job = reactive({ phase: 'running', ok: true })
        ensureJob.mockReturnValueOnce(job)
        const p = t.start(formats)
        await nextTick()
        if (key === 'user') t.user.id = 'other'
        else t[key].value = 'changed'
        job.phase = 'done'
        await p
        expect(t.results.value).toEqual([])
        expect(t.submit).toHaveBeenCalledOnce()
    })
    it('continues past an infeasible format but stops on account refusal', async () => {
        const t = setup()
        ensureJob.mockReturnValueOnce({ phase: 'error', ok: false, error: 'part_too_large' })
        await t.start(formats)
        expect(t.results.value[0].error).toBe('part_too_large')
        expect(t.results.value[1].complete).toBe(true)
        t.submit.mockResolvedValue(undefined)
        await t.start(formats)
        expect(t.submit).toHaveBeenCalledTimes(3)
        expect(t.results.value).toEqual([{ index: 0, error: 'submission', reason: 'interrupted' }])
    })
    it('cancels the returned job even when stopped during the POST', async () => {
        const t = setup()
        const p = t.start(formats)
        await t.stop()
        await p
        expect(cancelJob).toHaveBeenCalledWith('a')
        expect(t.results.value).toEqual([{ index: 0, reason: 'interrupted' }])
        expect(t.submit).toHaveBeenCalledOnce()
        expect(t.running.value).toBe(false)
    })
})
