import { describe, expect, it, vi } from 'vitest'
import { crc32, deflateSync } from 'node:zlib'
import { normalizeReportTemplate, reportAccount } from '../utils/reportTemplate'
import './helpers/h3Shims'

function chunk(name, data) {
    const out = Buffer.alloc(12 + data.length)
    out.writeUInt32BE(data.length)
    out.write(name, 4)
    data.copy(out, 8)
    out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4)
    return out
}
function logo({ width = 2, data = Buffer.alloc(9), note = false } = {}) {
    const header = Buffer.alloc(13)
    header.writeUInt32BE(width); header.writeUInt32BE(1, 4)
    header[8] = 8; header[9] = 6
    const chunks = [Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header)]
    if (note) chunks.push(chunk('tEXt', Buffer.from('author')))
    chunks.push(chunk('IDAT', deflateSync(data)), chunk('IEND', Buffer.alloc(0)))
    return 'data:image/png;base64,' + Buffer.concat(chunks).toString('base64')
}
const advanced = (logo, fields = {}) => ({ mode: 'advanced', branding: { logo }, fields })

describe('account report template', () => {
    it('rejects stale reads and writes before accessing the other account', () => {
        vi.stubGlobal('getRequestHeader', (e, k) => e.headers[k])
        try {
            const event = { context: { auth: { userId: 'google:second' } }, headers: { 'x-report-account': 'google%3Afirst' } }
            expect(() => reportAccount(event)).toThrow(expect.objectContaining({ statusCode: 409 }))
            expect(reportAccount({ ...event, headers: { 'x-report-account': 'google%3Asecond' } })).toBe('google:second')
        } finally { vi.unstubAllGlobals() }
    })
    it('saves only the normalized fields and PNG pixels', () => {
        expect(normalizeReportTemplate({ ...advanced(logo({ note: true }), { client: ' A ' }), id: 'foreign' }))
            .toEqual({ mode: 'advanced', branding: { logo: logo(), company: '', line: '' },
                fields: { client: 'A', reference: '', material: '', comment: '' } })
        expect(normalizeReportTemplate({ mode: 'basic', fields: { client: 'A' } })).toEqual({ mode: 'basic' })
    })
    it('rejects invalid text, unsupported media, large dimensions and invalid scanlines', () => {
        for (const body of [advanced(null, { comment: 'x'.repeat(1001) }), advanced('data:image/svg+xml,test'),
            advanced(logo({ width: 9999 })), advanced(logo({ data: Buffer.alloc(10) })), advanced(logo({ data: Buffer.alloc(9, 8) }))]) {
            expect(() => normalizeReportTemplate(body)).toThrow()
        }
    })
})
