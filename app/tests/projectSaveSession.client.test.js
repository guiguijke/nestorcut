import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { effectScope } from 'vue'
import { authStore } from '../composables/auth'
import { saveProjectFile } from '../composables/projectFileClient'
import * as projectFile from '../utils/projectFile'

const store = vi.hoisted(() => ({ getLocalFile: vi.fn(), listProjectSheets: vi.fn() }))
vi.mock('../composables/localFilesStore', () => store)
vi.mock('../composables/localSheetsStore', () => store)

const options = {
    slug: 'first', title: 'Test', unit: 'mm', appVersion: '1',
    settings: {
        params: { sheets: [{ width: '640', height: '640', count: '1' }] },
        paramsUnit: 'mm', files: [{ slug: 'part', count: 1, rotation: null }],
    },
}
const click = vi.fn()
const post = vi.fn()
async function login(id) {
    vi.stubGlobal('useAsyncData', async () => ({ data: { id } }))
    await authStore.actions.setUser()
    expect(authStore.getters.user.id).toBe(id)
}

beforeEach(async () => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    vi.stubGlobal('authStore', authStore)
    vi.stubGlobal('useApiFetch', () => vi.fn())
    vi.stubGlobal('clearNuxtData', vi.fn())
    vi.stubGlobal('$fetch', post.mockResolvedValue({}))
    vi.stubGlobal('document', {
        createElement: () => ({ click, remove() {} }),
        body: { appendChild() {} },
    })
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    store.getLocalFile.mockResolvedValue({
        slug: 'part', projectSlug: 'first', name: 'part.dxf', sourceUnits: 4,
        dxfBytes: new TextEncoder().encode('0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n').buffer,
        parts: [{ width: 10, height: 10, coordinates: [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]], holes: [] }],
    })
    store.listProjectSheets.mockResolvedValue([])
    await login('A')
})

afterEach(() => {
    vi.runOnlyPendingTimers()
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
})

// Le profil remplace le projet. Retarder la fin de la vraie relecture du
// fichier, une fois que les données ne dépendent plus du stockage local.
async function leaveProject() {
    const page = effectScope()
    const ready = Promise.withResolvers()
    const resume = Promise.withResolvers()
    const read = projectFile.readProjectFile
    vi.spyOn(projectFile, 'readProjectFile').mockImplementationOnce(async bytes => {
        const parsed = await read(bytes)
        ready.resolve()
        await resume.promise
        return parsed
    })
    const pending = page.run(() => saveProjectFile(options))
    page.stop()
    await Promise.race([ready.promise, pending.then(() => { throw Error('relecture attendue') })])
    expect(click).not.toHaveBeenCalled()
    return () => { resume.resolve(); return pending }
}

it('livre le projet après navigation si le compte reste le même', async () => {
    const finish = await leaveProject()
    await login('A')
    await expect(finish()).resolves.toMatchObject({ filename: 'Test.nestorcut' })
    expect(click).toHaveBeenCalledOnce()
    expect(post).not.toHaveBeenCalled()
})

it.each(['déconnexion', 'échec', 'autre compte', 'aller-retour'])('ne livre rien après %s depuis le profil', async change => {
    const finish = await leaveProject()
    if (change === 'déconnexion' || change === 'échec') {
        if (change === 'échec') {
            vi.spyOn(console, 'error').mockImplementation(() => {})
            post.mockRejectedValueOnce(new Error('offline'))
        }
        expect(await authStore.actions.logout()).toBe(change === 'déconnexion')
        expect(post).toHaveBeenCalledOnce()
    } else {
        await login('B')
        if (change === 'aller-retour') await login('A')
        expect(post).not.toHaveBeenCalled()
    }
    await finish()
    expect(URL.createObjectURL).not.toHaveBeenCalled()
    expect(click).not.toHaveBeenCalled()
})

it('bloque au début de la déconnexion, avant même la réponse', async () => {
    const finish = await leaveProject()
    const response = Promise.withResolvers()
    post.mockReturnValueOnce(response.promise)
    const logout = authStore.actions.logout()
    try {
        expect(authStore.getters.logoutPending).toBe(true)
        await finish()
        await saveProjectFile(options)
        expect(click).not.toHaveBeenCalled()
        expect(store.getLocalFile).toHaveBeenCalledOnce()
    } finally {
        response.resolve({})
        await logout
    }
})

it('garde le propriétaire du clic dès le premier import asynchrone', async () => {
    const pending = saveProjectFile(options)
    await login('B')
    await pending
    expect(click).not.toHaveBeenCalled()
})
