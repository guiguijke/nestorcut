import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import './helpers/h3Shims'

// GET /api/user/plan : champs de palier seuls, identiques à /api/user, et
// jamais le coffre (AGENTS.md 65b).

const state = vi.hoisted(() => ({ db: null, connect: null }))
const vault = vi.hoisted(() => ({
    getVaultStatus: vi.fn(async () => ({ enabled: false, locked: false, keyId: null })),
}))
const statuses = []
globalThis.setResponseStatus = (_event, code) => { statuses.push(code) }
globalThis.useRuntimeConfig = () => state.config

vi.mock('~~/server/db/mongo', () => ({ connectDB: (...a) => state.connect(...a) }))
vi.mock('~~/server/features/payment/stripe', () => ({
    ACTIVE_SUBSCRIPTION_STATUSES: ['active', 'trialing'],
    getSubscription: vi.fn(),
    mapSubscription: vi.fn(),
}))
vi.mock('~~/server/utils/vault', () => vault)

import planHandler from '~~/server/api/user/plan.get.js'
import userHandler from '~~/server/api/user/index.get.js'
import { fakeDb } from './helpers/fakeMongo'
import { hashSessionId } from '../utils/sessionCore'
import { localJobSessionRef } from '../utils/localJobSession'

const period = () => new Date().toISOString().slice(0, 7)
const base = (o) => ({ id: 'u1', name: 'U', email: 'u@x.y', provider: 'google', freeNestingUsed: 3, freeNestingPeriod: period(), ...o })
const ev = (userId = 'u1') => ({ context: userId ? { auth: { userId } } : {} })

const PLAN_KEYS = ['freeRemaining', 'demoRemaining', 'demoUnlimited', 'subscriptionStatus', 'trialEligible', 'granted', 'requiresPaywall', 'compute', 'promo']

const users = {
    free: base({}),
    granted: base({ freeNestingUsed: 10, grantedUntil: new Date(Date.now() + 86400000), grantedTier: 'standard' }),
    subscribed: base({ subscription: { status: 'active', priceId: 'p1', currentPeriodEnd: new Date(Date.now() + 86400000) } }),
}

beforeEach(() => {
    state.config = { public: {} }
    state.connect = vi.fn(async () => state.db)
    statuses.length = 0
    vault.getVaultStatus.mockClear()
})

