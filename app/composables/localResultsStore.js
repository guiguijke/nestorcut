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

export async function saveLocalResult(record) {
    const db = await openDb()
    await new Promise((resolve, reject) => {
        const r = tx(db, 'readwrite').put(record)
        r.onsuccess = () => resolve()
        r.onerror = () => reject(r.error)
    })
    await prune(record.projectSlug)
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
            if ((!best || record.createdAt > best.createdAt) && accepts(record)) best = record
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

async function prune(projectSlug) {
    const all = await listLocalResults(projectSlug)
    if (all.length <= MAX_RESULTS_PER_PROJECT) return
    const db = await openDb()
    const sorted = [...all].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
    const excess = sorted.slice(0, all.length - MAX_RESULTS_PER_PROJECT)
    await Promise.all(excess.map((rec) => new Promise((resolve) => {
        const r = tx(db, 'readwrite').delete(rec.slug)
        r.onsuccess = () => resolve()
        r.onerror = () => resolve()
    })))
}
