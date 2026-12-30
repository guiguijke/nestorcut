import { beforeEach, describe, expect, it, vi } from 'vitest'

// ---------------------------------------------------------------------------
// IndexedDB factice en memoire (fake-indexeddb n'est PAS dans les deps — pas
// d'installation ajoutee). Couvre exactement la surface utilisee par
// localDb/localFilesStore/localResultsStore : open(name, version) +
// onupgradeneeded/onsuccess/onerror, objectStoreNames.contains,
// createObjectStore/createIndex, transaction().objectStore(),
// put/get/delete/getAll, index().getAll(key). Requetes resolues en microtask
// (asynchrone comme la vraie API). Persistance entre open() successifs pour
// tester l'upgrade v2 → v3.
// ---------------------------------------------------------------------------

function createFakeIndexedDB() {
    const dbs = new Map() // name → { version, stores: Map(name → store) }

    const makeRequest = () => {
        const req = {}
        req._resolve = (result) => {
            req.result = result
            queueMicrotask(() => req.onsuccess?.())
        }
        req._reject = (error) => {
            req.error = error
            queueMicrotask(() => req.onerror?.())
        }
        return req
    }

    const makeStoreHandle = (store) => {
        const wrap = (fn) => {
            const req = makeRequest()
            queueMicrotask(() => {
                try {
                    req.result = fn()
                    req.onsuccess?.()
                } catch (error) {
                    req.error = error
                    req.onerror?.()
                }
            })
            return req
        }
        return {
            put: (record) => wrap(() => {
                store.data.set(record[store.keyPath], record)
                return undefined
            }),
            add: (record) => wrap(() => {
                if (store.data.has(record[store.keyPath])) throw new Error('duplicate key')
                store.data.set(record[store.keyPath], record)
            }),
            get: (key) => wrap(() => store.data.get(key)),
            delete: (key) => wrap(() => {
                store.data.delete(key)
                return undefined
            }),
            getAll: () => wrap(() => [...store.data.values()]),
            index: (indexName) => ({
                count: key => wrap(() => [...store.data.values()].filter(r => r[store.indexes.get(indexName)] === key).length),
                getAllKeys: (key) => wrap(() => [...store.data.values()]
                    .filter(rec => rec[store.indexes.get(indexName)] === key)
                    .map(rec => rec[store.keyPath])),
                openCursor: (key) => {
                    const rows = [...store.data.values()].filter(r => r[store.indexes.get(indexName)] === key)
                    const req = makeRequest()
                    const advance = () => queueMicrotask(() => {
                        req.result = rows.length ? { value: rows.shift(), continue: advance } : null
                        req.onsuccess?.({ target: req })
                    })
                    advance()
                    return req
                },
                getAll: (key) => wrap(() => {
                    const field = store.indexes.get(indexName)
                    return [...store.data.values()].filter((rec) => rec?.[field] === key)
                }),
            }),
        }
    }

    const makeDbHandle = (db) => ({
        objectStoreNames: { contains: (name) => db.stores.has(name) },
        createObjectStore: (name, options) => {
            const store = {
                keyPath: options?.keyPath,
                data: new Map(),
                indexes: new Map(),
            }
            db.stores.set(name, store)
            return {
                createIndex: (indexName, keyPath) => {
                    store.indexes.set(indexName, keyPath)
                },
            }
        },
        transaction: () => {
            const transaction = {
                objectStore: (name) => makeStoreHandle(db.stores.get(name)),
                abort: () => {
                    clearTimeout(completion)
                    transaction.onabort?.()
                },
            }
            const completion = setTimeout(() => transaction.oncomplete?.(), 0)
            return transaction
        },
    })

    const open = (name, version) => {
        const req = makeRequest()
        queueMicrotask(() => {
            let db = dbs.get(name)
            if (!db) {
                db = { version: 0, stores: new Map() }
                dbs.set(name, db)
            }
            const needsUpgrade = version > db.version
            if (needsUpgrade) {
                req.result = makeDbHandle(db)
                req.onupgradeneeded?.()
                db.version = version
            }
            req.result = makeDbHandle(db)
            req.onsuccess?.()
        })
        return req
    }

    // Seme une base a une version anterieure (test d'upgrade) :
    // { storeName: [records] } avec index projectSlug implicite.
    open._seed = (name, version, storesWithRecords) => {
        const db = { version, stores: new Map() }
        for (const [storeName, records] of Object.entries(storesWithRecords)) {
            const store = {
                keyPath: 'slug',
                data: new Map(records.map((r) => [r.slug, r])),
                indexes: new Map([['projectSlug', 'projectSlug']]),
            }
            db.stores.set(storeName, store)
        }
        dbs.set(name, db)
    }

    return { open }
}

