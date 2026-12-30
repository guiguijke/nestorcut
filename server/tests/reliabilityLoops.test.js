import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import './helpers/h3Shims'
import authenticate from '~~/server/middleware/3_auth'
import { hashSessionId } from '../utils/sessionCore'
import { resultsScope } from '../utils/resultsScope'
import { expireOrphanAwaitingLocalForEvent } from '~~/server/utils/expireOrphanAwaitingLocal'

// N-4 / M-3 : la boucle de sync d'abonnements survit à une erreur Mongo.
// N-11 / N-11b / M-2 : les flux SSE ne poussent plus après fermeture et
// nettoient leurs timers sur erreur initiale.

const state = vi.hoisted(() => ({ db: null, results: null, streams: [], backpressure: false }))

vi.mock('~~/server/db/mongo', () => ({ connectDB: async () => state.db }))
vi.mock('../db/mongo', () => ({ connectDB: async () => state.db }))
vi.mock('~~/server/utils/user', () => ({ setSessionCookie: vi.fn() }))
vi.mock('../features/payment/stripe', () => ({
    getCheckoutSession: vi.fn(),
    getSubscription: vi.fn(),
    mapSubscription: vi.fn(),
}))
vi.mock('~~/server/features/results/resultcontroller', () => ({
    getResults: (...args) => state.results(...args),
}))
vi.mock('~~/server/utils/expireOrphanAwaitingLocal', () => ({
    expireOrphanAwaitingLocalForEvent: vi.fn(async () => {}),
}))

globalThis.defineNitroPlugin = globalThis.defineNitroPlugin || ((fn) => fn)
globalThis.setResponseStatus = globalThis.setResponseStatus || (() => {})
globalThis.createEventStream = () => {
    let onClosed = () => {}
    const stream = {
        pushed: [],
        closedCalls: 0,
        push: vi.fn(async (msg) => { stream.pushed.push(msg) }),
        onClosed: (cb) => { onClosed = cb },
        close: vi.fn(async () => { stream.closedCalls++ }),
        send: vi.fn(async () => 'sent'),
        fireClosed: () => onClosed(),
    }
    if (state.backpressure) {
        // Comme h3 : push() écrit dans un TransformStream dont la face
        // lisible n'est lue qu'à partir de send(). Avant send(), le premier
        // write reste en attente (incident du 02/11).
        const ts = new TransformStream()
        const writer = ts.writable.getWriter()
        stream.received = []
        stream.push = vi.fn(async (msg) => {
            await writer.write(msg)
            stream.pushed.push(msg)
        })
        stream.send = vi.fn(async () => {
            const reader = ts.readable.getReader()
            ;(async () => {
                for (;;) {
                    const { done, value } = await reader.read()
                    if (done) return
                    stream.received.push(value)
                }
            })()
            return 'sent'
        })
    }
    state.streams.push(stream)
    return stream
}

const { runSyncIteration } = await import('../plugins/7_subscription_sync.js')
const { default: resultsHandler } = await import('~~/server/api/results.get.js')
const { default: projectResultsHandler } = await import('~~/server/api/project/[slug]/results.get.js')
const { default: supportHandler } = await import('~~/server/api/support/messages/index.get.js')

const evt = { context: { auth: { userId: 'u1' } }, _params: { slug: 'p1' } }

describe('7_subscription_sync - runSyncIteration (N-4 / M-3)', () => {
    it('une erreur Mongo ne rejette pas : retourne false (la boucle attend IDLE_DELAY_MS)', async () => {
        const db = {
            collection: () => ({
                updateMany: async () => { throw new Error('mongo down') },
                findOneAndUpdate: async () => { throw new Error('mongo down') },
                findOne: async () => { throw new Error('mongo down') },
            }),
        }
        await expect(runSyncIteration(db)).resolves.toBe(false)
    })

    it('remet en file les checkouts processing orphelins à chaque itération', async () => {
        const calls = []
        const db = {
            collection: (name) => ({
                updateMany: async (filter, update) => { calls.push({ name, filter, update }); return {} },
                findOneAndUpdate: async () => null,
                findOne: async () => null,
            }),
        }
        await expect(runSyncIteration(db)).resolves.toBe(false)
        expect(calls[0].name).toBe('subscription_checkouts')
        expect(calls[0].filter.status).toBe('processing')
        expect(calls[0].filter.updatedAt.$lt).toBeInstanceOf(Date)
        expect(calls[0].update.$set.status).toBe('created')
    })

    it('un updateOne du catch qui échoue ne tue pas la boucle', async () => {
        const { getCheckoutSession } = await import('../features/payment/stripe')
        getCheckoutSession.mockRejectedValueOnce(new Error('stripe down'))
        const db = {
            collection: (name) => ({
                updateMany: async () => ({}),
                findOneAndUpdate: async () => (name === 'subscription_checkouts' ? { _id: 1, checkoutId: 'c', userId: 'u' } : null),
                updateOne: async () => { throw new Error('mongo down') },
                findOne: async () => null,
            }),
        }
        await expect(runSyncIteration(db)).resolves.toBe(false)
    })
})

