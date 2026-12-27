import { beforeEach, describe, expect, it, vi } from 'vitest'
import './helpers/h3Shims'

// Remplissage maximum : proportion par fiche et option « proportion exacte ».
// Projet « cet appareil » seulement, refus AVANT toute charge, jamais avec une
// tôle en quantité illimitée ; le job garde `ratio` et `params.maxFill`, et le
// navigateur les relit.

const state = vi.hoisted(() => ({ db: null, enqueued: [], config: { public: {} } }))
globalThis.useRuntimeConfig = () => state.config

vi.mock('~~/server/db/mongo', () => ({
    connectDB: async () => state.db,
}))
vi.mock('~~/server/core/project/service', () => ({
    enqueueNestingJob: vi.fn(async (_domain, payload) => {
        state.enqueued.push(payload)
        return { ok: true, slug: 'job-1' }
    }),
}))
vi.mock('~~/server/tracking/add', () => ({
    trackEvent: vi.fn(),
}))
vi.mock('~~/server/features/payment/stripe', () => ({
    ACTIVE_SUBSCRIPTION_STATUSES: ['active', 'trialing'],
    getSubscription: vi.fn(),
    mapSubscription: vi.fn(),
}))

import nestHandler from '~~/server/api/project/[slug]/nest.post.js'
import payloadHandler from '~~/server/api/results/[slug]/local-payload.get.js'
import { fakeDb } from './helpers/fakeMongo'

const currentPeriod = () => new Date().toISOString().slice(0, 7)

const ev = (userId, slug, body, method = 'POST') => ({
    context: { auth: { userId } },
    _params: { slug },
    method,
    _requestBody: JSON.stringify(body ?? {}),
    _body: body ?? {},
    node: { req: { headers: { 'content-type': 'application/json' } }, res: {} },
})

const user = (overrides = {}) => ({
    id: 'u1',
    provider: 'google',
    freeNestingUsed: 0,
    freeNestingPeriod: currentPeriod(),
    demoNestingUsed: 0,
    demoNestingPeriod: currentPeriod(),
    ...overrides,
})

const F1 = 'f-aabbccddeeff.dxf'
const F2 = 'f-112233445566.dxf'
const sheet = (extra = {}) => ({ width: 1000, height: 2000, count: 2, ...extra })
const req = (files, extra = {}, sheets = [sheet()]) => ({
    files,
    params: { sheets, space: 2, ...extra },
})
const plain = [{ slug: F1, count: 1 }, { slug: F2, count: 3 }]
const ticked = [{ slug: F1, count: 1, ratio: 1 }, { slug: F2, count: 2, ratio: 2 }]

const localDb = (userDoc = user()) => fakeDb({
    users: [userDoc],
    projects: [{ slug: 'p1', ownerId: 'u1', local: true }],
    user_dxf_files: [],
})
const serverDb = (userDoc) => fakeDb({
    users: [userDoc],
    projects: [{ slug: 'p1', ownerId: 'u1' }],
    user_dxf_files: [{ ownerId: 'u1', projectSlug: 'p1', slug: F1, name: 'a.dxf' }, { ownerId: 'u1', projectSlug: 'p1', slug: F2, name: 'b.dxf' }],
})
const demoDb = (userDoc) => fakeDb({
    users: [userDoc],
    projects: [{ slug: 'p1', ownerId: 'demo', isDemo: true }],
    user_dxf_files: [
        { slug: F1, name: 'a.dxf', projectSlug: 'p1', ownerId: 'demo', isDemo: true },
        { slug: F2, name: 'b.dxf', projectSlug: 'p1', ownerId: 'demo', isDemo: true },
    ],
})

beforeEach(() => {
    state.db = null
    state.enqueued = []
    state.config = { public: { localComputeEnabled: true, localImportEnabled: true } }
})

