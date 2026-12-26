import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Le registre est un singleton module-level : réimport forcé par test pour
// isoler l'état (vi.resetModules + import dynamique).
async function freshRegistry(run, cancel) {
    vi.resetModules()
    const mod = await import('../composables/localSolverRegistry')
    mod.configureSolver({
        run: run || (async () => ({ ok: true })),
        cancel: cancel || (async () => {}),
    })
    return mod
}

const job = (slug, itemMap = []) => ({ slug, itemMap })

describe('localSolverRegistry — navigation isolée, file tier, idempotence', () => {
    beforeEach(() => { vi.resetModules() })
    afterEach(() => { vi.restoreAllMocks() })

    it('une finalisation tardive ne rouvre pas une commande annulée', async () => {
        let complete
        const mod = await freshRegistry(async (_, { onLive, isCancelled }) => {
            onLive({ stage: 'finalizing' })
            await new Promise(resolve => { complete = resolve })
            expect(isCancelled()).toBe(true)
            onLive({ stage: 'finalizing' })
            return { ok: true }
        })
        mod.ensureJob(job('j1'), { projectSlug: 'p1', maxConcurrent: 1 })
        await mod.cancelJob('j1')
        complete()
        await new Promise(resolve => setTimeout(resolve, 0))
        expect(mod.progressFor('p1')).toMatchObject({ phase: 'cancelled', result: null })
    })

    it('ensureJob est idempotent : re-navigation/refresh ne relance PAS', async () => {
        let runs = 0
        const mod = await freshRegistry(async () => { runs += 1; await new Promise(r => setTimeout(r, 20)); return { ok: true } })
        mod.ensureJob(job('j1'), { projectSlug: 'p1', maxConcurrent: 1 })
        mod.ensureJob(job('j1'), { projectSlug: 'p1', maxConcurrent: 1 })
        mod.ensureJob(job('j1'), { projectSlug: 'p1', maxConcurrent: 1 })
        await new Promise(r => setTimeout(r, 60))
        expect(runs).toBe(1)
    })

    // Lot E0 : sans cette transmission, un refus de géométrie sur un job
    // PRÉPARÉ PAR LE SERVEUR (compte Free, projet serveur) retomberait sur
    // « le calcul s'est arrêté de façon inattendue » : le runner n'aurait
    // aucun moyen de nommer la pièce.
    it('transmet l’itemMap du document job au runner, et le { slug, part } du refus à la page', async () => {
        const seen = []
        const mod = await freshRegistry(async (slug, opts) => {
            seen.push(opts?.itemMap)
            return { ok: false, error: 'item_geometry', geom: { slug: 'f1', part: 11 } }
        })
        const map = [{ id: 7, slug: 'f1', part: 11 }]
        mod.ensureJob(job('jg', map), { projectSlug: 'pg', maxConcurrent: 1 })
        await new Promise(r => setTimeout(r, 40))
        expect(seen).toEqual([map])
        const p = mod.progressFor('pg')
        expect(p.phase).toBe('error')
        expect(p.error).toBe('item_geometry')
        expect(p.geom).toEqual({ slug: 'f1', part: 11 })
    })

    it('cap 1 : le 2e projet attend en file, démarre à la fin du 1er', async () => {
        const started = []
        let release
        const gate = new Promise(r => { release = r })
        const mod = await freshRegistry(async (slug) => {
            started.push(slug)
            if (slug === 'j1') await gate
            return { ok: true }
        })
        mod.ensureJob(job('j1'), { projectSlug: 'p1', maxConcurrent: 1 })
        mod.ensureJob(job('j2'), { projectSlug: 'p2', maxConcurrent: 1 })
        await new Promise(r => setTimeout(r, 10))
        expect(started).toEqual(['j1']) // j2 en file
        expect(mod.progressFor('p2').phase).toBe('queued')
        release()
        await new Promise(r => setTimeout(r, 20))
        expect(started).toEqual(['j1', 'j2']) // démarre après
    })

    it('cap 3 (Pro) : deux projets tournent en parallèle', async () => {
        const started = []
        let release
        const gate = new Promise(r => { release = r })
        const mod = await freshRegistry(async (slug) => { started.push(slug); await gate; return { ok: true } })
        mod.ensureJob(job('j1'), { projectSlug: 'p1', maxConcurrent: 3 })
        mod.ensureJob(job('j2'), { projectSlug: 'p2', maxConcurrent: 3 })
        await new Promise(r => setTimeout(r, 10))
        expect(started.sort()).toEqual(['j1', 'j2'])
        release()
        await new Promise(r => setTimeout(r, 20))
    })

    it('cancelJob retire le job de la file et marque cancelled', async () => {
        let release
        const gate = new Promise(r => { release = r })
        const cancelled = []
        const mod = await freshRegistry(
            async () => { await gate; return { ok: true } },
            async (slug) => { cancelled.push(slug) },
        )
        mod.ensureJob(job('j1'), { projectSlug: 'p1', maxConcurrent: 1 })
        mod.ensureJob(job('j2'), { projectSlug: 'p2', maxConcurrent: 1 })
        await mod.cancelJob('j2')
        expect(cancelled).toEqual(['j2'])
        release()
        await new Promise(r => setTimeout(r, 20))
        expect(mod.progressFor('p2').phase).toBe('cancelled')
    })

    it('la progression vit dans le registre (frame, zone) — survit à la page', async () => {
        const mod = await freshRegistry(async (slug, { onLive }) => {
            onLive({ type: 'evals', evals: 42 })
            onLive({ type: 'zone', zone: 'B', attempt: 2, attempts: 3 })
            onLive({ feasible: true, items: [], walks: 4 })
            return { ok: true, liveLayout: { stage: 'final' }, itemMap: [] }
        })
        mod.ensureJob(job('j1', [{ id: 0 }]), { projectSlug: 'p1', maxConcurrent: 1 })
        await new Promise(r => setTimeout(r, 20))
        const p = mod.progressFor('p1')
        expect(p.phase).toBe('done')
        expect(p.evals).toBe(42)
        expect(p.zone.zone).toBe('B')
        expect(p.walks).toBe(4)
        expect(p.itemMap).toEqual([{ id: 0 }])
        expect(p.result.liveLayout.stage).toBe('final')
    })

    it('onLive garde la meilleure frame, pas la dernière (pire −X)', async () => {
        const mod = await freshRegistry(async (_slug, { onLive }) => {
            onLive({ feasible: true, strip_width: 700, density: 0.8, items: [1] })
            onLive({ feasible: true, strip_width: 900, density: 0.5, items: [1] })
            return { ok: true }
        })
        mod.ensureJob(job('j1'), { projectSlug: 'pA', maxConcurrent: 1 })
        await new Promise((r) => setTimeout(r, 30))
        expect(mod.progressFor('pA').frame.strip_width).toBe(700)
    })

    it('re-subscribe depuis un autre projet ne vole pas le projectSlug', async () => {
        let release
        const gate = new Promise((r) => { release = r })
        const mod = await freshRegistry(async () => { await gate; return { ok: true } })
        mod.ensureJob(job('j1'), { projectSlug: 'pA', maxConcurrent: 1 })
        await new Promise((r) => setTimeout(r, 10))
        expect(mod.progressFor('pA').phase).toBe('running')
        expect(mod.hasActiveJob('pA')).toBe(true)
        expect(mod.hasActiveJob('pB')).toBe(false)
        mod.ensureJob(job('j1'), { projectSlug: 'pB', maxConcurrent: 1 })
        expect(mod.progressFor('pA').phase).toBe('running')
        expect(mod.progressFor('pB')).toBe(null)
        expect(mod.hasActiveJob('pA')).toBe(true)
        expect(mod.hasActiveJob('pB')).toBe(false)
        expect(mod.activeJobs().map((j) => j.projectSlug)).toEqual(['pA'])
        release()
        await new Promise((r) => setTimeout(r, 20))
    })

    it('un job annulé en file ne démarre jamais', async () => {
        const started = []
        let release
        const gate = new Promise(r => { release = r })
        const mod = await freshRegistry(async (slug) => { started.push(slug); if (slug === 'j1') await gate; return { ok: true } })
        mod.ensureJob(job('j1'), { projectSlug: 'p1', maxConcurrent: 1 })
        mod.ensureJob(job('j2'), { projectSlug: 'p2', maxConcurrent: 1 })
        await mod.cancelJob('j2')
        release()
        await new Promise(r => setTimeout(r, 20))
        expect(started).toEqual(['j1'])
    })

    it('re-file d\'un job en ERREUR : phase remise à queued, un seul run en plus (verrou R-5)', async () => {
        let runs = 0
        const mod = await freshRegistry(async () => {
            runs += 1
            return runs === 1 ? { ok: false, error: 'payload_timeout' } : { ok: true }
        })
        mod.ensureJob(job('j1'), { projectSlug: 'p1', maxConcurrent: 1 })
        await new Promise(r => setTimeout(r, 20))
        expect(mod.progressFor('p1').phase).toBe('error')
        // Double re-file (re-navigation pendant qu'un autre job tient le
        // slot) : l'entrée doit repasser queued UNE fois — pas deux entrées
        // en file → pas de double run du même slug.
        mod.ensureJob(job('j1'), { projectSlug: 'p1', maxConcurrent: 1 })
        mod.ensureJob(job('j1'), { projectSlug: 'p1', maxConcurrent: 1 })
        await new Promise(r => setTimeout(r, 30))
        expect(runs).toBe(2)
        expect(mod.progressFor('p1').phase).toBe('done')
    })

    it('champion registre : fenêtre phase 2 SPP (+1 mm, hauteur plus basse) remplace (verrou R-6)', async () => {
        const frames = [
            { feasible: true, isSpp: true, sheets: [[3000, 1000]], strip_width: 700, used_height: 1900, items: [1] },
            { feasible: true, isSpp: true, sheets: [[3000, 1000]], strip_width: 701, used_height: 1500, items: [1] },
        ]
        const mod = await freshRegistry(async (_slug, { onLive }) => {
            frames.forEach((f) => onLive(f))
            return { ok: true }
        })
        mod.ensureJob(job('j1'), { projectSlug: 'pA', maxConcurrent: 1 })
        await new Promise((r) => setTimeout(r, 30))
        // L'ancien comparateur (égalité stricte sur strip_width) rejetait la
        // frame phase 2 et la vue live restait figée sur le layout phase 1.
        expect(mod.progressFor('pA').frame.used_height).toBe(1500)
    })

    it('champion registre : BPP à l\'égalité parfaite, la frame fraîche remplace (verrou R-6)', async () => {
        const mk = (i) => ({ feasible: true, isSpp: false, bins: 2, remnant: 400, items: [i] })
        const seen = []
        const mod = await freshRegistry(async (_slug, { onLive }) => {
            onLive(mk(1)); onLive(mk(2)); seen.push('sent')
            return { ok: true }
        })
        mod.ensureJob(job('j1'), { projectSlug: 'pA', maxConcurrent: 1 })
        await new Promise((r) => setTimeout(r, 30))
        expect(mod.progressFor('pA').frame.items).toEqual([2])
    })

    // C31 (lot 3) : la frame stage 'final' (alternative rang 0 post-pass)
    // est LA conclusion — elle remplace le champion même si une frame
    // moteur brute semble mieux classée (bins moindre ici).
    it('P4 : phase finalizing est active (hasActiveJob, pas de re-run)', async () => {
        let release
        const gate = new Promise((r) => { release = r })
        const mod = await freshRegistry(async (_slug, { onLive }) => {
            onLive({ feasible: true, strip_width: 600, items: [1] })
            onLive({ stage: 'finalizing' })
            await gate
            return { ok: true }
        })
        mod.ensureJob(job('j1'), { projectSlug: 'pA', maxConcurrent: 1 })
        await new Promise((r) => setTimeout(r, 20))
        expect(mod.progressFor('pA').phase).toBe('finalizing')
        expect(mod.hasActiveJob('pA')).toBe(true)
        mod.ensureJob(job('j1'), { projectSlug: 'pA', maxConcurrent: 1 })
        release()
        await new Promise((r) => setTimeout(r, 20))
        expect(mod.progressFor('pA').phase).toBe('done')
    })

    it('champion registre : stage final remplace toujours (verrou C31)', async () => {
        const champ = { feasible: true, isSpp: false, bins: 1, remnant: 900, items: [1] }
        const final = { stage: 'final', feasible: true, isSpp: false, bins: 2, remnant: null, items: [1, 2] }
        const mod = await freshRegistry(async (_slug, { onLive }) => {
            onLive(champ)
            onLive(final)
            return { ok: true }
        })
        mod.ensureJob(job('j1'), { projectSlug: 'pA', maxConcurrent: 1 })
        await new Promise((r) => setTimeout(r, 30))
        expect(mod.progressFor('pA').frame.stage).toBe('final')
        expect(mod.progressFor('pA').frame.items).toEqual([1, 2])
    })
})

