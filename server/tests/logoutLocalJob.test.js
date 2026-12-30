import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '~~/server/tests/helpers/h3Shims'
import { fakeDb, matches } from '~~/server/tests/helpers/fakeMongo'
import { hashSessionId } from '~~/server/utils/sessionCore'
import { resumeLocalRefunds } from '~~/server/utils/localQuotaRefund'
import { getResults } from '~~/server/features/results/resultcontroller'
import { listJobs, listProjects } from '~~/server/core/project/service'
import { DOMAINS } from '~~/server/core/domains'
import nest from '~~/server/api/project/[slug]/nest.post'
import logout from '~~/server/api/auth/logout.post'
import confirm from '~~/server/api/results/[slug]/local-quota.post'
import legacyResult from '~~/server/api/results/[slug]/local-result.post'
import fail from '~~/server/api/results/[slug]/local-fail.post'
import cancel from '~~/server/api/results/[slug]/cancel.post'
import { expireOrphanAwaitingLocal, expireStaleTakenAwaitingLocal } from '~~/server/utils/expireOrphanAwaitingLocal'
import { browserDemoFiles } from '~~/server/core/project/browserDemo'

const state = vi.hoisted(() => ({ db: null, revoke: vi.fn(), clear: vi.fn() }))
vi.mock('~~/server/db/mongo', () => ({ connectDB: async () => state.db }))
vi.mock('~~/server/utils/auth', () => ({ removeSessionFromUser: state.revoke }))
vi.mock('~~/server/utils/vault', () => ({
    requireFileAccess: vi.fn(), resolvePolygonParts: vi.fn(), clearVaultSessions: state.clear,
}))
vi.mock('~~/server/tracking/add', () => ({ trackEvent: vi.fn() }))
vi.mock('~~/server/features/payment/stripe', () => ({
    ACTIVE_SUBSCRIPTION_STATUSES: ['active', 'trialing'], getSubscription: vi.fn(), mapSubscription: vi.fn(),
}))

const session = 'qa-local-one'
const other = 'qa-local-two'
let account, stored, jobs, users
const event = (token = session, slug = 'p', body = {}) => ({
    context: { auth: { userId: 'owner' } },
    _params: { slug }, method: 'POST', _body: body, _requestBody: JSON.stringify(body),
    node: { req: { headers: { 'content-type': 'application/json', cookie: 'sessionId=' + token } }, res: {} },
})
const order = (token = session) => nest(event(token, 'p', {
    files: [{ slug: 'f1', count: 3 }],
    params: { sheets: [{ width: 1000, height: 500, count: 1 }], space: 2 },
}))
const finish = slug => confirm(event(session, slug, { placed: 3, layoutCount: 1 }))

beforeEach(() => {
    vi.stubGlobal('useRuntimeConfig', () => ({ public: { browserOnly: true } }))
    vi.stubGlobal('parseCookies', e => ({ sessionId: e.node.req.headers.cookie.split('=')[1] }))
    vi.stubGlobal('setCookie', vi.fn())
    vi.stubGlobal('setHeader', vi.fn())
    account = {
        provider: 'google', id: 'owner', freeNestingUsed: 2, freeNestingPeriod: new Date().toISOString().slice(0, 7),
        sessions: [session, other].map(token => ({
            sessionHash: hashSessionId(token), expiresAt: new Date(Date.now() + 86400000),
        })),
    }
    state.revoke.mockReset().mockImplementation(async token => {
        account.sessions = account.sessions.filter(s => s.sessionHash !== hashSessionId(token))
    })
    state.clear.mockReset()
    stored = []
    state.db = fakeDb({
        users: [account], projects: [{ slug: 'p', ownerId: 'owner', local: true }], nesting_jobs: stored,
    })
    users = state.db.collection('users')
    const find = users.findOne
    users.findOne = (query, ...args) => {
        const { sessions, ...rest } = query
        if (!sessions?.$elemMatch) return find(query, ...args)
        if (!account.sessions.some(row => matches(row, sessions.$elemMatch))) return null
        return find(rest, ...args)
    }
    jobs = state.db.collection('nesting_jobs')
    const insert = jobs.insertOne
    jobs.insertOne = doc => insert({ ...structuredClone(doc), _id: 'task-' + stored.length })
})
afterEach(() => vi.unstubAllGlobals())