describe('SSE - pas de push après fermeture, timers nettoyés', () => {
    beforeEach(() => {
        vi.useFakeTimers()
        state.streams.length = 0
    })
    afterEach(() => vi.useRealTimers())

    const itemsOf = (n) => ({ items: [{ slug: 'a', isInProgress: n }] })

    // Vrai middleware et recherche de session. Seule la collection est simulée.
    async function authenticated(cookie, id = 'u1', _id = 'internal') {
        const sessionHash = hashSessionId(cookie)
        const users = {
            findOne: vi.fn(async filter => filter.sessions.$elemMatch.sessionHash === sessionHash
                ? { id, _id, sessions: [{ sessionHash, expiresAt: new Date(Date.now() + 85 * 86400000) }] } : null),
            updateOne: vi.fn(async () => ({ matchedCount: 1 })),
        }
        state.db = { collection: () => users }
        const req = { ...evt, context: {}, node: { req: { headers: { cookie: 'sessionId=' + cookie } } } }
        await authenticate(req)
        expect(users.findOne).toHaveBeenCalledOnce()
        expect(users.updateOne).toHaveBeenCalledOnce()
        expect(JSON.stringify(req.context.auth)).toBe(JSON.stringify({ userId: id }))
        return req
    }

    for (const [label, handler] of [['results', resultsHandler], ['project results', projectResultsHandler]]) {
        const session = 'synthetic-cookie'
        const scoped = (req, value) => ({
            ...req, path: '/api/results?scope=' + value,
        })

        it.each([session, 'second-cookie'])(label + ' accepte le même compte après reconnexion (%s)', async cookie => {
            const scope = resultsScope(await authenticated(session), 'u1')
            state.results = vi.fn(async () => itemsOf(false))
            await handler(scoped(await authenticated(cookie), scope))
            expect(state.results).toHaveBeenCalledOnce()
            const stream = state.streams[0]
            expect(JSON.parse(stream.pushed[0])).toMatchObject({ type: 'initial', ownerId: 'u1' })
            expect(stream.pushed[0]).not.toContain(scope)
            expect(stream.pushed[0]).not.toContain('internal')
            await stream.fireClosed()
        })

        it(label + ' refuse avant lecture et expiration, sans aucun détail de session', async () => {
            const headers = vi.spyOn(globalThis, 'setHeader')
            try {
                state.results = vi.fn(async () => itemsOf(false))
                expireOrphanAwaitingLocalForEvent.mockClear()
                const account = await authenticated(session)
                const scope = resultsScope(account, 'u1')
                const other = await authenticated('second-cookie', 'u2')
                const recreated = await authenticated('third-cookie', 'u1', 'new')
                const wrongNonce = resultsScope(await authenticated('new-cookie'), 'u1').slice(0, 32) + scope.slice(32)
                for (const req of [scoped(other, scope), scoped(recreated, scope), scoped(evt, scope),
                    scoped(account, wrongNonce), scoped(account, ''), scoped(account, 'bad'),
                    scoped(account, 'a'.repeat(32)), scoped(account, hashSessionId(session)),
                    scoped(account, scope.replace('.', '-')), scoped(account, scope + '&scope=' + scope)]) {
                    expect(await handler(req)).toBe('data: {"type":"sessionChanged"}\n\n')
                    expect(headers).toHaveBeenCalledWith(req, 'Content-Type', 'text/event-stream')
                    expect(headers).toHaveBeenCalledWith(req, 'Cache-Control', 'no-store')
                }
                expect(state.streams).toHaveLength(0)
                expect(state.results).not.toHaveBeenCalled()
                expect(expireOrphanAwaitingLocalForEvent).not.toHaveBeenCalled()
                expect(vi.getTimerCount()).toBe(0)
            } finally { headers.mockRestore() }
        })

        it(label + ' exige toujours la session avant le contrôle optionnel', async () => {
            const status = vi.spyOn(globalThis, 'setResponseStatus')
            try {
                state.results = vi.fn()
                const scope = resultsScope(await authenticated(session), 'u1')
                expect(await handler(scoped({ ...evt, context: {} }, scope))).toBeUndefined()
                expect(status.mock.calls.at(-1)).toContain(401)
                expect(state.results).not.toHaveBeenCalled()
            } finally { status.mockRestore() }
        })

        it(`${label} : identifie le compte du flux sans modifier les résultats`, async () => {
            const auth = { userId: 'account-a' }
            state.results = vi.fn(async () => itemsOf(false))
                .mockResolvedValueOnce(itemsOf(true))
            await handler({ ...evt, context: { auth } })
            const stream = state.streams[0]
            auth.userId = 'account-b'
            await vi.advanceTimersByTimeAsync(30_000)
            await stream.fireClosed()
            expect(state.results.mock.calls.every(([id]) => id === 'account-a')).toBe(true)
            expect(stream.pushed.map(msg => JSON.parse(msg))).toStrictEqual([
                { type: 'initial', ownerId: 'account-a', data: { ...itemsOf(true), needNotification: false } },
                { type: 'update', ownerId: 'account-a', data: { ...itemsOf(false), needNotification: true } },
                { type: 'heartbeat', ts: expect.any(Number) },
            ])
        })

        it(`${label} : plus aucun push ni lecture après onClosed`, async () => {
            const getResults = vi.fn(async () => itemsOf(false))
            state.results = getResults
            await handler(evt)
            const stream = state.streams[0]
            expect(stream.pushed).toHaveLength(1)
            getResults.mockImplementation(async () => itemsOf(true))
            await vi.advanceTimersByTimeAsync(1000)
            expect(stream.pushed).toHaveLength(2)
            await stream.fireClosed()
            const reads = getResults.mock.calls.length
            await vi.advanceTimersByTimeAsync(60000)
            expect(stream.pushed).toHaveLength(2)
            expect(getResults.mock.calls.length).toBe(reads)
        })

        it(`${label} : fermeture pendant une lecture en vol, aucun push`, async () => {
            let release
            state.results = vi.fn(async () => itemsOf(false))
            await handler(evt)
            const stream = state.streams[0]
            state.results = () => new Promise((r) => { release = () => r(itemsOf(true)) })
            await vi.advanceTimersByTimeAsync(1000)
            await stream.fireClosed()
            release()
            await vi.advanceTimersByTimeAsync(10)
            expect(stream.pushed).toHaveLength(1)
        })

        it(`${label} : une erreur dans le poll ne produit pas de rejet non géré`, async () => {
            state.results = vi.fn(async () => itemsOf(false))
            await handler(evt)
            state.results = async () => { throw new Error('boom') }
            await vi.advanceTimersByTimeAsync(3000)
            expect(state.streams[0].pushed).toHaveLength(1)
        })

        it(`${label} : lecture initiale en échec, flux fermé, erreur relancée, aucun timer`, async () => {
            state.results = async () => { throw new Error('init fail') }
            await expect(handler(evt)).rejects.toThrow('init fail')
            expect(state.streams[0].closedCalls).toBe(1)
            expect(vi.getTimerCount()).toBe(0)
        })
    }

    it('support : pas de push après fermeture, erreur initiale nettoyée', async () => {
        let docs = []
        const cursor = () => ({ sort() { return this }, project() { return this }, toArray: async () => docs })
        state.db = { collection: () => ({ find: cursor }) }
        await supportHandler(evt)
        const stream = state.streams[0]
        docs = [{ message: 'hi', timestamp: new Date(5) }]
        await vi.advanceTimersByTimeAsync(1000)
        expect(stream.pushed).toHaveLength(1)
        await stream.fireClosed()
        docs = [{ message: 'late', timestamp: new Date(9) }]
        await vi.advanceTimersByTimeAsync(60000)
        expect(stream.pushed).toHaveLength(1)

        state.db = { collection: () => ({ find: () => { throw new Error('mongo down') } }) }
        await expect(supportHandler(evt)).rejects.toThrow('mongo down')
        expect(state.streams[1].closedCalls).toBe(1)
        expect(vi.getTimerCount()).toBe(0)
    })
})