describe('localSolverRegistry — exception non gérée du solve', () => {
    beforeEach(() => { vi.resetModules() })
    afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.doUnmock('../composables/localJobPrivate') })

    it('le runner réel poste local-fail (crash + détail) au lieu de laisser le job awaiting_local', async () => {
        const calls = []
        vi.stubGlobal('$fetch', vi.fn(async (url, opts) => { calls.push({ url, body: opts?.body }); return { ok: true } }))
        vi.doMock('../composables/localJobPrivate', () => ({
            runLocalJobPrivate: async () => { throw new Error('network down') },
        }))
        const mod = await import('../composables/localSolverRegistry')
        mod.ensureJob(job('jx'), { projectSlug: 'p1', maxConcurrent: 1 })
        await new Promise(r => setTimeout(r, 30))
        expect(calls).toEqual([{
            url: '/api/results/jx/local-fail',
            body: { error: 'crash', detail: 'network down' },
        }])
        expect(mod.progressFor('p1')).toMatchObject({ phase: 'error', error: 'crash' })
    })
})

// Remplissage maximum : la progression n'est jamais une image, et une image finale à
// moins de lots ne remplace pas celle qui en a plus (piège 7 : l'écran ne recule pas).
describe('localSolverRegistry : remplissage maximum', () => {
    const lotsFrame = (lots, bias = 'left') => ({
        type: 'layout', stage: 'final', feasible: true, isSpp: false, bins: 1, lots, bias, sheets: [[1000, 2000]], items: [[0, 0, 0, 1, 1]],
    })

    it('un événement de progression est gardé à part : il n\'est jamais la frame', async () => {
        let emit
        const mod = await freshRegistry(async (slug, opts) => {
            emit = opts.onLive
            opts.onLive({ type: 'progress', stage: 'maxfill', lots: 54, cible: 62, phase: 'search' })
            await new Promise((r) => setTimeout(r, 30))
            return { ok: true }
        })
        mod.ensureJob(job('jm'), { projectSlug: 'pm', maxConcurrent: 1 })
        await new Promise((r) => setTimeout(r, 10))
        const p = mod.progressFor('pm')
        expect(p.frame).toBeNull()
        expect(p.maxFill).toEqual({ lots: 54, cible: 62, phase: 'search' })
        emit({ type: 'progress', stage: 'maxfill', lots: 58, cible: null, phase: 'topup' })
        expect(mod.progressFor('pm').maxFill).toEqual({ lots: 58, cible: null, phase: 'topup' })
        await new Promise((r) => setTimeout(r, 40))
    })

    it("la ligne du remplissage maximum disparaît à la finalisation", async () => {
        let emit
        let release
        const gate = new Promise((r) => { release = r })
        const mod = await freshRegistry(async (slug, opts) => {
            emit = opts.onLive
            await gate
            return { ok: true }
        })
        mod.ensureJob(job('jf'), { projectSlug: 'pf', maxConcurrent: 1 })
        await new Promise((r) => setTimeout(r, 10))
        emit({ type: 'progress', stage: 'maxfill', lots: 60, cible: 61, phase: 'search' })
        expect(mod.progressFor('pf').maxFill).toMatchObject({ lots: 60, cible: 61 })
        emit({ type: 'layout', stage: 'finalizing' })
        expect(mod.progressFor('pf').maxFill).toBeNull()
        release()
        await new Promise((r) => setTimeout(r, 20))
    })

    it('trous remplis par gabarits (holesLive) : gardé jusqu\'à la fin du job, absent sinon', async () => {
        let emit
        let release
        const gate = new Promise((r) => { release = r })
        const mod = await freshRegistry(async (slug, opts) => {
            emit = opts.onLive
            await gate
            return { ok: true }
        })
        mod.ensureJob(job('jh'), { projectSlug: 'ph', maxConcurrent: 1 })
        await new Promise((r) => setTimeout(r, 10))
        expect(mod.progressFor('ph').holesLive).toBe(false)
        emit({ type: 'progress', stage: 'maxfill', lots: 10, cible: 12, phase: 'search' })
        expect(mod.progressFor('ph').holesLive).toBe(false)
        emit({ type: 'layout', stage: 'explore', items: [[0, 0, 0, 0, 0]], holesLive: true })
        expect(mod.progressFor('ph').holesLive).toBe(true)
        emit({ type: 'progress', stage: 'maxfill', lots: 12, cible: 13, phase: 'search' })
        expect(mod.progressFor('ph').maxFill).toEqual({ lots: 12, cible: 13, phase: 'search' })
        emit({ type: 'layout', stage: 'finalizing' })
        expect(mod.progressFor('ph').holesLive).toBe(true)
        release()
        await new Promise((r) => setTimeout(r, 20))
    })

    it('une image finale à moins de lots ne remplace pas la meilleure', async () => {
        let emit
        let release
        const gate = new Promise((r) => { release = r })
        const mod = await freshRegistry(async (slug, opts) => {
            emit = opts.onLive
            await gate
            return { ok: true }
        })
        mod.ensureJob(job('jl'), { projectSlug: 'pl', maxConcurrent: 1 })
        await new Promise((r) => setTimeout(r, 10))
        emit(lotsFrame(60, 'bottom'))
        // Le sens `left` n'a encore aucune image : la sienne passe, sous la meilleure globale,
        // pour que sa carte la montre.
        emit(lotsFrame(54, 'left'))
        expect(mod.progressFor('pl').frame).toMatchObject({ lots: 54, bias: 'left' })
        // Mais une image qui ne bat pas celle de son propre sens est ignorée.
        emit(lotsFrame(50, 'left'))
        expect(mod.progressFor('pl').frame.lots).toBe(54)
        emit(lotsFrame(61, 'balanced'))
        expect(mod.progressFor('pl').frame.lots).toBe(61)
        // Une image finale sans lots (job ordinaire) remplace toujours : le comportement d'avant.
        emit({ ...lotsFrame(0), lots: undefined, stage: 'final' })
        expect(mod.progressFor('pl').frame.lots).toBeUndefined()
        release()
        await new Promise((r) => setTimeout(r, 20))
    })
})
