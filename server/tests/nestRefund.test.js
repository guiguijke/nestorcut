import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import './helpers/h3Shims'

// R-1 (audit 2026-08-31 §R-1) : la charge de quota (assertCanNest) avait lieu
// AVANT des validations qui peuvent échouer (409 concurrent_limit, échec
// d'insertion/vault) — une unité gratuite brûlée sans job créé ni refund.
// Exercer la route et le vrai service ensemble, jusqu'à la frontière Mongo.

const state = vi.hoisted(() => ({ db: null, vault: vi.fn() }))

vi.mock('~~/server/db/mongo', () => ({
    connectDB: async () => state.db,
}))
vi.mock('~~/server/utils/vault', () => ({
    requireFileAccess: state.vault,
    resolvePolygonParts: vi.fn(),
}))
vi.mock('~~/server/tracking/add', () => ({
    trackEvent: vi.fn(),
}))
// Stripe must never be reached on the free-quota path.
vi.mock('~~/server/features/payment/stripe', () => ({
    ACTIVE_SUBSCRIPTION_STATUSES: ['active', 'trialing'],
    getSubscription: vi.fn(),
    mapSubscription: vi.fn(),
}))

import nestHandler from '~~/server/api/project/[slug]/nest.post.js'
import { expireOrphanAwaitingLocal, expireOrphanAwaitingLocalForEvent } from '~~/server/utils/expireOrphanAwaitingLocal'
import { fakeDb } from './helpers/fakeMongo'

const currentPeriod = () => new Date().toISOString().slice(0, 7)

const ev = (userId, slug, body) => ({
    context: { auth: { userId } },
    _params: { slug },
    method: 'POST',
    _requestBody: JSON.stringify(body),
    node: { req: { headers: { 'content-type': 'application/json' } }, res: {} },
})

const nestBody = () => ({
    files: [{ slug: 'f1', count: 10 }],
    params: {
        sheets: [{ width: 3000, height: 1500, count: 1 }],
        space: 2,
    },
})

function baseDb(users, extra = {}) {
    return fakeDb({
        users,
        projects: [{ slug: 'p1', ownerId: 'u1' }],
        user_dxf_files: [{ ownerId: 'u1', projectSlug: 'p1', slug: 'f1', name: 'part.dxf' }],
        subscription_plan: [{ priceId: 'price_std', tier: 'standard' }],
        ...extra,
    })
}

const freeUser = (overrides = {}) => ({
    id: 'u1',
    provider: 'google',
    freeNestingUsed: 0,
    freeNestingPeriod: currentPeriod(),
    ...overrides,
})

beforeEach(() => {
    state.db = null
    state.vault.mockReset()
})

describe('POST /api/project/[slug]/nest — refund des charges pré-enqueue (R-1)', () => {
    it('409 concurrent_limit : l\'unité free consommée est RESTITUÉE (verrou R-1)', async () => {
        const userDoc = freeUser()
        state.db = baseDb([userDoc], {
            // Free = 1 job parallèle max : un job actif sature le quota.
            nesting_jobs: [{ slug: 'job-running', ownerId: 'u1', status: 'pending' }],
        })
        await expect(nestHandler(ev('u1', 'p1', nestBody()))).rejects.toMatchObject({
            statusCode: 409,
            statusMessage: 'concurrent_limit',
        })
        expect(state.db.collection('nesting_jobs').calls.insertOne).toHaveLength(0)
        // Chargée par assertCanNest puis refundée par le catch de la route :
        // avant le fix, elle restait consommée sans job créé.
        expect(userDoc.freeNestingUsed).toBe(0)
    })

    it('échec d\'enqueue (vault verrouillé simulé) : refund, erreur relancée', async () => {
        const userDoc = freeUser()
        state.db = baseDb([userDoc])
        state.vault.mockRejectedValueOnce(Object.assign(new Error('vault locked'), {
            statusCode: 403,
            statusMessage: 'vault_locked',
        }))
        await expect(nestHandler(ev('u1', 'p1', nestBody()))).rejects.toMatchObject({
            statusCode: 403,
            statusMessage: 'vault_locked',
        })
        expect(userDoc.freeNestingUsed).toBe(0)
    })

    it('succès : PAS de refund — l\'unité reste portée par le job (refund worker si échec)', async () => {
        const userDoc = freeUser()
        state.db = baseDb([userDoc])
        await nestHandler(ev('u1', 'p1', nestBody()))
        const inserted = state.db.collection('nesting_jobs').calls.insertOne
        expect(inserted).toHaveLength(1)
        expect(userDoc.freeNestingUsed).toBe(1)
        expect(inserted[0].charge).toEqual({ type: 'free', period: currentPeriod() })
    })
})

