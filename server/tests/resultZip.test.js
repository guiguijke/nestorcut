import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createServer } from 'node:http'
import { Readable } from 'node:stream'
import { createApp, createError, toNodeListener, eventHandler, setResponseHeaders } from 'h3'
import { unzipSync } from 'fflate'
import './helpers/h3Shims'

// M4 : une erreur de flux GridFS pendant la génération du ZIP multi-tôles ne
// doit jamais produire un ZIP tronqué servi en 200 « valide ».
globalThis.setResponseHeaders = setResponseHeaders

const state = vi.hoisted(() => ({ db: null, bucket: null, errors: [], cap: 2, job: null }))

vi.mock('#imports', () => ({ getRouterParam: (event, name) => event._params?.[name] }))
vi.mock('~~/server/db/mongo', () => ({
    connectDB: async () => state.db,
    getDxfResultBucket: async () => state.bucket,
}))
vi.mock('~~/server/tracking/add', () => ({ trackEvent: vi.fn() }))
vi.mock('~~/server/utils/vault', () => ({ requireFileAccess: vi.fn() }))
vi.mock('~~/server/utils/crypto', () => ({ createDecryptStream: vi.fn() }))
vi.mock('~~/server/utils/logger', () => ({
    default: { info: vi.fn(), warn: vi.fn(), error: (m) => state.errors.push(m) },
}))
// O2 (02/11) : le resolver du plafond est simulé (son comportement — flag K,
// palier, reprise Stripe — est verrouillé par downloadSheetCap.test.js).
vi.mock('~~/server/utils/entitlement', () => ({
    downloadSheetCapForUser: vi.fn(async () => state.cap),
    isWithinFreeDownloadCap: (n) => Number.isSafeInteger(n) && n >= 1 && n <= 2,
}))

import zipRoute from '~~/server/api/files/result/zip/[nestslug].get'
import { requireFileAccess } from '~~/server/utils/vault'
import { downloadSheetCapForUser } from '~~/server/utils/entitlement'

const dxfDocs = (names) => names.map((filename, _id) => ({
    _id, filename, uploadDate: _id, metadata: { ownerId: 'u1' },
}))

// `find` respecte `$in` ; `reverse` rend les documents dans l'ordre inverse
// (l'ordre de find n'est pas celui des tôles : la route doit trier, D6).
function makeBucket(names, { failOn, reverse = false, revisions } = {}) {
    const docs = revisions ?? dxfDocs(names)
    return {
        find: (q) => ({
            sort(order) { this.order = order; return this },
            async toArray() {
                const hits = docs.filter((d) => q.filename.$in.includes(d.filename) && d.metadata.ownerId === q['metadata.ownerId'])
                if (reverse) hits.reverse()
                if (this.order) hits.sort((a, b) => (a.uploadDate - b.uploadDate) * this.order.uploadDate || (a._id - b._id) * this.order._id)
                return hits
            },
        }),
        openDownloadStream: (id) => {
            const name = docs.find(d => d._id === id).filename
            if (name !== failOn) return Readable.from([Buffer.from(`DXF ${name}`)])
            // Émet des octets puis une erreur de flux au milieu de la lecture.
            const s = new Readable({ read() {} })
            s.push(Buffer.alloc(1024, 'x'))
            setTimeout(() => s.destroy(new Error('gridfs boom')), 20)
            return s
        },
    }
}

