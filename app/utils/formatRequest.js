import { MAX_SHEETS_PER_JOB } from '~~/shared/constants/payment.constants'

// Keep the full order, including per-file rotations, unchanged. Existing stock
// affects purchasing, never the number of new blanks a scenario can use.
export function formatRequest(body, { width, height }) {
    const request = JSON.parse(body)
    if (![width, height].every(n => Number.isFinite(n) && n > 0)
        || request.params.maxFill || request.params.sheets.some(s => s.shapeId)
        || request.files.some(f => f.ratio != null)
        || !request.files.some(f => Number(f.count) > 0)) throw new Error('Invalid comparison')
    const copies = request.files.reduce((sum, f) => sum + Number(f.count), 0)
    if (!Number.isSafeInteger(copies) || copies <= 0) throw new Error('Invalid quantity')
    const count = Math.min(MAX_SHEETS_PER_JOB, copies)
    Object.assign(request.params, { width, height, sheetCount: count, sheets: [{ width, height, count }] })
    return JSON.stringify(request)
}
