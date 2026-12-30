import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getRequestHeader as header } from 'h3'
import './helpers/h3Shims'
import { fakeDb } from './helpers/fakeMongo'
import { DOMAINS } from '~~/server/core/domains'
import { getProjectFiles } from '~~/server/core/project/service'
import archive from '~~/server/api/project/[slug]/archive.get'
import create from '~~/server/api/project/index.post'
import remove from '~~/server/api/project/[slug]/index.delete'
import projects from '~~/server/api/project/me.get'
import { deleteProjectCascade } from '~~/server/features/project/delete'

const state = vi.hoisted(() => ({ db: null, resolve: vi.fn() }))
vi.mock('~~/server/db/mongo', () => ({
    connectDB: async () => state.db,
    getValidUserDxfBucket: async () => state.db.collection('validDxf.files'),
}))
vi.mock('~~/server/utils/vault', () => ({ resolvePolygonParts: state.resolve, requireFileAccess: vi.fn() }))
vi.mock('~~/server/utils/entitlement', () => ({ assertCanNest: vi.fn(), refundNestCharge: vi.fn() }))
vi.mock('~~/server/features/project/delete', () => ({ deleteProjectCascade: vi.fn(async () => 1) }))

const part = {
    coordinates: [[0, 0], [30.105, 0], [0, 14.005], [0, 0]], holes: [[[1, 1], [3, 1], [3, 3], [1, 1]]],
    width: 30.105, height: 14.005, handles: ['22', '23'], color: '#AABBCC',
}
const project = { slug: 'mine', ownerId: 'owner' }
const file = {
    slug: 'drawing', projectSlug: 'mine', ownerId: 'owner', processingStatus: 'completed',
    polygonParts: [part], explodedFromSlug: 'old', explodedIndex: 2, explodedFrom: 'many.dxf',
    importScaleApplied: true, importScale: 2, name: 'child.dxf',
}
const request = (userId = 'owner', slug = 'mine') => ({
    context: { auth: { userId } }, _params: { slug }, _body: { local: true, copyFrom: slug },
})

beforeEach(() => {
    state.db = fakeDb({
        projects: [project, { ...project, slug: 'demo', isDemo: true }, { ...project, slug: 'device', local: true }],
        user_dxf_files: [file, { ...file, slug: 'foreign', ownerId: 'another' }],
        'validDxf.files': [],
    })
    state.resolve.mockReset().mockImplementation(async (_id, f) => f.polygonParts)
    vi.stubGlobal('useRuntimeConfig', () => ({ public: { browserOnly: 'true' } }))
    vi.stubGlobal('getHeader', () => 'application/json')
    vi.stubGlobal('setHeader', vi.fn())
})
afterEach(() => vi.unstubAllGlobals())

describe('Compte attendu lors de la restauration', () => {
    const event = (userId, expected) => ({
        ...request(userId),
        node: { req: { headers: expected === undefined ? {} : { 'x-nestorcut-expected-owner': expected } } },
    })
    beforeEach(() => {
        deleteProjectCascade.mockClear()
        vi.stubGlobal('getRequestHeader', header)
        vi.stubGlobal('readBody', vi.fn(async ev => ev._body))
    })

    it.each([['création', create], ['suppression', remove], ['liste', projects], ['archive', archive]])(
        'refuse un changement de compte avant tout accès au projet (%s)', async (_label, route) => {
            const access = vi.spyOn(state.db, 'collection')
            for (const expected of ['other', 'Owner', '', ['owner', 'owner']]) {
                await expect(route(event('owner', expected))).rejects.toMatchObject({
                    statusCode: 409, statusMessage: 'project_account_changed',
                })
            }
            await expect(route(event(null, 'owner'))).rejects.toMatchObject({ statusCode: 401 })
            expect(readBody).not.toHaveBeenCalled()
            expect(access).not.toHaveBeenCalled()
            expect(state.resolve).not.toHaveBeenCalled()
            expect(deleteProjectCascade).not.toHaveBeenCalled()
        })

    it.each([undefined, 'owner'])('conserve les parcours autorisés avec le compte attendu %s', async expected => {
        const ev = event('owner', expected)
        await expect(archive(ev)).resolves.toMatchObject({ slug: 'mine' })
        await expect(create(ev)).resolves.toMatchObject({ slug: expect.any(String) })
        const list = await projects(ev)
        expect(list.projects.some(p => p.slug === 'mine')).toBe(true)
        await expect(remove(ev)).resolves.toEqual({ ok: true, deleted: 1 })
        expect(deleteProjectCascade).toHaveBeenCalledExactlyOnceWith(DOMAINS.bin, 'owner', 'mine')
    })

    it('compare la valeur encodée exacte et transmet seulement le compte authentifié', async () => {
        const owner = 'a+b/ç'
        await expect(remove(event(owner, owner))).rejects.toMatchObject({ statusCode: 409 })
        await remove(event(owner, encodeURIComponent(owner)))
        expect(deleteProjectCascade).toHaveBeenCalledExactlyOnceWith(DOMAINS.bin, owner, 'mine')
    })

    it('un en-tête concordant ne donne pas accès au projet d’un autre compte', async () => {
        const ev = event('other', 'other')
        await expect(archive(ev)).rejects.toMatchObject({ statusCode: 404 })
        await expect(create(ev)).rejects.toMatchObject({ statusCode: 404 })
        expect(state.db.collection('projects').calls.insertOne).toHaveLength(0)
    })

    it('sans en-tête, seule la liste conserve son accès anonyme', async () => {
        const ev = event(null)
        for (const route of [create, archive, remove]) await expect(route(ev)).rejects.toMatchObject({ statusCode: 401 })
        expect((await projects(ev)).projects.some(p => p.slug === 'mine')).toBe(false)
    })
})

