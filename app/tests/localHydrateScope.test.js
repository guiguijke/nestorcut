import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getLocalRecord, hydrateLocalItem, hydrateLocalItems, invalidateLocalRecords, loadLocalRecords } from '../composables/localHydrate'
import { confirmLocalResult, discardUnconfirmedResult, readLocalResults, listLocalResults } from '../composables/localResultsStore'

vi.mock('../composables/localResultsStore', () => ({
    readLocalResults: vi.fn(), listLocalResults: vi.fn(), confirmLocalResult: vi.fn(), discardUnconfirmedResult: vi.fn(),
}))

const session = id => vi.stubGlobal('authStore', { getters: { user: { id } } })
const item = { slug: 'j', status: 'done', projectSlug: 'demo', localOnly: true, projectLocal: true }
const record = {
    slug: 'j', projectSlug: 'demo',
    orderSnapshot: { version: 1, jobSlug: 'j', projectSlug: 'demo', ownerId: 'owner' },
    alternatives: [{ altId: 0, layoutCount: 1, svgs: ['<svg/>'], dxfs: [{ content: '0\nEOF\n' }] }],
    copies: [{ version: 2 }],
}

beforeEach(() => {
    session('owner')
    readLocalResults.mockReset().mockResolvedValue([])
    listLocalResults.mockReset().mockResolvedValue([record])
    confirmLocalResult.mockReset().mockResolvedValue([])
    discardUnconfirmedResult.mockReset().mockResolvedValue(true)
})
afterEach(() => {
    invalidateLocalRecords()
    vi.unstubAllGlobals()
})

describe('lecture momentanément indisponible', () => {
    it('une copie sauvegardée pendant la lecture reste disponible pour les deux appels', async () => {
        let finish
        listLocalResults.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
        const pending = [hydrateLocalItems([item]), hydrateLocalItems([item])]
        invalidateLocalRecords()
        finish([{ ...record, copies: [] }])
        for (const [result] of await Promise.all(pending)) {
            expect(result.localRecord).toBe(record)
            expect(result.localElsewhere).not.toBe(true)
        }
        expect(listLocalResults).toHaveBeenCalledTimes(2)
    })

    it('une deuxième invalidation pendant la reprise impose une nouvelle demande explicite', async () => {
        listLocalResults.mockResolvedValueOnce([record]).mockImplementationOnce(async () => {
            await Promise.resolve()
            invalidateLocalRecords()
            return [record]
        })
        const pending = loadLocalRecords()
        invalidateLocalRecords()
        expect(await pending).toEqual({})
        expect(listLocalResults).toHaveBeenCalledTimes(2)
        expect(getLocalRecord(item.slug)).toBeNull()
        expect((await loadLocalRecords()).j).toBe(record)
        expect(listLocalResults).toHaveBeenCalledTimes(3)
    })

    it('un ancien succès ne relance pas une lecture plus récente déjà en échec', async () => {
        let finish
        listLocalResults.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
            .mockRejectedValueOnce(new Error('AbortError'))
        const pending = loadLocalRecords()
        invalidateLocalRecords()
        expect(await loadLocalRecords()).toEqual({})
        finish([record])
        expect(await pending).toEqual({})
        expect(listLocalResults).toHaveBeenCalledTimes(2)
    })

    it('ne reprend pas une lecture invalidée après un changement de compte', async () => {
        const pending = hydrateLocalItems([item])
        invalidateLocalRecords()
        session('other')
        expect(await pending).toEqual([])
        expect(getLocalRecord(item.slug)).toBeNull()
        expect(listLocalResults).toHaveBeenCalledTimes(1)
    })

    it('ne mémorise pas la panne, retrouve les copies et contrôle le compte à la demande suivante', async () => {
        listLocalResults.mockRejectedValueOnce(new Error('indexeddb_blocked'))
        const [failed] = await hydrateLocalItems([item])
        expect(failed.localRecord).toBeUndefined()
        expect(failed.downloadUrl).toBeUndefined()
        expect(listLocalResults).toHaveBeenCalledTimes(1)
        const [done] = await hydrateLocalItems([item])
        expect(done.localRecord).toBe(record)
        expect(done.localRecord.copies).toEqual(record.copies)
        session('other')
        expect((await hydrateLocalItems([item]))[0].localRecord).toBeUndefined()
        expect(listLocalResults).toHaveBeenCalledTimes(2)
    })

    it('ne livre pas un plan obsolète pendant ou après un rechargement en échec', async () => {
        await loadLocalRecords()
        let fail
        listLocalResults.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
        const reload = loadLocalRecords(true)
        const simultaneous = loadLocalRecords()
        expect(getLocalRecord(item.slug)).toBeNull()
        fail(new Error('AbortError'))
        expect(await Promise.all([reload, simultaneous])).toEqual([{}, {}])
        expect(listLocalResults).toHaveBeenCalledTimes(2)
        listLocalResults.mockResolvedValueOnce([])
        expect(await loadLocalRecords()).toEqual({})
        expect(await loadLocalRecords()).toEqual({})
        expect(listLocalResults).toHaveBeenCalledTimes(3)
    })

    it('une panne tardive après invalidation ne déclenche pas de lecture spontanée', async () => {
        let fail
        listLocalResults.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
        const pending = loadLocalRecords()
        invalidateLocalRecords()
        fail(new Error('AbortError'))
        expect(await pending).toEqual({})
        expect(getLocalRecord(item.slug)).toBeNull()
        expect(listLocalResults).toHaveBeenCalledTimes(1)
    })
})

