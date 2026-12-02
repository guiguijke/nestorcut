import { shallowRef } from 'vue'

// Account-scoped private cache. User files, previews and calculated results never enter it.
const basic = () => ({ mode: 'basic' })
const cacheKey = (id) => 'nestorcut.reportTemplate.v1.' + encodeURIComponent(id)
const ACTIVE_ACCOUNT_KEY = 'nestorcut.reportTemplate.active'
const activeOwner = shallowRef(null)
let template = null
let revision = 0
let refreshed = 0
let pending = null

export function selectReportAccount(id) {
    id = id || null
    if (activeOwner.value === id) return
    if (activeOwner.value) {
        try {
            localStorage.removeItem(cacheKey(activeOwner.value))
            if (!id && localStorage.getItem(ACTIVE_ACCOUNT_KEY) === activeOwner.value) localStorage.removeItem(ACTIVE_ACCOUNT_KEY)
        } catch {}
    }
    activeOwner.value = id
    template = null
    revision++
    refreshed = 0
    pending = null
    if (id) {
        try { template = JSON.parse(localStorage.getItem(cacheKey(id))) } catch {}
    }
}

export function isCurrentReportAccount(id) {
    return Boolean(id && id === activeOwner.value)
}

// Only a server-confirmed account writes ACTIVE_ACCOUNT_KEY. A stale tab may
// discard its own cache, but it may never overwrite the new account's marker.
export function reportStorageChanged(event) {
    if (activeOwner.value && (event.key === null || (event.key === ACTIVE_ACCOUNT_KEY && event.newValue !== activeOwner.value)
        || (event.key === cacheKey(activeOwner.value) && event.newValue === null))) selectReportAccount(null)
}

async function requestTemplate(id, options) {
    try {
        return await $fetch('/api/user/report-template', { credentials: 'include', retry: 0,
            headers: { 'x-report-account': encodeURIComponent(id) }, ...options })
    } catch (error) {
        const status = error?.response?.status ?? error?.statusCode
        if (activeOwner.value === id && (status === 401 || status === 409)) selectReportAccount(null)
        throw error
    }
}

export function cachedReportTemplate(id) {
    return id && id === activeOwner.value ? template ?? basic() : basic()
}

function keep(id, value) {
    template = value
    refreshed = Date.now()
    try {
        localStorage.setItem(ACTIVE_ACCOUNT_KEY, id)
        localStorage.setItem(cacheKey(id), JSON.stringify(value))
    } catch {}
}

export function hasCachedReportTemplate(id) {
    return Boolean(id && id === activeOwner.value && template)
}

export function syncReportTemplate(id, force = false) {
    if (!id || id !== activeOwner.value) return Promise.resolve(null)
    if (pending) return pending
    if (!force && refreshed && Date.now() - refreshed < 60_000) return Promise.resolve(template)
    const version = revision
    const request = requestTemplate(id).then((value) => {
        if (id === activeOwner.value && version === revision) keep(id, value)
        return cachedReportTemplate(id)
    }).finally(() => { if (pending === request) pending = null })
    pending = request
    return request
}

export async function saveReportTemplate(id, value) {
    if (!id || id !== activeOwner.value) throw new Error('Report account changed')
    const version = ++revision
    const saved = await requestTemplate(id, { method: 'PUT', body: value })
    if (id !== activeOwner.value || version !== revision) return false
    revision++
    keep(id, saved)
    return true
}

export function prepareOfflineReport() {
    if (!activeOwner.value) return
    void import('./reportPdfExport').then((mod) => mod.loadNestorcutLogo()).catch(() => {})
    if (navigator.onLine !== false) void syncReportTemplate(activeOwner.value).catch(() => {})
}
