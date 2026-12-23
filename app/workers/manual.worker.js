import { validateManualPlan, optimizeManualPlan } from '../utils/manualPacking.js'

self.onmessage = ({ data: { id, plan, optimize } }) => {
    try {
        const candidate = optimize ? optimizeManualPlan(plan) : plan
        self.postMessage({ id, ...validateManualPlan(candidate), sheets: optimize ? candidate.sheets : null })
    } catch {
        self.postMessage({ id, ok: false, issues: [{ reason: 'invalid', keys: [] }] })
    }
}
