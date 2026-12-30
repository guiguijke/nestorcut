/**
 * P4 : lance assembleBrowserArtifacts dans un Web Worker.
 * Repli thread principal si Worker indisponible ou crash (tests, vieux
 * navigateurs) — même fonction, résultat bit-identique.
 */
let idle = null
let seq = 0

// Une requête par worker. Couper un travail bloqué ne doit jamais interrompre
// la finalisation d'un autre projet. Garder au plus un moteur chaud entre deux
// exports rapprochés, sans retenir les données du calcul précédent.
function takeWorker() {
    if (!idle) return new Worker(new URL('../workers/finalize.worker.js', import.meta.url), { type: 'module' })
    const { worker, timer } = idle
    clearTimeout(timer)
    idle = null
    return worker
}

function releaseWorker(worker, reusable) {
    worker.removeEventListener?.('messageerror', worker.onerror)
    worker.onmessage = worker.onerror = null
    if (!reusable || idle) {
        worker.terminate?.()
        return
    }
    const timer = setTimeout(() => {
        worker.terminate?.()
        idle = null
    }, 30_000)
    idle = { worker, timer }
}

function deadlineMs({ result, payload }, requested) {
    // Marge de démarrage et de finition par option (cf. localPool), puis
    // budget pour les exports en série et les contrôles des poses réelles.
    const alternatives = result?.alternatives || []
    let pieces = Number(requested) || 0
    if (!pieces) pieces = payload?.parts?.reduce((n, p) => n + (Number(p.count) || 0), 0) || 0
    for (const alt of alternatives) {
        const placed = alt.solution?.layouts?.reduce((n, l) => n + (l.placed_items?.length || 0), 0)
        if (placed > pieces) pieces = placed
    }
    return Math.min(240_000, 30_000 + Math.max(1, alternatives.length) * (16_000 + 50 * Math.max(0, pieces)))
}

function verifyInWorker(args, requested, isCancelled, remaining) {
    const timeout = Math.min(deadlineMs(args, requested), Math.ceil(remaining()))
    return new Promise(resolve => {
        const worker = takeWorker()
        const id = ++seq
        let settled = false
        const finish = out => {
            if (settled) return
            if (!out.cancelled && remaining() === 0) out = { timedOut: true }
            settled = true
            clearTimeout(timer)
            clearInterval(poll)
            releaseWorker(worker, out.ok)
            resolve(out)
        }
        const timer = setTimeout(() => finish({ timedOut: true }), timeout)
        const poll = isCancelled && setInterval(() => {
            if (isCancelled()) finish({ cancelled: true })
        }, 125)
        worker.onmessage = ({ data }) => {
            if (data?.id !== id) return
            const { id: _, ...out } = data
            finish(out)
        }
        worker.onerror = event => finish({ error: event.message || 'finalize worker error' })
        worker.addEventListener?.('messageerror', worker.onerror)
        try {
            worker.postMessage({ ...args, id })
        } catch (e) {
            finish({ error: e.message })
        }
    })
}

export async function assembleBrowserArtifactsOffThread(args, { fallbacks, requested, isCancelled, deadline } = {}) {
    if (isCancelled?.()) return { cancelled: true }
    const remaining = (args.result?.directSeries ? deadline?.searchMs : deadline?.finishMs) ?? (() => Infinity)
    const first = await assembleOnce(args, requested, isCancelled, remaining)
    if (first === null) {
        if (isCancelled?.()) return { cancelled: true }
        if (args.result?.directSeries) return { directSeriesUnavailable: true }
        throw new Error('finalize worker timeout')
    }
    if (first.cancelled || isCancelled?.()) return { cancelled: true }
    if (!fallbacks?.length || !(first.cutExportError === 'cut_geometry_unverified'
        || first.allAlternativesInvalid || first.placed < requested)) return first

    // Rerun the same assembly and cut checks, including on the main-thread
    // fallback. The losing walks are never posted to the server or stored.
    for (const alt of fallbacks) {
        if (isCancelled?.()) return { cancelled: true }
        const result = { ...args.result, alternatives: [{ ...alt, rank: 0 }] }
        // L'échec du seul repli, y compris un second silence du worker avant
        // l'échéance globale, conserve le premier verdict de coupe.
        const next = await assembleOnce({ ...args, result }, requested, isCancelled, remaining).catch(() => null)
        if (next === null) return isCancelled?.() ? { cancelled: true } : first
        if (next.cancelled || isCancelled?.()) return { cancelled: true }
        if (!next.cutExportError && !next.allAlternativesInvalid
            && next.placed === requested && next.alternatives?.length) return next
    }
    return first
}

// null est interne à la finition et signale l'épuisement du délai partagé.
async function assembleOnce(args, requested, isCancelled, remaining) {
    const nAlts = args.result?.alternatives?.length || 0
    // Un refus explicite constitue une réponse complète, même sans DXF.
    const usable = out => !nAlts || out.alternatives?.length > 0 || out.allAlternativesInvalid || out.cutExportError
    if (typeof Worker !== 'undefined') {
        for (let attempt = 0; attempt < 2; attempt++) {
            if (!remaining()) return null
            const out = await verifyInWorker(args, requested, isCancelled, remaining).catch(e => ({ error: e.message }))
            if (out.cancelled || isCancelled?.()) return { cancelled: true }
            if (out.ok && usable(out)) return out
            if (!remaining()) return null
            // Un échec du raccourci facultatif rend son budget au solveur.
            if (args.result?.directSeries) return { directSeriesUnavailable: true }
            const error = out.timedOut ? 'finalize worker timeout' : out.error || 'invalid finalize response'
            // Après un silence, répéter uniquement en worker pour pouvoir
            // interrompre aussi le second essai. Le registre traite l'échec.
            if (attempt) throw new Error(error)
            console.warn('[local] finalize worker:', error)
            if (!out.timedOut) break
        }
    }
    if (!remaining()) return null
    const { assembleBrowserArtifacts } = await import('./finalizeLocal')
    if (isCancelled?.()) return { cancelled: true }
    if (!remaining()) return null
    const out = await assembleBrowserArtifacts(args)
    return remaining() ? out : null
}
