<template>
    <MainAside @closeAside="$emit('closeAside')" :label="isHomePage ? t('results.all') : t('results.title')">
        <div v-if="streamFailed" role="status">
            <button type="button" class="results__retry" data-testid="results-retry" @click="retryResults">
                {{ t('results.title') }} · {{ t('result.tryAgain') }}
            </button>
        </div>
        <div
            v-if="getters.resultsList.length"
            class="results"
        >
            <UserResultItem
                v-for="result in getters.resultsList"
                :key="result.slug"
                :result="result"
                :privacy-mode="privacyMode"
                @openModal="openModal(result)"
                class="results__item"
            />
        </div>
        <!-- U4 : squelette tant que la première lecture n'est pas arrivée,
             5 s au plus (flux muet : l'état vide reprend la main). -->
        <div
            v-else-if="!streamFailed && !getters.resultsLoaded && !skeletonExpired"
            class="results__skeleton"
            aria-busy="true"
            data-testid="results-skeleton"
        >
            <span v-for="n in 3" :key="n" class="results__skeleton-item" />
        </div>
        <UiEmptyState
            v-else-if="!streamFailed"
            icon="layers"
            :title="t('results.empty')"
            :text="t('results.emptyHint')"
            data-testid="results-empty"
        />
        <ProjectScope v-for="tab in projectTabs" :key="tab.key" :tab="tab">
            <ResultModal
                v-model:isModalOpen="tab.dialog.value"
                @unfit-add-sheet="onUnfitAddSheet"
                @unfit-reduce-spacing="onUnfitReduceSpacing"
                @unfit-open-project="onUnfitOpenProject"
            />
        </ProjectScope>
        <ResultModal v-if="!workspace || !slug"
            v-model:isModalOpen="homeDialog"
            @unfit-add-sheet="onUnfitAddSheet"
            @unfit-reduce-spacing="onUnfitReduceSpacing"
            @unfit-open-project="onUnfitOpenProject"
        />
    </MainAside>
</template>

<script setup>
import { usePanelFiles, useWorkspace } from '~/utils/projectWorkspace'
const projectFilesStore = usePanelFiles(filesStore)
import { projectPrivacyMode } from '~/utils/privacyMode'
import { hasPaidAccess } from '~/utils/entitlementUi'
import { findReopenItem, isOnJobProject } from '~/utils/resultNav'
import { trackEvent } from '~/utils/track'
import { hasBackgroundJobs, openCancelChannel, stopCancelledJobs } from '~/composables/localSolverRegistry'

const route = useRoute();
const workspace = useWorkspace()
const projectTabs = workspace?.ready
const homeDialog = useResultDialog()
const resultDialog = computed({
    get: () => (workspace?.current.value?.dialog ?? homeDialog).value,
    set: value => { (workspace?.current.value?.dialog ?? homeDialog).value = value },
})
const { t } = useLocale()
const { getters, actions } = globalStore;
const { setResults, setModalResultData, updateNotification } = actions;
const ownerId = computed(() => unref(authStore.getters.user)?.id || null)
const resultsScope = computed(() => unref(authStore.getters.user)?.resultsScope)
// Les serveurs antérieurs n'incluent pas le propriétaire dans l'enveloppe.
const wrongOwner = (message, owner) => message.ownerId !== undefined && message.ownerId !== owner
const streamFailed = ref(false)
const retryDelays = [1000, 2000, 4000]
const firstListTimeout = 8000
// Les deux routes battent toutes les 30 s. Tolérer un battement manqué.
const silenceTimeout = 75_000
let eventSource = null
let streamTimer = null
let stopSubmission
function closeResults() {
    stopSubmission?.()
    stopSubmission = null
    clearTimeout(streamTimer)
    streamTimer = null
    const previous = eventSource
    eventSource = null
    previous?.close()
}
// Le squelette ne reste jamais plus de 5 s : si le flux ne répond pas,
// on montre l'état vide plutôt qu'un chargement sans fin.
const skeletonExpired = ref(false)
let skeletonTimer = null
const armSkeletonTimer = () => {
    clearTimeout(skeletonTimer)
    skeletonExpired.value = false
    skeletonTimer = setTimeout(() => { skeletonExpired.value = true }, 5000)
}
onMounted(armSkeletonTimer)
watch(() => route.fullPath, armSkeletonTimer)
const slug = computed(() => route.params.slug);
let stopBackground
// Sur /home le flux couvre déjà tous les projets. Ailleurs, n'écouter
// le signal local que si un calcul a survécu à un changement de projet.
function watchBackgroundJobs() {
    const backgroundOwner = () => hasBackgroundJobs(slug.value, ownerId.value) ? ownerId.value : null
    return watch([backgroundOwner, resultsScope], ([owner, scope], _, cleanup) => {
        if (!owner) return
        const channel = openCancelChannel()
        if (!channel) return
        let closed = false, source = null, timer = null, again = false
        const current = () => !closed && owner === ownerId.value && scope === resultsScope.value
            && hasBackgroundJobs(slug.value, owner)
        const finish = () => {
            clearTimeout(timer)
            timer = null
            source?.close()
            source = null
            if (again && current()) schedule()
            again = false
        }
        // Une seule lecture du flux global. Aucun plan, aucune notification,
        // aucun changement de projet ne transite par la liste affichée.
        const check = () => {
            timer = null
            if (!current()) return
            const read = new EventSource(API_ROUTES.RESULTS(undefined, scope))
            source = read
            timer = setTimeout(finish, 5000)
            read.onerror = () => { if (read === source) finish() }
            read.onmessage = event => {
                if (read !== source || !current()) return
                try {
                    const message = JSON.parse(event.data)
                    const { type, data } = message
                    if (type === 'sessionChanged' || wrongOwner(message, owner)) {
                        closed = true
                        channel.close()
                        finish()
                        return
                    }
                    if (type !== 'initial' && type !== 'update') return
                    if (Array.isArray(data?.items)) {
                        stopCancelledJobs(data.items.filter(item => item?.wasCancelled && item.projectSlug !== slug.value))
                    }
                } catch { /* un message illisible ne confirme rien */ }
                finish()
            }
        }
        const schedule = () => {
            if (source) again = true
            else if (!timer) timer = setTimeout(check, 100)
        }
        channel.onmessage = event => { if (event.data === 1 && current()) schedule() }
        cleanup(() => {
            closed = true
            channel.close()
            finish()
        })
    }, { immediate: true })
}
const privacyMode = computed(() => {
    if (!unref(slug) || projectFilesStore.getters.projectDemo) return null
    return projectPrivacyMode(
        { local: unref(projectFilesStore.getters.projectLocal), isDemo: false },
        Boolean(unref(authStore.getters.user)?.encryption?.enabled),
    )
})

onMounted(() => {
    updateResults()
    stopBackground = watchBackgroundJobs()
    watch([ownerId, resultsScope], () => {
        reopenTarget.value = null
        // La fenêtre et la notification sont partagées entre les pages.
        // Les effacer avant toute reconnexion, même sur la même route.
        resultDialog.value = false
        setModalResultData({})
        updateNotification(false)
        updateResults()
    }, { flush: 'sync' })
})
const updateResults = () => {
    closeResults()
    streamFailed.value = false
    setResults([], false)
    connectResults()
}
const retryResults = () => {
    if (!streamFailed.value) return
    streamFailed.value = false
    connectResults()
}
const connectResults = (attempt = 0) => {
    const owner = ownerId.value
    if (!owner) return
    const project = slug.value
    const path = route.path
    const scope = resultsScope.value
    const source = new EventSource(API_ROUTES.RESULTS(project, scope))
    eventSource = source
    const sameView = () => owner === ownerId.value && scope === resultsScope.value
        && project === slug.value && path === route.path
    const current = () => source === eventSource && sameView()
    // Garder la liste affichée. Une trame suivie d'une fermeture immédiate
    // ne réarme pas les trois essais automatiques sur cette page.
    const reconnect = () => {
        if (!current()) return
        closeResults()
        if (attempt >= retryDelays.length) {
            streamFailed.value = true
            return
        }
        const timer = setTimeout(() => {
            if (streamTimer === timer && sameView()) connectResults(attempt + 1)
        }, retryDelays[attempt])
        streamTimer = timer
    }
    // Une seule échéance pour ce flux. Après une suspension, laisser les
    // trames déjà en file s'exécuter avant de fermer une connexion saine.
    const arm = delay => {
        clearTimeout(streamTimer)
        const due = Date.now() + delay
        streamTimer = setTimeout(() => {
            if (!current()) return
            if (Date.now() > due + 1000) streamTimer = setTimeout(reconnect, 2000)
            else reconnect()
        }, delay)
    }
    let receivedList = false
    let expectedJob = null
    let listed = new Set()
    arm(firstListTimeout)
    // Après un POST local, attendre le statut de ce calcul précis. La liste
    // du serveur peut précéder la réponse HTTP et l'hydratation IndexedDB.
    if (project) {
        stopSubmission = watch(() => projectFilesStore.getters.localSubmission?.slug, job => {
            if (!job || !current() || !isOnJobProject(project, projectFilesStore.getters.projectSlug, project)) return
            if (listed.has(job)) return
            expectedJob = job
            if (receivedList) arm(firstListTimeout)
        }, { flush: 'sync' })
    }
    // Une file par connexion. Une lecture IndexedDB lente de l'ancien
    // projet ne doit ni bloquer le nouveau flux, ni en écraser la liste.
    let hydrateChain = Promise.resolve()
    let generation = 0
    source.onmessage = (event) => {
        if (!current()) return
        try {
            const parsed = JSON.parse(event.data)
            if (parsed.type === 'sessionChanged') {
                closeResults()
                return
            }
            if (parsed.type === 'heartbeat') {
                if (receivedList && !expectedJob && !wrongOwner(parsed, owner)
                    && Number.isSafeInteger(parsed.ts) && parsed.ts > 0) arm(silenceTimeout)
                return
            }
            if (parsed.type === 'initial' || parsed.type === 'update') {
                if (wrongOwner(parsed, owner)) {
                    closeResults()
                    return
                }
                const items = parsed.data?.items
                if (!Array.isArray(items) || items.some(item => typeof item?.slug !== 'string' || !item.slug)) return
                receivedList = true
                if (project) {
                    listed = new Set(items.filter(item => item.projectSlug === project).map(item => item.slug))
                    if (listed.has(expectedJob)) expectedJob = null
                }
                if (!expectedJob) arm(silenceTimeout)
                // Ne pas laisser un solve annulé ailleurs tourner pendant
                // la lecture des anciens plans dans la file IndexedDB.
                stopCancelledJobs(items, project)
                // J-082 : les jobs locaux (localOnly) n'ont AUCUN artefact
                // côté serveur — alternatives/SVG/DXF/rapport viennent
                // d'IndexedDB (hydratation, zéro géométrie servie).
                const revision = generation
                hydrateChain = hydrateChain.then(async () => {
                    if (!current() || revision !== generation) return
                    let rows = items
                    try { rows = await hydrateLocalItems(items) } catch { /* liste serveur seule */ }
                    if (current() && revision === generation) {
                        workspace?.results(project, rows)
                        setResults(rows)
                    }
                })

                if (parsed.data.needNotification) {
                    updateNotification(parsed.data.needNotification)
                }
            }
        } catch (e) {
            console.error('Error parsing SSE message:', e)
        }
    }
    source.onerror = () => {
        if (!current()) return
        if (source.readyState === EventSource.CLOSED) return reconnect()
        // CONNECTING : laisser la reconnexion native agir sans second flux,
        // avec une échéance fixe même en cas d'erreurs répétées.
        if (receivedList) {
            // Une fermeture après chaque liste est aussi possible en HTTP
            // 200. Compter une seule reprise native par liste interrompue.
            if (attempt >= retryDelays.length) return reconnect()
            attempt++
            generation++
            hydrateChain = Promise.resolve()
            receivedList = false
            arm(firstListTimeout)
        }
    }
}


const openModal = (result) => {
    const tab = workspace?.current.value
    if (workspace && slug.value && tab?.status.value !== 'ready') return
    if (tab) {
        if (result.projectSlug !== tab.slug) return
        tab.showResult(result)
    } else {
        setModalResultData(result)
    }
    resultDialog.value = true
}

// Z1/Z3 (vérif 2026-09-05) puis D11/D12 (02/11) : les boutons « Ajouter
// environ k tôles et relancer » / « Réduire l'espacement » du modal
// n'écrivent AUCUN réglage ici. Sur la page du projet du job, ils posent une
// demande que `[slug].vue` applique avec SES fonctions (ajout + relance ;
// réduction de la SÉCURITÉ par updateKerfSafety, jamais `space` brut).
// Ailleurs (/home, autre projet), un seul bouton « Ouvrir le projet ».
// « Sur le projet du job » = route ET store, qui porte le CHEMIN d'API —
// jamais `projectFilesStore.getters.projectSlug === ps` (toujours faux, C2-1).
const onJob = (ps) => isOnJobProject(route.params.slug, projectFilesStore.getters.projectSlug, ps)
const capacityActionRequest = useCapacityActionRequest()
const { data: userData } = useNuxtData('user')

const onUnfitOpenProject = (payload) => {
    const ps = payload?.projectSlug
    trackEvent('capacity_open_project_click', { surface: 'modal' })
    resultDialog.value = false
    if (ps) navigateTo('/project/' + ps)
}
const onUnfitAddSheet = (payload) => {
    if (!onJob(payload?.projectSlug)) return onUnfitOpenProject(payload)
    if (!payload?.nextSheets) return
    trackEvent('capacity_add_sheets_click', {
        surface: 'modal',
        k: String(payload.addSheets ?? 1),
        plan: hasPaidAccess(unref(userData)) ? 'paid' : 'free',
    })
    resultDialog.value = false
    capacityActionRequest.value = {
        projectSlug: payload.projectSlug,
        action: 'add_sheets',
        nextSheets: payload.nextSheets,
        at: Date.now(),
    }
}
const onUnfitReduceSpacing = (payload) => {
    const mm = Number(payload?.mm)
    if (payload?.mm == null || !Number.isFinite(mm)) return
    // Hors du projet du job, le bouton n'est pas affiché (D12) : rien.
    if (!onJob(payload?.projectSlug)) return
    resultDialog.value = false
    capacityActionRequest.value = {
        projectSlug: payload.projectSlug,
        action: 'reduce_spacing',
        mm,
        at: Date.now(),
    }
}

// d10 (02/11) : retour de Checkout — la fenêtre du résultat se rouvre dès
// que son slug est dans la liste SSE, une seule fois (cible vidée ensuite,
// et au changement de page).
const reopenTarget = useCheckoutReopenTarget()
watch(
    [() => getters.resultsList, reopenTarget],
    ([list, target]) => {
        const item = findReopenItem(list, target)
        if (!item) return
        reopenTarget.value = null
        openModal(item)
    },
)

const isHomePage = computed(() => {
    return route.path === '/home'
})

onBeforeUnmount(() => {
    clearTimeout(skeletonTimer)
    streamFailed.value = false
    stopBackground?.()
    closeResults()
})

watch(
    () => route.path,
    () => {
        reopenTarget.value = null
        homeDialog.value = false
        updateResults()
    },
);

</script>
<style lang="scss" scoped>
.results {
    &__retry {
        color: var(--accent-primary);
        min-height: 44px;
        padding: var(--sp-2);
        text-decoration: underline;
        cursor: pointer;
    }
    &__skeleton {
        display: flex;
        flex-direction: column;
        gap: var(--sp-2);
    }
    &__skeleton-item {
        display: block;
        height: 64px;
        border-radius: var(--radius);
        background: var(--surface-2);
        animation: results-pulse 1.4s ease-in-out infinite;
    }
    &__item {
        &:not(:last-child) {
            margin-bottom: 8px;
        }
    }
}

@keyframes results-pulse {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.5; }
}
@media (prefers-reduced-motion: reduce) {
    .results__skeleton-item { animation: none; }
}
</style>
