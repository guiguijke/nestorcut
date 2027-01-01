import { ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { createWorkspace, withPanelWrite } from '../utils/projectWorkspace'

function deferred() {
    let resolve
    const promise = new Promise(done => { resolve = done })
    return { resolve, promise }
}

function setup() {
    const owner = ref('alice')
    const slug = ref('a')
    const activeJob = ref(null)
    const release = vi.fn()
    const acquire = vi.fn(async () => ({ release }))
    const createFiles = vi.fn(({ isActive }) => ({
        isActive, getters: { fileBusy: false }, dispose: vi.fn(),
    }))
    const ws = createWorkspace({ acquire, createFiles, owner, slug, hasJob: id => activeJob.value === id })
    return { ...ws, owner, activeJob, release, acquire, createFiles }
}

describe('project workspace', () => {
    it('reuses the live editor including an unsaved result and the job behind it', async () => {
        const ws = setup()
        const a = await ws.open('a')
        ws.activeJob.value = 'a'
        a.dialog.value = true
        a.showResult({ slug: 'first', comparisonOption: 2 })
        ws.slug.value = 'b'
        const b = await ws.open('b')
        b.showResult({ slug: 'second' })
        expect(a.files.isActive()).toBe(false)
        expect(a.running.value).toBe(true)
        expect(b.running.value).toBe(false)
        expect(b.dialog.value).toBe(false)
        expect(b.files).not.toBe(a.files)
        ws.slug.value = 'a'
        expect(await ws.open('a')).toBe(a)
        expect(ws.current.value.result.value).toEqual({ slug: 'first', comparisonOption: 2 })
        expect(ws.current.value.dialog.value).toBe(true)
        expect(ws.acquire).toHaveBeenCalledTimes(2)
        expect(ws.release).not.toHaveBeenCalled()
        ws.activeJob.value = null
        expect(a.running.value).toBe(false)
    })

    it('deduplicates rapid requests and relinquishes a late grant after logout', async () => {
        const ws = setup()
        const grant = deferred()
        ws.acquire.mockReturnValueOnce(grant.promise)
        const first = ws.open('a')
        const pending = await ws.open('a')
        expect(pending.status.value).toBe('opening')
        expect(ws.acquire).toHaveBeenCalledOnce()
        ws.owner.value = null
        expect(ws.current.value).toBeUndefined()
        ws.reset()
        grant.resolve({ release: ws.release })
        await Promise.all([first, pending.opened])
        expect(ws.release).toHaveBeenCalledOnce()
        expect(ws.createFiles).not.toHaveBeenCalled()
        expect(ws.tabs.value).toEqual([])
    })

    it('permits a retry without exposing an editor or duplicating a blocked tab', async () => {
        const ws = setup()
        ws.acquire.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('unsupported'))
        const a = await ws.open('a')
        expect(a.status.value).toBe('busy')
        expect((await ws.open('a')).status.value).toBe('unavailable')
        expect(ws.createFiles).not.toHaveBeenCalled()
        expect(await ws.open('a')).toBe(a)
        expect(a.status.value).toBe('ready')
        expect(ws.tabs.value).toHaveLength(1)
        await ws.remove(a)
        await ws.remove(a)
        expect(ws.release).toHaveBeenCalledOnce()
    })

    it('waits for both a sheet write and store disposal when a session ends', async () => {
        const ws = setup()
        const a = await ws.open('a')
        const write = deferred()
        const dispose = deferred()
        a.files.dispose.mockReturnValue(dispose.promise)
        const saved = withPanelWrite(a, () => write.promise)
        expect(a.running.value).toBe(true)
        const done = ws.remove(a)
        const staleWrite = vi.fn()
        withPanelWrite(a, staleWrite)
        expect(staleWrite).not.toHaveBeenCalled()
        dispose.resolve()
        await dispose.promise
        expect(ws.release).not.toHaveBeenCalled()
        write.resolve('ok')
        expect(await saved).toBe('ok')
        await done
        expect(ws.release).toHaveBeenCalledOnce()
    })

    it('clears the writing indicator after a rejected save', async () => {
        const ws = setup()
        const a = await ws.open('a')
        await expect(withPanelWrite(a, () => { throw new Error('storage') })).rejects.toThrow('storage')
        expect(a.running.value).toBe(false)
        await ws.remove(a)
        expect(ws.release).toHaveBeenCalledOnce()
    })
})