describe('publication depuis un autre onglet', () => {
    const pending = { ...record, copies: undefined, createdAt: 12, quotaPending: true, ownerId: 'owner' }
    const failed = { ...item, localOnly: false, status: 'failed' }
    const previous = { ...record, slug: 'old', orderSnapshot: undefined }

    beforeEach(() => {
        listLocalResults.mockResolvedValue([])
        readLocalResults.mockResolvedValue([pending])
    })

    it('ne lit que la nouvelle clé publiée, confirme la livraison et préserve la copie déjà chargée', async () => {
        listLocalResults.mockResolvedValueOnce([previous])
        const old = { ...item, slug: 'old' }
        await hydrateLocalItems([old])
        const excluded = [{ ...item, status: 'awaiting_local' }, { ...item, wasCancelled: true },
            { ...item, purgedAt: 1 }, { ...item, localOnly: false }, { ...failed, isInProgress: true }]
        const rows = await hydrateLocalItems([old, ...excluded])
        expect(rows.slice(1)).toEqual(excluded)
        expect(readLocalResults).not.toHaveBeenCalled()
        const [copy, done] = await hydrateLocalItems([old, item])
        expect(copy.localRecord).toBe(previous)
        expect(done.localRecord).toBe(pending)
        expect(done.alternatives[0].dxfs).toHaveLength(1)
        expect((await hydrateLocalItems([item]))[0].localRecord.quotaPending).toBe(false)
        expect(readLocalResults).toHaveBeenCalledExactlyOnceWith(['j'])
        expect(listLocalResults).toHaveBeenCalledOnce()
        expect(confirmLocalResult).toHaveBeenCalledExactlyOnceWith(pending)
    })

    it('retrouve le plan publié après le début du premier balayage', async () => {
        const scan = Promise.withResolvers()
        listLocalResults.mockReturnValueOnce(scan.promise)
        const loading = loadLocalRecords()
        const reading = hydrateLocalItems([item])
        scan.resolve([])
        await loading
        expect((await reading)[0].localRecord).toBe(pending)
        expect(listLocalResults).toHaveBeenCalledOnce()
        expect(readLocalResults).toHaveBeenCalledExactlyOnceWith(['j'])
    })

    it('groupe les clés absentes du flux sans relire un plan connu', async () => {
        const events = Array.from({ length: 200 }, (_, i) => ({ ...item, slug: 'job' + i }))
        const old = { ...previous, slug: 'job0' }
        const fresh = { ...previous, slug: 'job199' }
        listLocalResults.mockResolvedValueOnce([old])
        await loadLocalRecords()
        readLocalResults.mockResolvedValueOnce([...Array(198).fill(null), fresh])
        const rows = await hydrateLocalItems(events)
        expect(readLocalResults).toHaveBeenCalledExactlyOnceWith(events.slice(1).map(event => event.slug))
        expect(listLocalResults).toHaveBeenCalledOnce()
        expect(rows[0].localRecord).toBe(old)
        expect(rows.filter(row => row.localElsewhere)).toHaveLength(198)
        expect(rows[199].localRecord).toBe(fresh)
    })

    it('retire le plan en attente uniquement après refus définitif', async () => {
        await loadLocalRecords()
        expect((await hydrateLocalItems([failed]))[0]).toBe(failed)
        expect(discardUnconfirmedResult).toHaveBeenCalledExactlyOnceWith(pending)
        expect(confirmLocalResult).not.toHaveBeenCalled()
        expect(getLocalRecord('j')).toBeNull()
    })

    it('écarte les messages d’un autre compte avant lecture et ne supprime pas une copie', async () => {
        await loadLocalRecords()
        await hydrateLocalItems([{ ...failed, ownerId: 'other' }, { ...item, ownerId: 'other' }])
        expect(readLocalResults).not.toHaveBeenCalled()
        const copy = { ...pending, copies: record.copies }
        readLocalResults.mockResolvedValueOnce([copy])
        await hydrateLocalItems([failed])
        expect(discardUnconfirmedResult).not.toHaveBeenCalled()
        expect(getLocalRecord('j')).toBe(copy)
    })

    it('conserve les archives locales sans instantané, sans double lecture de clé', async () => {
        await loadLocalRecords()
        const legacy = { slug: 'j', alternatives: record.alternatives }
        readLocalResults.mockResolvedValueOnce([legacy])
        const old = { ...item, projectSlug: null, status: 'completed', projectLocal: false }
        const rows = await hydrateLocalItems([old, old])
        expect(rows.map(row => row.localRecord)).toEqual([legacy, legacy])
        expect(readLocalResults).toHaveBeenCalledExactlyOnceWith(['j'])
    })

    it('réessaie une lecture en erreur sans perdre un autre résultat ou figer une absence', async () => {
        listLocalResults.mockResolvedValueOnce([previous])
        await loadLocalRecords()
        readLocalResults.mockRejectedValueOnce(new Error('AbortError')).mockResolvedValueOnce([null])
        for (let i = 0; i < 2; i++) {
            const [done, old] = await hydrateLocalItems([item, { ...item, slug: 'old' }])
            expect(done.localElsewhere).toBe(true)
            expect(done.downloadUrl).toBeUndefined()
            expect(old.localRecord).toBe(previous)
            expect(confirmLocalResult).not.toHaveBeenCalled()
        }
        expect((await hydrateLocalItems([item]))[0].localRecord).toBe(pending)
        expect(listLocalResults).toHaveBeenCalledOnce()
    })

    it.each([{ ownerId: 'other' }, { projectSlug: 'other' }, { slug: 'other' },
        { orderSnapshot: { ...record.orderSnapshot, ownerId: 'other' } }])(
        'ne conserve ni ne modifie un résultat hors périmètre %j', async patch => {
            await loadLocalRecords()
            readLocalResults.mockResolvedValue([{ ...pending, ...patch }])
            expect((await hydrateLocalItems([item]))[0].localElsewhere).toBe(true)
            expect((await hydrateLocalItems([failed]))[0]).toBe(failed)
            expect(getLocalRecord('j')).toBeNull()
            expect(confirmLocalResult).not.toHaveBeenCalled()
            expect(discardUnconfirmedResult).not.toHaveBeenCalled()
        })

    it.each(['other', null])('abandonne la lecture au changement de compte vers %s', async id => {
        await loadLocalRecords()
        const delayed = Promise.withResolvers()
        readLocalResults.mockReturnValueOnce(delayed.promise)
        const reading = hydrateLocalItems([item])
        await Promise.resolve()
        expect(readLocalResults).toHaveBeenCalledExactlyOnceWith(['j'])
        session(id)
        delayed.resolve([{ slug: 'j', projectSlug: 'demo', alternatives: record.alternatives }])
        expect(await reading).toEqual([])
        expect(getLocalRecord('j')).toBeNull()
    })

    it('ne remplace pas une copie fraîche après invalidation pendant la lecture ciblée', async () => {
        await loadLocalRecords()
        const delayed = Promise.withResolvers()
        readLocalResults.mockReturnValueOnce(delayed.promise)
        const reading = hydrateLocalItems([item])
        await Promise.resolve()
        expect(readLocalResults).toHaveBeenCalledExactlyOnceWith(['j'])
        invalidateLocalRecords()
        listLocalResults.mockResolvedValueOnce([record])
        await loadLocalRecords()
        delayed.resolve([pending])
        expect((await reading)[0].localRecord).toBe(record)
        expect(getLocalRecord('j')).toBe(record)
        expect(confirmLocalResult).not.toHaveBeenCalled()
        expect(listLocalResults).toHaveBeenCalledTimes(2)
    })

    it('reprend la lecture invalidée sans successeur, une seule fois après succès', async () => {
        await loadLocalRecords()
        readLocalResults.mockImplementationOnce(async () => {
            invalidateLocalRecords()
            return [pending]
        })
        listLocalResults.mockResolvedValueOnce([record])
        const [done] = await hydrateLocalItems([item])
        expect(done.localRecord).toBe(record)
        expect(getLocalRecord('j')).toBe(record)
        expect(listLocalResults).toHaveBeenCalledTimes(2)
        expect(confirmLocalResult).not.toHaveBeenCalled()
    })

    it('ne contourne pas l’échec d’une lecture plus récente', async () => {
        await loadLocalRecords()
        readLocalResults.mockImplementationOnce(async () => {
            invalidateLocalRecords()
            listLocalResults.mockRejectedValueOnce(new Error('AbortError'))
            await loadLocalRecords()
            return [pending]
        })
        expect((await hydrateLocalItems([item]))[0].localRecord).toBeUndefined()
        expect(readLocalResults).toHaveBeenCalledExactlyOnceWith(['j'])
        expect(listLocalResults).toHaveBeenCalledTimes(2)
    })

    it('ne déclenche pas de nouvelle lecture après erreur sur la clé invalidée', async () => {
        await loadLocalRecords()
        readLocalResults.mockImplementationOnce(async () => {
            invalidateLocalRecords()
            throw new Error('AbortError')
        })
        expect((await hydrateLocalItems([item]))[0].localRecord).toBeUndefined()
        expect(readLocalResults).toHaveBeenCalledExactlyOnceWith(['j'])
        expect(listLocalResults).toHaveBeenCalledOnce()
    })
})