describe('SSE - le handler atteint send() sans lecteur branché (incident du 02/11)', () => {
    beforeEach(() => {
        state.streams.length = 0
        state.backpressure = true
    })
    afterEach(async () => {
        state.backpressure = false
        for (const stream of state.streams) await stream.fireClosed()
    })

    // Le handler doit rendre send() : s'il attend le premier push, il reste
    // bloqué et le délai l'emporte.
    const settle = (p) => Promise.race([p, new Promise((r) => setTimeout(() => r('bloqué'), 500))])
    const tick = () => new Promise((r) => setTimeout(r, 0))

    for (const [label, handler] of [['results', resultsHandler], ['project results', projectResultsHandler]]) {
        it(`${label} : send() atteint, message initial reçu par le lecteur`, async () => {
            state.results = vi.fn(async () => ({ items: [{ slug: 'a', isInProgress: false }] }))
            await expect(settle(handler(evt))).resolves.toBe('sent')
            await tick()
            const stream = state.streams[0]
            expect(stream.received).toHaveLength(1)
            expect(JSON.parse(stream.received[0]).type).toBe('initial')
        })
    }

    it('support : send() atteint, messages initiaux reçus par le lecteur', async () => {
        const docs = [{ message: 'hi', timestamp: new Date(5) }]
        const cursor = () => ({ sort() { return this }, project() { return this }, toArray: async () => docs })
        state.db = { collection: () => ({ find: cursor }) }
        await expect(settle(supportHandler(evt))).resolves.toBe('sent')
        await tick()
        const stream = state.streams[0]
        expect(stream.received).toHaveLength(1)
        expect(JSON.parse(stream.received[0]).type).toBe('initial')
    })
})