let server
let base
beforeAll(async () => {
    const app = createApp()
    app.use(eventHandler((event) => {
        event.context.auth = { userId: 'u1' }
        event._params = { nestslug: 'nest-1' }
        return zipRoute(event)
    }))
    server = createServer(toNodeListener(app))
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${server.address().port}`
})
afterAll(() => new Promise((resolve) => server.close(resolve)))

beforeEach(() => {
    state.errors = []
    state.cap = 2 // Free par défaut
    state.job = { slug: 'nest-1', dxf_files: ['a.dxf', 'b.dxf'] }
    state.db = { collection: () => ({ findOne: async () => state.job }) }
    vi.mocked(downloadSheetCapForUser).mockClear()
})

// Noms des entrées d'un ZIP, dans l'ordre, lus dans le répertoire central
// (archiver écrit des descripteurs de données : les tailles des en-têtes
// locaux ne sont pas fiables pour sauter d'une entrée à l'autre).
function zipEntryNames(buf) {
    const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
    if (eocd < 0) throw new Error('ZIP sans fin de répertoire central')
    const count = buf.readUInt16LE(eocd + 10)
    let off = buf.readUInt32LE(eocd + 16)
    const names = []
    for (let i = 0; i < count; i++) {
        if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error('en-tête central attendu')
        const nameLen = buf.readUInt16LE(off + 28)
        const extraLen = buf.readUInt16LE(off + 30)
        const commentLen = buf.readUInt16LE(off + 32)
        names.push(buf.subarray(off + 46, off + 46 + nameLen).toString('utf8'))
        off += 46 + nameLen + extraLen + commentLen
    }
    return names
}

const SHEETS3 = ['j_alt0_part_1.dxf', 'j_alt0_part_2.dxf', 'j_alt0_part_3.dxf']

describe('GET /api/files/result/zip/[nestslug]', () => {
    it('sert le ZIP complet quand tous les flux sont sains', async () => {
        state.bucket = makeBucket(['a.dxf', 'b.dxf'])
        const res = await fetch(`${base}/api/files/result/zip/nest-1`)
        expect(res.status).toBe(200)
        const buf = Buffer.from(await res.arrayBuffer())
        expect(buf.subarray(0, 2).toString()).toBe('PK')
        expect(buf.includes('a.dxf')).toBe(true)
        expect(buf.includes('b.dxf')).toBe(true)
    })

    it('flux GridFS en erreur en cours de route : jamais un ZIP complet en 200, erreur journalisée', async () => {
        state.bucket = makeBucket(['a.dxf', 'b.dxf'], { failOn: 'b.dxf' })
        let outcome
        try {
            const res = await fetch(`${base}/api/files/result/zip/nest-1`)
            await res.arrayBuffer()
            outcome = { status: res.status, ok: true }
        } catch {
            outcome = { ok: false } // connexion détruite : échec réseau côté client
        }
        // Soit échec réseau, soit 500 propre ; jamais un corps lu jusqu'au bout sous 200.
        expect(outcome.ok && outcome.status === 200).toBe(false)
        await vi.waitFor(() => expect(state.errors.some((m) => m.includes('gridfs boom'))).toBe(true))
    })

    it('fichier source manquant : 404 avant tout en-tête de ZIP', async () => {
        state.bucket = makeBucket(['a.dxf'])
        const res = await fetch(`${base}/api/files/result/zip/nest-1`)
        expect(res.status).toBe(404)
        expect(res.headers.get('content-type')).not.toBe('application/zip')
    })
})

describe('GET /api/files/result/zip/[nestslug] — tôles téléchargeables (O2)', () => {
    it('refuse un calcul dont la géométrie de coupe est incertaine, même avec un ancien manifeste', async () => {
        state.job.errorCode = 'cut_geometry_unverified'
        const res = await fetch(`${base}/api/files/result/zip/nest-1`)
        expect(res.status).toBe(409)
        expect(res.headers.get('content-type')).not.toBe('application/zip')
    })

    it('deux révisions de la première tôle ne remplacent pas la seconde', async () => {
        state.bucket = makeBucket([SHEETS3[0], SHEETS3[0]])
        const res = await fetch(`${base}/api/files/result/zip/nest-1`)
        expect(res.status).toBe(404)
    })

    it('sert une seule fois la dernière révision de chaque fichier', async () => {
        const revisions = dxfDocs([SHEETS3[0], SHEETS3[0], SHEETS3[1], SHEETS3[0]])
        revisions[3].metadata.ownerId = 'another-owner'
        state.bucket = makeBucket([], { revisions: [revisions[1], revisions[0], revisions[2], revisions[3]] })
        const read = vi.spyOn(state.bucket, 'openDownloadStream')
        const res = await fetch(`${base}/api/files/result/zip/nest-1`)
        expect(res.status).toBe(200)
        expect(zipEntryNames(Buffer.from(await res.arrayBuffer()))).toEqual(SHEETS3.slice(0, 2))
        expect(read.mock.calls.map(([id]) => id)).toEqual([1, 2])
    })

    it('refuse un manifeste vide avant d’ouvrir un ZIP', async () => {
        state.job.dxf_files = []
        const res = await fetch(`${base}/api/files/result/zip/nest-1`)
        expect(res.status).toBe(404)
    })

    beforeEach(() => {
        state.job = { slug: 'nest-1', projectSlug: 'p1', dxf_files: [...SHEETS3] }
    })

    it("Free, 3 tôles : 200, ZIP des tôles 1-2 dans l'ordre des tôles, nom partiel", async () => {
        state.bucket = makeBucket(SHEETS3, { reverse: true })
        const res = await fetch(`${base}/api/files/result/zip/nest-1`)
        expect(res.status).toBe(200)
        expect(res.headers.get('content-disposition')).toContain('nesting-nest-1-sheets-1-2.zip')
        const names = zipEntryNames(Buffer.from(await res.arrayBuffer()))
        expect(names).toEqual(['j_alt0_part_1.dxf', 'j_alt0_part_2.dxf'])
        expect(downloadSheetCapForUser).toHaveBeenCalledWith('u1', { paidPlansDisabled: undefined })
    })

    it('payant (plafond Infinity, reprise Stripe comprise) : 3 entrées, nom inchangé', async () => {
        state.cap = Infinity
        state.bucket = makeBucket(SHEETS3, { reverse: true })
        const res = await fetch(`${base}/api/files/result/zip/nest-1`)
        expect(res.status).toBe(200)
        const disposition = res.headers.get('content-disposition')
        expect(disposition).toContain('nesting-nest-1.zip')
        expect(disposition).not.toContain('sheets-1-')
        const names = zipEntryNames(Buffer.from(await res.arrayBuffer()))
        // D6 : ordre de dxf_files, même quand find rend l'ordre inverse.
        expect(names).toEqual(SHEETS3)
    })

    it('Free sur un job démo : 3 entrées, resolver jamais appelé', async () => {
        state.job = { slug: 'nest-1', projectSlug: 'demo', dxf_files: [...SHEETS3] }
        state.bucket = makeBucket(SHEETS3)
        const res = await fetch(`${base}/api/files/result/zip/nest-1`)
        expect(res.status).toBe(200)
        expect(res.headers.get('content-disposition')).toContain('nesting-nest-1.zip')
        expect(zipEntryNames(Buffer.from(await res.arrayBuffer()))).toEqual(SHEETS3)
        expect(downloadSheetCapForUser).not.toHaveBeenCalled()
    })

    it('Free sur un job au profil démo (params.computeLevel) : 3 entrées', async () => {
        state.job = { slug: 'nest-1', projectSlug: 'p1', params: { computeLevel: 'demo' }, dxf_files: [...SHEETS3] }
        state.bucket = makeBucket(SHEETS3)
        const res = await fetch(`${base}/api/files/result/zip/nest-1`)
        expect(res.status).toBe(200)
        expect(zipEntryNames(Buffer.from(await res.arrayBuffer()))).toEqual(SHEETS3)
        expect(downloadSheetCapForUser).not.toHaveBeenCalled()
    })

    it("flag paidPlansDisabled 'true' : transmis tel quel au resolver", async () => {
        const prev = globalThis.useRuntimeConfig
        globalThis.useRuntimeConfig = () => ({ public: { paidPlansDisabled: 'true' } })
        try {
            state.cap = Infinity
            state.bucket = makeBucket(SHEETS3)
            const res = await fetch(`${base}/api/files/result/zip/nest-1`)
            expect(res.status).toBe(200)
            await res.arrayBuffer()
            expect(downloadSheetCapForUser).toHaveBeenCalledWith('u1', { paidPlansDisabled: 'true' })
        } finally {
            globalThis.useRuntimeConfig = prev
        }
    })

    it("Free, bucket sans la tôle 3 : 200, la tôle 3 n'est plus attendue", async () => {
        state.bucket = makeBucket(['j_alt0_part_1.dxf', 'j_alt0_part_2.dxf'])
        const res = await fetch(`${base}/api/files/result/zip/nest-1`)
        expect(res.status).toBe(200)
        expect(zipEntryNames(Buffer.from(await res.arrayBuffer()))).toEqual(['j_alt0_part_1.dxf', 'j_alt0_part_2.dxf'])
    })

    it('payant, bucket sans la tôle 3 : 404 (jamais un ZIP auquel il manque une tôle)', async () => {
        state.cap = Infinity
        state.bucket = makeBucket(['j_alt0_part_1.dxf', 'j_alt0_part_2.dxf'])
        const res = await fetch(`${base}/api/files/result/zip/nest-1`)
        expect(res.status).toBe(404)
    })
})

describe('ZIP du rapport — option visible', () => {
    const url = (query = 'option=2') => base + '/api/files/result/zip/nest-1?' + query
    // Le worker trie les options après avoir nommé les DXF. Le rang du
    // fichier et l’index du tableau présenté à l’utilisateur diffèrent.
    const files = (rank, count) => Array.from({ length: count }, (_, i) => 'nest-1_alt' + rank + '_part_' + (i + 1) + '.dxf')
    const first = files(7, 3)
    const second = files(0, 4)
    const alternative = names => ({ layoutCount: names.length, dxf_files: [...names] })
    beforeEach(() => {
        state.cap = Infinity
        state.job = {
            slug: 'nest-1', ownerId: 'u1', projectSlug: 'p1', status: 'done',
            dxf_files: first, alternatives: [alternative(first), alternative(second)],
        }
        state.bucket = makeBucket([...first, ...second], { reverse: true })
    })

    it.each([3, 4])('sert les fichiers exacts de la seconde option de %i tôles', async count => {
        const selected = second.slice(0, count)
        state.job.alternatives[1] = alternative(selected)
        const res = await fetch(url())
        expect(res.status).toBe(200)
        expect(res.headers.get('cache-control')).toBe('private, no-store')
        expect(res.headers.get('content-disposition')).toBe('attachment; filename=nesting-nest-1-option-2.zip')
        const buf = Buffer.from(await res.arrayBuffer())
        expect(zipEntryNames(buf)).toEqual(selected)
        expect(Object.values(unzipSync(buf)).map(b => Buffer.from(b).toString())).toEqual(selected.map(n => 'DXF ' + n))
    })

    it('distingue la première option explicite du ZIP historique de la carte', async () => {
        state.job.dxf_files = second
        for (const [query, expected, suffix] of [['option=1', first, '-option-1'], ['other=2', second, '']]) {
            const res = await fetch(url(query))
            expect(zipEntryNames(Buffer.from(await res.arrayBuffer()))).toEqual(expected)
            expect(res.headers.get('content-disposition')).toContain('nesting-nest-1' + suffix + '.zip')
        }
    })

    it('Free garde les numéros autorisés dans l’ordre du manifeste de l’option', async () => {
        state.cap = 2
        state.job.alternatives[1].dxf_files.reverse()
        const res = await fetch(url())
        expect(res.status).toBe(200)
        expect(res.headers.get('content-disposition')).toContain('nesting-nest-1-option-2-sheets-1-2.zip')
        expect(zipEntryNames(Buffer.from(await res.arrayBuffer()))).toEqual([second[1], second[0]])
    })

    it('Free garde un nom historique sûr, même sans numéro', async () => {
        state.cap = 2
        const names = ['ancien.dxf', second[1], second[2]]
        state.job.alternatives[1] = alternative(names)
        state.bucket = makeBucket(names)
        const res = await fetch(url())
        expect(zipEntryNames(Buffer.from(await res.arrayBuffer()))).toEqual(names.slice(0, 2))
    })

    it('préserve la démo sans appliquer de plafond', async () => {
        state.cap = 2
        state.job.projectSlug = 'demo'
        const names = ['ancien.dxf', ...second]
        state.job.alternatives[1] = alternative(names)
        state.bucket = makeBucket(names)
        const res = await fetch(url())
        expect(zipEntryNames(Buffer.from(await res.arrayBuffer()))).toEqual(names)
        expect(downloadSheetCapForUser).not.toHaveBeenCalled()
    })

    async function refuse(code, query) {
        const read = vi.spyOn(state.bucket, 'openDownloadStream')
        const res = await fetch(url(query))
        await res.arrayBuffer()
        expect(res.status).toBe(code)
        expect(res.headers.has('content-disposition')).toBe(false)
        expect(read).not.toHaveBeenCalled()
    }

    it.each(['', '0', '-1', '1.5', '02', '2&option=1', '9007199254740992'])(
        'refuse le numéro ambigu ou invalide %s', value => refuse(400, 'option=' + value))

    it('ne revient jamais au ZIP de la carte pour une option absente', () => refuse(404, 'option=3'))

    it.each([
        { dxf_files: null }, { dxf_files: [] }, { layoutCount: 5 }, { report: { sheets: [{}, {}] } },
        { dxf_files: [second[0], second[0], second[2], second[3]] },
        { dxf_files: [first[0], ...second.slice(1)] },
        { dxf_files: ['../plan.dxf', ...second.slice(1)] },
        { dxf_files: ['other_alt0_part_1.dxf', ...second.slice(1)] },
    ])('refuse le manifeste incomplet ou incohérent %j', patch => {
        Object.assign(state.job.alternatives[1], patch)
        state.bucket = makeBucket([...first, ...(patch.dxf_files || second)])
        return refuse(404)
    })

    it.each([{ status: 'error' }, { purgedAt: new Date() }, { localOnly: true }])(
        'refuse une archive indisponible %j', fields => {
            Object.assign(state.job, fields)
            return refuse(404)
        })

    it.each([{ insideSheet: false }, { overlapFree: false }, { zoneClear: false }, { duplicatePoses: 1 },
        { cutClearance: { status: 'rejected' } }])('refuse le diagnostic défavorable %j', report => {
        state.job.alternatives[1].report = report
        return refuse(409)
    })

    it('ne bloque pas une option valide pour un défaut limité à une autre', async () => {
        state.job.alternatives[0].report = { insideSheet: false }
        const res = await fetch(url())
        expect(zipEntryNames(Buffer.from(await res.arrayBuffer()))).toEqual(second)
    })

    it('respecte le refus de coupe du calcul malgré un manifeste présent', () => {
        state.job.errorCode = 'cut_geometry_unverified'
        return refuse(409)
    })

    it('Free ne reçoit aucun DXF si une option utilise une tôle importée', () => {
        state.cap = 2
        state.job.alternatives[0].report = { totals: { shapedSheetCount: 1 } }
        return refuse(404)
    })

    it('refuse la requête anonyme avant toute recherche', async () => {
        const findOne = vi.fn()
        state.db = { collection: () => ({ findOne }) }
        await expect(zipRoute({ context: {}, _params: { nestslug: 'nest-1' } })).rejects.toMatchObject({ statusCode: 401 })
        expect(findOne).not.toHaveBeenCalled()
    })

    it('exige le calcul et toutes les révisions auprès du même propriétaire', async () => {
        const findOne = vi.fn(async () => state.job)
        state.db = { collection: () => ({ findOne }) }
        const revisions = dxfDocs([...first, ...second])
        revisions.at(-1).metadata.ownerId = 'u2'
        state.bucket = makeBucket([], { revisions })
        await refuse(404)
        expect(findOne).toHaveBeenCalledWith({ slug: 'nest-1', ownerId: 'u1', status: { $ne: 'reserving_local' } })
    })

    it('contrôle le coffre de l’option avant toute lecture de fichier', async () => {
        const revisions = dxfDocs([...first, ...second])
        revisions.at(-1).metadata.enc = true
        state.bucket = makeBucket([], { revisions })
        vi.mocked(requireFileAccess).mockRejectedValueOnce(createError({ statusCode: 403, statusMessage: 'vault_locked' }))
        await refuse(403)
        expect(requireFileAccess).toHaveBeenCalledWith('u1')
    })
})