describe('POST nest - remplissage maximum', () => {
    it('enregistre uniquement le rang des fiches prioritaires', async () => {
        state.db = localDb()
        await nestHandler(ev('u1', 'p1', req([{ ...ticked[0], maxFillPriority: 1 }, ticked[1]], { maxFill: { exact: false } })))
        const [queued] = state.enqueued
        expect(queued.fileMetadata[0].maxFillPriority).toBe(1)
        expect(queued.fileMetadata[1]).not.toHaveProperty('maxFillPriority')
    })

    it.each([0, -1, 1.5, '2', 1000])('refuse le rang invalide %s avant mise en file', async value => {
        state.db = localDb()
        await expect(nestHandler(ev('u1', 'p1', req([{ ...ticked[0], maxFillPriority: value }, ticked[1]],
            { maxFill: { exact: false } })))).rejects.toMatchObject({ statusMessage: 'max_fill_invalid' })
        expect(state.enqueued).toHaveLength(0)
    })

    it('projet local : ratio et maxFill sont enregistrés dans le job', async () => {
        state.db = localDb()
        await nestHandler(ev('u1', 'p1', req(ticked, { maxFill: { exact: true } })))
        expect(state.enqueued).toHaveLength(1)
        const job = state.enqueued[0]
        expect(job.fileMetadata.map((f) => [f.slug, f.count, f.ratio])).toEqual([[F1, 1, 1], [F2, 2, 2]])
        expect(job.params.maxFill).toEqual({ exact: true })
    })

    it("une fiche non cochée n'a pas de clé ratio, et sans maxFill le job reste identique", async () => {
        state.db = localDb()
        await nestHandler(ev('u1', 'p1', req(plain)))
        const job = state.enqueued[0]
        expect(job.fileMetadata.some((f) => 'ratio' in f)).toBe(false)
        expect('maxFill' in job.params).toBe(false)
        expect(JSON.stringify(job)).not.toContain('maxFill')
    })

    it('mélange fiche cochée et fiche fixe', async () => {
        state.db = localDb()
        await nestHandler(ev('u1', 'p1', req([{ slug: F1, count: 1 }, { slug: F2, count: 2, ratio: 2 }], { maxFill: { exact: false } })))
        const [fixed, boxed] = state.enqueued[0].fileMetadata
        expect('ratio' in fixed).toBe(false)
        expect(boxed.ratio).toBe(2)
        expect(state.enqueued[0].params.maxFill).toEqual({ exact: false })
    })

    it.each([['projet serveur', serverDb], ['projet démo', demoDb]])(
        '%s : 400 max_fill_local_only, rien en file, quota intact', async (_l, make) => {
            const userDoc = user()
            state.db = make(userDoc)
            await expect(nestHandler(ev('u1', 'p1', req(ticked, { maxFill: { exact: false } })))).rejects.toMatchObject({
                statusCode: 400,
                statusMessage: 'max_fill_local_only',
                data: { reason: 'max_fill_local_only' },
            })
            expect(state.enqueued).toHaveLength(0)
            expect(userDoc.freeNestingUsed).toBe(0)
            expect(userDoc.demoNestingUsed).toBe(0)
        })

    it('tôle illimitée avec une fiche cochée : 400 max_fill_unlimited, quota intact', async () => {
        const userDoc = user()
        state.db = localDb(userDoc)
        const open = sheet({ count: 1, unlimited: true })
        await expect(nestHandler(ev('u1', 'p1', req(ticked, { maxFill: { exact: false } }, [sheet(), open])))).rejects.toMatchObject({
            statusCode: 400,
            statusMessage: 'max_fill_unlimited',
            data: { reason: 'max_fill_unlimited' },
        })
        expect(state.enqueued).toHaveLength(0)
        expect(userDoc.freeNestingUsed).toBe(0)
    })

    it('tôle illimitée sans fiche cochée : toujours acceptée', async () => {
        state.db = localDb()
        await nestHandler(ev('u1', 'p1', req(plain, {}, [sheet({ count: 1, unlimited: true })])))
        expect(state.enqueued).toHaveLength(1)
    })

    it.each([
        ['zéro', 0], ['négatif', -1], ['mille', 1000], ['décimal', 1.5], ['chaîne', '2'], ['booléen', true], ['objet', {}], ['texte', 'abc'],
    ])('proportion %s : 400 max_fill_invalid, quota intact', async (_l, bad) => {
        const userDoc = user()
        state.db = localDb(userDoc)
        const files = [{ slug: F1, count: 1, ratio: 1 }, { slug: F2, count: 2, ratio: bad }]
        await expect(nestHandler(ev('u1', 'p1', req(files, { maxFill: { exact: false } })))).rejects.toMatchObject({
            statusCode: 400,
            statusMessage: 'max_fill_invalid',
        })
        expect(state.enqueued).toHaveLength(0)
        expect(userDoc.freeNestingUsed).toBe(0)
    })

    it('une fiche cochee dont la quantite differe de la proportion : 400 max_fill_invalid', async () => {
        state.db = localDb()
        const files = [{ slug: F1, count: 1, ratio: 1 }, { slug: F2, count: 900, ratio: 2 }]
        await expect(nestHandler(ev('u1', 'p1', req(files, { maxFill: { exact: false } })))).rejects.toMatchObject({
            statusCode: 400,
            statusMessage: 'max_fill_invalid',
        })
        expect(state.enqueued).toHaveLength(0)
    })

    it('bornes 1 et 999 acceptées', async () => {
        state.db = localDb()
        const files = [{ slug: F1, count: 1, ratio: 1 }, { slug: F2, count: 999, ratio: 999 }]
        await nestHandler(ev('u1', 'p1', req(files, { maxFill: { exact: true } })))
        expect(state.enqueued[0].fileMetadata.map((f) => f.ratio)).toEqual([1, 999])
    })

    it('maxFill sans aucune proportion : 400 max_fill_invalid', async () => {
        state.db = localDb()
        await expect(nestHandler(ev('u1', 'p1', req(plain, { maxFill: { exact: false } })))).rejects.toMatchObject({
            statusCode: 400,
            statusMessage: 'max_fill_invalid',
        })
        expect(state.enqueued).toHaveLength(0)
    })

    it('une proportion sans maxFill : 400 max_fill_invalid', async () => {
        state.db = localDb()
        await expect(nestHandler(ev('u1', 'p1', req(ticked)))).rejects.toMatchObject({
            statusCode: 400,
            statusMessage: 'max_fill_invalid',
        })
        expect(state.enqueued).toHaveLength(0)
    })

    it.each([['absent', {}], ['chaîne', { exact: 'true' }], ['nombre', { exact: 1 }], ['null', null]])(
        'maxFill.exact %s : 400 max_fill_invalid', async (_l, mf) => {
            state.db = localDb()
            await expect(nestHandler(ev('u1', 'p1', req(ticked, { maxFill: mf })))).rejects.toMatchObject({
                statusCode: 400,
                statusMessage: 'max_fill_invalid',
            })
        })
})

