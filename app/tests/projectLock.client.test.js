import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { acquireProjectLock } from '../utils/projectLock'
import { deleteProject, deleteProjects } from '../composables/projects'

vi.mock('../composables/localFilesStore', () => ({ purgeProjectFiles: vi.fn() }))
vi.mock('../composables/localResultsStore', () => ({ purgeProject: vi.fn() }))
vi.mock('../composables/localSheetsStore', () => ({ deleteProjectSheets: vi.fn() }))
import { deleteProjectSheets } from '../composables/localSheetsStore'

// Two callers share one browser lock manager, even in a single document.
function lockManager() {
    const held = new Set()
    return {
        held,
        request: vi.fn(async (name, options, run) => {
            expect(options).toEqual({ mode: 'exclusive', ifAvailable: true })
            await Promise.resolve()
            if (held.has(name)) return run(null)
            held.add(name)
            try {
                return await run({ name })
            } finally {
                held.delete(name)
            }
        }),
    }
}

let locks
let user
const a = { slug: 'a', local: true }
const b = { slug: 'b' }
const busy = { ok: false, errorKey: 'projectTabs.closeBeforeDelete' }

beforeEach(() => {
    vi.clearAllMocks()
    locks = lockManager()
    user = ref({ id: 'alice' })
    vi.stubGlobal('navigator', { locks })
    vi.stubGlobal('authStore', { getters: { user } })
    vi.stubGlobal('$fetch', vi.fn(async () => ({ ok: true })))
})

afterEach(() => {
    vi.unstubAllGlobals()
})

describe('project editing lock', () => {
    it('admits only one of two simultaneous editors and supports reopening after close', async () => {
        const [first, second] = await Promise.all([
            acquireProjectLock('alice', 'a'), acquireProjectLock('alice', 'a'),
        ])
        expect(second).toBeNull()
        expect(locks.held.size).toBe(1)
        await first.release()
        const next = await acquireProjectLock('alice', 'a')
        await first.release()
        expect(await acquireProjectLock('alice', 'a')).toBeNull()
        await next.release()
        expect(locks.held.size).toBe(0)
    })

    it('keeps projects and accounts independent, including ambiguous separators', async () => {
        const editors = await Promise.all([
            acquireProjectLock('alice', 'a'), acquireProjectLock('alice', 'b'),
            acquireProjectLock('bob', 'a'), acquireProjectLock('alice:b', 'a'),
            acquireProjectLock('alice', 'b:a'),
        ])
        expect(locks.held.size).toBe(5)
        await Promise.all(editors.map(lock => lock.release()))
    })

    it('never grants an anonymous or unscoped edit', async () => {
        await expect(acquireProjectLock(null, 'a')).rejects.toThrow()
        await expect(acquireProjectLock('alice', '')).rejects.toThrow()
        expect(locks.request).not.toHaveBeenCalled()
    })

    it('fails closed if the API is absent or access is refused', async () => {
        vi.stubGlobal('navigator', {})
        await expect(acquireProjectLock('alice', 'a')).rejects.toThrow()
        expect(await deleteProject(a)).toEqual({ ok: false, errorKey: 'projectTabs.unavailable' })
        vi.stubGlobal('navigator', { locks: { request: async () => { throw new Error('unavailable') } } })
        await expect(acquireProjectLock('alice', 'a')).rejects.toThrow('unavailable')
        expect(await deleteProject(a)).toEqual({ ok: false, errorKey: 'projectTabs.unavailable' })
        expect($fetch).not.toHaveBeenCalled()
    })
})

describe('project deletion takes the same lock as the editor', () => {
    it('blocks single and batch deletion without blocking unrelated projects', async () => {
        const lock = await acquireProjectLock('alice', 'a')
        expect(await deleteProject(a)).toEqual(busy)
        expect(await deleteProjects([a, b])).toEqual({
            deleted: 1, failed: [{ project: a, errorKey: busy.errorKey }],
        })
        expect($fetch).toHaveBeenCalledTimes(1)
        expect($fetch.mock.calls[0][0]).toBe('/api/project/b')
        expect(deleteProjectSheets).not.toHaveBeenCalled()
        await lock.release()
        expect(await deleteProject(a)).toEqual({ ok: true })
        expect(deleteProjectSheets).toHaveBeenCalledWith('a')
        expect(locks.held.size).toBe(0)
    })

    it('keeps the lock through the local purge and releases it on server refusal', async () => {
        let finish
        const purge = new Promise(resolve => { finish = resolve })
        deleteProjectSheets.mockReturnValueOnce(purge)
        const removal = deleteProject(a)
        await vi.waitFor(() => expect(deleteProjectSheets).toHaveBeenCalled())
        expect(await acquireProjectLock('alice', 'a')).toBeNull()
        finish()
        expect(await removal).toEqual({ ok: true })
        $fetch.mockRejectedValueOnce({ status: 409, data: { statusMessage: 'jobs_in_progress' } })
        expect(await deleteProject(a)).toEqual({ ok: false, errorKey: 'project.deleteErrorActive' })
        expect(locks.held.size).toBe(0)
    })

    it('checks the account again after acquisition, even after switching back', async () => {
        const removal = deleteProject(a)
        user.value = { id: 'bob' }
        user.value = { id: 'alice' }
        expect((await removal).ok).toBe(false)
        expect($fetch).not.toHaveBeenCalled()
        expect(locks.held.size).toBe(0)
    })

    it('preserves the dedicated rollback of an unfinished project restore', async () => {
        const restore = { sameOwner: () => true, request: {} }
        expect(await deleteProject(a, { restore })).toEqual({ ok: true })
        expect(locks.request).not.toHaveBeenCalled()
        expect(deleteProjectSheets).not.toHaveBeenCalled()
    })
})
