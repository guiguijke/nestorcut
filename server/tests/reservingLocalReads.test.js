import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import './helpers/h3Shims'
import { fakeDb } from './helpers/fakeMongo'

const state = vi.hoisted(() => ({ db: null, bucket: vi.fn(), track: vi.fn() }))
vi.mock('~~/server/db/mongo', () => ({
    connectDB: async () => state.db,
    getDxfResultBucket: state.bucket,
}))
vi.mock('#imports', () => ({ getRouterParam: (event, name) => event._params[name] }))
vi.mock('~~/server/tracking/add', () => ({ trackEvent: state.track }))
vi.mock('~~/server/core/project/dxf', () => ({ saveFiles: vi.fn() }))

import { DOMAINS } from '~~/server/core/domains'
import { listJobs, listProjects } from '~~/server/core/project/service'
import stats from '~~/server/api/user/stats.get'
import cancel from '~~/server/api/results/[slug]/cancel.post'
import fail from '~~/server/api/results/[slug]/local-fail.post'
import payload from '~~/server/api/results/[slug]/local-payload.get'
import quota from '~~/server/api/results/[slug]/local-quota.post'
import result from '~~/server/api/results/[slug]/local-result.post'
import zip from '~~/server/api/files/result/zip/[nestslug].get'
import { findJobForResultFile } from '~~/server/utils/sheetDownloadGate'

const event = {
    context: { auth: { userId: 'owner' } },
    _params: { slug: 'draft', nestslug: 'draft' },
}
const project = { slug: 'p', ownerId: 'owner' }
const reservation = {
    _id: 'r', slug: 'draft', ownerId: 'owner', projectSlug: 'p', status: 'reserving_local',
}
const jobs = () => state.db.collection('nesting_jobs')

beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('useRuntimeConfig', () => ({ public: { browserOnly: false, localComputeEnabled: true } }))
    state.db = fakeDb({ nesting_jobs: [{ ...reservation }] })
})
afterEach(() => vi.unstubAllGlobals())

it.each([
    ['cancel', cancel], ['local-fail', fail], ['local-payload', payload],
    ['local-quota', quota], ['local-result', result], ['zip', zip],
])('%s treats the owner’s reservation as missing without side effects', async (name, handler) => {
    await expect(handler(event)).rejects.toMatchObject({
        statusCode: 404, statusMessage: name === 'zip' ? 'Nesting result not found' : 'Job not found',
    })
    expect(jobs().calls.findOne).toHaveLength(1)
    for (const collection of [jobs(), state.db.collection('users')]) {
        for (const op of ['insertOne', 'updateOne', 'findOneAndUpdate', 'deleteOne', 'deleteMany']) {
            expect(collection.calls[op]).toHaveLength(0)
        }
    }
    expect(state.bucket).not.toHaveBeenCalled()
    expect(state.track).not.toHaveBeenCalled()
})

it('does not expose a reservation when rechecking an unsuccessful cancellation', async () => {
    const docs = [{ ...reservation, status: 'awaiting_local' }]
    state.db = fakeDb({ nesting_jobs: docs })
    const collection = jobs()
    const update = collection.updateOne.bind(collection)
    collection.updateOne = (...args) => {
        docs[0] = { ...reservation }
        return update(...args)
    }
    expect(await cancel(event)).toEqual({ ok: false, status: 'awaiting_local' })
    expect(docs).toEqual([reservation])
})

it('does not resolve a reservation as a downloadable result', async () => {
    expect(await findJobForResultFile('owner', 'draft_part_3.dxf')).toBeNull()
})

function activity() {
    const own = { ownerId: 'owner', projectSlug: 'p', createdAt: new Date() }
    state.db = fakeDb({
        projects: [project],
        nesting_jobs: [
            { ...own, ...reservation },
            { ...own, slug: 'legacy' },
            { ...own, slug: 'ready', status: 'awaiting_local' },
            { ...own, slug: 'other', ownerId: 'another', status: 'done' },
            { ...own, slug: 'elsewhere', projectSlug: 'p2', status: 'done' },
        ],
    })
}

it('counts only visible jobs per project, including legacy jobs with no status', async () => {
    activity()
    const { projects, queueList } = await listProjects(DOMAINS.bin, 'owner')
    expect(projects).toMatchObject([{ slug: 'p', results: 2 }])
    expect(queueList).toHaveLength(3)
})

it('hides reservations in the complete and project-specific job lists', async () => {
    activity()
    const slugs = async p => (await listJobs(DOMAINS.bin, 'owner', p)).map(j => j.slug).sort()
    expect(await slugs()).toEqual(['elsewhere', 'legacy', 'ready'])
    expect(await slugs('p')).toEqual(['legacy', 'ready'])
})

it('excludes reservations from lifetime and monthly counts before the stats facet', async () => {
    activity()
    const collection = jobs()
    collection.aggregate = ([{ $match }, { $facet }]) => ({
        async toArray() {
            const selected = await collection.find($match).toArray()
            const subset = fakeDb({ selected }).collection('selected')
            const current = await subset.find($facet.thisMonth[0].$match).toArray()
            return [{ total: [{ n: selected.length }], thisMonth: [{ n: current.length }] }]
        },
    })
    for (const name of ['projects', 'user_dxf_files']) {
        const c = state.db.collection(name)
        c.countDocuments = async filter => (await c.find(filter).toArray()).length
    }
    expect(await stats(event)).toMatchObject({ nestings: 3, nestingsThisMonth: 3, projects: 1 })
})
