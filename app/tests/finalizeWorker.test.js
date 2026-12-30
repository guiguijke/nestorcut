import { getEventListeners } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { assembleBrowserArtifacts } from '../composables/finalizeLocal'

vi.mock('../composables/finalizeLocal', () => ({ assembleBrowserArtifacts: vi.fn() }))

let finalize
const workers = []
class Finalizer extends EventTarget {
    constructor() { super(); workers.push(this) }
    terminate = vi.fn()
    postMessage = vi.fn(data => {
        this.data = structuredClone(data)
        // Simulate events already queued when the client terminates the worker.
        const { onmessage, onerror } = this
        this.reply = out => onmessage({ data: { id: data.id, ok: true, ...out } })
        this.fail = () => onerror({ message: 'worker crashed' })
    })
}

const args = { result: { alternatives: [{ seed: '10' }] }, payload: { requestedSpace: 2 } }
const valid = { placed: 14, alternatives: [{ dxfs: [{ content: 'verified' }] }] }
const tick = ms => vi.advanceTimersByTimeAsync(ms)

describe('Durée de vie des vérifications de coupe en worker', () => {
    beforeEach(async () => {
        vi.resetModules()
        finalize = (await import('../composables/finalizeClient')).assembleBrowserArtifactsOffThread
        vi.useFakeTimers()
        vi.stubGlobal('Worker', Finalizer)
        vi.spyOn(console, 'warn').mockImplementation(() => {})
        assembleBrowserArtifacts.mockReset()
        workers.length = 0
    })
    afterEach(async () => {
        await tick(600_000)
        vi.useRealTimers()
        vi.restoreAllMocks()
        vi.unstubAllGlobals()
    })

    it('détache messageerror à chaque utilisation, même sans propriété onmessageerror', async () => {
        const first = finalize(args)
        await tick(0)
        const [worker] = workers
        const listeners = () => getEventListeners(worker, 'messageerror')
        const firstListeners = listeners()
        worker.reply(valid)
        expect(await first).toMatchObject(valid)
        expect('onmessageerror' in worker).toBe(false)
        expect(firstListeners).toHaveLength(1)
        expect(listeners()).toHaveLength(0)

        const refused = { cutExportError: 'cut_geometry_unverified', alternatives: [] }
        assembleBrowserArtifacts.mockResolvedValueOnce(refused)
        const second = finalize(args)
        await tick(0)
        expect(workers).toHaveLength(1)
        expect(listeners()).toHaveLength(1)
        firstListeners[0](new Event('messageerror'))
        expect(worker.terminate).not.toHaveBeenCalled()
        worker.dispatchEvent(new Event('messageerror'))
        expect(listeners()).toHaveLength(0)
        expect(worker.terminate).toHaveBeenCalledOnce()
        expect(await second).toBe(refused)
        expect(assembleBrowserArtifacts).toHaveBeenCalledExactlyOnceWith(args)
        expect(vi.getTimerCount()).toBe(0)
    })

    it('annule une vérification muette sans interrompre une autre commande', async () => {
        let cancelled = false
        const first = finalize(args, { isCancelled: () => cancelled })
        await tick(0)
        const second = finalize({ ...args, jobSlug: 'other' })
        await tick(0)
        cancelled = true
        await tick(250)
        expect(workers[0].terminate).toHaveBeenCalledOnce()
        expect(await first).toEqual({ cancelled: true })
        workers[0].reply(valid)
        workers[0].fail()
        expect(workers[1].terminate).not.toHaveBeenCalled()
        workers[1].reply(valid)
        expect(await second).toMatchObject(valid)
        expect(assembleBrowserArtifacts).not.toHaveBeenCalled()
        await tick(60_000)
        expect(workers[1].terminate).toHaveBeenCalledOnce()
        expect(vi.getTimerCount()).toBe(0)
    })

    it('réessaie une seule fois après silence, sans accepter le premier retour tardif', async () => {
        const pending = finalize(args, { requested: 14 })
        await tick(60_000)
        expect(workers).toHaveLength(2)
        expect(workers[0].terminate).toHaveBeenCalledOnce()
        expect(workers[1].data).toMatchObject(args)
        workers[0].reply(valid)
        workers[0].fail()
        workers[1].reply({ allAlternativesInvalid: true, alternatives: [] })
        expect(await pending).toMatchObject({ allAlternativesInvalid: true })
        expect(assembleBrowserArtifacts).not.toHaveBeenCalled()
    })

    it('réutilise le worker après un refus de coupe et filtre les messages de la requête précédente', async () => {
        const pending = finalize(args, { requested: 14, fallbacks: [{ seed: '20' }] })
        await tick(0)
        const previousId = workers[0].data.id
        workers[0].reply({ cutExportError: 'cut_geometry_unverified', alternatives: [] })
        await tick(0)
        expect(workers).toHaveLength(1)
        expect(workers[0].data.result.alternatives).toEqual([{ seed: '20', rank: 0 }])
        workers[0].onmessage({ data: { id: previousId, ok: true, ...valid, placed: 42 } })
        workers[0].reply(valid)
        expect(await pending).toMatchObject(valid)
        expect(assembleBrowserArtifacts).not.toHaveBeenCalled()
        await tick(60_000)
        expect(workers[0].terminate).toHaveBeenCalledOnce()
        expect(vi.getTimerCount()).toBe(0)
    })

    it('borne la reprise même si les deux workers restent muets sur une grande série', async () => {
        const failure = vi.fn()
        const pending = finalize(args, { requested: 1200 }).catch(failure)
        await tick(60_000)
        expect(workers).toHaveLength(1)
        expect(workers[0].terminate).not.toHaveBeenCalled()
        await tick(540_000)
        expect(workers).toHaveLength(2)
        await pending
        expect(failure).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'finalize worker timeout' }))
        for (const worker of workers) expect(worker.terminate).toHaveBeenCalledOnce()
        expect(assembleBrowserArtifacts).not.toHaveBeenCalled()
        expect(vi.getTimerCount()).toBe(0)
    })

    it('rend la main au solveur si la tentative directe reste muette', async () => {
        const pending = finalize({ ...args, result: { directSeries: true } }, { requested: 1200 })
        await tick(300_000)
        expect(workers[0].terminate).toHaveBeenCalledOnce()
        expect(await pending).toEqual({ directSeriesUnavailable: true })
        expect(assembleBrowserArtifacts).not.toHaveBeenCalled()
        expect(workers).toHaveLength(1)
        expect(vi.getTimerCount()).toBe(0)
    })

    it('ne lance pas de troisième tentative si le worker de reprise tombe en erreur', async () => {
        const pending = finalize(args)
        await tick(60_000)
        expect(workers).toHaveLength(2)
        workers[1].fail()
        await expect(pending).rejects.toThrow('worker crashed')
        expect(assembleBrowserArtifacts).not.toHaveBeenCalled()
        expect(vi.getTimerCount()).toBe(0)
    })

    it('reprend le contrôle de coupe une fois après erreur et ignore le retour tardif', async () => {
        const refused = { cutExportError: 'cut_geometry_unverified', alternatives: [] }
        assembleBrowserArtifacts.mockResolvedValueOnce(refused)
        const pending = finalize(args)
        await tick(0)
        workers[0].fail()
        workers[0].reply(valid)
        expect(await pending).toBe(refused)
        expect(assembleBrowserArtifacts).toHaveBeenCalledExactlyOnceWith(args)
        expect(workers[0].terminate).toHaveBeenCalledOnce()
        expect(vi.getTimerCount()).toBe(0)
    })

    it('annule une reprise en attente sans export sur le fil principal', async () => {
        let cancelled = false
        const pending = finalize(args, { isCancelled: () => cancelled })
        await tick(60_000)
        expect(workers).toHaveLength(2)
        cancelled = true
        workers[1].fail()
        expect(await pending).toEqual({ cancelled: true })
        expect(assembleBrowserArtifacts).not.toHaveBeenCalled()
        expect(vi.getTimerCount()).toBe(0)
    })
})
