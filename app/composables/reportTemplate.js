// Account-scoped private cache. User files, previews and calculated results never enter it.
const basic = () => ({ mode: 'basic' })
const cacheKey = (id) => 'nestorcut.reportTemplate.v1.' + encodeURIComponent(id)
let owner = null
let template = null
let revision = 0
let refreshed = 0
let pending = null

export function selectReportAccount(id) {
    id = id || null
    if (owner === id) return
    if (owner) {
        try { localStorage.removeItem(cacheKey(owner)) } catch {}
    }
    owner = id
    template = null
    revision++
    refreshed = 0
    pending = null
    if (id) {
        try { template = JSON.parse(localStorage.getItem(cacheKey(id))) } catch {}
    }
}

export function cachedReportTemplate(id) {
    return id && id === owner ? template ?? basic() : basic()
}

function keep(id, value) {
    template = value
    refreshed = Date.now()
    try { localStorage.setItem(cacheKey(id), JSON.stringify(value)) } catch {}
}

export function hasCachedReportTemplate(id) {
    return Boolean(id && id === owner && template)
}

export function syncReportTemplate(id, force = false) {
    if (!id || id !== owner) return Promise.resolve(null)
    if (pending) return pending
    if (!force && refreshed && Date.now() - refreshed < 60_000) return Promise.resolve(template)
    const version = revision
    const request = $fetch('/api/user/report-template', { credentials: 'include', retry: 0 }).then((value) => {
        if (id === owner && version === revision) keep(id, value)
        return cachedReportTemplate(id)
    }).finally(() => { if (pending === request) pending = null })
    pending = request
    return request
}

export async function saveReportTemplate(id, value) {
    if (!id || id !== owner) throw new Error('Report account changed')
    const version = ++revision
    const saved = await $fetch('/api/user/report-template', { method: 'PUT', credentials: 'include', body: value })
    if (id !== owner || version !== revision) return false
    revision++
    keep(id, saved)
    return true
}

export function prepareOfflineReport() {
    if (!owner) return
    void import('./reportPdfExport').then((mod) => mod.loadNestorcutLogo()).catch(() => {})
    if (navigator.onLine !== false) void syncReportTemplate(owner).catch(() => {})
}
