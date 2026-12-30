import { watch } from 'vue'
import { stopLocalJobs } from '../composables/localSolverRegistry'

// Une date de départ par navigateur, sans identifiant de compte ni de session.
// Positive après confirmation, négative si seule une relecture peut trancher.
const KEY = 'nestorcut.logout.v1'

export default defineNuxtPlugin(nuxtApp => {
    let channel
    try { channel = new BroadcastChannel(KEY) } catch {}
    const stored = () => {
        try { return Number(localStorage.getItem(KEY)) } catch { return null }
    }
    const owner = () => authStore.getters.user?.id
    let since = Date.now()
    let last = stored() || 0
    let leaving = false
    let pending = false
    let masked = false
    let checking = null
    watch(owner, (id, previous) => {
        since = Date.now()
        checking = null
        if (leaving) return
        if (previous) {
            stopLocalJobs()
            pending = false
            if (masked) document.documentElement.hidden = masked = false
        }
        // Pendant l’hydratation, /api/user peut encore renvoyer le compte
        // d’avant la déconnexion. Le masquer avant le premier rendu Vue.
        if (id && pending) {
            document.documentElement.hidden = masked = true
            verify()
        }
    }, { flush: 'sync' })

    watch(() => authStore.getters.logoutSignal, signal => {
        if (!signal || leaving) return
        last = signal
        // Après Clear-Site-Data, conserver le dernier signal pour les pages
        // suspendues et les navigateurs dépourvus de BroadcastChannel.
        try { localStorage.setItem(KEY, String(signal)) } catch {}
        try { channel?.postMessage(signal) } catch {}
    }, { flush: 'sync' })

    function leave() {
        if (leaving) return
        leaving = true
        document.documentElement.hidden = true
        stopLocalJobs(true)
        // Le changement d’utilisateur ferme aussi le flux SSE des résultats.
        // Remplacer le document détruit les autres vues et caches en mémoire.
        try { nuxtApp.runWithContext(() => authStore.actions.expireSession()) }
        finally { window.location.replace('/') }
    }

    function verify() {
        if (!checking) {
            checking = {}
            checking.promise = checkSession(checking)
        }
        return checking?.promise
    }

    async function checkSession(attempt) {
        const account = owner()
        let current
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 5000)
        try {
            const user = await $fetch('/api/user/plan', { cache: 'no-store', retry: 0, signal: controller.signal })
            if (user?.id) current = user.id === account
        } catch (e) {
            if (e?.response?.status === 401) current = false
        } finally {
            clearTimeout(timer)
        }
        // Ne jamais appliquer le profil lu. Le réseau seul ne prouve rien.
        if (checking !== attempt || owner() !== account || leaving) return
        checking = null
        pending = current === undefined
        if (current === false) leave()
        if (current && masked) document.documentElement.hidden = masked = false
        return current
    }

    function receive(signal) {
        if (leaving || !Number.isSafeInteger(signal) || !signal
            || Math.abs(signal) > Date.now() || Math.abs(signal) <= Math.abs(last)) return
        last = signal
        checking = null
        pending = true
        if (!owner()) return
        // L’onglet peut avoir été ouvert ou avoir changé de compte pendant le POST.
        if (signal > since) leave()
        else return verify()
    }
    if (channel) channel.onmessage = event => receive(event.data)
    window.addEventListener('storage', event => {
        if (event.key === KEY) receive(Number(event.newValue))
    })
    function resume() {
        const signal = stored()
        receive(signal)
        if (!leaving && owner() && (pending || (!channel && signal === null))) verify()
    }
    window.addEventListener('focus', resume)
    window.addEventListener('online', resume)
    window.addEventListener('pagehide', event => {
        if (event.persisted && owner()) document.documentElement.hidden = true
    })
    window.addEventListener('pageshow', async event => {
        if (!event.persisted || leaving || !owner()) return
        const check = receive(stored())
        if (leaving) return
        const current = await (check || verify())
        if (leaving) return
        // Si la session est incertaine, demander une page fraîche plutôt
        // que de dévoiler l’ancien document conservé dans le cache de retour.
        if (current) document.documentElement.hidden = false
        else window.location.reload()
    })
})
