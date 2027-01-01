import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive, ref } from 'vue'
import { API_ROUTES } from '../composables/apiRoutes'
import { processingType } from '../../constants/files.constants'

const path = slug => API_ROUTES.PROJECT(slug)
const file = slug => ({ slug, name: slug + '.dxf', processingStatus: processingType.done, parts: [{ width: 10, height: 10 }] })
const data = slug => ({ name: slug, slug, files: [file(slug + '-drawing')] })
const open = (store, slug) => store.actions.getProject(path(slug))

describe('one file store per open project', () => {
    let panel, home, account, page
    beforeEach(async () => {
        vi.useFakeTimers()
        vi.resetModules()
        account = reactive({ user: { id: 'alice' } })
        page = new EventTarget()
        const memory = new Map()
        vi.stubGlobal('window', page)
        vi.stubGlobal('sessionStorage', {
            getItem: key => memory.get(key) ?? null,
            setItem: (key, value) => memory.set(key, String(value)),
        })
        vi.stubGlobal('ref', ref)
        vi.stubGlobal('globalStore', { actions: { getProjects: vi.fn(), setModalNestData: vi.fn() } })
        vi.stubGlobal('authStore', { getters: account })
        vi.stubGlobal('navigateTo', vi.fn())
        vi.stubGlobal('$fetch', vi.fn(async url => data(url.split('/').pop())))
        vi.doMock('~/composables/useUnit', () => ({ getUnitState: () => 'mm' }))
        const stores = await import('../composables/files')
        panel = stores.createProjectFilesStore
        home = stores.filesStore
    })
    afterEach(() => {
        vi.useRealTimers()
        vi.doUnmock('~/composables/useUnit')
        vi.doUnmock('~/composables/sheetcamJobImport')
        vi.doUnmock('~/composables/localImport')
        vi.doUnmock('~/composables/localFilesStore')
        vi.unstubAllGlobals()
    })

    it('keeps A and B edits, previews, snapshots and refreshes independent', async () => {
        const a = panel(), b = panel()
        await Promise.all([open(a, 'a'), open(b, 'b')])
        a.actions.updateCount(12, 0)
        b.actions.updateCount(34, 0)
        a.actions.updateRotation('[90]', 0)
        a.actions.updateSheet(0, { width: '707' })
        b.actions.updateEdgeDistance('5')
        await open(b, 'b')
        expect(home.getters.projectSlug).toBeNull()
        expect(a.getters.projectFiles[0]).toMatchObject({ slug: 'a-drawing', count: 12, rotation: '[90]' })
        expect(a.getters.params.edgeDistance).toBe('')
        expect(b.getters.projectFiles[0]).toMatchObject({ slug: 'b-drawing', count: 34, rotation: null })
        expect(b.getters.params.sheets[0].width).toBe('1000')
        const { useAdvancedImport } = await import('../composables/advancedImport')
        useAdvancedImport(a).openFicheScale({ slug: 'a-drawing', parts: [] })
        expect(useAdvancedImport(b).preview.pending).toHaveLength(0)
        expect(useAdvancedImport(a).preview.pending[0].ficheSlug).toBe('a-drawing')
        a.dispose()
        a.actions.updateCount(99, 0)
        page.dispatchEvent(new Event('pagehide'))
        await vi.advanceTimersByTimeAsync(1000)
        const reopened = panel()
        await open(reopened, 'a')
        expect(reopened.getters.params.sheets[0].width).toBe('707')
        expect(reopened.getters.filesCount).toBe(12)
        expect(b.getters.params.edgeDistance).toBe('5')
        expect(b.getters.filesCount).toBe(34)
        b.dispose()
        reopened.dispose()
    })

    it('hands off two pending drops and a restored snapshot from home independently', async () => {
        const a = panel(), b = panel()
        const first = [new File(['a'], 'a.dxf')], second = [new File(['b'], 'b.dxf')]
        home.actions.setPendingLocalFiles(first, 'a', 'alice')
        home.actions.setPendingLocalFiles(second, 'b', 'alice')
        home.actions.seedProjectSnapshot(path('a'), { params: { sheets: [{ width: '440', height: '500', count: '1' }] } })
        await open(b, 'b')
        expect(b.actions.consumePendingLocalFiles('b', true).files).toBe(second)
        expect(b.actions.consumePendingLocalFiles('a', true)).toBeNull()
        await open(a, 'a')
        expect(a.actions.consumePendingLocalFiles('a', true).files).toBe(first)
        expect(a.actions.consumePendingLocalFiles('a', true)).toBeNull()
        expect(a.getters.params.sheets[0].width).toBe('440')
        a.dispose()
        b.dispose()
    })

    it('never restores another account’s settings, even at the same path', async () => {
        const a = panel()
        await open(a, 'demo')
        a.actions.updateCount(77, 0)
        await vi.advanceTimersByTimeAsync(700)
        account.user = { id: 'bob' }
        a.dispose()
        const b = panel()
        await open(b, 'demo')
        expect(b.getters.filesCount).toBe(1)
        b.dispose()
    })

    it('keeps the submitted job attached to its editor if the user switches during the POST', async () => {
        let current = 'a'
        const a = panel({ isActive: () => current === 'a' }), b = panel({ isActive: () => current === 'b' })
        vi.doMock('~/composables/localFilesStore', () => ({ listLocalFiles: async () => [file('local')] }))
        vi.doMock('~/composables/localImport', () => ({ localRecordToUiFile: f => f }))
        $fetch.mockResolvedValueOnce({ slug: 'a', local: true })
        await open(a, 'a')
        await open(b, 'b')
        let complete
        $fetch.mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
        const running = a.actions.nest('a')
        expect(a.getters.nestBusy).toBe(true)
        current = 'b'
        b.actions.updateCount(48, 0)
        complete({ slug: 'job-a' })
        await running
        expect(a.getters.localSubmission).toEqual({ slug: 'job-a', matches: true })
        expect(a.getters.isNewParams).toBe(false)
        expect(b.getters.filesCount).toBe(48)
        expect(b.getters.localSubmission).toBeNull()
        expect(b.getters.isNewParams).toBe(true)
        expect(globalStore.actions.setModalNestData).not.toHaveBeenCalled()
        a.dispose()
        b.dispose()
    })

    it('holds the close barrier until a local edit finishes without refreshing a disposed editor', async () => {
        const a = panel()
        let start, finish
        const entered = new Promise(resolve => { start = resolve })
        const held = new Promise(resolve => { finish = resolve })
        vi.doMock('~/composables/localFilesStore', () => ({
            listLocalFiles: async () => [file('local')], getLocalFile: async () => file('local'),
        }))
        vi.doMock('~/composables/localImport', () => ({
            localRecordToUiFile: f => f,
            resetLocalFicheScale: () => { start(true); return held },
        }))
        $fetch.mockResolvedValueOnce({ slug: 'a', local: true })
        await open(a, 'a')
        const edit = a.actions.resetFicheScale(a.getters.projectFiles[0])
        expect(await Promise.race([entered, edit])).toBe(true)
        const released = vi.fn()
        const closing = a.dispose().then(released)
        await Promise.resolve()
        expect(released).not.toHaveBeenCalled()
        expect(a.getters.fileBusy).toBe(true)
        finish()
        await Promise.all([edit, closing])
        expect(released).toHaveBeenCalledOnce()
        expect(a.getters.fileBusy).toBe(false)
        expect($fetch).toHaveBeenCalledOnce()
    })

    it('ignores a closed editor’s delayed load, clears timers and never redirects a different project', async () => {
        const a = panel({ isActive: () => false })
        let finish
        $fetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
        const loading = open(a, 'a')
        a.dispose()
        finish(data('a'))
        await loading
        expect(a.getters.projectSlug).toBeNull()
        const b = panel({ isActive: () => false })
        $fetch.mockRejectedValueOnce({ status: 404 })
        await open(b, 'b')
        expect(navigateTo).not.toHaveBeenCalled()
        await open(b, 'b')
        b.actions.setProjectFiles([{ ...file('busy'), processingStatus: processingType.inProgress }], path('b'))
        b.dispose()
        await vi.advanceTimersByTimeAsync(10000)
        expect($fetch).toHaveBeenCalledTimes(3)
    })

    it('keeps simultaneous DXF reviews open until their own editor closes', async () => {
        vi.useRealTimers()
        vi.doMock('~/composables/localFilesStore', () => ({ listLocalFiles: async () => [] }))
        vi.doMock('~/composables/sheetcamJobImport', () => ({
            ambiguousJobDrawingNames: vi.fn(), splitSheetCamDrop: async () => null,
        }))
        const { markLayerFile } = await import('../composables/dxfLayerReview')
        const drawing = slug => {
            const source = '0\nSECTION\n2\nENTITIES\n0\nCIRCLE\n5\nAA\n8\nProfil\n10\n20\n20\n20\n40\n10\n0\nENDSEC\n0\nEOF\n'
            const file = new File([source], slug + '.dxf')
            markLayerFile(file)
            return file
        }
        let current = 'a'
        const a = panel({ isActive: () => current === 'a' }), b = panel({ isActive: () => current === 'b' })
        $fetch.mockImplementation(async url => ({ slug: url.split('/').pop(), local: true }))
        expect(await open(a, 'a')).toBe(true)
        expect(await open(b, 'b')).toBe(true)
        const first = a.actions.addFiles([drawing('a')], 'a')
        current = 'b'
        const second = b.actions.addFiles([drawing('b')], 'b')
        try {
            await vi.waitFor(() => {
                expect(a.layers.request?.name).toBe('a.dxf')
                expect(b.layers.request?.name).toBe('b.dxf')
            })
            const draft = b.layers.request
            expect(draft.layers[0].name).toBe('Profil')
            await a.dispose()
            expect(a.layers.request).toBeNull()
            expect(b.layers.request).toBe(draft)
            expect(b.getters.fileBusy).toBe(true)
            b.layers.cancel()
            await second
            expect(b.layers.request).toBeNull()
            expect(b.getters.fileBusy).toBe(false)
        } finally {
            await Promise.allSettled([a.dispose(), b.dispose(), first, second])
        }
    })

    it('lets a hidden import progress but aborts it on explicit closure', async () => {
        let active = true
        let entered
        const started = new Promise(resolve => { entered = resolve })
        vi.doMock('~/composables/localFilesStore', () => ({ listLocalFiles: async () => [] }))
        vi.doMock('~/composables/localImport', () => ({ localRecordToUiFile: f => f }))
        vi.doMock('~/composables/sheetcamJobImport', () => ({
            ambiguousJobDrawingNames: vi.fn(),
            splitSheetCamDrop: (_, signal) => new Promise(resolve => {
                entered(signal)
                signal.addEventListener('abort', () => resolve(null), { once: true })
            }),
        }))
        const a = panel({ isActive: () => active })
        $fetch.mockResolvedValueOnce({ slug: 'a', local: true })
        await open(a, 'a')
        const loading = a.actions.addFiles([new File(['a'], 'a.dxf')], 'a')
        const signal = await Promise.race([started, loading])
        expect(signal).toBeInstanceOf(AbortSignal)
        active = false
        expect(a.getters.fileBusy).toBe(true)
        expect(signal.aborted).toBe(false)
        const closed = a.dispose()
        expect(closed).toBeInstanceOf(Promise)
        expect(signal.aborted).toBe(true)
        await closed
        expect(a.getters.fileBusy).toBe(false)
        await loading
        expect($fetch).toHaveBeenCalledOnce()
    })
})
