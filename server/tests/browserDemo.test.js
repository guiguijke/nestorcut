import { readFile } from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import './helpers/h3Shims'
import files from '../api/demo-files.get.js'
import project from '../api/project/[slug]/index.get.js'
import projects from '../api/project/me.get.js'
import { getProjectFiles, listProjects } from '../core/project/service'

vi.mock('~~/server/core/project/service', () => ({ getProjectFiles: vi.fn(), listProjects: vi.fn() }))
afterEach(() => vi.unstubAllGlobals())

const event = { context: { auth: { userId: 'u1' } }, _params: { slug: 'demo' } }
it('serves exactly the packaged drawings under the authenticated local demo', async () => {
    const flags = { browserOnly: 'true' }
    vi.stubGlobal('useRuntimeConfig', () => ({ public: flags }))
    const getItemRaw = vi.fn(file => readFile(new URL('../seed/demo/' + file, import.meta.url)))
    vi.stubGlobal('useStorage', () => ({ getItemRaw }))
    await expect(files({})).rejects.toMatchObject({ statusCode: 401 })
    await expect(project({ context: {} })).rejects.toMatchObject({ statusCode: 401 })
    expect(getItemRaw).not.toHaveBeenCalled()
    expect(await project(event)).toMatchObject({ slug: 'demo', local: true, isDemo: true, files: [] })
    expect(getProjectFiles).not.toHaveBeenCalled()
    const drawings = await files(event)
    expect(drawings).toHaveLength(24)
    expect(drawings.reduce((n, d) => n + d.demoQuantity, 0)).toBe(304)
    expect(new Set(drawings.map(d => d.slug)).size).toBe(24)
    expect(drawings.every(d => Buffer.from(d.dxf, 'base64').toString().includes('ENTITIES'))).toBe(true)
    getItemRaw.mockResolvedValueOnce(null)
    await expect(files(event)).rejects.toMatchObject({ statusCode: 503 })
    flags.browserOnly = 'false'
    await expect(files(event)).rejects.toMatchObject({ statusCode: 404 })
    await project(event)
    expect(getProjectFiles).toHaveBeenCalledOnce()
})

it('pins one virtual demo while preserving earlier jobs and projects', async () => {
    vi.stubGlobal('useRuntimeConfig', () => ({ public: { browserOnly: true } }))
    const own = { slug: 'p1', local: true }
    listProjects.mockResolvedValueOnce({
        projects: [{ slug: 'demo', isDemo: true }, own],
        queueList: [{ projectSlug: 'demo' }, { projectSlug: 'p1' }],
    })
    expect((await projects(event)).projects).toEqual([
        expect.objectContaining({ slug: 'demo', local: true, isDemo: true, results: 1 }), own,
    ])
})
