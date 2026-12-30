import { describe, expect, it, vi } from 'vitest'
import './helpers/h3Shims'
import { fakeDb } from './helpers/fakeMongo'
import cancel from '~~/server/api/results/[slug]/cancel.post.js'
import fail from '~~/server/api/results/[slug]/local-fail.post.js'
import { assertCanNest, assertCanNestDemo } from '~~/server/utils/entitlement'
import { expireOrphanAwaitingLocalForEvent } from '~~/server/utils/expireOrphanAwaitingLocal'

const state = vi.hoisted(() => ({ db: null }))
vi.mock('~~/server/db/mongo', () => ({ connectDB: async () => state.db }))
vi.mock('~~/server/features/payment/stripe', () => ({
    ACTIVE_SUBSCRIPTION_STATUSES: [], getSubscription: vi.fn(), mapSubscription: vi.fn(),
}))
globalThis.useRuntimeConfig = () => ({ public: { browserOnly: true } })

const month = () => new Date().toISOString().slice(0, 7)
const account = (extra = {}) => ({
    id: 'A', freeNestingUsed: 2, freeNestingPeriod: month(), demoNestingUsed: 2, demoNestingPeriod: month(), ...extra,
})
const job = (extra = {}) => ({
    _id: '0123456789abcdef01234567', ownerId: 'A', slug: 'same', status: 'awaiting_local',
    charge: { type: 'free', period: month() }, createdAt: new Date(), ...extra,
})
const pending = (extra = {}) => job({
    status: 'error', charge: { type: 'free', period: month(), refundPending: true }, ...extra,
})
const event = { context: { auth: { userId: 'A' } }, _params: { slug: 'same' }, _body: { error: 'crash' } }
const sweep = () => expireOrphanAwaitingLocalForEvent(event, 'A')
const old = new Date(Date.now() - 3 * 3600_000)
const paths = [
    ['local-fail', {}, () => fail(event)],
    ['cancel', {}, () => cancel(event)],
    ['orphan', { createdAt: old }, sweep],
    ['stale', { createdAt: old, takenAt: old }, sweep],
]

describe.each(paths)('%s — restitution après interruption', (_name, extra, finish) => {
    it.each(['avant', 'après'])('coupure %s la restitution, puis deux ouvertures du flux', async (when) => {
        const doc = job(extra)
        const user = account()
        state.db = fakeDb({ users: [user], nesting_jobs: [doc] })
        const users = state.db.collection('users')
        const update = users.updateOne
        users.updateOne = async (...args) => {
            if (when === 'après') await update(...args)
            throw new Error('interruption')
        }
        await expect(finish()).rejects.toThrow('interruption')
        expect(doc.charge.refundPending).toBe(true)
        expect(doc.charge.refunded).not.toBe(true)
        expect(user.freeNestingUsed).toBe(when === 'avant' ? 2 : 1)
        users.updateOne = update
        await Promise.all([sweep(), sweep()])
        await sweep()
        expect(doc.charge).not.toHaveProperty('refundPending')
        expect(doc.charge.refunded).toBe(true)
        expect(user.freeNestingUsed).toBe(1)
        expect(user.freeNestingRefunds).toEqual({ [doc._id]: true })
    })

    it('ne ferme que le job du propriétaire malgré deux slugs identiques', async () => {
        const doc = job(extra)
        const other = job({ ...extra, _id: 'other', ownerId: 'B' })
        const user = account()
        const foreign = account({ id: 'B' })
        state.db = fakeDb({ users: [foreign, user], nesting_jobs: [other, doc] })
        await finish()
        expect(other.status).toBe('awaiting_local')
        expect(foreign.freeNestingUsed).toBe(2)
        expect(doc.charge.refunded).toBe(true)
        expect(user.freeNestingUsed).toBe(1)
        expect(state.db.collection('nesting_jobs').calls.updateOne[0].filter).toMatchObject({
            _id: doc._id, ownerId: 'A', slug: doc.slug, status: 'awaiting_local',
        })
    })
})

