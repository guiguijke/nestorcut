import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import './helpers/h3Shims'
import { matches } from './helpers/fakeMongo'

const state = vi.hoisted(() => ({ connectDB: vi.fn(), requireAdmin: vi.fn() }))
vi.mock('../../admin/server/utils/auth', () => ({ requireAdmin: state.requireAdmin }))
vi.mock('../../admin/server/db/mongo', () => ({
    connectDB: state.connectDB,
    COL: { users: 'users', projects: 'projects', nestingJobs: 'nesting_jobs', tracking: 'tracking' },
}))

import detail from '../../admin/server/api/users/[id].get'
import activity from '../../admin/server/api/users/[id]/activity.get'
import jobs from '../../admin/server/api/jobs/index.get'
import today from '../../admin/server/api/activity/today.get'

const event = { _params: { id: 'owner' } }
const visible = { ownerId: 'owner', status: 'done', slug: 'visible', finishedAt: new Date() }
const internal = ['freeNestingPending', 'freeNestingRefunds', 'demoNestingRefunds']

beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('getQuery', e => e.query || {})
    const data = {
        nesting_jobs: [
            ...Array.from({ length: 31 }, (_, i) => ({ ...visible, slug: 'draft' + i, status: 'reserving_local' })),
            visible,
            { ownerId: 'owner', slug: 'failed', status: 'error' },
            { ownerId: 'owner', slug: 'legacy' },
            { ...visible, ownerId: 'other', slug: 'foreign' },
        ],
        users: [{ id: 'owner', freeNestingUsed: 2, ...Object.fromEntries(internal.map(k => [k, {}])) }],
    }
    // Apply the real filters before the limit and the first aggregation stage.
    state.connectDB.mockResolvedValue({
        collection(name) {
            const select = filter => (data[name] || []).filter(row => matches(row, filter))
            return {
                async findOne(filter, { projection }) {
                    const [user] = select(filter)
                    return Object.fromEntries(Object.entries(user).filter(([k]) => projection[k] !== 0))
                },
                countDocuments: async filter => select(filter).length,
                find(filter) {
                    let rows = select(filter)
                    return {
                        sort() { return this },
                        project() { return this },
                        skip(n) { rows = rows.slice(n); return this },
                        limit(n) { rows = rows.slice(0, n); return this },
                        toArray: async () => rows,
                    }
                },
                aggregate([{ $match }]) {
                    const n = select($match).length
                    return { toArray: async () => n ? [{ totalJobs: n, count: n }] : [] }
                },
            }
        },
    })
})
afterEach(() => vi.unstubAllGlobals())

it('omits reservation and refund ledgers while retaining the visible usage counter', async () => {
    const { user } = await detail(event)
    expect(user.freeNestingUsed).toBe(2)
    for (const key of internal) expect(user).not.toHaveProperty(key)
})

it('counts only visible user jobs, including legacy jobs', async () => {
    expect((await detail(event)).activity).toMatchObject({ jobsTotal: 3, jobsFailed: 1 })
})

it('excludes provisional jobs before the history limit and the activity aggregation', async () => {
    const result = await activity(event)
    expect(result.jobs.map(j => j.slug)).toEqual(['visible', 'failed', 'legacy'])
    expect(result.totals.totalJobs).toBe(3)
})

it('keeps the admin queue and count empty for an explicit internal status query', async () => {
    const query = { status: 'reserving_local', ownerId: 'owner', page: '1', limit: '2' }
    expect(await jobs({ query })).toEqual({ items: [], counts: { classic: 0 }, page: 1, limit: 2 })
    expect((await jobs(event)).items.map(j => j.slug)).toEqual(['failed'])
    expect((await jobs({ query: { status: 'done', ownerId: 'owner' } })).items.map(j => j.slug)).toEqual(['visible'])
})

it('keeps today’s count restricted to completed jobs', async () => {
    expect((await today(event)).jobsToday.count).toBe(2)
})

it.each([detail, activity, jobs, today])('checks admin rights before reading or filtering data %#', async route => {
    state.requireAdmin.mockImplementationOnce(() => { throw new Error('admin required') })
    await expect(route({ ...event, query: { status: 'reserving_local' } })).rejects.toThrow('admin required')
    expect(state.connectDB).not.toHaveBeenCalled()
})
