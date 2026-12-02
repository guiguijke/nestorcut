// Only an offer selection is kept in this tab while login redirects off the page.
const key = 'nestorcut-login-offer'
const maxAgeMs = 30 * 60 * 1000

export function rememberLoginOffer(storage, tier, interval, now = Date.now()) {
    if (tier !== 'standard' && tier !== 'privacy') {
        storage.removeItem(key)
        return
    }
    storage.setItem(key, JSON.stringify({ tier, interval, at: now }))
}

export function takeLoginOffer(storage, now = Date.now()) {
    const saved = storage.getItem(key)
    storage.removeItem(key)
    if (!saved) return null
    try {
        const { tier, interval, at } = JSON.parse(saved)
        if (!['standard', 'privacy'].includes(tier) || !['month', 'year'].includes(interval)
            || !Number.isFinite(at) || now < at || now - at > maxAgeMs) return null
        return { source: 'plans', offer: tier, interval }
    } catch { return null }
}