describe('Copie d’une archive sur le poste du propriétaire', () => {
    it('livre les dimensions non arrondies et les poignées uniquement sur demande, sans cache ni données étrangères', async () => {
        const normal = await getProjectFiles(DOMAINS.bin, 'owner', 'mine')
        expect(normal.files[0].parts[0]).toEqual({ width: 30.1, height: 14, color: part.color })
        const event = request()
        const data = await archive(event)
        expect(setHeader).toHaveBeenCalledWith(event, 'Cache-Control', 'private, no-store')
        expect(data.files).toHaveLength(1)
        expect(data.files[0]).toMatchObject({
            slug: 'drawing', parts: [part], explodedFrom: 'many.dxf', explodedFromSlug: 'old',
            explodedIndex: 2, importScale: 2, importScaleApplied: true,
        })
        expect(state.db.collection('projects').calls.insertOne).toHaveLength(0)
        const { slug } = await create(event)
        expect(slug).not.toBe(project.slug)
        expect(state.db.collection('projects').calls.insertOne).toEqual([
            { slug, ownerId: 'owner', local: true, name: expect.any(String), createdAt: expect.any(Date) },
        ])
    })
    it.each([
        ['autre compte', 'stranger', 'mine', 404],
        ['démo', 'owner', 'demo', 404],
        ['projet local', 'owner', 'device', 404],
        ['absent', 'owner', 'unknown', 404],
        ['session expirée', null, 'mine', 401],
    ])('refuse la lecture et la création pour %s', async (_title, userId, slug, statusCode) => {
        const event = request(userId, slug)
        await expect(archive(event)).rejects.toMatchObject({ statusCode })
        await expect(create(event)).rejects.toMatchObject({ statusCode })
        expect(state.resolve).not.toHaveBeenCalled()
        expect(state.db.collection('projects').calls.insertOne).toHaveLength(0)
    })
    it('reste désactivé lorsque le calcul distant est encore proposé', async () => {
        vi.stubGlobal('useRuntimeConfig', () => ({
            public: { browserOnly: 'false', localComputeEnabled: true, localImportEnabled: true },
        }))
        await expect(archive(request())).rejects.toMatchObject({ statusCode: 404 })
        await expect(create(request())).rejects.toMatchObject({ statusCode: 404 })
    })
    it('conserve le verrou du coffre', async () => {
        state.resolve.mockRejectedValueOnce(createError({ statusCode: 403, statusMessage: 'vault_locked' }))
        await expect(archive(request())).rejects.toMatchObject({ statusCode: 403, statusMessage: 'vault_locked' })
    })
    it.each([
        ['échelle héritée', {}, false, true],
        ['original individuel disponible', {}, true, false],
        ['échelle différente', { importScale: 3 }, false, false],
        ['rang incohérent', { explodedInto: ['drawing'] }, false, false],
        ['autre compte', { ownerId: 'other' }, false, false],
        ['autre projet', { projectSlug: 'other' }, false, false],
    ])('vérifie la provenance avant de dispenser une fille du .orig (%s)', async (_label, fields, hasOrig, inherited) => {
        const parent = {
            ...file, slug: 'old', explodedInto: ['first', 'drawing'], ...fields,
        }
        state.db = fakeDb({
            projects: [project], user_dxf_files: [file, parent],
            'validDxf.files': hasOrig ? [{ filename: 'drawing.orig', metadata: { ownerId: 'owner' } }] : [],
        })
        const { files } = await archive(request())
        expect(files).toHaveLength(1)
        expect(Boolean(files[0].inheritedScale)).toBe(inherited)
    })
    it.each([{ purgedAt: new Date() }, { processingStatus: 'pending' }, { processingStatus: 'error' }])(
        'refuse un jeu de fichiers partiel (%j)', async fields => {
            state.db = fakeDb({ projects: [project], user_dxf_files: [file, { ...file, ...fields, slug: 'broken' }] })
            await expect(archive(request())).rejects.toMatchObject({ statusCode: 409 })
        })
})
