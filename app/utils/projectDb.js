// Une demande qui attend derrière une autre ouverture bloquée peut ne
// recevoir aucun événement. Seul un nouvel appel explicite réessaie.
const OPEN_TIMEOUT_MS = 15_000

/** Une connexion par base, pour les stores indexés par projet. */
export function projectDb(name, version, stores) {
    let cached = null
    return function openDb() {
        let req
        try {
            const idb = globalThis.indexedDB
            if (!idb) return Promise.reject(new Error('indexeddb_unavailable'))
            if (cached) return cached
            req = idb.open(name, version)
        } catch (error) {
            return Promise.reject(error)
        }

        const pending = new Promise((resolve, reject) => {
            const forget = () => {
                if (cached === pending) cached = null
            }
            let abandoned = false
            const blocked = () => {
                clearTimeout(timer)
                abandoned = true
                reject(new Error('indexeddb_blocked'))
            }
            const timer = setTimeout(() => {
                forget()
                blocked()
            }, OPEN_TIMEOUT_MS)

            // blocked ne termine pas la demande native. Conserver le rejet
            // évite de mettre en file chaque nouvel accès derrière elle.
            req.onblocked = blocked
            req.onupgradeneeded = () => {
                const db = req.result
                for (const store of stores) {
                    if (!db.objectStoreNames.contains(store)) {
                        db.createObjectStore(store, { keyPath: 'slug' })
                            .createIndex('projectSlug', 'projectSlug', { unique: false })
                    }
                }
            }
            req.onerror = () => {
                clearTimeout(timer)
                forget()
                reject(req.error)
            }
            req.onsuccess = () => {
                clearTimeout(timer)
                const db = req.result
                if (abandoned) {
                    forget()
                    db.close()
                    return
                }
                db.onclose = forget
                db.onversionchange = () => {
                    forget()
                    db.close()
                }
                resolve(db)
            }
        })
        cached = pending
        return pending
    }
}