describe('solde local avant ouverture du projet', () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(new Date('2026-03-15T10:00:00Z'))
        state.config.public.browserOnly = 'true'
    })
    afterEach(() => vi.useRealTimers())

    function setup(taken = true) {
        const user = base({ freeNestingUsed: 10 })
        const job = {
            _id: 'a', ownerId: user.id, slug: 'same', status: 'awaiting_local', createdAt: new Date(),
            ...(taken ? { takenAt: new Date() } : {}), charge: { type: 'free', period: period() },
        }
        const other = { ...structuredClone(job), _id: 'b', ownerId: 'u2' }
        const foreign = { ...user, id: other.ownerId }
        state.db = fakeDb({ users: [user, foreign], nesting_jobs: [other, job] })
        return { job, user, other, foreign, jobs: state.db.collection('nesting_jobs') }
    }

    for (const [label, read] of [['user', userHandler], ['plan', planHandler]]) {
        it.each(['sonde', 'restitution'])(label + ' conserve le compte si la %s échoue, puis reprend à la lecture suivante', async failure => {
            const { job, user, jobs } = setup()
            vi.setSystemTime(Date.now() + 121 * 60_000)
            const users = state.db.collection('users')
            const find = jobs.find
            const update = users.updateOne
            if (failure === 'sonde') {
                jobs.find = () => { throw new Error('lecture indisponible') }
            } else {
                users.updateOne = (filter, change) => {
                    if (change.$inc?.freeNestingUsed === -1) throw new Error('restitution indisponible')
                    return update(filter, change)
                }
            }
            const profile = await read(ev())
            expect(profile).toMatchObject({ id: user.id, freeRemaining: 0, requiresPaywall: true })
            if (label === 'user') expect(profile.email).toBe(user.email)
            else expect(vault.getVaultStatus).not.toHaveBeenCalled()
            expect(job.status).toBe(failure === 'sonde' ? 'awaiting_local' : 'error')
            expect(user.freeNestingUsed).toBe(10)

            jobs.find = find
            users.updateOne = update
            expect(await read(ev())).toMatchObject({ id: user.id, freeRemaining: 1, requiresPaywall: false })
            expect(user.freeNestingRefunds).toEqual({ a: true })
            expect(job.charge.refunded).toBe(true)
        })

        it.each([[true, 120], [false, 10]])(label + ' respecte le délai strict, puis restitue une fois (pris : %s)', async (taken, minutes) => {
            const { job, user, other, foreign } = setup(taken)
            vi.setSystemTime(Date.now() + minutes * 60_000)
            expect(await read(ev())).toMatchObject({ freeRemaining: 0, requiresPaywall: true })
            expect(job.status).toBe('awaiting_local')
            vi.setSystemTime(Date.now() + 1)
            expect(await read(ev())).toMatchObject({ freeRemaining: 1, requiresPaywall: false, demoUnlimited: true })
            expect(await read(ev())).toMatchObject({ freeRemaining: 1, requiresPaywall: false })
            expect(job.status).toBe(taken ? 'error' : 'cancelled')
            expect(user.freeNestingRefunds).toEqual({ a: true })
            expect(other.status).toBe('awaiting_local')
            expect(foreign.freeNestingUsed).toBe(10)
            expect(foreign.freeNestingRefunds).toBeUndefined()
        })
    }

    it('termine la restitution interrompue, même en cas de relectures concurrentes', async () => {
        const { job, user } = setup()
        job.status = 'error'
        job.charge.refundPending = true
        const plans = await Promise.all([planHandler(ev()), userHandler(ev())])
        expect(plans.map(p => p.freeRemaining)).toEqual([1, 1])
        expect(user.freeNestingUsed).toBe(9)
        expect(job.charge.refunded).toBe(true)
        expect(job.charge.refundPending).toBeUndefined()
    })

    it('si le flux gagne la transition pendant la lecture, règle son intention avant le solde', async () => {
        const { job, user, jobs } = setup()
        vi.setSystemTime(Date.now() + 121 * 60_000)
        const update = jobs.updateOne
        jobs.updateOne = (filter, changes) => {
            if (filter.status === 'awaiting_local') {
                job.status = 'error'
                job.charge.refundPending = true
            }
            return update(filter, changes)
        }
        expect(await planHandler(ev())).toMatchObject({ freeRemaining: 1 })
        expect(job.charge.refunded).toBe(true)
        expect(user.freeNestingUsed).toBe(9)
    })

    it('reprend un débit expiré avant insertion, sans toucher un calcul déjà livré', async () => {
        const { job, user } = setup()
        job.status = 'done'
        user.freeNestingPending = { 'ea820082-28cb-4d7f-96c8-39e82c574c09': new Date() }
        vi.setSystemTime(Date.now() + 121 * 60_000)
        expect(await planHandler(ev())).toMatchObject({ freeRemaining: 1 })
        expect(user.freeNestingPending).toEqual({})
        expect(job.charge.refunded).toBeUndefined()
        expect(job.status).toBe('done')
    })

    it('respecte le délai configuré et ne débite ni ne crédite la démo locale', async () => {
        const { job, user } = setup()
        state.config.awaitingLocalStaleMin = '3'
        job.charge = { type: 'demo', skippedQuota: true }
        vi.setSystemTime(Date.now() + 4 * 60_000)
        expect(await planHandler(ev())).toMatchObject({ demoUnlimited: true, freeRemaining: 0 })
        expect(job.status).toBe('error')
        expect(user.demoNestingUsed).toBeUndefined()
        expect(user.freeNestingRefunds).toBeUndefined()
    })

    it('aucune exploration des jobs en mode historique, une lecture au plus sans échéance locale', async () => {
        const { jobs } = setup()
        state.config.public.browserOnly = false
        await planHandler(ev())
        expect(jobs.calls.findOne.length + jobs.calls.find.length).toBe(0)
        state.config.public.localComputeEnabled = true
        await planHandler(ev())
        expect(jobs.calls.findOne.length + jobs.calls.find.length).toBeLessThanOrEqual(1)
        expect(jobs.calls.updateOne).toHaveLength(0)
    })
})

