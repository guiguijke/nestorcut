import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { authStore } from '../composables/auth'
import { isCurrentReportAccount, selectReportAccount } from '../composables/reportTemplate'
import { BRANDING_KEY } from '../utils/reportBranding'
import { DICTS } from '../utils/i18n'
import { mountSfc, passthrough } from './helpers/mountSfc.js'

const profile = fileURLToPath(new URL('../pages/profile.vue', import.meta.url))
const button = fileURLToPath(new URL('../components/ui/UiButton.vue', import.meta.url))

async function openProfile() {
    const user = { id: 'test-profile', name: 'Test' }
    const app = {}
    const router = { push: vi.fn() }
    const fetch = vi.fn()
    const removeItem = vi.fn()
    const clearUser = vi.fn()
    vi.stubGlobal('tryUseNuxtApp', () => app)
    vi.stubGlobal('useApiFetch', () => vi.fn())
    vi.stubGlobal('useAsyncData', async () => ({ data: user }))
    vi.stubGlobal('localStorage', { getItem: () => null, removeItem })
    vi.stubGlobal('clearNuxtData', clearUser)
    vi.stubGlobal('$fetch', fetch)
    await authStore.actions.setUser()
    selectReportAccount(user.id)
    const otherComponents = [
        'VerifyEmailBanner', 'Avatar', 'UiBadge', 'UiIcon', 'MainTitle', 'UserStats',
        'Subscription', 'PromoCodeSettings', 'ReportPdfDialog', 'NewsletterSettings', 'VaultSettings', 'DeleteAccount',
    ]
    const view = await mountSfc(profile, {
        globals: {
            authStore,
            useRouter: () => router,
            useLocale: () => ({ t: key => DICTS.fr[key] || key }),
            useRuntimeConfig: () => ({ public: { browserOnly: true } }),
            definePageMeta: () => {},
        },
        components: { ...Object.fromEntries(otherComponents.map(name => [name, passthrough])), UiButton: button },
        modules: { '~/utils/track': { trackEvent: vi.fn() }, '~/utils/reportExport': {} },
    })
    return { view, router, fetch, user, removeItem, clearUser, logout: view.buttonNamed(DICTS.fr['nav.logout']) }
}

afterEach(() => {
    vi.useRealTimers()
    selectReportAccount(null)
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
})

