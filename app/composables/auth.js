import { customRef, reactive, readonly, unref } from 'vue'
import { selectReportAccount } from '~/composables/reportTemplate'
import { clearBranding } from '~/utils/reportBranding'

const emptyState = () => ({ userIsSet: false, user: {}, revision: 0, ended: false, logoutSignal: 0, logoutPending: false })

// Client: one tab = one user, a module-level singleton is fine — and it
// must stay empty until the client middleware runs setUser(), which
// registers useAsyncData('user') on the client (refreshNuxtData('user')
// is a no-op otherwise — Subscription.vue relies on it). Hence no
// useState: hydrating this state would make that first setUser() skip.
const clientState = import.meta.client ? reactive(emptyState()) : null

// Server: ONE Nitro process renders every request. A module-level state
// leaked the previous render's user into the next anonymous one (avatar +
// logged-in CTAs on /plans, /changelog, /benchmarks — lot 3.1.6) and let
// two concurrent renders overwrite each other between setUser() and
// render. The state now lives on the request's own nuxtApp.
const serverStates = new WeakMap()

function authState() {
    if (import.meta.client) return clientState
    // Server reads belong in middleware, setup or render. Outside of those
    // (after an await in a plain function, head resolution after render —
    // see layouts/auth.vue) unctx may still hold ANOTHER request's nuxtApp
    // (asyncContext is off): capture the value during setup instead.
    const nuxtApp = tryUseNuxtApp()
    // No Nuxt context at all: read as anonymous.
    if (!nuxtApp) return reactive(emptyState())
    let state = serverStates.get(nuxtApp)
    if (!state) {
        state = reactive(emptyState())
        serverStates.set(nuxtApp, state)
    }
    return state
}

// Same shape as the former computed() getters (a ref the readonly store
// unwraps), but resolved on every read: a module-level computed would cache
// the first request's state on the server.
const stateGetter = (key) => customRef(() => ({
    get: () => authState()[key],
    set: () => {}
}))

async function setUser() {
    // Resolve the request's state BEFORE the first await: on the server the
    // Nuxt context is only guaranteed synchronously here.
    const state = authState()
    if (state.ended) return
    const revision = state.revision
    try {
        // Stable key: Nuxt deduplicates concurrent calls to the same key and
        // shares the cached payload across the middleware + pages that call
        // setUser() (9 call sites), avoiding one network round-trip per
        // navigation.
        //
        // useRequestFetch() (via useApiFetch) forwards the incoming request
        // headers — including the sessionId cookie — to internal API calls
        // during SSR. The previous plain useFetch dropped the cookie on the
        // server, so /api/user answered {} on any server-rendered navigation
        // (going back to the landing, reload…) and the user appeared logged
        // out. Wrapping the cookie-aware fetch in useAsyncData('user') keeps
        // the dedup/cache behaviour of the old useFetch({ key }).
        const $apiFetch = useApiFetch()
        const { data } = await useAsyncData('user', () => $apiFetch(API_ROUTES.USER))
        if (state.revision !== revision) return
        const userData = unref(data)
        if (userData && Boolean(userData.id)) {
            state.user = userData
            state.userIsSet = true
        } else {
            state.user = {}
            state.userIsSet = false
        }
    } catch (error) {
        if (state.revision !== revision) return
        console.error('Failed to set user:', error)
        state.user = {}
        state.userIsSet = false
    }
}

// Applique un utilisateur DÉJÀ fusionné (useUserRefresh) : pas de requête, pas
// de remise à zéro. Refuse (false) si l'onglet est déconnecté ou tient un
// autre compte : une réponse tardive ne reconnecte jamais.
function applyUser(userData) {
    if (!userData || !userData.id) return false
    const state = authState()
    if (!state.userIsSet) return false
    const curId = state.user?.id
    if (curId && curId !== userData.id) return false
    state.user = userData
    return true
}

function clearUser(state) {
    state.revision++
    state.user = {}
    state.userIsSet = false
    clearNuxtData('user')
}

// Une page révoquée attend sa navigation complète. Aucun POST depuis cet onglet.
function expireSession() {
    const state = authState()
    state.ended = true
    clearUser(state)
}

async function logout() {
    const state = authState()
    if (state.ended) return false
    const owner = state.user?.id
    const started = Date.now()
    // Effacer la copie privée des onglets avant l'appel réseau, même hors ligne.
    selectReportAccount(null)
    clearBranding()
    // Garder le délai actif jusqu’à la lecture complète de la réponse,
    // même si le serveur a déjà envoyé les en-têtes.
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 10_000)
    // Interrompre les dépôts avant le nettoyage du navigateur par la réponse.
    state.logoutPending = true
    try {
        await $fetch('/api/auth/logout', {
            method: 'POST',
            credentials: 'include',
            signal: controller.signal,
            retry: 0,
        })
        if (state.ended || state.user?.id !== owner) return false
        clearUser(state)
        state.logoutSignal = started
        return true
    } catch (err) {
        console.error('Logout failed:', err)
        // Une réponse perdue ne permet pas de conclure sur l’état de la session.
        if (!state.ended && state.user?.id === owner) state.logoutSignal = -started
        return false
    } finally {
        clearTimeout(timer)
        state.logoutPending = false
    }
}

export const authStore = readonly({
    getters: {
        user: stateGetter('user'),
        logoutSignal: stateGetter('logoutSignal'),
        logoutPending: stateGetter('logoutPending'),
        userIsSet: stateGetter('userIsSet')
    },
    actions: {
        setUser,
        applyUser,
        expireSession,
        logout
    }
})
