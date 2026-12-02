import { afterEach, describe, expect, it, vi } from 'vitest'
import { cachedReportTemplate, selectReportAccount, syncReportTemplate, saveReportTemplate } from '../composables/reportTemplate'
const model = { mode: 'advanced', branding: { company: 'A' } }

afterEach(() => {
    selectReportAccount(null)
    vi.unstubAllGlobals()
})

describe('device report template', () => {
    it('ignores legacy branding, keeps an explicit save and erases the private cache on logout', async () => {
        const disk = new Map([['nestorcut.reportBranding.v1', '{\"company\":\"old\"}']])
        vi.stubGlobal('localStorage', { getItem: (k) => disk.get(k), setItem: (k,v) => disk.set(k,v), removeItem: (k) => disk.delete(k) })
        let finish
        vi.stubGlobal('$fetch', vi.fn((_url, opts) => opts.method === 'PUT' ? Promise.resolve(model) : new Promise((ok) => { finish = ok })))
        selectReportAccount('a')
        const old = syncReportTemplate('a')
        expect(cachedReportTemplate('a')).toEqual({ mode: 'basic' })
        await saveReportTemplate('a', model)
        finish({ mode: 'basic' })
        await old
        expect(cachedReportTemplate('a')).toEqual(model)
        const unfinished = syncReportTemplate('a', true)
        selectReportAccount('b')
        finish(model)
        await unfinished
        expect(cachedReportTemplate('b')).toEqual({ mode: 'basic' })
        expect(disk.has('nestorcut.reportTemplate.v1.a')).toBe(false)
    })
})