describe('Déconnexion depuis le profil', () => {
    it('reste sur le profil sans confirmation, avertit et permet une nouvelle tentative', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {})
        const { view, router, fetch, user, clearUser, logout } = await openProfile()
        fetch.mockRejectedValueOnce(new Error('response lost')).mockResolvedValueOnce({})
        await view.click(logout)
        expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/auth/logout', {
            method: 'POST', credentials: 'include', signal: expect.any(AbortSignal), retry: 0,
        })
        expect(router.push).not.toHaveBeenCalled()
        expect(clearUser).not.toHaveBeenCalled()
        expect(authStore.getters.user.id).toBe(user.id)
        expect(logout.props.disabled).toBe(false)
        const warning = view.byTestId('logout-warning')
        expect(warning?.props.role).toBe('alert')
        expect(view.textOf(warning)).toBe(DICTS.fr['profile.logoutUnconfirmed'])
        await view.click(logout)
        expect(fetch).toHaveBeenCalledTimes(2)
        expect(authStore.getters.userIsSet).toBe(false)
        expect(authStore.getters.user).toEqual({})
        expect(clearUser).toHaveBeenCalledExactlyOnceWith('user')
        expect(router.push).toHaveBeenCalledExactlyOnceWith({ path: '/' })
        expect(view.byTestId('logout-warning')).toBeNull()
    })

    it('attend un nouveau clic après un TimeoutError', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {})
        const { view, router, fetch, clearUser, logout } = await openProfile()
        fetch.mockRejectedValueOnce(new DOMException('Timed out', 'TimeoutError')).mockResolvedValueOnce({})
        await view.click(logout)
        expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/auth/logout', {
            method: 'POST', credentials: 'include', signal: expect.any(AbortSignal), retry: 0,
        })
        expect(clearUser).not.toHaveBeenCalled()
        expect(router.push).not.toHaveBeenCalled()
        expect(view.byTestId('logout-warning')?.props.role).toBe('alert')
        expect(logout.props.disabled).toBe(false)
        await view.click(logout)
        expect(fetch).toHaveBeenCalledTimes(2)
        expect(clearUser).toHaveBeenCalledExactlyOnceWith('user')
        expect(router.push).toHaveBeenCalledExactlyOnceWith({ path: '/' })
        expect(view.byTestId('logout-warning')).toBeNull()
    })

    it('interrompt la lecture à dix secondes et libère la minuterie dès le succès suivant', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {})
        const { fetch, clearUser } = await openProfile()
        vi.useFakeTimers()
        const abort = vi.fn()
        fetch.mockImplementationOnce((_, { signal }) => new Promise((resolve, reject) => {
            signal?.addEventListener('abort', () => {
                abort()
                reject(signal.reason)
            }, { once: true })
        })).mockResolvedValueOnce({})
        const done = vi.fn()
        const pending = authStore.actions.logout().then(done)
        const first = fetch.mock.calls[0][1].signal
        expect(first).toBeInstanceOf(AbortSignal)
        await vi.advanceTimersByTimeAsync(9_999)
        expect(first.aborted).toBe(false)
        expect(done).not.toHaveBeenCalled()
        vi.advanceTimersByTime(1)
        expect(abort).toHaveBeenCalledOnce()
        expect(first.aborted).toBe(true)
        expect(done).not.toHaveBeenCalled()
        await pending
        expect(done).toHaveBeenCalledExactlyOnceWith(false)
        expect(clearUser).not.toHaveBeenCalled()
        expect(vi.getTimerCount()).toBe(0)
        expect(await authStore.actions.logout()).toBe(true)
        expect(fetch).toHaveBeenCalledTimes(2)
        const second = fetch.mock.calls[1][1].signal
        expect(second).not.toBe(first)
        expect(second.aborted).toBe(false)
        expect(clearUser).toHaveBeenCalledExactlyOnceWith('user')
        expect(vi.getTimerCount()).toBe(0)
    })

    it('bloque un deuxième clic et efface les données privées avant la réponse', async () => {
        const { view, router, fetch, user, removeItem, logout } = await openProfile()
        let resolve
        const response = new Promise(done => { resolve = done })
        fetch.mockReturnValue(response)
        const clicks = [view.click(logout), view.click(logout)]
        await nextTick()
        await nextTick()
        expect(fetch).toHaveBeenCalledTimes(1)
        expect(logout.props.disabled).toBe(true)
        expect(isCurrentReportAccount(user.id)).toBe(false)
        expect(removeItem).toHaveBeenCalledWith(BRANDING_KEY)
        expect(router.push).not.toHaveBeenCalled()
        resolve({})
        await Promise.all(clicks)
        expect(router.push).toHaveBeenCalledExactlyOnceWith({ path: '/' })
    })

    it('fournit un avertissement dans chaque langue', () => {
        const warnings = ['fr', 'en', 'de', 'es', 'it', 'pt'].map(lang => DICTS[lang]['profile.logoutUnconfirmed'])
        for (const warning of warnings) expect(warning).toMatch(/\S/)
        expect(new Set(warnings).size).toBe(6)
    })
})

it('suspend les dépôts pendant la requête de déconnexion même si sa réponse est perdue', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { fetch } = await openProfile()
    let reject
    fetch.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail }))
    const operation = authStore.actions.logout()
    const pending = authStore.getters.logoutPending
    reject(new Error('offline'))
    expect(await operation).toBe(false)
    expect(pending).toBe(true)
    expect(authStore.getters.logoutPending).toBe(false)
})
