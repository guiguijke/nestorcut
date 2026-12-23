import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ref, watch } from 'vue'
import { API_ROUTES } from '../composables/apiRoutes'

let store
const path = API_ROUTES.PROJECT('parts')
const files = ['a', 'b', 'c'].map(slug => ({
    slug, name: slug + '.dxf', processingStatus: 'done', parts: [{ width: 40, height: 20 }],
}))
const changes = [{ slug: 'a', from: 1, to: 4 }, { slug: 'b', from: 1, to: 0 }]
const counts = () => store.getters.projectFiles.map(file => file.count)

beforeEach(async () => {
    vi.resetModules()
    vi.doMock('~/composables/useUnit', () => ({ getUnitState: () => 'mm' }))
    vi.doMock('~/composables/localFilesStore', () => ({ listLocalFiles: async () => files }))
    vi.doMock('~/composables/localImport', () => ({ localRecordToUiFile: record => record }))
    vi.stubGlobal('ref', ref)
    vi.stubGlobal('API_ROUTES', API_ROUTES)
    vi.stubGlobal('globalStore', { actions: { getProjects: vi.fn(), setModalNestData: vi.fn() } })
    vi.stubGlobal('authStore', { actions: { setUser: vi.fn() } })
    vi.stubGlobal('tryUseNuxtApp', () => ({ runWithContext: fn => fn() }))
    vi.stubGlobal('$fetch', vi.fn(async () => ({ slug: 'parts', local: true, files: [] })))
    store = (await import('~/composables/files')).filesStore
    await store.actions.getProject(path)
})

afterEach(() => {
    vi.doUnmock('~/composables/useUnit')
    vi.doUnmock('~/composables/localFilesStore')
    vi.doUnmock('~/composables/localImport')
    vi.unstubAllGlobals()
})

it('publishes the whole batch once to calculation and project settings, restores it after navigation and allows undo', async () => {
    store.actions.updateRotation('[90]', 0)
    const previous = store.getters.requestBody
    const observed = []
    const stop = watch(counts, value => observed.push(value), { flush: 'sync' })
    expect(store.actions.updateFabricationCounts(path, changes)).toBe(true)
    stop()
    expect(observed).toEqual([[4, 0, 1]])
    expect(store.getters.requestBody).not.toEqual(previous)
    expect(store.actions.projectFileSettings().files).toMatchObject([
        { slug: 'a', count: 4, rotation: '[90]' }, { slug: 'b', count: 0 }, { slug: 'c', count: 1 },
    ])
    expect(globalThis.$fetch).toHaveBeenCalledTimes(1)
    await store.actions.getProject(API_ROUTES.PROJECT('other'))
    await store.actions.getProject(path)
    expect(counts()).toEqual([4, 0, 1])
    expect(store.actions.updateFabricationCounts(path, changes.map(({ slug, from, to }) => ({ slug, from: to, to: from })))).toBe(true)
    expect(store.getters.requestBody).toEqual(previous)
})

it('rejects a stale change, a maximum-fill piece and a different project atomically', () => {
    expect(store.actions.updateFabricationCounts('elsewhere', changes)).toBe(false)
    store.actions.updateCount('3', 1)
    expect(store.actions.updateFabricationCounts(path, changes)).toBe(false)
    expect(counts()).toEqual([1, 3, 1])
    store.actions.updateCount('1', 1)
    store.actions.toggleMaxFill(1, true)
    expect(store.actions.updateFabricationCounts(path, changes)).toBe(false)
    expect(counts()).toEqual([1, 1, 1])
})

it.each([{ local: false }, { local: true, isDemo: true }])('refuses read-only projects %o', async flags => {
    globalThis.$fetch.mockResolvedValue({ slug: 'parts', files, ...flags })
    await store.actions.getProject(path)
    expect(store.actions.updateFabricationCounts(path, changes)).toBe(false)
    expect(counts()).toEqual([1, 1, 1])
})
