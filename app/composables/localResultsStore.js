/**
 * PR5 (Mode Local productisé, J-077) : stockage des résultats de nesting
 * 100 % navigateur (IndexedDB, par projet). La géométrie ne quitte JAMAIS le
 * navigateur : le serveur ne reçoit que la comptabilité (local-quota).
 *
 * Schéma : store `results` keyPath `slug` (v2, J-082 — record riche pour le
 * rendu et les téléchargements hors-ligne) :
 *   { slug, projectSlug, createdAt, problem, isSpp, sheets, requested,
 *     placed, alternatives: [{altId, seed, strategy, density, layoutCount,
 *     offcut, report, svgs: [SVG texte], dxfs: [{fileName, content}]}],
 *     liveLayout, meta }
 * Les records v1 (sans artefacts exploitables) sont simplement ignorés par
 * l'hydratation — aucune migration de contenu nécessaire.
 * Purge alignée sur la rétention serveur : `purgeProject` appelé à la
 * suppression d'un projet ; `prune` borne le nombre de résultats conservés.
 *
 * L'ouverture de la base est partagée (localDb.js, J-090) : un seul
 * openDb() versionné pour les stores `results` et `files`, jamais deux
 * versions concurrentes de la même DB. Aucune dépendance — API IndexedDB
 * native. Jamais appelé côté serveur (SSR).
 */
import { openDb } from './localDb'

const STORE = 'results'
const MAX_RESULTS_PER_PROJECT = 20

function tx(db, mode) {
    return db.transaction(STORE, mode).objectStore(STORE)
}

export async function saveLocalResult(record, { sourceSlugs = [], isCancelled } = {}) {
    const db = await openDb()
    if (isCancelled?.()) throw new Error('cancelled')
    await new Promise((resolve, reject) => {
        const transaction = db.transaction(sourceSlugs.length ? [STORE, 'files'] : STORE, 'readwrite')
        let failure
        // La réussite de put précède le contrôle de quota à la validation.
        // Seul complete confirme que le résultat est enregistré.
        transaction.oncomplete = () => resolve()
        transaction.onabort = () => reject(failure || transaction.error || new Error('local_storage_failed'))
        function abort(error) {
            failure = error
            transaction.abort()
        }
        function write() {
            if (isCancelled?.()) return abort(new Error('cancelled'))
            try {
                const request = transaction.objectStore(STORE).put(record)
                request.onsuccess = () => {
                    if (isCancelled?.()) abort(new Error('cancelled'))
                }
            } catch (error) {
                abort(error)
            }
        }
        if (!sourceSlugs.length) return write()
        // Une suppression ou un changement de projet dans un autre onglet
        // ne doit pas recréer le résultat. Relire les clés, sans charger les DXF.
        const keys = transaction.objectStore('files').index('projectSlug').getAllKeys(record.projectSlug)
        keys.onsuccess = () => {
            const present = new Set(keys.result)
            if (!sourceSlugs.every(slug => present.has(slug))) return abort(new Error('local_geometry_missing'))
            write()
        }
    })
    // Un échec du ménage après commit ne doit pas rembourser un plan livré.
    if (!record.quotaPending && record.projectSlug && !isCancelled?.()) {
        await prune(record.projectSlug, record.slug, retentionOwner(record)).catch(() => {})
    }
    if (isCancelled?.()) {
        await discardCancelled(db, record)
        throw new Error('cancelled')
    }
}

function sameResult(current, record) {
    return current && current.slug === record.slug && current.projectSlug === record.projectSlug
        && current.createdAt === record.createdAt && current.ownerId === record.ownerId
}

// Le slug de la démo est partagé. Les anciens résultats n'identifient le
// compte que sur l'instantané, voire pas du tout (groupe séparé).
function retentionOwner(record) {
    for (const id of [record.ownerId, record.orderSnapshot?.ownerId]) {
        if (typeof id === 'string' && id.trim()) return id
    }
    return null
}

