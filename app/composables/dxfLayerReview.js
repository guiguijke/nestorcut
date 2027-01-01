import { shallowRef } from 'vue'

// Requests live only during a local drop. No file or drawing goes into
// Nuxt's serialized state, analytics, project parameters or order payload.
const explicit = new WeakSet()
export function markLayerFile(file) {
    explicit.add(file)
}
export function isLayerFile(file) {
    return explicit.has(file)
}

// Each editor keeps its own queue. Hiding it leaves the dialog mounted,
// and aborting an import removes just that request, even during preparation.
export function createLayerReview() {
    const request = shallowRef(null)
    const queue = []
    function advance() {
        request.value = queue[0]?.request || null
    }
    function finish(entry, value) {
        if (queue[0] !== entry) return
        queue.shift()
        advance()
        entry.resolve(value)
    }
    function cancel(all = false) {
        if (all) {
            for (const entry of queue.splice(0)) entry.resolve(null)
            advance()
        } else if (queue.length && !request.value.busy) finish(queue[0], null)
    }
    function classic() {
        if (queue.length && !request.value.busy) finish(queue[0], { classic: true })
    }
    async function apply(roles) {
        const entry = queue[0]
        if (!entry || request.value.busy) return
        request.value = { ...entry.request, busy: true, error: null }
        try {
            const record = await entry.prepare(roles)
            finish(entry, { record })
        } catch (e) {
            if (queue[0] !== entry) return
            const reason = e?.message
            const error = reason === 'localImport.noParts' ? 'empty'
                : ['overlap', 'noCut', 'limit', 'outside'].includes(reason) ? reason : 'unsupported'
            request.value = { ...entry.request, error }
        }
    }

    async function review(file, bytes, prepare, signal) {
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
        const drawing = {
            name: file.name, layers: analysis?.layers || [], viewBox: analysis?.viewBox || '0 0 1 1',
            error: analysis ? null : error || 'unsupported', busy: false,
        }
        return new Promise(resolve => {
            const entry = { request: drawing, prepare, resolve(value) {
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
    return { request, review, apply, classic, cancel }
}
