import { prepareOfflineReport } from './reportTemplate'
import { computePolicy } from '../utils/computePolicy.js'
/**
 * Phase 2 (flag-gated internal QA — NOT a privacy feature): drives a local
 * (browser) solve for a job the Python worker prepared. DXF/SVG parsing and
 * the instance building stay SERVER-side; only the SOLVE runs in the
 * browser. Everything here is inert when the flag is off.
 *
 * Flow: fetch the prepared payload -> run the engine Web Worker -> POST the
 * alternatives to local-result (or report failure to local-fail, which
 * refunds the consumed quota — same semantics as worker_common/refund.py).
 */

import { engineSendOf, withSwappedCutoff } from '../utils/sheetHull'

export function isLocalComputeEnabled() {
    // P4 : le worker de finalisation importe geometryClient → ici. Pas de
    // Nuxt dans un Worker : absence de useRuntimeConfig = chemin local ON
    // (on n'arrive dans ce worker que pour un job THIS DEVICE).
    try {
        if (typeof useRuntimeConfig !== 'function') return true
        return computePolicy(useRuntimeConfig().public).compute
    } catch {
        return true
    }
}

// One engine worker per tab, reused across local jobs (the WASM module
// stays loaded — the spike measured ~1.6 ms compile, the reuse is free).
let engineWorker = null
const pending = new Map()
// J-084 : callbacks de frames live (vue live navigateur), par job.
const liveHandlers = new Map()

function getWorker() {
    if (engineWorker) return engineWorker
    prepareOfflineReport()
    engineWorker = new Worker('/workers/engine.worker.js', { type: 'module' })
    engineWorker.onmessage = (event) => {
        const { jobSlug, live, ...rest } = event.data || {}
        // Frame intermédiaire (J-084) : routée au handler live SANS régler
        // la promesse — le solve n'est pas terminé.
        if (live) {
            liveHandlers.get(jobSlug)?.(live)
            return
        }
        liveHandlers.delete(jobSlug)
        const settle = pending.get(jobSlug)
        if (settle) {
            pending.delete(jobSlug)
            settle(rest)
        }
    }
    engineWorker.onerror = (event) => {
        // A worker-level crash rejects every pending job (no page crash).
        for (const [, settle] of pending) settle({ ok: false, error: event.message || 'worker error' })
        pending.clear()
        liveHandlers.clear()
        engineWorker?.terminate()
        engineWorker = null
    }
    return engineWorker
}

/** Frames de la tôle pour la vue live : SPP = bande unique, BPP = bboxes
 * des bins. LiveNestingView dessine `sheets[0]` et filtre via fitsSheet.
 * Distance au bord réglée : les VRAIES tôles (`sheetFrames`, miroir de
 * localPool.liveSheets). */
function liveSheets(payload) {
    const frames = payload?.sheetFrames
    if (Number(payload?.edgeShift) && Array.isArray(frames) && frames.length) {
        return frames.map((f) => [Number(f?.width) || 0, Number(f?.height) || 0])
    }
    const instance = payload?.instance || {}
    if (Array.isArray(instance.bins) && instance.bins.length) {
        return instance.bins.map((b) => {
            let w = 0
            let h = 0
            for (const [x, y] of b?.shape?.data?.outer || []) {
                w = Math.max(w, x)
                h = Math.max(h, y)
            }
            return [w, h]
        })
    }
    return [[
        Number(payload?.engineConfig?.max_strip_width) || 0,
        Number(instance.strip_height) || 0,
    ]]
}

export function runInWorker(jobSlug, payload, { onLive } = {}) {
    return new Promise((resolve) => {
        pending.set(jobSlug, resolve)
        const sheets = liveSheets(payload)
        const isSpp = !Array.isArray(payload?.instance?.bins)
        if (onLive) {
            liveHandlers.set(jobSlug, (evt) => onLive({ ...evt, sheets, isSpp }))
        }
        const send = engineSendOf(payload)
        getWorker().postMessage({
            jobSlug,
            // Tôle concave : enveloppe + poches (sheetHull.js), sinon payload.instance lui-même.
            instance: send.instance,
            // Tôle importée : finition de tôle partielle éteinte aussi sur ce
            // chemin mono-walk (le builder l'a déjà éteinte ; garde si un
            // payload arrive d'ailleurs). Inchangé pour un job rectangulaire.
            engineConfig: withSwappedCutoff(Array.isArray(payload?.shapedSheets) && payload.shapedSheets.length
                ? { ...payload.engineConfig, finish_partial_sheet: false }
                : payload.engineConfig, send.swapped),
            seed: payload.engineConfig?.prng_seed ?? '0',
            live: Boolean(onLive),
        })
    })
}