// Le POST et le SSE peuvent confirmer le même plan, dans n'importe quel ordre.
// La transaction sérialise aussi deux onglets. Relire le record sous verrou
// pour préserver les copies et ne jamais recréer un calcul supprimé.
// Renvoie les clés évincées du cache ou null si le résultat n'existe plus.
export async function confirmLocalResult(record) {
    const db = await openDb()
    let updated = false
    let owner
    const confirmed = await new Promise((resolve, reject) => {
        const transaction = db.transaction(STORE, 'readwrite')
        const results = transaction.objectStore(STORE)
        const read = results.get(record.slug)
        let matches = false
        transaction.oncomplete = () => resolve(matches)
        transaction.onabort = () => reject(transaction.error || new Error('local_storage_failed'))
        read.onsuccess = () => {
            const current = read.result
            if (!sameResult(current, record)) return
            matches = true
            if (current.quotaPending !== true) return
            owner = retentionOwner(current)
            results.put({ ...current, quotaPending: false })
            updated = true
        }
    })
    if (!confirmed) return null
    if (updated && record.projectSlug) return prune(record.projectSlug, record.slug, owner).catch(() => [])
    return []
}

// Réservé au refus définitif reçu du serveur. Ni une erreur réseau ni un
// conflit HTTP ne permettent de conclure que la livraison a échoué.
export async function discardUnconfirmedResult(record) {
    if (record?.quotaPending !== true || !record.slug || !record.projectSlug
        || !record.ownerId || !Number.isFinite(record.createdAt) || record.copies) return false
    return discardCancelled(await openDb(), record)
}

// L'annulation peut survenir pendant le commit ou la rétention. Respecter
// une éventuelle suppression ou réécriture concurrente du même calcul.
function discardCancelled(db, record) {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(STORE, 'readwrite')
        let removed = false
        transaction.oncomplete = () => resolve(removed)
        transaction.onabort = () => reject(transaction.error)
        const results = transaction.objectStore(STORE)
        const read = results.get(record.slug)
        read.onsuccess = () => {
            const current = read.result
            if (sameResult(current, record) && current.quotaPending === record.quotaPending
                && current.orderSnapshot?.ownerId === record.orderSnapshot?.ownerId
                && current.orderSnapshot?.jobSlug === record.orderSnapshot?.jobSlug
                && current.orderSnapshot?.projectSlug === record.orderSnapshot?.projectSlug && !current.copies) {
                results.delete(record.slug)
                removed = true
            }
        }
    })
}

// Compare the source revisions and replace just one copy in the same
// transaction. Never recreate a purged job or overwrite another tab's edit.
export async function saveManualCopy(record, index, copy, allowed) {
    const db = await openDb()
    return new Promise((resolve, reject) => {
        const transaction = db.transaction([STORE, 'files'], 'readwrite')
        const results = transaction.objectStore(STORE)
        const request = results.get(record.slug)
        let updated
        transaction.oncomplete = () => resolve(updated)
        transaction.onabort = () => reject(transaction.error || new Error('conflict'))
        request.onsuccess = () => {
            const current = request.result
            if (current?.quotaPending) return transaction.abort()
            const version = current?.copies?.[index]?.version || 0
            const files = current?.manual?.input.files
            if (!files?.length || !current.manual.options[index] || current.createdAt !== record.createdAt
                || current.projectSlug !== record.projectSlug || !allowed(current)
                || version !== (record.copies?.[index]?.version || 0)) return transaction.abort()
            let remaining = files.length
            files.forEach(({ slug }, i) => {
                const source = transaction.objectStore('files').get(slug)
                source.onsuccess = () => {
                    const revision = source.result?.storageRevision
                    if (!revision || revision !== record.resumeSeed.revisions[i]
                        || revision !== current.resumeSeed.revisions[i]
                        || source.result.projectSlug !== current.projectSlug || !allowed(current)) {
                        transaction.abort()
                        return
                    }
                    if (--remaining) return
                    const copies = { ...current.copies, [index]: { ...copy, version: version + 1 } }
                    updated = { ...current, copies }
                    results.put(updated)
                }
            })
        }
    })
}