describe('SSE et publication des résultats locaux', () => {
    it.each(['failed', 'cancelled', 'error'])('ne retire que le plan en attente pour un statut serveur définitif %s', async status => {
        const pending = { ...record, copies: undefined, createdAt: 12, quotaPending: true, ownerId: 'owner' }
        listLocalResults.mockResolvedValue([pending])
        const failed = { ...item, localOnly: false, status }
        await hydrateLocalItems([{ ...failed, projectSlug: 'other' }, { ...failed, ownerId: 'other' },
            { ...failed, status: 'awaiting_local' }, { ...failed, status: undefined }, { ...failed, status: 409 },
            { ...failed, isInProgress: true }, { ...failed, localOnly: true }])
        expect(discardUnconfirmedResult).not.toHaveBeenCalled()
        expect(getLocalRecord('j')).toBe(pending)
        expect((await hydrateLocalItems([failed]))[0]).toBe(failed)
        expect(discardUnconfirmedResult).toHaveBeenCalledExactlyOnceWith(pending)
        expect(getLocalRecord('j')).toBeNull()
        expect(confirmLocalResult).not.toHaveBeenCalled()
    })

    it('seul le message terminé du bon compte et projet confirme une écriture en attente', async () => {
        const pending = { ...record, ownerId: 'owner', quotaPending: true }
        listLocalResults.mockResolvedValue([pending, { slug: 'old', projectSlug: 'demo', createdAt: 1 }])
        await hydrateLocalItems([{ ...item, projectSlug: 'q' }, { ...item, wasCancelled: true },
            { ...item, status: 'awaiting_local' }, { ...item, ownerId: 'other' }])
        expect(confirmLocalResult).not.toHaveBeenCalled()
        let finish
        confirmLocalResult.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
        const [done] = await hydrateLocalItems([item])
        expect(done.localRecord.copies).toEqual(pending.copies)
        expect(confirmLocalResult).toHaveBeenCalledExactlyOnceWith(pending)
        expect(getLocalRecord('old')).toBeTruthy()
        finish([{ slug: 'old', createdAt: 1 }])
        await Promise.resolve()
        expect(getLocalRecord('old')).toBeNull()
        await hydrateLocalItems([item])
        expect(confirmLocalResult).toHaveBeenCalledOnce()
    })

    it.each(['pending', 'awaiting_local', 'failed', 'error', 'cancelled', undefined])(
        'ne publie pas les artefacts déjà écrits tant que le serveur indique %s', async status => {
            const event = { ...item, status, errorCode: status === 'failed' ? 'local_storage_failed' : undefined }
            await loadLocalRecords()
            expect((await hydrateLocalItems([event]))[0]).toBe(event)
            expect(hydrateLocalItem(event)).toBe(event)
        })

    it('attend la confirmation du quota puis hydrate la démo et ses copies sans nouvelle écriture', async () => {
        const waiting = { ...item, status: 'awaiting_local', localOnly: false }
        const failed = { ...item, status: 'failed', wasCancelled: true, localOnly: false }
        const [before, cancelled, done] = await hydrateLocalItems([waiting, failed, item])
        expect(before).toBe(waiting)
        expect(cancelled).toBe(failed)
        expect(done.localRecord).toBe(record)
        expect(done.localRecord.copies).toEqual([{ version: 2 }])
        expect(done.alternatives[0].dxfs).toHaveLength(1)
        const copy = { ...record, alternatives: [{ layoutCount: 2, svgs: ['one', 'two'] }] }
        expect(hydrateLocalItem(done, copy)).toMatchObject({ isLocal: true, localRecord: copy, isMultiSheet: true })
        expect(done.isMultiSheet).toBe(false)
    })

    it('conserve les archives serveur, les annulations et les résultats expirés tels quels', async () => {
        const archive = { ...item, localOnly: false, downloadUrl: '/api/result/j', svgs: ['server'] }
        const events = [archive, { ...item, wasCancelled: true }, { ...item, purgedAt: 12 }, { ...archive, localOnly: undefined }]
        const rows = await hydrateLocalItems(events)
        events.forEach((event, i) => expect(rows[i]).toBe(event))
    })

    it.each([
        { projectSlug: 'other' }, { projectSlug: null }, { ownerId: 'other' },
        { orderSnapshot: { ...record.orderSnapshot, ownerId: 'other' } },
        { orderSnapshot: { ...record.orderSnapshot, projectSlug: 'other' } },
        { orderSnapshot: { ...record.orderSnapshot, jobSlug: 'other' } },
    ])('écarte le record hors périmètre %j même si le slug est identique', async patch => {
        listLocalResults.mockResolvedValueOnce([{ ...record, ...patch }])
        const [row] = await hydrateLocalItems([item])
        expect(row.localRecord).toBeUndefined()
        expect(row.isLocal).toBeUndefined()
        expect(row.downloadUrl).toBeUndefined()
    })

    it.each([{ projectSlug: null }, { ownerId: 'other' }])('ne rattache pas un message hors périmètre %j à un résultat identifié', async patch => {
        const [row] = await hydrateLocalItems([{ ...item, ...patch }])
        expect(row.localRecord).toBeUndefined()
    })

    it('conserve les anciens résultats locaux sans instantané, même si les deux projets sont absents', async () => {
        const legacy = { slug: 'j', alternatives: record.alternatives }
        listLocalResults.mockResolvedValueOnce([legacy])
        const [row] = await hydrateLocalItems([{ ...item, projectSlug: null, status: 'completed', projectLocal: false }])
        expect(row.localRecord).toBe(legacy)
        expect(row.isLocal).toBe(true)
    })

    it('conserve un calcul navigateur historique sur projet serveur si les deux projets correspondent', async () => {
        const legacy = { slug: 'j', projectSlug: 'archive', alternatives: record.alternatives, serverPrepared: true }
        listLocalResults.mockResolvedValueOnce([legacy])
        const [row] = await hydrateLocalItems([{ ...item, projectSlug: 'archive', projectLocal: false }])
        expect(row.localRecord).toBe(legacy)
        expect(row.isLocal).toBe(true)
    })

    it('ne signale un autre appareil que pour un calcul local livré sans fichier utilisable', async () => {
        listLocalResults.mockResolvedValueOnce([])
        const [done, pending] = await hydrateLocalItems([item, { ...item, status: 'awaiting_local' }])
        expect(done.localElsewhere).toBe(true)
        expect(pending.localElsewhere).toBeUndefined()
    })

    it('rejette une lecture encore en cours au changement de compte, même pour un ancien résultat', async () => {
        let release
        listLocalResults.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
        const read = hydrateLocalItems([item])
        session('other')
        release([{ ...record, orderSnapshot: undefined }])
        expect(await read).toEqual([])
    })

    it('ne révèle aucun artefact à une nouvelle session ni après déconnexion', async () => {
        await hydrateLocalItems([item])
        for (const id of ['other', null]) {
            session(id)
            expect((await hydrateLocalItems([item]))[0]?.localRecord).toBeUndefined()
        }
    })
})
