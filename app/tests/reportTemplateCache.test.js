import { afterEach, describe, expect, it, vi } from 'vitest'
import { cachedReportTemplate, selectReportAccount, syncReportTemplate, saveReportTemplate, reportStorageChanged } from '../composables/reportTemplate'
const model = { mode: 'advanced', branding: { company: 'A' } }

afterEach(() => {
    selectReportAccount(null)
    vi.unstubAllGlobals()
})

describe('device report template', () => {
    it('clears a hot tab when its offline peer removes the active account marker', async () => {
        vi.stubGlobal('$fetch', vi.fn().mockResolvedValue(model))
        selectReportAccount('first')
        await syncReportTemplate('first')
        reportStorageChanged({ key: 'nestorcut.reportTemplate.active', newValue: null })
        expect(cachedReportTemplate('first')).toEqual({ mode: 'basic' })
    })

    it('invalidates an old tab when its cookie now belongs to another account', async () => {
        const fetcher = vi.fn()
            .mockResolvedValueOnce(model)
            .mockRejectedValueOnce({ response: { status: 409 } })
        vi.stubGlobal('$fetch', fetcher)
        selectReportAccount('first')
        await syncReportTemplate('first')
        await expect(saveReportTemplate('first', model)).rejects.toMatchObject({ response: { status: 409 } })
        expect(cachedReportTemplate('first')).toEqual({ mode: 'basic' })
        expect(fetcher.mock.calls.every(([, options]) => options.headers['x-report-account'] === 'first')).toBe(true)
    })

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