describe('nest — transfert de la charge au job et classement N-14', () => {
    afterEach(() => vi.unstubAllGlobals())

    function setup(local = true) {
        vi.stubGlobal('useRuntimeConfig', () => ({ public: { browserOnly: local } }))
        // Deux unités antérieures rendent visible toute double restitution.
        const user = freeUser({ freeNestingUsed: 2 })
        const stored = []
        state.db = baseDb([user], {
            projects: [{ slug: 'p1', ownerId: 'u1', local }],
            nesting_jobs: stored,
        })
        const jobs = state.db.collection('nesting_jobs')
        const insert = jobs.insertOne
        // Comme Mongo, la collection ne partage pas l'objet charge de la requête.
        jobs.insertOne = vi.fn(doc => insert({ ...structuredClone(doc), _id: 'b' }))
        return { user, stored, jobs, insert, post: () => nestHandler(ev('u1', 'p1', nestBody())) }
    }

    describe('réservations locales Free', () => {
        const sweep = () => expireOrphanAwaitingLocalForEvent({}, 'u1')
        const later = () => vi.setSystemTime(new Date(Date.now() + 11 * 60_000))
        beforeEach(() => {
            vi.useFakeTimers({ toFake: ['Date'] })
            vi.setSystemTime(new Date('2026-03-15T10:00:00Z'))
        })
        afterEach(() => vi.useRealTimers())

        it('un échec de la sonde avant commande ne réserve ni unité ni calcul', async () => {
            const { user, jobs, post, stored } = setup()
            jobs.find = () => { throw new Error('lecture indisponible') }
            await expect(post()).rejects.toThrow('lecture indisponible')
            expect(user.freeNestingUsed).toBe(2)
            expect(user.freeNestingPending).toBeUndefined()
            expect(stored).toHaveLength(0)
        })

        it.each([[true, 118, 121], [false, 10, 11]])(
            'au plafond sans ouvrir le projet, le POST reprend le crédit après expiration (pris : %s)',
            async (taken, before, after) => {
                const { user, stored, post } = setup()
                user.freeNestingUsed = 10
                const createdAt = new Date()
                const old = {
                    _id: 'a', ownerId: user.id, slug: 'old', projectSlug: 'other', status: 'awaiting_local',
                    createdAt, ...(taken ? { takenAt: createdAt } : {}),
                    charge: { type: 'free', period: currentPeriod() },
                }
                stored.push(old)
                vi.setSystemTime(new Date(+createdAt + before * 60_000))
                await expect(post()).rejects.toMatchObject({ statusCode: 402 })
                expect(old.status).toBe('awaiting_local')
                expect(user.freeNestingUsed).toBe(10)

                vi.setSystemTime(new Date(+createdAt + after * 60_000))
                await post()
                expect(old.status).toBe(taken ? 'error' : 'cancelled')
                expect(old.charge.refunded).toBe(true)
                expect(user.freeNestingRefunds).toEqual({ a: true })
                expect(user.freeNestingUsed).toBe(10)
                expect(stored).toHaveLength(2)
                expect(stored[1]).toMatchObject({ status: 'awaiting_local', charge: { type: 'free' } })
                await expect(post()).rejects.toMatchObject({ statusCode: 402 })
                expect(stored).toHaveLength(2)
                expect(user.freeNestingUsed).toBe(10)
            },
        )

        it('un seul gagnant si le second onglet obtient un _id inférieur après le classement du premier', async () => {
            const { user, post, jobs, stored, insert } = setup()
            user.freeNestingUsed = 8
            const firstReady = Promise.withResolvers()
            const secondReady = Promise.withResolvers()
            const firstRanked = Promise.withResolvers()
            const secondFinished = Promise.withResolvers()
            jobs.insertOne.mockImplementation(async doc => {
                if (jobs.insertOne.mock.calls.length === 1) {
                    firstReady.resolve()
                    await secondReady.promise
                    return insert({ ...structuredClone(doc), _id: 'b' })
                }
                secondReady.resolve()
                await firstRanked.promise
                return insert({ ...structuredClone(doc), _id: 'a' })
            })
            const users = state.db.collection('users')
            const update = users.updateOne
            users.updateOne = async (q, u) => {
                if (stored.length === 1 && Object.keys(u.$unset ?? {}).some(k => k.startsWith('freeNestingPending.'))) {
                    firstRanked.resolve()
                    await secondFinished.promise
                }
                return update(q, u)
            }
            const first = post()
            await firstReady.promise
            const second = post().finally(() => {
                secondReady.resolve()
                secondFinished.resolve()
            })
            const results = await Promise.allSettled([first, second])
            expect(stored.filter(j => j.status === 'awaiting_local')).toHaveLength(1)
            expect(results[0].status).toBe('fulfilled')
            expect(results[1].reason).toMatchObject({ statusCode: 409, statusMessage: 'concurrent_limit' })
            expect(user.freeNestingUsed).toBe(9)
        })

        it('débit réalisé sans réponse avant insertion, reprise au plafond', async () => {
            const { user, post, stored } = setup()
            user.freeNestingUsed = 9
            const users = state.db.collection('users')
            const debit = users.findOneAndUpdate
            users.findOneAndUpdate = async (...args) => {
                await debit(...args)
                throw new Error('lost debit')
            }
            await expect(post()).rejects.toThrow('lost debit')
            expect(user.freeNestingUsed).toBe(10)
            expect(stored).toHaveLength(0)
            users.findOneAndUpdate = debit
            await expect(post()).rejects.toMatchObject({ statusCode: 402 })
            later()
            expect(await post()).toEqual({ slug: stored[0]?.slug })
            expect(stored[0].status).toBe('awaiting_local')
            expect(stored[0].charge).toEqual({ type: 'free', period: currentPeriod() })
            expect(user.freeNestingPending).toEqual({})
            expect(user.freeNestingUsed).toBe(10)
        })

        it.each([false, true])('écriture et relecture indisponibles, job écrit = %s', async written => {
            const { post, stored, jobs, user, insert } = setup()
            jobs.insertOne.mockImplementationOnce(async doc => {
                if (written) await insert({ ...structuredClone(doc), _id: 'b' })
                throw new Error('insert lost')
            })
            jobs.findOne = vi.fn().mockRejectedValue(new Error('read unavailable'))
            await expect(post()).rejects.toThrow('read unavailable')
            expect(user.freeNestingUsed).toBe(3)
            if (written) expect(stored[0].status).toBe('reserving_local')
            later()
            await Promise.all([sweep(), sweep()])
            expect(user.freeNestingUsed).toBe(2)
            expect(stored).toHaveLength(0)
        })

        it('restitue une seule fois après remboursement indisponible et insertion tardive', async () => {
            const { post, stored, jobs, user, insert } = setup()
            const users = state.db.collection('users')
            const update = users.updateOne
            users.updateOne = (q, u) => {
                if (u.$inc?.freeNestingUsed === -1) throw new Error('refund offline')
                return update(q, u)
            }
            let delayed
            jobs.insertOne.mockImplementationOnce(async doc => {
                delayed = structuredClone(doc)
                throw new Error('insert lost')
            })
            await expect(post()).rejects.toThrow('insert lost')
            users.updateOne = update
            expect(user.freeNestingUsed).toBe(3)
            later()
            await sweep()
            expect(user.freeNestingUsed).toBe(2)
            await insert({ ...delayed, _id: 'late' })
            expect(stored[0].status).toBe('reserving_local')
            await sweep()
            expect(stored).toHaveLength(0)
            expect(user.freeNestingUsed).toBe(2)
        })

        it('reprise pendant insertion, aucune activation après restitution', async () => {
            const { post, jobs, user, stored, insert } = setup()
            jobs.insertOne.mockImplementationOnce(async doc => {
                later()
                await sweep()
                return insert({ ...structuredClone(doc), _id: 'late' })
            })
            await expect(post()).rejects.toMatchObject({ statusCode: 409 })
            expect(stored.every(j => j.status === 'reserving_local')).toBe(true)
            await sweep()
            expect(user.freeNestingUsed).toBe(2)
            expect(stored).toHaveLength(0)
        })

        it.each(['classement', 'activation', 'activation confirmée'])('perte de réponse pendant %s', async mode => {
            const { post, jobs, user, stored, insert } = setup()
            const find = jobs.find
            const update = jobs.updateOne
            jobs.insertOne.mockImplementationOnce(async doc => {
                await insert({ ...structuredClone(doc), _id: 'b' })
                throw new Error('lost insert reply')
            })
            jobs.find = q => {
                if (mode === 'classement' && stored.length && q.status?.$in) throw new Error('lost ranking')
                return find(q)
            }
            jobs.updateOne = async (q, u) => {
                if (u.$set?.status !== 'awaiting_local') return update(q, u)
                if (mode === 'activation confirmée') await update(q, u)
                throw new Error('lost activation')
            }
            await expect(post()).rejects.toThrow(/lost (ranking|activation)/)
            const active = mode === 'activation confirmée'
            expect(stored[0].status).toBe(active ? 'awaiting_local' : 'reserving_local')
            if (active) stored[0].status = 'done'
            if (mode !== 'classement') expect(user.freeNestingPending).toEqual({})
            later()
            await Promise.all([sweep(), sweep()])
            expect(stored).toHaveLength(active ? 1 : 0)
            expect(user.freeNestingUsed).toBe(active ? 3 : 2)
        })

        it('suppression N14 réussie mais réponse perdue', async () => {
            const { post, jobs, user, stored, insert } = setup()
            jobs.insertOne.mockImplementationOnce(async doc => {
                await insert({ _id: 'a', ownerId: 'u1', status: 'processing', enqueueToken: 'other' })
                return insert({ ...structuredClone(doc), _id: 'b' })
            })
            const del = jobs.deleteOne
            jobs.deleteOne = async q => {
                await del(q)
                throw new Error('lost deletion')
            }
            await expect(post()).rejects.toThrow('lost deletion')
            expect(stored.map(j => j._id)).toEqual(['a'])
            later()
            await sweep()
            expect(user.freeNestingUsed).toBe(2)
        })

        it('verrou de reprise acquis entre débit confié au job et activation', async () => {
            const { post, stored, jobs, user } = setup()
            const update = jobs.updateOne
            jobs.updateOne = async (q, u) => {
                if (u.$set?.status === 'awaiting_local') {
                    later()
                    const del = jobs.deleteOne
                    jobs.deleteOne = vi.fn().mockRejectedValue(new Error('cleanup unavailable'))
                    await expect(sweep()).rejects.toThrow('cleanup unavailable')
                    jobs.deleteOne = del
                }
                return update(q, u)
            }
            await expect(post()).rejects.toMatchObject({ statusCode: 409 })
            expect(stored[0].charge.reclaiming).toBe(true)
            expect(user.freeNestingUsed).toBe(2)
            await sweep()
            expect(stored).toHaveLength(0)
            expect(user.freeNestingUsed).toBe(2)
        })

        it('changement de mois et autre propriétaire avec le même jeton', async () => {
            const { post, stored, jobs, user, insert } = setup()
            jobs.insertOne.mockImplementationOnce(async doc => {
                await insert({ ...structuredClone(doc), _id: 'b' })
                await insert({ ...structuredClone(doc), _id: 'foreign', ownerId: 'u2' })
                throw new Error('insertion unavailable')
            })
            jobs.findOne = vi.fn().mockRejectedValue(new Error('read unavailable'))
            await expect(post()).rejects.toThrow('read unavailable')
            const other = { ...structuredClone(user), id: 'u2' }
            const original = structuredClone(other)
            await state.db.collection('users').insertOne(other)
            vi.setSystemTime(new Date('2026-04-15T10:00:00Z'))
            Object.assign(user, { freeNestingPeriod: currentPeriod(), freeNestingUsed: 1 })
            delete user.freeNestingPending
            await sweep()
            expect(user.freeNestingUsed).toBe(1)
            expect(user.freeNestingRefunds).toBeUndefined()
            expect(other).toEqual(original)
            expect(stored.map(j => j._id)).toEqual(['foreign'])
        })

        it('reprend seulement le jeton expiré, même si sa préparation précède le changement de mois', async () => {
            const { user, post } = setup()
            const old = 'ea820082-28cb-4d7f-96c8-39e82c574c09'
            const current = 'bec8c075-7276-4f82-bed6-63510a527060'
            const now = new Date()
            user.freeNestingPending = { [old]: new Date('2026-02-28T23:59:00Z'), [current]: now }
            await sweep()
            // Le débit a pu être appliqué après minuit. Seule la période atomique du
            // compteur fait foi. Sa remise à zéro purge tous les jetons du mois passé.
            expect(user.freeNestingUsed).toBe(1)
            expect(user.freeNestingPending).toEqual({ [current]: now })
            await expect(post()).rejects.toMatchObject({ statusCode: 409 })
            expect(user.freeNestingPending).toEqual({ [current]: now })
        })

        it('le renouvellement mensuel efface les réservations du compteur précédent', async () => {
            const { user, post } = setup()
            user.freeNestingPeriod = '2026-02'
            user.freeNestingPending = { 'ea820082-28cb-4d7f-96c8-39e82c574c09': new Date('2026-02-28T23:59:00Z') }
            await post()
            expect(user.freeNestingUsed).toBe(1)
            expect(user.freeNestingPeriod).toBe('2026-03')
            expect(user.freeNestingPending).toEqual({})
            expect(user.freeNestingRefunds).toBeUndefined()
        })

        it('une concurrence refusée avant insertion ne crée aucun reçu inutile', async () => {
            const { user, post, stored } = setup()
            stored.push({ slug: 'active', ownerId: user.id, status: 'awaiting_local', createdAt: new Date() })
            await expect(post()).rejects.toMatchObject({ statusCode: 409 })
            expect(user.freeNestingUsed).toBe(2)
            expect(user.freeNestingPending).toEqual({})
            expect(user.freeNestingRefunds).toBeUndefined()
        })

        it('une activation réussie transfère la restitution au seul identifiant du job', async () => {
            const { post, user, stored } = setup()
            const result = await post()
            expect(result).toEqual({ slug: stored[0].slug })
            expect(stored[0].status).toBe('awaiting_local')
            expect(stored[0].charge).toEqual({ type: 'free', period: currentPeriod() })
            later()
            await Promise.all([sweep(), sweep()])
            expect(user.freeNestingUsed).toBe(2)
            expect(user.freeNestingRefunds).toEqual({ b: true })
        })

        it('les comptes accordés conservent le chemin de publication direct', async () => {
            const { post, user, stored, jobs } = setup()
            user.grantedUntil = new Date(Date.now() + 86400_000)
            await post()
            expect(jobs.insertOne.mock.calls[0][0].status).toBe('awaiting_local')
            expect(stored[0].charge).toEqual({ type: 'grant' })
            expect(user.freeNestingUsed).toBe(2)
            expect(user.freeNestingPending).toBeUndefined()
        })
    })

    it.each(['awaiting_local', 'done'])('un échec du classement ne rembourse pas un job %s', async status => {
        const { post, stored, jobs, user } = setup()
        const find = jobs.find
        jobs.find = filter => {
            if (stored.length && filter.status?.$in) {
                stored[0].status = status
                throw new Error('ranking unavailable')
            }
            return find(filter)
        }
        await expect(post()).rejects.toThrow('ranking unavailable')
        expect(stored[0].charge).not.toBe(jobs.insertOne.mock.calls[0][0].charge)
        expect(stored[0].charge.refunded).toBeUndefined()
        expect(user.freeNestingUsed).toBe(3)
        const expire = () => expireOrphanAwaitingLocal(state.db, 'u1', { now: Date.now() + 11 * 60_000 })
        await Promise.all([expire(), expire()])
        expect(user.freeNestingUsed).toBe(status === 'done' ? 3 : 2)
    })

    it('retrouve le job après perte de la réponse à insertOne et ne le réinsère pas', async () => {
        const { post, stored, jobs, user, insert } = setup()
        jobs.insertOne.mockImplementationOnce(async doc => {
            await insert({ ...structuredClone(doc), _id: 'b' })
            throw new Error('reply lost')
        })
        const result = await post()
        expect(result).toEqual({ slug: stored[0].slug })
        expect(jobs.insertOne).toHaveBeenCalledOnce()
        expect(jobs.calls.findOne).toContainEqual(expect.objectContaining({
            ownerId: 'u1', enqueueToken: stored[0].enqueueToken,
        }))
        expect(user.freeNestingUsed).toBe(3)
    })

    it('si le job est absent, ignore un jeton étranger et restitue une seule fois', async () => {
        const { post, stored, jobs, user } = setup()
        jobs.insertOne.mockImplementationOnce(async doc => {
            stored.push({ ...structuredClone(doc), ownerId: 'u2' })
            throw new Error('write rejected')
        })
        await expect(post()).rejects.toThrow('write rejected')
        expect(jobs.insertOne).toHaveBeenCalledOnce()
        expect(user.freeNestingUsed).toBe(2)
    })

    it('ne retente pas un remboursement pré-insertion dont seule la réponse est perdue', async () => {
        const { post, stored, jobs, user } = setup()
        jobs.insertOne.mockRejectedValueOnce(new Error('write rejected'))
        const users = state.db.collection('users')
        const update = users.updateOne
        users.updateOne = async (filter, changes) => {
            const result = await update(filter, changes)
            if (changes.$inc?.freeNestingUsed === -1) throw new Error('refund reply lost')
            return result
        }
        await expect(post()).rejects.toThrow('write rejected')
        expect(stored).toHaveLength(0)
        expect(users.calls.updateOne.filter(c => c.update.$inc?.freeNestingUsed === -1)).toHaveLength(1)
        expect(user.freeNestingUsed).toBe(2)
    })

    it('si écriture et relecture restent indécidables, ne crédite pas à l’aveugle', async () => {
        const { post, jobs, user } = setup()
        jobs.insertOne.mockRejectedValueOnce(new Error('reply lost'))
        jobs.findOne = vi.fn().mockRejectedValue(new Error('read unavailable'))
        await expect(post()).rejects.toThrow('read unavailable')
        expect(user.freeNestingUsed).toBe(3)
    })

    it.each([false, true])('deux onglets Free, un seul débit et une seule insertion (réponse perdue = %s)', async lostReply => {
        const { post, stored, jobs, user, insert } = setup()
        user.freeNestingUsed = 8
        user.freeNestingPending = {}
        jobs.insertOne.mockImplementation(async doc => {
            const result = await insert({ ...structuredClone(doc), _id: 'a' })
            if (lostReply) throw new Error('reply lost')
            return result
        })
        const results = await Promise.allSettled([post(), post()])
        expect(jobs.insertOne).toHaveBeenCalledOnce()
        expect(stored.map(job => job._id)).toEqual(['a'])
        expect(stored[0].status).toBe('awaiting_local')
        expect(results).toContainEqual({ status: 'fulfilled', value: { slug: stored[0].slug } })
        expect(results).toContainEqual({ status: 'rejected', reason: expect.objectContaining({ statusCode: 409, statusMessage: 'concurrent_limit' }) })
        expect(user.freeNestingUsed).toBe(9)
        expect(user.freeNestingRefunds).toBeUndefined()
    })

    it.each([false, true])('N14, deux jobs insérés, le provisoire perdant seul est restitué (réponse perdue = %s)', async lostReply => {
        const { post, stored, jobs, user, insert } = setup()
        jobs.insertOne.mockImplementationOnce(async doc => {
            await insert({ _id: 'a', ownerId: 'u1', status: 'awaiting_local', enqueueToken: 'winner' })
            const result = await insert({ ...structuredClone(doc), _id: 'b' })
            if (lostReply) throw new Error('reply lost')
            return result
        })
        await expect(post()).rejects.toMatchObject({ statusCode: 409, statusMessage: 'concurrent_limit' })
        expect(stored.map(job => job._id)).toEqual(['a'])
        expect(user.freeNestingUsed).toBe(2)
        expect(user.freeNestingPending).toEqual({})
    })

    it.each(['pris', 'suppression refusée', 'provisoire non supprimé'])('ne restitue rien si le perdant reste actif (%s)', async mode => {
        const { post, stored, jobs, user, insert } = setup(mode !== 'pris')
        jobs.insertOne.mockImplementationOnce(async doc => {
            await insert({ ...structuredClone(doc), _id: 'a', slug: 'winner', enqueueToken: 'other' })
            return insert({ ...structuredClone(doc), _id: 'b' })
        })
        const remove = jobs.deleteOne
        jobs.deleteOne = vi.fn(async filter => {
            if (mode === 'suppression refusée') throw new Error('delete unavailable')
            if (mode === 'provisoire non supprimé') return { deletedCount: 0 }
            stored[1].takenAt = new Date()
            return remove(filter)
        })
        if (mode === 'pris') await expect(post()).resolves.toHaveProperty('slug')
        else if (mode === 'provisoire non supprimé') {
            await expect(post()).rejects.toMatchObject({ statusCode: 409, statusMessage: 'concurrent_limit' })
            expect(stored[1].status).toBe('reserving_local')
        }
        else await expect(post()).rejects.toThrow('delete unavailable')
        expect(jobs.deleteOne).toHaveBeenCalledOnce()
        expect(stored).toHaveLength(2)
        expect(user.freeNestingUsed).toBe(3)
    })
})