// Modules recharges a chaque test : dbPromise est memoisee au niveau module.
let localDb
let filesStore
let resultsStore

beforeEach(async () => {
    vi.resetModules()
    globalThis.indexedDB = createFakeIndexedDB()
    localDb = await import('../composables/localDb')
    filesStore = await import('../composables/localFilesStore')
    resultsStore = await import('../composables/localResultsStore')
})

const makeFile = (over = {}) => ({
    slug: over.slug || `part-${Math.random().toString(16).slice(2, 8)}.dxf`,
    projectSlug: 'proj-1',
    name: 'part.dxf',
    addedAt: '2026-08-10T10:00:00.000Z',
    dxfBytes: new ArrayBuffer(16),
    parts: [{
        coordinates: [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]],
        holes: [], width: 10, height: 10, handles: ['A1'], color: '#2563EB',
    }],
    sourceUnits: 4,
    entityCount: 3,
    warnings: [],
    ...over,
})

describe('localDb — ouverture partagee', () => {
    it('cree les DEUX stores (results + files) a l\'ouverture', async () => {
        const db = await localDb.openDb()
        expect(db.objectStoreNames.contains('results')).toBe(true)
        expect(db.objectStoreNames.contains('files')).toBe(true)
    })

    it('upgrade v2 → v3 : le store results et ses donnees sont preserves', async () => {
        // Une base v2 existante avec un resultat stocke.
        globalThis.indexedDB.open._seed('nestorcut-local', 2, {
            results: [{ slug: 'job-1', projectSlug: 'proj-1', createdAt: 1 }],
        })
        const results = await resultsStore.listLocalResults('proj-1')
        expect(results).toEqual([{ slug: 'job-1', projectSlug: 'proj-1', createdAt: 1 }])
        // Le nouveau store files est utilisable.
        await filesStore.saveLocalFile(makeFile({ slug: 'f-1.dxf' }))
        expect((await filesStore.getLocalFile('f-1.dxf'))?.slug).toBe('f-1.dxf')
    })

    it('indexedDB absent (SSR) → rejet indexeddb_unavailable', async () => {
        vi.resetModules()
        delete globalThis.indexedDB
        const db = await import('../composables/localDb')
        await expect(db.openDb()).rejects.toThrow('indexeddb_unavailable')
    })
})