describe('Reprise des restitutions de quota du navigateur', () => {
    it.each(['createdAt', 'takenAt'])('recontrôle %s si le job a été rafraîchi pendant le balayage', async key => {
        const doc = job({ createdAt: old, [key]: old })
        const user = account()
        state.db = fakeDb({ users: [user], nesting_jobs: [doc] })
        const jobs = state.db.collection('nesting_jobs')
        const update = jobs.updateOne
        jobs.updateOne = async (...args) => {
            doc[key] = new Date()
            return update(...args)
        }
        await sweep()
        expect(doc.status).toBe('awaiting_local')
        expect(user.freeNestingUsed).toBe(2)
    })

    it('écarte les intentions étrangères, les succès et les remboursements historiques', async () => {
        const docs = [
            pending({ ownerId: 'B', _id: 'foreign' }),
            pending({ status: 'done', _id: 'done' }),
            pending({ status: 'awaiting_local', _id: 'running' }),
            pending({ _id: 'old', charge: { type: 'free', refundPending: true, refunded: true } }),
        ]
        state.db = fakeDb({ users: [account(), account({ id: 'B' })], nesting_jobs: docs })
        await sweep()
        expect(state.db.collection('users').calls.updateOne).toHaveLength(0)
        expect(state.db.collection('nesting_jobs').calls.updateOne).toHaveLength(0)
    })

    it.each([
        ['free', assertCanNest], ['demo', assertCanNestDemo],
    ])('répare %s avant le débit, même au plafond, sans toucher à l’autre compteur', async (type, debit) => {
        const doc = pending({ charge: { type, period: month(), refundPending: true } })
        const user = account({ [type + 'NestingUsed']: 10 })
        state.db = fakeDb({ users: [user], nesting_jobs: [doc] })
        expect(await debit('A')).toEqual({ type, period: month() })
        expect(doc.charge.refunded).toBe(true)
        expect(user[type + 'NestingUsed']).toBe(10)
        expect(user[type === 'free' ? 'demoNestingUsed' : 'freeNestingUsed']).toBe(2)
        expect(user[type + 'NestingRefunds']).toEqual({ [doc._id]: true })
        await expect(debit('A')).rejects.toMatchObject({ statusCode: 402 })
    })

    it.each(['free', 'demo'])('réinitialise le mois et les reçus %s sans rouvrir les anciens débits', async type => {
        const doc = pending({ charge: { type, period: '2021-12', refundPending: true } })
        const user = account({ [type + 'NestingPeriod']: '2021-12', [type + 'NestingRefunds']: { old: true } })
        state.db = fakeDb({ users: [user], nesting_jobs: [doc] })
        await (type === 'free' ? assertCanNest : assertCanNestDemo)('A')
        await sweep()
        expect(user[type + 'NestingUsed']).toBe(1)
        expect(user[type + 'NestingPeriod']).toBe(month())
        expect(user).not.toHaveProperty(type + 'NestingRefunds')
    })

    it('ne débite pas le nouveau mois si le reset précède juste la restitution', async () => {
        const user = account({ freeNestingPeriod: '2021-12' })
        const doc = pending({ charge: { type: 'free', period: '2021-12', refundPending: true } })
        state.db = fakeDb({ users: [user], nesting_jobs: [doc] })
        const users = state.db.collection('users')
        const update = users.updateOne
        users.updateOne = async (...args) => {
            Object.assign(user, { freeNestingUsed: 1, freeNestingPeriod: month() })
            return update(...args)
        }
        await sweep()
        expect(user.freeNestingUsed).toBe(1)
        expect(user.freeNestingRefunds).toBeUndefined()
        expect(doc.charge.refundPending).toBeUndefined()
    })

    it('un reset retardé ne ramène ni le compteur ni les reçus au mois précédent', async () => {
        const user = account()
        state.db = fakeDb({ users: [user] })
        const users = state.db.collection('users')
        const update = users.updateOne
        users.updateOne = async (...args) => {
            // Une deuxième requête a déjà démarré le mois suivant.
            Object.assign(user, { freeNestingPeriod: '2099-12', freeNestingRefunds: { first: true } })
            return update(...args)
        }
        expect(await assertCanNest('A')).toEqual({ type: 'free', period: '2099-12' })
        expect(user.freeNestingUsed).toBe(3)
        expect(user.freeNestingRefunds).toEqual({ first: true })
    })

    it('reconnaît le mois UTC des anciens jobs et ne rejoue jamais refunded:true', async () => {
        const user = account()
        const previous = job({ charge: { type: 'free' }, createdAt: new Date('2021-12-31T23:59:59Z') })
        const current = job({ _id: 'current', slug: 'current', charge: { type: 'free' } })
        const history = pending({ _id: 'history', charge: { type: 'free', refunded: true } })
        const foreign = pending({ _id: 'foreign', ownerId: 'B' })
        state.db = fakeDb({ users: [user], nesting_jobs: [previous, current, history, foreign] })
        await fail(event)
        await fail({ ...event, _params: { slug: 'current' } })
        await sweep()
        expect(user.freeNestingUsed).toBe(1)
        expect(user.freeNestingRefunds).toEqual({ current: true })
        expect(foreign.charge.refundPending).toBe(true)
    })

    it.each([{ type: 'grant' }, { type: 'subscription' }, { type: 'demo', skippedQuota: true }])(
        'aucune restitution de compteur pour %o', async charge => {
            const user = account()
            const doc = job({ charge })
            state.db = fakeDb({ users: [user], nesting_jobs: [doc] })
            expect(await fail(event)).toEqual({ ok: true })
            expect(doc.charge.refunded).toBe(true)
            expect(user).toEqual(account())
            expect(state.db.collection('users').calls.updateOne).toHaveLength(0)
        })

    it('borne la reprise et peut finir au passage suivant', async () => {
        const jobs = Array.from({ length: 22 }, (_, i) => pending({ _id: 'job' + i }))
        const user = account({ freeNestingUsed: 22 })
        state.db = fakeDb({ users: [user], nesting_jobs: jobs })
        await sweep()
        expect(user.freeNestingUsed).toBe(2)
        await sweep()
        expect(user.freeNestingUsed).toBe(0)
    })
})
