import { shallowRef } from 'vue'

// Requests live only during a local drop. No file or drawing goes into
// Nuxt's serialized state, analytics, project parameters or order payload.
const explicit = new WeakSet()
export const layerReview = shallowRef(null)
export function markLayerFile(file) {
    explicit.add(file)
}
export function isLayerFile(file) {
    return explicit.has(file)
}

const queue = []
function advance() {
    layerReview.value = queue[0]?.request || null
}
function finish(entry, value) {
    if (queue[0] !== entry) return
    queue.shift()
    advance()
    entry.resolve(value)
}
export function cancelLayerReview(all = false) {
    if (all) {
        for (const entry of queue.splice(0)) entry.resolve(null)
        advance()
    } else if (queue.length && !layerReview.value.busy) finish(queue[0], null)
}
export function useClassicImport() {
    if (queue.length && !layerReview.value.busy) finish(queue[0], { classic: true })
}
export async function applyLayerReview(roles) {
    const entry = queue[0]
    if (!entry || layerReview.value.busy) return
    layerReview.value = { ...entry.request, busy: true, error: null }
    try {
        const record = await entry.prepare(roles)
        finish(entry, { record })
    } catch (e) {
        if (queue[0] !== entry) return
        const reason = e?.message
        const error = reason === 'localImport.noParts' ? 'empty'
            : ['overlap', 'noCut', 'limit', 'outside'].includes(reason) ? reason : 'unsupported'
        layerReview.value = { ...entry.request, error }
    }
}

export async function reviewLayers(file, bytes, prepare, signal) {
    const { analyzeLayers } = await import('../utils/dxfLayers')
    if (signal?.aborted) return null
    const forced = explicit.has(file)
    let analysis, error = null
    try { analysis = analyzeLayers(bytes) } catch (e) {
        error = e?.message === 'limit' ? 'limit' : 'unsupported'
    }
    // Avoid interrupting ordinary single-layer drawings and unclassified
    // batches. "Calques DXF" also opens the chooser for unnamed layers.
    if (!forced && !analysis?.layers.some(l => l.role !== 'cut')) return { classic: true }
    const request = {
        name: file.name, layers: analysis?.layers || [], viewBox: analysis?.viewBox || '0 0 1 1',
        error: analysis ? null : error || 'unsupported', busy: false,
    }
    return new Promise(resolve => {
        const entry = { request, prepare, resolve(value) {
            signal?.removeEventListener('abort', cancel)
            resolve(value)
        } }
        function cancel() {
            const index = queue.indexOf(entry)
            if (index < 0) return
            queue.splice(index, 1)
            if (index === 0) advance()
            entry.resolve(null)
        }
        signal?.addEventListener('abort', cancel, { once: true })
        queue.push(entry)
        if (queue.length === 1) advance()
    })
}