describe('localFilesStore', () => {
    it('save/get/list — tri par addedAt croissant', async () => {
        await filesStore.saveLocalFile(makeFile({ slug: 'b.dxf', addedAt: '2026-08-10T10:02:00.000Z' }))
        await filesStore.saveLocalFile(makeFile({ slug: 'a.dxf', addedAt: '2026-08-10T10:01:00.000Z' }))
        await filesStore.saveLocalFile(makeFile({ slug: 'c.dxf', projectSlug: 'proj-2', addedAt: '2026-08-10T10:00:30.000Z' }))
        const list = await filesStore.listLocalFiles('proj-1')
        expect(list.map((f) => f.slug)).toEqual(['a.dxf', 'b.dxf'])
        expect((await filesStore.getLocalFile('b.dxf'))?.name).toBe('part.dxf')
        expect(await filesStore.getLocalFile('absent.dxf')).toBeNull()
    })

    it('saveLocalFile remplace un record existant (meme slug)', async () => {
        await filesStore.saveLocalFile(makeFile({ slug: 'a.dxf', entityCount: 3 }))
        await filesStore.saveLocalFile(makeFile({ slug: 'a.dxf', entityCount: 7 }))
        expect((await filesStore.getLocalFile('a.dxf'))?.entityCount).toBe(7)
        expect(await filesStore.listLocalFiles('proj-1')).toHaveLength(1)
    })

    it('deleteLocalFile ne touche qu\'au slug vise', async () => {
        await filesStore.saveLocalFile(makeFile({ slug: 'a.dxf' }))
        await filesStore.saveLocalFile(makeFile({ slug: 'b.dxf' }))
        await filesStore.deleteLocalFile('a.dxf')
        expect(await filesStore.getLocalFile('a.dxf')).toBeNull()
        expect((await filesStore.listLocalFiles('proj-1')).map((f) => f.slug)).toEqual(['b.dxf'])
    })

    it('purgeProjectFiles vide le projet sans toucher aux autres', async () => {
        await filesStore.saveLocalFile(makeFile({ slug: 'a.dxf' }))
        await filesStore.saveLocalFile(makeFile({ slug: 'b.dxf' }))
        await filesStore.saveLocalFile(makeFile({ slug: 'c.dxf', projectSlug: 'proj-2' }))
        await filesStore.purgeProjectFiles('proj-1')
        expect(await filesStore.listLocalFiles('proj-1')).toEqual([])
        expect((await filesStore.listLocalFiles('proj-2')).map((f) => f.slug)).toEqual(['c.dxf'])
    })

    it('localFilesBytes somme les dxfBytes (garde-fou quota)', async () => {
        await filesStore.saveLocalFile(makeFile({ slug: 'a.dxf', dxfBytes: new ArrayBuffer(100) }))
        await filesStore.saveLocalFile(makeFile({ slug: 'b.dxf', dxfBytes: new ArrayBuffer(250) }))
        await filesStore.saveLocalFile(makeFile({ slug: 'c.dxf', projectSlug: 'proj-2', dxfBytes: new ArrayBuffer(5) }))
        expect(await filesStore.localFilesBytes('proj-1')).toBe(350)
        expect(await filesStore.localFilesBytes('proj-2')).toBe(5)
        expect(await filesStore.localFilesBytes('proj-vide')).toBe(0)
    })

    it('makeLocalFileSlug : identifiant opaque, nom d origine absent', () => {
        const slug = filesStore.makeLocalFileSlug('Héllo Wörld 42!.DXF')
        expect(slug).toMatch(/^f-[0-9a-f]{16}\.dxf$/)
        expect(slug).not.toMatch(/hello|world/i)
        expect(filesStore.makeLocalFileSlug('my part.svg')).toMatch(/^f-[0-9a-f]{16}\.svg$/)
        expect(filesStore.makeLocalFileSlug('x.dxf')).not.toBe(filesStore.makeLocalFileSlug('x.dxf'))
    })
})