describe('Déconnexion pendant un calcul navigateur', () => {
    it('révoque avant de clore le calcul pris et restitue une seule fois', async () => {
        const { slug } = await order()
        const job = stored[0]
        job.takenAt = new Date()
        expect(account.freeNestingUsed).toBe(3)
        const update = jobs.updateOne
        let revoked = false
        jobs.updateOne = (filter, patch) => {
            if (patch.$set?.status === 'cancelled') revoked = account.sessions.length === 1
            return update(filter, patch)
        }
        await Promise.all([logout(event()), logout(event())])
        expect(revoked).toBe(true)
        expect(job).toMatchObject({ status: 'cancelled', charge: { refunded: true } })
        expect(account.freeNestingUsed).toBe(2)
        expect(account.freeNestingRefunds).toEqual({ [job._id]: true })
        await expect(finish(slug)).rejects.toMatchObject({ statusCode: 409 })
        await expect(order(other)).resolves.toHaveProperty('slug')
    })

    it('préserve les autres sessions, propriétaires, anciennes lignes et réservations', async () => {
        await order()
        const first = stored[0]
        await logout(event(other))
        expect(first.status).toBe('awaiting_local')
        stored.push(
            { ...first, _id: 'b', ownerId: 'other' },
            { ...first, _id: 'c', localSessionRef: undefined },
            { ...first, _id: 'd', status: 'reserving_local' },
            { ...first, _id: 'e', status: 'pending' },
        )
        await logout(event())
        expect(stored.map(j => j.status)).toEqual([
            'cancelled', 'awaiting_local', 'awaiting_local', 'reserving_local', 'pending',
        ])
        expect(account.freeNestingUsed).toBe(2)
    })

    it('n’expose ni le jeton, ni son empreinte d’authentification, ni le repère du calcul', async () => {
        const response = await order()
        const { localSessionRef } = stored[0]
        expect(localSessionRef).toMatch(/^[a-f0-9]{64}$/)
        expect(JSON.stringify(stored[0])).not.toContain(session)
        expect(JSON.stringify(stored[0])).not.toContain(hashSessionId(session))
        for (const result of [response, await getResults('owner', 'p'), await listJobs(DOMAINS.bin, 'owner', 'p'),
            await listProjects(DOMAINS.bin, 'owner')]) {
            expect(JSON.stringify(result)).not.toContain(localSessionRef)
        }
    })

    it('une confirmation gagnante empêche toute annulation ou restitution tardive', async () => {
        const { slug } = await order()
        const update = jobs.updateOne
        let raced = false
        jobs.updateOne = async (filter, patch) => {
            if (patch.$set?.status === 'cancelled') {
                raced = true
                await finish(slug)
            }
            return update(filter, patch)
        }
        await logout(event())
        expect(raced).toBe(true)
        expect(stored[0].status).toBe('done')
        expect(account.freeNestingUsed).toBe(3)
        expect(account.freeNestingRefunds).toBeUndefined()
    })

    it('déconnexion avant activation Free, même si le serveur a déjà authentifié le lancement', async () => {
        const update = jobs.updateOne
        jobs.updateOne = async (filter, patch) => {
            if (patch.$set?.status === 'awaiting_local') {
                await logout(event())
                expect(stored[0].status).toBe('reserving_local')
            }
            return update(filter, patch)
        }
        await expect(order()).rejects.toMatchObject({ statusCode: 401 })
        expect(stored[0].status).toBe('cancelled')
        expect(account.freeNestingUsed).toBe(2)
        expect(account.freeNestingPending).toEqual({})
    })

    it('révocation et effacement confirmés malgré une panne de restitution, reprise sans doublon', async () => {
        await order()
        const update = users.updateOne
        users.updateOne = async (filter, patch) => {
            if (patch.$inc?.freeNestingUsed === -1) throw Error('unavailable')
            return update(filter, patch)
        }
        await expect(logout(event())).resolves.toEqual({})
        expect(state.revoke).toHaveBeenCalledWith(session)
        expect(setCookie).toHaveBeenCalledWith(expect.anything(), 'sessionId', '', expect.anything())
        expect(setHeader).toHaveBeenCalledWith(expect.anything(), 'Clear-Site-Data', '"cache", "storage"')
        expect(stored[0]).toMatchObject({ status: 'cancelled', charge: { refundPending: true } })
        expect(account.freeNestingUsed).toBe(3)
        users.updateOne = update
        await Promise.all([resumeLocalRefunds(state.db, 'owner'), resumeLocalRefunds(state.db, 'owner')])
        expect(account.freeNestingUsed).toBe(2)
        expect(stored[0].charge.refunded).toBe(true)
    })

    it('revoit la session même quand la confirmation de l’activation est perdue', async () => {
        const update = jobs.updateOne
        jobs.updateOne = async (filter, patch) => {
            if (patch.$set?.status === 'awaiting_local') {
                await logout(event())
                await update(filter, patch)
                throw Error('activation reply lost')
            }
            return update(filter, patch)
        }
        await expect(order()).rejects.toMatchObject({ statusCode: 401 })
        expect(stored[0]).toMatchObject({ status: 'cancelled', charge: { refunded: true } })
        expect(account.freeNestingUsed).toBe(2)
    })

    it('si la relecture échoue, ne clôt que le nouveau calcul et laisse la session active', async () => {
        const update = jobs.updateOne
        jobs.updateOne = async (filter, patch) => {
            const result = await update(filter, patch)
            if (patch.$set?.status === 'awaiting_local') {
                stored.push({ ...stored[0], _id: 'parallel', slug: 'parallel', enqueueToken: 'parallel' })
                users.findOne = async () => { throw Error('read unavailable') }
            }
            return result
        }
        await expect(order()).rejects.toMatchObject({ statusCode: 503 })
        expect(stored.map(j => j.status)).toEqual(['cancelled', 'awaiting_local'])
        expect(account.freeNestingUsed).toBe(2)
        expect(state.revoke).not.toHaveBeenCalled()
    })

    it('une panne de lecture des calculs n’empêche pas la révocation', async () => {
        await order()
        jobs.find = () => { throw Error('read unavailable') }
        await expect(logout(event())).resolves.toEqual({})
        expect(state.revoke).toHaveBeenCalledWith(session)
        expect(setHeader).toHaveBeenCalledWith(expect.anything(), 'Clear-Site-Data', '"cache", "storage"')
        expect(stored[0].status).toBe('awaiting_local')
    })

    it('n’associe pas de session aux créations non locales', async () => {
        vi.stubGlobal('useRuntimeConfig', () => ({ public: { browserOnly: false } }))
        const project = await state.db.collection('projects').findOne({ slug: 'p' })
        project.local = false
        await state.db.collection('user_dxf_files').insertOne({
            ownerId: 'owner', projectSlug: 'p', slug: 'f1', name: 'part.dxf',
        })
        await order()
        expect(stored[0]).not.toHaveProperty('localSessionRef')
        expect(stored[0].status).toBe('pending')
    })

    it.each([
        ['local-quota', 'done'],
        ['local-result', 'done'],
        ['local-fail', 'error'],
        ['cancel', 'cancelled'],
        ['unclaimed', 'cancelled'],
        ['interrupted', 'error'],
    ])('retire le repère à la clôture %s sans perdre les nettoyages existants', async (path, status) => {
        const { slug } = await order()
        const job = stored[0]
        expect(job.localSessionRef).toBeTruthy()
        Object.assign(job, { progress: 10, compute: {}, localPayload: {}, liveLayout: { stage: 'search' } })
        if (path === 'local-quota') await finish(slug)
        if (path === 'local-result') {
            vi.stubGlobal('useRuntimeConfig', () => ({ public: { browserOnly: false, localComputeEnabled: true } }))
            await legacyResult(event(session, slug, { alternatives: [{ solution: { layouts: [] } }] }))
            expect(job.liveLayout.stage).toBe('final')
        }
        if (path === 'local-fail') await fail(event(session, slug, { error: 'crash' }))
        if (path === 'cancel') await cancel(event(session, slug))
        if (path === 'unclaimed') {
            await expireOrphanAwaitingLocal(state.db, 'owner', { now: Date.now() + 11 * 60000 })
        }
        if (path === 'interrupted') {
            job.takenAt = new Date()
            await expireStaleTakenAwaitingLocal(state.db, 'owner', { now: Date.now() + 121 * 60000 })
        }
        expect(job.status).toBe(status)
        for (const key of ['localSessionRef', 'progress', 'compute', 'localPayload']) {
            expect(job).not.toHaveProperty(key)
        }
        if (!['local-result', 'unclaimed'].includes(path)) expect(job).not.toHaveProperty('liveLayout')
        expect(account.freeNestingUsed).toBe(status === 'done' ? 3 : 2)
    })

    it('démo locale sans quota : annule sans modifier les compteurs', async () => {
        account.demoNestingUsed = 4
        await nest(event(session, 'demo', {
            files: browserDemoFiles.map(({ slug, demoQuantity }) => ({ slug, count: demoQuantity })),
            params: { sheets: [{ width: 1500, height: 3000, count: 3 }], space: 2 },
        }))
        const job = stored[0]
        expect(job).toMatchObject({
            projectSlug: 'demo', requested: 304, status: 'awaiting_local', charge: { type: 'demo', skippedQuota: true },
        })
        expect(job.localSessionRef).toBeTruthy()
        await logout(event())
        expect(job.status).toBe('cancelled')
        expect(job).not.toHaveProperty('localSessionRef')
        expect([account.freeNestingUsed, account.demoNestingUsed]).toEqual([2, 4])
        expect(account.demoNestingRefunds).toBeUndefined()
    })

    it('Pro : annule deux calculs simultanés en préservant le troisième sur une autre session', async () => {
        account.subscription = { status: 'active', priceId: 'qa-pro' }
        await state.db.collection('subscription_plan').insertOne({ priceId: 'qa-pro', tier: 'privacy' })
        await order()
        await order()
        await order(other)
        expect(stored.map(job => job.charge.type)).toEqual(['subscription', 'subscription', 'subscription'])
        const thirdRef = stored[2].localSessionRef
        expect(thirdRef).toBeTruthy()
        expect(thirdRef).not.toBe(stored[0].localSessionRef)
        await logout(event())
        expect(stored.map(job => job.status)).toEqual(['cancelled', 'cancelled', 'awaiting_local'])
        expect(stored.map(job => job.localSessionRef)).toEqual([undefined, undefined, thirdRef])
        expect(account.freeNestingUsed).toBe(2)
        expect(account.freeNestingRefunds).toBeUndefined()
    })
})
