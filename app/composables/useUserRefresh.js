import { hasPaidAccess } from '~/utils/entitlementUi'
import { createUserRefresher, writeFreshPlan } from '~/utils/userRefresh'

// Un seul rafraîchisseur par onglet : son état (relevé en cours, heure du
// dernier) est partagé entre le plugin de retour d'onglet, les fenêtres de
// résultat et les cartes. Créé au premier appel DANS un contexte Nuxt (le
// plugin client l'appelle au démarrage) : $fetch et le cache y sont capturés.
let refresher = null

// Le délai doit couvrir aussi la lecture du corps après les en-têtes.
async function readPlan($apiFetch, { timeout, retry }) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeout)
    try {
        return await $apiFetch(API_ROUTES.USER_PLAN, { signal: controller.signal, retry })
    } finally {
        clearTimeout(timer)
    }
}

// Les actions de projet et du solveur s'exécutent hors contexte Nuxt.
// Retenir le compte avant le POST et utiliser le lecteur du plugin client.
export function captureQuotaRefresh() {
    const owner = refresher && authStore.getters.user?.id
    return () => {
        if (owner && authStore.getters.user?.id === owner) void refresher.refreshQuota(owner)
    }
}

/**
 * Relit /api/user/plan et met à jour les DEUX sources du palier côté client :
 * le cache `useNuxtData('user')` (cadenas) et le store d'authentification
 * (bannière Free, bouton Turbo). Champs de palier seulement, et seulement si
 * l'onglet tient encore le MÊME utilisateur. Ne rejette jamais, dédoublonne
 * les appels simultanés, ne touche à rien sur erreur / 401 / autre compte.
 * Côté serveur : sans effet.
 */
export function useUserRefresh() {
    if (!import.meta.client) {
        const none = () => Promise.resolve(false)
        return { refresh: none, refreshIfOlderThan: none, lastRefreshAt: () => null, lastOkAt: () => null }
    }
    if (!refresher) {
        const $apiFetch = useApiFetch()
        const { data: userData } = useNuxtData('user')
        const sameFreeAccount = id => userData.value?.id === id && authStore.getters.user?.id === id
            && !hasPaidAccess(userData.value) && !hasPaidAccess(authStore.getters.user)
        // Les deux lectures passent par la même fusion sur le cache courant.
        const cache = {
            getCurrent: () => userData.value,
            setCurrent: (merged) => { userData.value = merged },
            isPaid: hasPaidAccess,
        }
        refresher = createUserRefresher({
            startedAt: Date.now(),
            fetchUser: async owner => {
                if (owner && !sameFreeAccount(owner)) return null
                return readPlan($apiFetch, { timeout: 5000, retry: 0 })
            },
            applyQuota: fresh => {
                if (!sameFreeAccount(fresh.id)) return false
                const balances = {}
                for (const key of ['freeRemaining', 'demoRemaining']) {
                    if (Number.isSafeInteger(fresh[key]) && fresh[key] >= 0) balances[key] = fresh[key]
                }
                if (!Object.keys(balances).length) return false
                return writeFreshPlan({
                    ...cache,
                    fresh: { id: fresh.id, ...balances },
                    // Préserver aussi les éventuelles préférences propres au store.
                    applyUser: () => authStore.actions.applyUser({ ...authStore.getters.user, ...balances }),
                })
            },
            // Le cache COURANT est relu à l'écriture : une réponse tardive après
            // déconnexion ou changement de compte n'écrit rien.
            apply: (fresh) => writeFreshPlan({
                ...cache,
                fresh,
                applyUser: (merged) => authStore.actions.applyUser(merged),
            }),
        })
    }
    return refresher
}