describe('localResultsStore — regression apres refactor (openDb partage)', () => {
    it('lit 200 clés dans une seule transaction en lecture seule et garde les absences à leur rang', async () => {
        const slugs = Array.from({ length: 200 }, (_, i) => 'job' + i)
        const known = [{ slug: 'job199' }, { slug: 'job0' }, { slug: 'unrelated' }]
        indexedDB.open._seed(localDb.DB_NAME, 3, { results: known })
        const db = await localDb.openDb()
        const transaction = vi.spyOn(db, 'transaction')
        const rows = await resultsStore.readLocalResults(slugs)
        expect(rows).toEqual(slugs.map(slug => known.find(r => r.slug === slug) ?? null))
        expect(transaction).toHaveBeenCalledExactlyOnceWith('results', 'readonly')
    })

    it('ne renvoie pas une lecture partielle si la transaction est interrompue', async () => {
        indexedDB.open._seed(localDb.DB_NAME, 3, { results: [{ slug: 'j' }] })
        const db = await localDb.openDb()
        const open = db.transaction
        vi.spyOn(db, 'transaction').mockImplementationOnce((...args) => {
            const transaction = open(...args)
            queueMicrotask(() => transaction.abort())
            return transaction
        })
        await expect(resultsStore.readLocalResults(['j', 'other'])).rejects.toThrow()
        expect(await resultsStore.readLocalResults(['j', 'other'])).toEqual([{ slug: 'j' }, null])
    })

    const identity = { slug: 'j', projectSlug: 'p', createdAt: 12, ownerId: 'owner', quotaPending: true }
    const provisional = {
        ...identity,
        alternatives: [{ dxfs: [{ content: 'synthetic' }], svgs: ['<svg/>'] }],
        liveLayout: { items: [[1, 2]] },
        orderSnapshot: { ownerId: 'owner', projectSlug: 'p', jobSlug: 'j' },
        manual: { input: { files: [{ slug: 'a' }] }, options: [{}] },
        resumeSeed: { revisions: ['r'] },
    }

    it('conserve à plat le plan pour la 0.9.46 si le reçu HTTP se perd après publication serveur', async () => {
        await resultsStore.saveLocalResult(provisional)
        const db = await localDb.openDb()
        const raw = await new Promise((resolve, reject) => {
            const read = db.transaction('results', 'readonly').objectStore('results').get('j')
            read.onsuccess = () => resolve(read.result)
            read.onerror = () => reject(read.error)
        })
        expect(raw).toEqual(provisional)
    })

    it('garde le dernier plan livré comme référence tant que le suivant attend sa confirmation', async () => {
        const previous = { slug: 'old', projectSlug: 'p', createdAt: 1 }
        await resultsStore.saveLocalResult(previous)
        await resultsStore.saveLocalResult(provisional)
        const latest = () => resultsStore.latestLocalResult('p', () => true)
        expect(await latest()).toEqual(previous)
        await resultsStore.confirmLocalResult(identity)
        expect(await latest()).toEqual({ ...provisional, quotaPending: false })
    })

    it('refuse la copie avant confirmation et autorise ensuite la retouche', async () => {
        const file = makeFile({ slug: 'a', projectSlug: 'p', storageRevision: 'r' })
        indexedDB.open._seed(localDb.DB_NAME, 3, { results: [provisional], files: [file] })
        const record = await resultsStore.getLocalResult('j')
        expect(record).toEqual(provisional)
        const copy = () => resultsStore.saveManualCopy(record, 0, { placed: 1 }, () => true)
        await expect(copy()).rejects.toThrow('conflict')
        expect(await resultsStore.getLocalResult('j')).toEqual(provisional)
        await resultsStore.confirmLocalResult(record)
        expect((await copy()).copies[0]).toEqual({ placed: 1, version: 1 })
    })

    it('réserve vingt plans à chaque compte sur la même démo, sans évincer les anciens sans propriétaire', async () => {
        const base = { projectSlug: 'demo' }
        await resultsStore.saveLocalResult({ ...base, slug: 'legacy', createdAt: 0 })
        for (let i = 1; i <= 20; i++) {
            const owner = i === 1 ? { orderSnapshot: { ownerId: 'A' } } : { ownerId: 'A' }
            await resultsStore.saveLocalResult({ ...base, ...owner, slug: 'a' + i, createdAt: i })
        }
        const other = { ...base, slug: 'b', ownerId: 'B', createdAt: 21, quotaPending: true }
        await resultsStore.saveLocalResult(other)
        expect(await resultsStore.confirmLocalResult(other)).toEqual([])
        expect(await resultsStore.listLocalResults('demo')).toHaveLength(22)
        const next = { ...base, slug: 'a21', ownerId: 'A', createdAt: 22, quotaPending: true }
        await resultsStore.saveLocalResult(next)
        expect(await resultsStore.confirmLocalResult(next)).toEqual([{ slug: 'a1', createdAt: 1 }])
        expect(await resultsStore.getLocalResult('a1')).toBeNull()
        expect(await resultsStore.getLocalResult('legacy')).toBeTruthy()
        expect(await resultsStore.getLocalResult('b')).toBeTruthy()
        expect(await resultsStore.listLocalResults('demo')).toHaveLength(22)
    })

    it.each([{ jobSlug: 'different' }, { projectSlug: 'different' }])(
        'préserve un autre instantané écrit avant l’effacement %j', async patch => {
            const orderSnapshot = { ownerId: 'owner', projectSlug: 'p', jobSlug: 'j' }
            const pending = { slug: 'j', projectSlug: 'p', createdAt: 12, ownerId: 'owner', quotaPending: true, orderSnapshot }
            const replacement = { ...pending, orderSnapshot: { ...orderSnapshot, ...patch } }
            await resultsStore.saveLocalResult(replacement)
            expect(await resultsStore.discardUnconfirmedResult(pending)).toBe(false)
            expect(await resultsStore.getLocalResult('j')).toMatchObject(replacement)
        })

    it('écarte uniquement le plan provisoire visé par un échec définitif', async () => {
        const pending = { slug: 'j', projectSlug: 'p', createdAt: 12, ownerId: 'owner', quotaPending: true }
        await resultsStore.saveLocalResult(pending)
        await resultsStore.saveLocalResult({ ...pending, slug: 'other' })
        for (const patch of [{ ownerId: 'other' }, { projectSlug: 'q' }, { createdAt: 13 }, { quotaPending: false }]) {
            expect(await resultsStore.discardUnconfirmedResult({ ...pending, ...patch })).toBe(false)
        }
        expect(await resultsStore.getLocalResult('j')).toBeTruthy()
        expect(await resultsStore.discardUnconfirmedResult(pending)).toBe(true)
        expect(await resultsStore.discardUnconfirmedResult(pending)).toBe(false)
        expect(await resultsStore.getLocalResult('j')).toBeNull()
        expect(await resultsStore.getLocalResult('other')).toBeTruthy()
    })

    it('ignore un échec tardif après confirmation ou création d’une copie', async () => {
        const pending = { slug: 'j', projectSlug: 'p', createdAt: 12, ownerId: 'owner', quotaPending: true }
        await resultsStore.saveLocalResult(pending)
        await resultsStore.confirmLocalResult(pending)
        expect(await resultsStore.discardUnconfirmedResult(pending)).toBe(false)
        expect(await resultsStore.getLocalResult('j')).toMatchObject({ quotaPending: false })
        const copy = { ...pending, slug: 'k' }
        await resultsStore.saveLocalResult({ ...copy, copies: { 0: { version: 1 } } })
        expect(await resultsStore.discardUnconfirmedResult(copy)).toBe(false)
        expect((await resultsStore.getLocalResult('k')).copies[0].version).toBe(1)
    })

    it('attend la confirmation pour évincer un ancien résultat et ne compte pas les autres attentes', async () => {
        const base = { projectSlug: 'p', ownerId: 'owner' }
        for (let n = 1; n <= 20; n++) {
            await resultsStore.saveLocalResult({ ...base, slug: 'old' + n, createdAt: n })
        }
        const pending = { ...base, slug: 'j', createdAt: 21, quotaPending: true }
        await resultsStore.saveLocalResult(pending)
        await resultsStore.saveLocalResult({ ...pending, slug: 'other', createdAt: 22 })
        expect(await resultsStore.listLocalResults('p')).toHaveLength(22)
        expect(await resultsStore.getLocalResult('old1')).toBeTruthy()
        expect(await resultsStore.confirmLocalResult(pending)).toEqual([{ slug: 'old1', createdAt: 1 }])
        expect(await resultsStore.getLocalResult('old1')).toBeNull()
        expect(await resultsStore.getLocalResult('old2')).toBeTruthy()
        expect(await resultsStore.getLocalResult('j')).toMatchObject({ quotaPending: false })
        expect(await resultsStore.getLocalResult('other')).toMatchObject({ quotaPending: true })
        expect(await resultsStore.listLocalResults('p')).toHaveLength(21)
    })

    it('confirme une fois, sans écraser une copie concurrente ni recréer un résultat purgé', async () => {
        const pending = { slug: 'j', projectSlug: 'p', ownerId: 'owner', createdAt: 11, quotaPending: true }
        const copies = { 0: { version: 2 } }
        await resultsStore.saveLocalResult({ ...pending, copies })
        for (const patch of [{ ownerId: 'other' }, { projectSlug: 'q' }, { createdAt: 91 }]) {
            expect(await resultsStore.confirmLocalResult({ ...pending, ...patch })).toBeNull()
        }
        expect(await resultsStore.getLocalResult('j')).toMatchObject({ quotaPending: true, copies })
        const db = await localDb.openDb()
        const original = db.transaction.bind(db)
        const written = vi.fn()
        vi.spyOn(db, 'transaction').mockImplementation((...args) => {
            const tx = original(...args)
            const objectStore = tx.objectStore.bind(tx)
            tx.objectStore = name => {
                const store = objectStore(name)
                const put = store.put
                store.put = rec => { written(rec); return put(rec) }
                return store
            }
            return tx
        })
        expect(await resultsStore.confirmLocalResult(pending)).toEqual([])
        expect(await resultsStore.confirmLocalResult(pending)).toEqual([])
        expect(written).toHaveBeenCalledOnce()
        expect(await resultsStore.getLocalResult('j')).toMatchObject({ quotaPending: false, copies })
        await resultsStore.purgeProject('p')
        expect(await resultsStore.confirmLocalResult(pending)).toBeNull()
        expect(await resultsStore.getLocalResult('j')).toBeNull()
    })

    it('attend la transaction et refuse un quota dépassé après succès du put', async () => {
        const db = await localDb.openDb()
        const cause = new DOMException('storage full', 'QuotaExceededError')
        let finish
        let success
        const putDone = new Promise(resolve => { success = resolve })
        const put = {}
        const transaction = { objectStore: () => ({ put: () => put }) }
        vi.spyOn(db, 'transaction').mockImplementationOnce(() => {
            queueMicrotask(() => {
                put.onsuccess?.()
                success()
            })
            finish = () => {
                transaction.error = cause
                transaction.onabort?.()
            }
            return transaction
        })
        const saved = resultsStore.saveLocalResult({ slug: 'j', projectSlug: 'p' })
        await putDone
        const rejection = expect(saved).rejects.toBe(cause)
        finish()
        await rejection
        expect(db.transaction).toHaveBeenCalledOnce()
        expect(await resultsStore.getLocalResult('j')).toBeNull()
    })

    it('une panne de lecture du ménage ne perd pas le résultat déjà enregistré', async () => {
        const db = await localDb.openDb()
        const transaction = db.transaction.bind(db)
        vi.spyOn(db, 'transaction').mockImplementationOnce(transaction)
            .mockImplementationOnce(() => { throw new Error('index unavailable') })
        await resultsStore.saveLocalResult({ slug: 'j', projectSlug: 'p' })
        expect(db.transaction).toHaveBeenCalledTimes(2)
        expect((await resultsStore.getLocalResult('j')).projectSlug).toBe('p')
    })

    it('refuse de publier si la source a été purgée ou appartient à un autre projet', async () => {
        const record = { slug: 'j', projectSlug: 'p' }
        const source = makeFile({ slug: 'a.dxf', projectSlug: 'p' })
        const options = { sourceSlugs: [source.slug] }
        await filesStore.saveLocalFile(source)
        await resultsStore.saveLocalResult(record, options)
        await filesStore.purgeProjectFiles('p')
        await resultsStore.purgeProject('p')
        await expect(resultsStore.saveLocalResult(record, options)).rejects.toThrow('local_geometry_missing')
        await filesStore.saveLocalFile({ ...source, projectSlug: 'q' })
        await expect(resultsStore.saveLocalResult(record, options)).rejects.toThrow('local_geometry_missing')
        expect(await resultsStore.getLocalResult('j')).toBeNull()
    })

    it('ne publie pas une transaction annulée avant son écriture', async () => {
        const save = resultsStore.saveLocalResult({ slug: 'j', projectSlug: 'p' }, { isCancelled: () => true })
        await expect(save).rejects.toThrow('cancelled')
        expect(await resultsStore.getLocalResult('j')).toBeNull()
    })

    it.each([{ slug: 'j', projectSlug: 'p', createdAt: 2 }, provisional])('retire uniquement le résultat annulé pendant la validation de la transaction (#%#)', async record => {
        await resultsStore.saveLocalResult({ slug: 'previous', projectSlug: 'p', createdAt: 1 })
        const db = await localDb.openDb()
        const transaction = db.transaction.bind(db)
        let cancelled = false
        vi.spyOn(db, 'transaction').mockImplementationOnce((...args) => {
            const write = transaction(...args)
            // Le put a réussi. Le changement de compte arrive juste avant complete.
            return new Proxy(write, {
                set(target, key, value) {
                    if (key !== 'oncomplete') return Reflect.set(target, key, value)
                    target.oncomplete = () => {
                        cancelled = true
                        value()
                    }
                    return true
                },
            })
        })
        const save = resultsStore.saveLocalResult(record, { isCancelled: () => cancelled })
        await expect(save).rejects.toThrow('cancelled')
        expect(await resultsStore.getLocalResult('j')).toBeNull()
        expect(await resultsStore.getLocalResult('previous')).toMatchObject({ createdAt: 1 })
    })

    it('conserve le plan fraîchement enregistré malgré une horloge reculée', async () => {
        for (let i = 1; i <= 20; i++) {
            await resultsStore.saveLocalResult({ slug: 'old' + i, projectSlug: 'p', createdAt: i })
        }
        await resultsStore.saveLocalResult({ slug: 'new', projectSlug: 'p', createdAt: 0 })
        expect(await resultsStore.listLocalResults('p')).toHaveLength(20)
        expect(await resultsStore.getLocalResult('new')).toBeTruthy()
        expect(await resultsStore.getLocalResult('old1')).toBeNull()
    })

    it('selects by result date within the given project and re-reads purges', async () => {
        for (const [slug, createdAt, projectSlug] of [
            ['a', 1, 'p'], ['b', 8, 'p'], ['c', 9, 'p'], ['d', 4, 'p'], ['e', 10, 'q'],
        ]) await resultsStore.saveLocalResult({ slug, projectSlug, createdAt })
        const last = () => resultsStore.latestLocalResult('p', rec => rec.slug !== 'c')
        expect((await last()).slug).toBe('b')
        await resultsStore.purgeProject('p')
        expect(await last()).toBeNull()
    })

    it('save/get/list/purge inchanges', async () => {
        await resultsStore.saveLocalResult({ slug: 'j1', projectSlug: 'p1', createdAt: 1 })
        await resultsStore.saveLocalResult({ slug: 'j2', projectSlug: 'p1', createdAt: 2 })
        await resultsStore.saveLocalResult({ slug: 'j3', projectSlug: 'p2', createdAt: 3 })
        expect((await resultsStore.getLocalResult('j1'))?.slug).toBe('j1')
        expect((await resultsStore.listLocalResults('p1')).map((r) => r.slug).sort()).toEqual(['j1', 'j2'])
        expect(await resultsStore.listLocalResults()).toHaveLength(3)
        await resultsStore.purgeProject('p1')
        expect(await resultsStore.listLocalResults('p1')).toEqual([])
        expect(await resultsStore.listLocalResults('p2')).toHaveLength(1)
    })

    it('prune : au plus 20 resultats par projet, les plus anciens evinces', async () => {
        for (let i = 1; i <= 25; i++) {
            await resultsStore.saveLocalResult({ slug: `j${i}`, projectSlug: 'p1', createdAt: i })
        }
        const kept = await resultsStore.listLocalResults('p1')
        expect(kept).toHaveLength(20)
        expect(kept.map((r) => r.createdAt).sort((a, b) => a - b)).toEqual(
            Array.from({ length: 20 }, (_, i) => i + 6),
        )
    })
})

