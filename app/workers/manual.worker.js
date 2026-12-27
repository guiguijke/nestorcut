import { validateManualPlan, optimizeManualPlan, editManualPlan } from '../utils/manualPacking.js'

self.onmessage = ({ data: { id, plan, optimize, action } }) => {
    try {
        if (action) {
            const candidate = editManualPlan(plan, action)
            self.postMessage(candidate
                ? { id, ok: true, sheets: candidate.sheets, issues: [] }
                : { id, ok: false, issues: [{ reason: 'invalid', keys: [action.key] }] })
            return
        }
        const candidate = optimize ? optimizeManualPlan(plan) : plan
        self.postMessage({ id, ...validateManualPlan(candidate), sheets: optimize ? candidate.sheets : null })
    } catch {
        self.postMessage({ id, ok: false, issues: [{ reason: 'invalid', keys: [] }] })
    }
}
