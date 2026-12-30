import { beforeEach, describe, expect, it, vi } from 'vitest'

// Suppression de projet en cascade (server/features/project/delete.js) :
// db factice en mémoire, buckets GridFS factices qui enregistrent leurs
// deletes (le delete par bucket emporte files+chunks — jamais de delete
// brut sur .files, cf. purge.test.js).
const state = vi.hoisted(() => ({ db: null, buckets: {} }))

vi.mock('../../server/db/mongo', () => ({
    connectDB: async () => state.db,
    getBucket: async (name) => (state.buckets[name] ??= fakeBucket(name, [])),
}))

vi.mock('../../server/utils/logger', () => ({
    default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

import { DOMAINS } from '~~/server/core/domains'
import { deleteProjectCascade } from '~~/server/features/project/delete'
import logger from '../../server/utils/logger'
import { fakeDb, matches } from './helpers/fakeMongo'

const blob = (filename, id = `id:${filename}`, ownerId = 'u1') => ({ _id: id, filename, metadata: { ownerId } })

// Bucket GridFS minimal : find par nom et propriétaire (les blobs n'ont pas
// de projectSlug), delete par _id avec retrait effectif
// (une seconde passe ne trouve plus rien). `failOn` simule un delete GridFS
// en échec (le warn de la cascade ne doit pas interrompre le reste).
function fakeBucket(name, docs = [], { failOn = [] } = {}) {
    const deleted = []
    return {
        name,
        docs,
        deleted,
        find(filter) {
            const matched = docs.filter((d) => matches(d, filter))
            return { toArray: async () => matched }
        },
        async delete(id) {
            if (failOn.includes(id)) throw new Error(`gridfs gone: ${id}`)
            deleted.push(id)
            const i = docs.findIndex((d) => d._id === id)
            if (i !== -1) docs.splice(i, 1)
        },
    }
}

const remaining = async (coll) => state.db.collection(coll).find({}).toArray()

beforeEach(() => {
    vi.clearAllMocks()
    state.db = null
    state.buckets = {}
})

describe('deleteProjectCascade — cascade complète (bin)', () => {
    it('supprime blobs (toutes versions), docs fichiers, jobs et projet', async () => {
        state.db = fakeDb({
            projects: [
                { slug: 'proj-1', name: 'P1', ownerId: 'u1' },
                { slug: 'proj-2', name: 'P2', ownerId: 'u1' },
            ],
            user_dxf_files: [
                { slug: 'f-a.dxf', name: 'a', svgFileSlug: 'prev-a.svg', ownerId: 'u1', projectSlug: 'proj-1' },
                { slug: 'f-b.dxf', name: 'b', svgFileSlug: 'prev-b.svg', ownerId: 'u1', projectSlug: 'proj-1' },
            ],
            nesting_jobs: [
                {
                    slug: 'nested-1',
                    ownerId: 'u1',
                    projectSlug: 'proj-1',
                    status: 'done',
                    dxf_files: ['nested-1_part_1.dxf'],
                    svg_files: ['nested-1_part_1.svg'],
                    alternatives: [
                        { dxf_files: ['nested-1_alt-b_part_1.dxf'], svg_files: ['nested-1_alt-b_part_1.svg'] },
                    ],
                },
            ],
        })
        state.buckets = {
            nestDxf: fakeBucket('nestDxf', [blob('nested-1_part_1.dxf'), blob('nested-1_alt-b_part_1.dxf')]),
            nestSvg: fakeBucket('nestSvg', [blob('nested-1_part_1.svg'), blob('nested-1_alt-b_part_1.svg')]),
            // Deux versions de f-a.dxf : chaque version doit partir.
            userDxf: fakeBucket('userDxf', [
                blob('f-a.dxf', 'id:f-a.dxf#v1'),
                blob('f-a.dxf', 'id:f-a.dxf#v2'),
                blob('f-b.dxf'),
            ]),
            validDxf: fakeBucket('validDxf', [blob('f-a.dxf'), blob('f-b.dxf')]),
            userDxfFilesSvg: fakeBucket('userDxfFilesSvg', [blob('prev-a.svg'), blob('prev-b.svg')]),
        }

        const result = await deleteProjectCascade(DOMAINS.bin, 'u1', 'proj-1')

        expect(result).toEqual({ files: 2, jobs: 1, blobs: 11 })
        // Chaque version de chaque blob, dans le bon bucket.
        expect(state.buckets.nestDxf.deleted).toEqual(['id:nested-1_part_1.dxf', 'id:nested-1_alt-b_part_1.dxf'])
        expect(state.buckets.nestSvg.deleted).toEqual(['id:nested-1_part_1.svg', 'id:nested-1_alt-b_part_1.svg'])
        expect(state.buckets.userDxf.deleted).toEqual(['id:f-a.dxf#v1', 'id:f-a.dxf#v2', 'id:f-b.dxf'])
        expect(state.buckets.validDxf.deleted).toEqual(['id:f-a.dxf', 'id:f-b.dxf'])
        expect(state.buckets.userDxfFilesSvg.deleted).toEqual(['id:prev-a.svg', 'id:prev-b.svg'])
        // Docs effacés, projet voisin intact.
        expect(await remaining('user_dxf_files')).toEqual([])
        expect(await remaining('nesting_jobs')).toEqual([])
        expect(await remaining('projects')).toEqual([expect.objectContaining({ slug: 'proj-2' })])
        // Filtres enregistrés : scopés projet + propriétaire.
        expect(state.db.collection('user_dxf_files').calls.deleteMany).toEqual([{ projectSlug: 'proj-1', ownerId: 'u1' }])
        expect(state.db.collection('nesting_jobs').calls.deleteMany).toEqual([expect.objectContaining({
            projectSlug: 'proj-1', ownerId: 'u1', 'charge.refundPending': { $ne: true },
        })])
        expect(state.db.collection('projects').calls.deleteOne).toEqual([{ slug: 'proj-1', ownerId: 'u1' }])
        expect(logger.info).toHaveBeenCalled()
    })
})

describe('deleteProjectCascade — garde-fous', () => {
    it('préserve les autres projets et les versions homonymes étrangères ou sans propriétaire', async () => {
        const ours = { projectSlug: 'proj-1', ownerId: 'u1' }
        const others = [{ projectSlug: 'proj-1', ownerId: 'u2' }, { projectSlug: 'proj-2', ownerId: 'u1' }]
        const files = others.map((scope, i) => ({ ...scope, slug: `other-${i}.dxf` }))
        const jobs = others.map((scope, i) => ({ ...scope, status: 'pending', dxf_files: [`other-${i}.dxf`] }))
        state.db = fakeDb({
            projects: [{ slug: 'proj-1', ownerId: 'u1' }, { slug: 'proj-2', ownerId: 'u1' }],
            user_dxf_files: [{ ...ours, slug: 'part.dxf', svgFileSlug: 'part.svg' }, ...files],
            nesting_jobs: [{ ...ours, status: 'done', dxf_files: ['plan.dxf'], svg_files: ['plan.svg'] }, ...jobs],
        })
        const names = { userDxf: 'part.dxf', validDxf: 'part.dxf', userDxfFilesSvg: 'part.svg', nestDxf: 'plan.dxf', nestSvg: 'plan.svg' }
        for (const [bucket, name] of Object.entries(names)) {
            state.buckets[bucket] = fakeBucket(bucket, [
                blob(name, 'mine'), blob(name, 'foreign', 'u2'), { _id: 'unknown', filename: name },
                blob('other-0.dxf'), blob('other-1.dxf'),
            ])
        }
        expect(await deleteProjectCascade(DOMAINS.bin, 'u1', 'proj-1')).toEqual({ files: 1, jobs: 1, blobs: 5 })
        for (const bucket of Object.values(state.buckets)) expect(bucket.deleted).toEqual(['mine'])
        expect(await remaining('user_dxf_files')).toEqual(files)
        expect(await remaining('nesting_jobs')).toEqual(jobs)
    })

    it('404 si le projet est inexistant', async () => {
        state.db = fakeDb({ projects: [] })
        await expect(deleteProjectCascade(DOMAINS.bin, 'u1', 'nope')).rejects.toMatchObject({ statusCode: 404 })
    })

    it('404 si le projet appartient à un autre utilisateur (existence jamais révélée)', async () => {
        state.db = fakeDb({ projects: [{ slug: 'proj-1', ownerId: 'u2' }] })
        await expect(deleteProjectCascade(DOMAINS.bin, 'u1', 'proj-1')).rejects.toMatchObject({ statusCode: 404 })
        expect(await remaining('projects')).toHaveLength(1)
        expect(state.db.collection('projects').calls.deleteOne).toEqual([])
    })

    it('403 sur un projet démo possédé, 404 sur la démo partagée', async () => {
        state.db = fakeDb({
            projects: [
                { slug: 'demo-owned', ownerId: 'u1', isDemo: true },
                // La démo partagée a un ownerId technique : pour tout
                // utilisateur elle est « inexistante » (404), jamais 403.
                { slug: 'demo', ownerId: 'demo', isDemo: true },
            ],
        })
        await expect(deleteProjectCascade(DOMAINS.bin, 'u1', 'demo-owned')).rejects.toMatchObject({ statusCode: 403 })
        await expect(deleteProjectCascade(DOMAINS.bin, 'u1', 'demo')).rejects.toMatchObject({ statusCode: 404 })
        expect(await remaining('projects')).toHaveLength(2)
    })

    it.each(['pending', 'processing', 'awaiting_local', 'reserving_local'])('409 jobs_in_progress avec un job %s', async (status) => {
        state.db = fakeDb({
            projects: [{ slug: 'proj-1', ownerId: 'u1' }],
            nesting_jobs: [{ slug: 'j1', ownerId: 'u1', projectSlug: 'proj-1', status }],
        })
        await expect(deleteProjectCascade(DOMAINS.bin, 'u1', 'proj-1')).rejects.toMatchObject({
            statusCode: 409,
            statusMessage: 'jobs_in_progress',
        })
        // Rien n'a été touché : le projet reste supprimable une fois le
        // calcul terminé.
        expect(await remaining('projects')).toHaveLength(1)
        expect(await remaining('nesting_jobs')).toHaveLength(1)
        expect(state.db.collection('projects').calls.deleteOne).toEqual([])
    })
})

describe('deleteProjectCascade — projet local (J-090)', () => {
    it('zéro blob côté serveur, jobs supprimés', async () => {
        state.db = fakeDb({
            projects: [{ slug: 'loc-1', ownerId: 'u1', local: true }],
            nesting_jobs: [
                { slug: 'j-done', ownerId: 'u1', projectSlug: 'loc-1', status: 'done', dxf_files: [], svg_files: [], alternatives: [] },
                { slug: 'j-failed', ownerId: 'u1', projectSlug: 'loc-1', status: 'failed' },
            ],
        })
        // Aucun bucket seedé : les résolutions auto-vivifiées restent vides.
        const result = await deleteProjectCascade(DOMAINS.bin, 'u1', 'loc-1')
        expect(result).toEqual({ files: 0, jobs: 2, blobs: 0 })
        expect(await remaining('projects')).toEqual([])
        expect(await remaining('nesting_jobs')).toEqual([])
    })
})

describe('deleteProjectCascade — restitutions de quota du navigateur', () => {
    const period = '2026-09'
    const remove = () => deleteProjectCascade(DOMAINS.bin, 'u1', 'proj-1')
    const blocked = { statusCode: 409, statusMessage: 'jobs_in_progress' }
    const pending = i => ({
        _id: 'refund-' + i, ownerId: 'u1', projectSlug: 'proj-1', slug: 'nested-' + i, status: 'cancelled',
        charge: { type: 'free', period, refundPending: true },
    })
    function setup(n) {
        const user = { id: 'u1', freeNestingPeriod: period, freeNestingUsed: n }
        const jobs = Array.from({ length: n }, (_, i) => pending(i))
        state.db = fakeDb({
            users: [user],
            projects: [{ slug: 'proj-1', ownerId: 'u1' }],
            user_dxf_files: [{ ownerId: 'u1', projectSlug: 'proj-1', slug: 'part.dxf' }],
            nesting_jobs: jobs,
        })
        state.buckets.userDxf = fakeBucket('userDxf', [blob('part.dxf')])
        return { user, jobs, collection: state.db.collection('nesting_jobs') }
    }

    const token = '11111111-2222-4333-8444-555555555555'
    function provisional(createdAt = new Date(Date.now() - 11 * 60_000)) {
        return {
            ...pending(0), status: 'reserving_local', createdAt, enqueueToken: token,
            charge: { type: 'free', period, reservation: token, refundPending: true },
        }
    }

    it('reprend la réservation orpheline et le remboursement terminal avant de supprimer le projet', async () => {
        const { user, jobs } = setup(2)
        jobs[0] = provisional()
        const foreign = { ...provisional(), _id: 'foreign', ownerId: 'u2' }
        jobs.push(structuredClone(foreign))
        await expect(remove()).resolves.toEqual({ files: 1, jobs: 1, blobs: 1 })
        expect(user.freeNestingUsed).toBe(0)
        expect(user.freeNestingRefunds).toEqual({ [token]: true, 'refund-1': true })
        expect(jobs).toEqual([foreign])
        expect(await remaining('projects')).toEqual([])
    })

    it('préserve une réservation récente et son débit en refusant la suppression', async () => {
        const { user, jobs } = setup(1)
        const now = new Date()
        jobs[0] = provisional(now)
        user.freeNestingPending = { [token]: now }
        await expect(remove()).rejects.toMatchObject(blocked)
        expect(user.freeNestingUsed).toBe(1)
        expect(user.freeNestingPending).toEqual({ [token]: now })
        expect(jobs).toEqual([provisional(now)])
        expect(await remaining('projects')).toHaveLength(1)
        expect(state.buckets.userDxf.deleted).toEqual([])
    })

    it('garde la preuve après une panne de reprise et réessaie sans double crédit', async () => {
        const { user, jobs, collection } = setup(1)
        jobs[0] = provisional()
        user.freeNestingUsed = 2
        vi.spyOn(collection, 'deleteOne').mockRejectedValueOnce(new Error('job unavailable'))
        await expect(remove()).rejects.toThrow('job unavailable')
        expect(user.freeNestingUsed).toBe(1)
        expect(user.freeNestingRefunds).toEqual({ [token]: true })
        expect(jobs[0].charge.refundPending).toBe(true)
        expect(await remaining('projects')).toHaveLength(1)
        expect(await remaining('user_dxf_files')).toHaveLength(1)
        expect(state.buckets.userDxf.deleted).toEqual([])
        await expect(remove()).resolves.toEqual({ files: 1, jobs: 0, blobs: 1 })
        expect(user.freeNestingUsed).toBe(1)
        expect(jobs).toHaveLength(0)
    })

    it('répare le crédit avant d’effacer le job sans créditer une seconde fois un reçu existant', async () => {
        const { user, jobs } = setup(2)
        user.freeNestingRefunds = { 'refund-0': true }
        jobs.push({ ...pending(3), ownerId: 'u2' })
        await expect(remove()).resolves.toEqual({ files: 1, jobs: 2, blobs: 1 })
        expect(user.freeNestingUsed).toBe(1)
        expect(user.freeNestingRefunds).toEqual({ 'refund-0': true, 'refund-1': true })
        expect(jobs).toEqual([{ ...pending(3), ownerId: 'u2' }])
    })

    it('si le compteur est indisponible, préserve le projet, les fichiers et les preuves', async () => {
        const { jobs } = setup(1)
        state.db.collection('users').updateOne = vi.fn().mockRejectedValue(new Error('counter unavailable'))
        await expect(remove()).rejects.toThrow('counter unavailable')
        expect(jobs).toEqual([pending(0)])
        expect(await remaining('projects')).toHaveLength(1)
        expect(await remaining('user_dxf_files')).toHaveLength(1)
        expect(state.buckets.userDxf.deleted).toEqual([])
    })

    it('borne la reprise et refuse la cascade si le projet a encore une restitution en attente', async () => {
        const { jobs, user } = setup(21)
        await expect(remove()).rejects.toMatchObject(blocked)
        expect(user.freeNestingUsed).toBe(1)
        expect(jobs).toHaveLength(21)
        expect(state.buckets.userDxf.deleted).toEqual([])
        await expect(remove()).resolves.toEqual({ files: 1, jobs: 21, blobs: 1 })
        expect(user.freeNestingUsed).toBe(0)
    })

    it('refuse avant la cascade si le calcul se termine pendant la vérification des jobs actifs', async () => {
        const { jobs, collection } = setup(1)
        jobs[0].status = 'awaiting_local'
        delete jobs[0].charge.refundPending
        const findOne = collection.findOne
        collection.findOne = async filter => {
            if (filter.status || filter.$or) jobs[0] = pending(0)
            return findOne(filter)
        }
        await expect(remove()).rejects.toMatchObject(blocked)
        expect(state.buckets.userDxf.deleted).toEqual([])
        expect(jobs).toEqual([pending(0)])
    })

    it.each(['awaiting_local', 'cancelled'])('préserve un calcul %s apparu juste avant la suppression des jobs', async status => {
        const { jobs, collection } = setup(0)
        const late = { ...pending('late'), status }
        if (status === 'awaiting_local') delete late.charge.refundPending
        const removeJobs = collection.deleteMany
        collection.deleteMany = async filter => {
            jobs.push(late)
            return removeJobs(filter)
        }
        await expect(remove()).rejects.toMatchObject(blocked)
        expect(jobs).toEqual([late])
        expect(await remaining('projects')).toHaveLength(1)
    })
})

describe('deleteProjectCascade — idempotence', () => {
    it('blob manquant ou delete en échec : warn, la cascade continue, rappel = 404', async () => {
        state.db = fakeDb({
            projects: [{ slug: 'proj-1', ownerId: 'u1' }],
            user_dxf_files: [{ slug: 'f-a.dxf', name: 'a', ownerId: 'u1', projectSlug: 'proj-1' }],
            nesting_jobs: [
                // Le job liste un blob résultat absent du bucket : rien à
                // supprimer, aucune erreur.
                { slug: 'j1', ownerId: 'u1', projectSlug: 'proj-1', status: 'done', dxf_files: ['ghost_part_1.dxf'], svg_files: [], alternatives: [] },
            ],
        })
        state.buckets = {
            userDxf: fakeBucket('userDxf', [blob('f-a.dxf')], { failOn: ['id:f-a.dxf'] }),
        }

        const result = await deleteProjectCascade(DOMAINS.bin, 'u1', 'proj-1')
        expect(result).toEqual({ files: 1, jobs: 1, blobs: 0 })
        expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('f-a.dxf'))
        expect(await remaining('projects')).toEqual([])

        // Rappel sur un projet déjà supprimé : 404, jamais de crash.
        await expect(deleteProjectCascade(DOMAINS.bin, 'u1', 'proj-1')).rejects.toMatchObject({ statusCode: 404 })
    })
})