it('retains the parent when another tab edits its SheetCam settings during a split', async () => {
    const parent = await filesStore.saveLocalFile(makeFile({ slug: 'original.dxf' }))
    const child = makeFile({ slug: 'child.dxf' })
    await filesStore.saveLocalFile({ ...parent, sheetcam: { leadIn: 4 } })
    await expect(filesStore.replaceLocalFileWithParts(parent, [child])).rejects.toThrow()
    expect(await filesStore.getLocalFile(parent.slug)).toMatchObject({ sheetcam: { leadIn: 4 } })
    expect(await filesStore.getLocalFile(child.slug)).toBeNull()
})

it('only the first split replaces the parent', async () => {
    const parent = await filesStore.saveLocalFile(makeFile({ slug: 'original.dxf' }))
    const child = makeFile({ slug: 'child.dxf' })
    await filesStore.replaceLocalFileWithParts(parent, [child])
    await expect(filesStore.replaceLocalFileWithParts(parent, [makeFile({ slug: 'duplicate.dxf' })])).rejects.toThrow()
    expect(await filesStore.getLocalFile(parent.slug)).toBeNull()
    expect(await filesStore.getLocalFile(child.slug)).toMatchObject({ slug: child.slug })
})

describe('écriture dans le contexte du dépôt', () => {
    it('vérifie encore le signal après ouverture de la base', async () => {
        const abort = new AbortController()
        const old = await filesStore.saveLocalFile(makeFile())
        const operation = filesStore.saveLocalFile({ ...old, name: 'new.dxf' }, { signal: abort.signal, replace: old })
        abort.abort()
        await expect(operation).rejects.toBeTruthy()
        expect(await filesStore.getLocalFile(old.slug)).toEqual(old)
    })

    it('interrompt la transaction en vol sans lancer de suppression', async () => {
        const db = await localDb.openDb()
        const abort = new AbortController()
        const old = await filesStore.saveLocalFile(makeFile())
        const put = vi.fn(() => queueMicrotask(() => abort.abort()))
        const store = {
            put, get() {
                const read = { result: old }
                queueMicrotask(() => read.onsuccess?.())
                return read
            },
        }
        const tx = {
            objectStore: () => store,
            abort: vi.fn(() => tx.onabort?.()),
        }
        const original = db.transaction
        db.transaction = () => {
            setTimeout(() => { if (!tx.abort.mock.calls.length) tx.oncomplete?.() }, 0)
            return tx
        }
        try {
            await expect(filesStore.saveLocalFile({ ...old, name: 'new' }, {
                signal: abort.signal, replace: old,
            })).rejects.toBeTruthy()
            expect(put).toHaveBeenCalledOnce()
            expect(tx.abort).toHaveBeenCalledOnce()
        } finally {
            db.transaction = original
        }
        expect(await filesStore.getLocalFile(old.slug)).toEqual(old)
    })

    it.each(['deleted', 'other', 'updated', 'new', 'ok'])('une ancienne fiche ne peut pas écraser la nouvelle (%s)', async mode => {
        const old = await filesStore.saveLocalFile(makeFile())
        const signal = new AbortController().signal
        if (mode === 'deleted') await filesStore.deleteLocalFile(old.slug)
        if (mode === 'updated') await filesStore.saveLocalFile({ ...old, name: 'fresh' })
        const before = await filesStore.getLocalFile(old.slug)
        const candidate = { ...old, projectSlug: mode === 'other' ? 'second' : old.projectSlug, name: 'changed' }
        const operation = filesStore.saveLocalFile(candidate, { signal, replace: mode === 'new' ? null : old })
        if (mode === 'ok') {
            await expect(operation).resolves.toMatchObject({ name: 'changed' })
            expect((await filesStore.getLocalFile(old.slug)).name).toBe('changed')
        } else {
            await expect(operation).rejects.toBeTruthy()
            expect(await filesStore.getLocalFile(old.slug)).toEqual(before)
        }
    })

    it('enregistre une nouvelle fiche puis sa mise à jour sans stocker le signal', async () => {
        const signal = new AbortController().signal
        const first = await filesStore.saveLocalFile(makeFile(), { signal })
        const second = await filesStore.saveLocalFile({ ...first, name: 'new' }, { signal, replace: first })
        expect(second.storageRevision).not.toBe(first.storageRevision)
        expect(await filesStore.getLocalFile(first.slug)).toEqual(second)
        expect(second).not.toHaveProperty('signal')
    })
})