describe('GET /api/user/plan', () => {
    it('réserve au profil un périmètre opaque de résultats par compte et session', async () => {
        state.db = fakeDb({ users: [base({ _id: 'internal-u1' }), base({ _id: 'internal-u2', id: 'u2' })] })
        const event = (id, value) => ({
            context: { auth: { userId: id, resultsAccountId: 'internal-' + id } },
            node: { req: { headers: { cookie: 'sessionId=' + value } } },
        })
        const session = 'synthetic-cookie'
        const profile = await userHandler(event('u1', session))
        const scope = profile.resultsScope
        expect(scope).toMatch(/^[a-f0-9]{32}\.[a-f0-9]{32}$/)
        expect(scope).not.toContain(hashSessionId(session).slice(0, 32))
        expect(scope).not.toContain(localJobSessionRef(session).slice(0, 32))
        expect(JSON.stringify(profile)).not.toContain(session)
        expect(JSON.stringify(profile)).not.toContain('internal-u1')
        expect((await userHandler(event('u1', session))).resultsScope).toBe(scope)
        expect((await userHandler(event('u2', session))).resultsScope).not.toBe(scope)
        const renewed = (await userHandler(event('u1', 'another-cookie'))).resultsScope
        expect(renewed.split('.')[0]).not.toBe(scope.split('.')[0])
        expect(renewed.split('.')[1]).not.toBe(scope.split('.')[1])
        expect(await planHandler(event('u1', session))).not.toHaveProperty('resultsScope')
        expect(await userHandler(ev())).not.toHaveProperty('resultsScope')
        const missing = event('u1', session)
        delete missing.context.auth.resultsAccountId
        expect((await userHandler(missing)).resultsScope).toBeNull()
        expect(JSON.stringify(await state.db.collection('users').findOne({ id: 'u1' }))).not.toContain(scope)
    })

    it('écarte le profil recréé entre authentification et lecture du compte', async () => {
        state.db = fakeDb({ users: [base({ _id: 'new' })] })
        const request = { ...ev(), node: { req: { headers: { cookie: 'sessionId=test' } } } }
        request.context.auth.resultsAccountId = 'previous'
        expect(await userHandler(request)).toEqual({})
        expect(statuses).toEqual([401])
        expect(vault.getVaultStatus).not.toHaveBeenCalled()
    })

    it('les reçus mensuels restent privés sur les deux réponses du compte', async () => {
        state.db = fakeDb({ users: [base({
            freeNestingRefunds: { privateFreeReceipt: true }, demoNestingRefunds: { privateDemoReceipt: true },
        })] })
        for (const handler of [planHandler, userHandler]) {
            const response = await handler(ev())
            expect(JSON.stringify(response)).not.toMatch(/NestingRefunds|privateFreeReceipt|privateDemoReceipt/)
        }
    })

    it('401 et {} sans authentification', async () => {
        state.db = fakeDb({ users: [base({})] })
        expect(await planHandler(ev(null))).toEqual({})
        expect(statuses).toEqual([401])
        // refusé avant toute lecture de base
        expect(state.connect).not.toHaveBeenCalled()
    })

    it('401 et {} quand le document utilisateur a disparu', async () => {
        state.db = fakeDb({ users: [] })
        expect(await planHandler(ev('ghost'))).toEqual({})
        expect(statuses).toEqual([401])
    })

    for (const [label, doc] of Object.entries(users)) {
        it(`mêmes champs de palier que /api/user : ${label}`, async () => {
            state.db = fakeDb({ users: [structuredClone(doc)], subscription_plan: [{ priceId: 'p1', tier: 'standard' }] })
            const plan = await planHandler(ev())
            const full = await userHandler(ev())
            expect(plan.id).toBe('u1')
            expect(Object.keys(plan).sort()).toEqual(['id', ...PLAN_KEYS].sort())
            for (const k of PLAN_KEYS) expect(plan[k]).toEqual(full[k])
        })
    }

    it('valeurs de palier attendues pour un compte accordé', async () => {
        state.db = fakeDb({ users: [structuredClone(users.granted)] })
        const plan = await planHandler(ev())
        expect(plan.granted).toBe(true)
        expect(plan.requiresPaywall).toBe(false)
        expect(plan.freeRemaining).toBe(0)
    })

    it('valeurs de palier attendues pour un abonné et un compte gratuit', async () => {
        state.db = fakeDb({ users: [structuredClone(users.subscribed)], subscription_plan: [{ priceId: 'p1', tier: 'standard' }] })
        const sub = await planHandler(ev())
        expect(sub.subscriptionStatus).toBe('active')
        expect(sub.requiresPaywall).toBe(false)
        state.db = fakeDb({ users: [structuredClone(users.free)] })
        const free = await planHandler(ev())
        expect(free.subscriptionStatus).toBeNull()
        expect(free.granted).toBe(false)
        expect(free.freeRemaining).toBe(7)
        expect(free.promo).toBeNull()
    })

    it('ne touche jamais au coffre et ne renvoie rien d identité', async () => {
        state.db = fakeDb({ users: [structuredClone(users.free)] })
        const plan = await planHandler(ev())
        expect(vault.getVaultStatus).not.toHaveBeenCalled()
        expect(plan).not.toHaveProperty('encryption')
        expect(plan).not.toHaveProperty('preferredUnit')
        expect(plan).not.toHaveProperty('email')
    })

    it('/api/user lit toujours le coffre (le test précédent n est pas vide)', async () => {
        state.db = fakeDb({ users: [structuredClone(users.free)] })
        await userHandler(ev())
        expect(vault.getVaultStatus).toHaveBeenCalledTimes(1)
    })
})