describe('GET local-payload - remplissage maximum', () => {
    const job = (extra = {}) => ({
        slug: 'job-1',
        ownerId: 'u1',
        status: 'awaiting_local',
        localConfig: { timeBudgetSec: 13, vcores: 1 },
        files: [{ slug: F1, count: 1 }, { slug: F2, count: 2, ratio: 2 }],
        params: { sheets: [sheet()], space: 2, ...extra },
    })

    it('ratio et maxFill reviennent au navigateur quand le job les porte', async () => {
        state.db = fakeDb({ nesting_jobs: [job({ maxFill: { exact: true } })] })
        const res = await payloadHandler(ev('u1', 'job-1', null, 'GET'))
        expect(res.files).toEqual([
            { slug: F1, count: 1, rotations: null },
            { slug: F2, count: 2, rotations: null, ratio: 2 },
        ])
        expect(res.params.maxFill).toEqual({ exact: true })
    })

    it('renvoie le rang enregistré au constructeur du navigateur', async () => {
        const ranked = job({ maxFill: { exact: false } })
        ranked.files[1].maxFillPriority = 2
        state.db = fakeDb({ nesting_jobs: [ranked] })
        const res = await payloadHandler(ev('u1', 'job-1', null, 'GET'))
        expect(res.files[1]).toMatchObject({ ratio: 2, maxFillPriority: 2 })
        expect(res.files[0]).not.toHaveProperty('maxFillPriority')
    })

    it('sans maxFill : aucune clé nouvelle', async () => {
        state.db = fakeDb({ nesting_jobs: [{ ...job(), files: [{ slug: F1, count: 1 }] }] })
        const res = await payloadHandler(ev('u1', 'job-1', null, 'GET'))
        expect('maxFill' in res.params).toBe(false)
        expect('ratio' in res.files[0]).toBe(false)
    })
})
