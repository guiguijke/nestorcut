/**
 * One edit session per project in this browser profile. The Web Locks
 * callback stays pending even while the panel is hidden. Closing the
 * document also releases its locks without a heartbeat or an expiry race.
 * A busy project returns null. A missing or denied API rejects instead.
 */
export async function acquireProjectLock(owner, slug) {
    if (!owner || typeof slug !== 'string' || !slug) throw new Error('Missing project identity')
    const locks = globalThis.navigator?.locks
    if (!locks?.request) throw new Error('Web Locks unavailable')
    const name = 'nestorcut:project:' + JSON.stringify([String(owner), slug])
    return new Promise((resolve, reject) => {
        const finished = locks.request(name, { mode: 'exclusive', ifAvailable: true }, lock => {
            if (!lock) {
                resolve(null)
                return
            }
            // Resolving the same promise twice cannot release a newer lock.
            return new Promise(unlock => {
                resolve({
                    release() {
                        unlock()
                        return finished
                    },
                })
            })
        })
        finished.catch(reject)
    })
}
