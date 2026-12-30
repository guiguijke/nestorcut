import { afterEach, describe, expect, it, vi } from 'vitest'
import './helpers/h3Shims'
import { fakeDb } from './helpers/fakeMongo'

const state = vi.hoisted(() => ({ db: null }))
vi.mock('~~/server/db/mongo', () => ({ connectDB: async () => state.db }))

import payload from '~~/server/api/results/[slug]/local-payload.get.js'
import quota from '~~/server/api/results/[slug]/local-quota.post.js'
import result from '~~/server/api/results/[slug]/local-result.post.js'

const routes = [
    { name: 'local-payload', handler: payload },
    { name: 'local-quota', handler: quota, body: { placed: 3, layoutCount: 1 } },
    { name: 'local-result', handler: result, body: { alternatives: [{ solution: { layouts: [] } }] } },
]

function setup(route, jobs) {
    state.db = fakeDb({ nesting_jobs: jobs })
    vi.stubGlobal('useRuntimeConfig', () => ({
        public: { browserOnly: route.handler !== result, localComputeEnabled: true },
    }))
    return () => route.handler({
        context: { auth: { userId: 'owner' } },
        _params: { slug: 'common' },
        _body: route.body,
    })
}

function job(id, ownerId = 'owner') {
    return { _id: id, slug: 'common', ownerId, status: 'awaiting_local', localConfig: { vcores: 2 },
        files: [{ slug: id, count: 3 }] }
}

afterEach(() => vi.unstubAllGlobals())

describe.each(routes)('$name targets a specific local job', (route) => {
    it('handles the owner even when another account has the same slug', async () => {
        const other = job('first', 'other')
        const own = job('second')
        const response = await setup(route, [other, own])()
        expect(other).toEqual(job('first', 'other'))
        if (route.handler === payload) {
            expect(response.files[0].slug).toBe('second')
            expect(own.takenAt).toBeInstanceOf(Date)
        } else {
            expect(response).toEqual({ ok: true })
            expect(own.status).toBe('done')
        }
    })

    it('rejects a stale read when the job has been replaced before the write', async () => {
        const jobs = [job('old')]
        const call = setup(route, jobs)
        const collection = state.db.collection('nesting_jobs')
        const update = collection.updateOne.bind(collection)
        collection.updateOne = async (...args) => {
            jobs[0] = job('replacement')
            return update(...args)
        }
        await expect(call()).rejects.toMatchObject({ statusCode: 409 })
        expect(jobs[0]).toEqual(job('replacement'))
    })
})

it('does not deliver the payload if the expiry transition won the race', async () => {
    const own = job('first')
    const call = setup(routes[0], [own])
    const collection = state.db.collection('nesting_jobs')
    const update = collection.updateOne.bind(collection)
    collection.updateOne = async (...args) => {
        own.status = 'cancelled'
        return update(...args)
    }
    await expect(call()).rejects.toMatchObject({ statusCode: 409 })
    expect(own.takenAt).toBeUndefined()
})