export async function getLocalResult(slug) {
    const db = await openDb()
    return new Promise((resolve, reject) => {
        const r = tx(db, 'readonly').get(slug)
        r.onsuccess = () => resolve(r.result || null)
        r.onerror = () => reject(r.error)
    })
}

// Une seule transaction pour les nouvelles clés du flux, dans l'ordre demandé.
// Attendre la fin avant de livrer des résultats, même pour une lecture seule.
export async function readLocalResults(slugs) {
    const db = await openDb()
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(STORE, 'readonly')
        const store = transaction.objectStore(STORE)
        const reads = slugs.map(slug => store.get(slug))
        transaction.oncomplete = () => resolve(reads.map(read => read.result ?? null))
        transaction.onabort = () => reject(transaction.error || new Error('local_storage_failed'))
    })
}

export async function listLocalResults(projectSlug) {
    const db = await openDb()
    return new Promise((resolve, reject) => {
        const r = projectSlug == null
            ? tx(db, 'readonly').getAll()
            : tx(db, 'readonly').index('projectSlug').getAll(projectSlug)
        r.onsuccess = () => resolve(r.result || [])
        r.onerror = () => reject(r.error)
    })
}

// L'index de projet trie par slug, pas par date. Le curseur ne garde qu'un
// seul candidat en mémoire et relit aussi les suppressions d'un autre onglet.
// Important à la finition d'un calcul, avant de générer ses nouveaux exports.
export async function latestLocalResult(projectSlug, accepts) {
    if (!projectSlug) return null
    const db = await openDb()
    return new Promise((resolve, reject) => {
        let best = null
        const request = tx(db, 'readonly').index('projectSlug').openCursor(projectSlug)
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
            const cursor = request.result
            if (!cursor) return resolve(best)
            const record = cursor.value
            if (!record.quotaPending && (!best || record.createdAt > best.createdAt) && accepts(record)) best = record
            cursor.continue()
        }
    })
}

export async function purgeProject(projectSlug) {
    const db = await openDb()
    const all = projectSlug == null ? [] : await listLocalResults(projectSlug)
    await Promise.all(all.map((rec) => new Promise((resolve) => {
        const r = tx(db, 'readwrite').delete(rec.slug)
        r.onsuccess = () => resolve()
        r.onerror = () => resolve()
    })))
}

async function prune(projectSlug, savedSlug, owner) {
    const db = await openDb()
    // Réserver les vingt places aux résultats livrés. Une réponse perdue
    // peut encore être confirmée par le flux. Ne garder que les dates et
    // les clés en mémoire, et supprimer dans la même transaction.
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(STORE, 'readwrite')
        const results = transaction.objectStore(STORE)
        const index = results.index('projectSlug')
        const size = index.count(projectSlug)
        const previous = []
        const removed = []
        let saved = false
        transaction.oncomplete = () => resolve(removed)
        transaction.onabort = () => reject(transaction.error)
        size.onsuccess = () => {
            if (size.result > MAX_RESULTS_PER_PROJECT) index.openCursor(projectSlug).onsuccess = visit
        }
        function visit(event) {
            const cursor = event.target.result
            if (cursor) {
                const { slug, createdAt, quotaPending } = cursor.value
                if (!quotaPending && retentionOwner(cursor.value) === owner) {
                    if (slug === savedSlug) saved = true
                    else previous.push({ slug, createdAt })
                }
                return cursor.continue()
            }
            if (!saved || previous.length < MAX_RESULTS_PER_PROJECT) return
            previous.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
            for (const old of previous.slice(0, previous.length + 1 - MAX_RESULTS_PER_PROJECT)) {
                results.delete(old.slug)
                removed.push(old)
            }
        }
    })
}
