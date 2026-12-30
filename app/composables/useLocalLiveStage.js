import { computed, onScopeDispose, shallowRef, watch, watchEffect } from 'vue'
import { belongsToProject, isActiveLocalPhase } from '../utils/liveJob'

// Entre le POST accepté et le premier signal du calcul, ne pas inviter à
// resoumettre la même commande. Le serveur interroge la liste chaque seconde.
// Après cinq secondes sans signal, rendre le bandeau même si le flux est perdu.
export function useLocalLiveControls({
    pageSlug, currentOwner, localSubmission, resultsList, liveResult, localPhaseFor, cancelJob, resetLastParams,
}) {
    const pending = shallowRef(null)
    watch([() => localSubmission()?.slug, pageSlug, currentOwner], ([slug, project, owner], [, previous, account], cleanup) => {
        pending.value = null
        if (!slug || !owner || !project || owner !== account || project !== previous) return
        pending.value = slug
        const timer = setTimeout(() => { pending.value = null }, 5000)
        cleanup(() => clearTimeout(timer))
    }, { flush: 'sync' })
    watchEffect(() => {
        const slug = pending.value
        const project = pageSlug.value
        if (slug && (localPhaseFor(slug, project) || resultsList.value.some(job =>
            job.slug === slug && belongsToProject(job, project)))) pending.value = null
    })
    const pendingOrder = computed(() => !!pending.value && localSubmission()?.matches === true)

    const cancellableLiveSlug = computed(() => {
        const project = pageSlug.value
        if (!project || !currentOwner()) return null
        // Une dernière image ne vaut pas confirmation. Conserver l'annulation
        // pendant la finalisation et l'attente de l'accusé de réception.
        const waiting = resultsList.value.find(job => job.status === 'awaiting_local'
            && belongsToProject(job, project) && localPhaseFor(job.slug, project) !== 'done')
        if (waiting) return waiting.slug
        const live = liveResult.value
        return belongsToProject(live, project) && localPhaseFor(live.slug, project) !== 'done' ? live.slug : null
    })

    // Un retour A → B → A ne rend pas le premier clic à nouveau valide.
    const action = shallowRef(null)
    const release = () => { action.value = null }
    watch([cancellableLiveSlug, pageSlug, currentOwner], release, { flush: 'sync' })
    onScopeDispose(release)
    const liveCancelling = computed(() => !!action.value)
    const rearm = slug => {
        const sent = localSubmission()
        if (!sent || sent.slug === slug) resetLastParams()
    }
    const cancelLiveCompute = async () => {
        const slug = cancellableLiveSlug.value
        if (!slug || action.value) return
        const attempt = {}
        action.value = attempt
        try {
            await cancelJob(slug)
            if (action.value === attempt) rearm(slug)
        } catch (error) {
            if (action.value === attempt) console.warn('cancel failed', error)
        } finally {
            if (action.value === attempt) release()
        }
    }

    // AA2 : le flux peut confirmer avant le POST ou depuis un autre onglet.
    // Une annulation ancienne ne doit ni réarmer ni masquer la suivante.
    watch(() => {
        // Une autre commande du projet peut précéder celle de cet onglet.
        const submitted = localSubmission()?.slug
        const target = resultsList.value.find(job => belongsToProject(job, pageSlug.value)
            && (!submitted || job.slug === submitted))
        return target?.wasCancelled ? target.slug : null
    }, slug => {
        if (slug && currentOwner()) rearm(slug)
    })
    return { pendingOrder, cancellableLiveSlug, liveCancelling, cancelLiveCompute }
}

// La page s'abonne au registre. Elle ne lance ni ne relance de calcul.
// Les images et le plan final sont valables pour une seule tentative.
export function useLocalLiveStage({
    pageSlug, currentOwner, progressFor, localModeCtl, liveResult, orderChanged, awaitingLocalJob, localSubmission,
}) {
    const current = shallowRef(null)
    // Une entrée du registre ne change jamais de propriétaire. Ne pas
    // réutiliser celle déjà observée avant une déconnexion, même au retour.
    const sessions = new WeakMap()
    let session = 0

    // Invalider avant la publication du nouveau projet, y compris si le compte
    // change deux fois dans le même tour de la boucle d'événements.
    watch([pageSlug, currentOwner], ([, owner], [, previous]) => {
        if (owner !== previous) session++
        if (current.value?.running) localModeCtl.stopTimer()
        current.value = null
    }, { flush: 'sync' })

    // Ne pas parcourir récursivement les géométries, les DXF ou les copies
    // à chaque incrément du compteur. Le registre remplace ses images.
    watchEffect(() => {
        const owner = currentOwner()
        const project = pageSlug.value
        if (!owner || !project) return
        const job = progressFor(project)
        if (!job || !job.slug || job.projectSlug !== project) return
        if (!sessions.has(job)) sessions.set(job, session)
        if (sessions.get(job) !== session) return

        const { slug, startedAt, phase, itemMap, result } = job
        const walks = job.walks || 1
        const evals = job.evals ?? null
        const previous = current.value
        const same = previous?.slug === slug && previous.startedAt === startedAt
        const running = isActiveLocalPhase(phase)
        if (running && (!same || !previous.running)) localModeCtl.startTimer()
        if (!running && previous?.running) localModeCtl.stopTimer()

        // Conserver le champion pendant une absence d’image du même calcul.
        // Après la fin, seule la révélation finale peut survivre à l'éviction.
        const frame = running && job.frame
            ? { slug, itemMap: itemMap || [], liveLayout: job.frame }
            : running && same ? previous.frame : null
        const reveal = phase === 'done' && result?.liveLayout
            ? {
                slug, itemMap: result.itemMap || itemMap || [], liveLayout: result.liveLayout,
                compute: { vcores: walks }, progress: { evals },
            }
            : phase === 'done' && same ? previous.reveal : null
        current.value = {
            slug, startedAt, running, phase, frame, reveal, walks, evals,
            maxFill: job.maxFill, holesLive: job.holesLive, zone: job.zone,
            failure: phase === 'error' ? job : null,
        }
    })

    const localLive = computed(() => {
        const s = current.value
        if (!s?.frame) return null
        return {
            ...s.frame,
            compute: { vcores: s.walks },
            progress: {
                evals: s.evals,
                ...(s.maxFill ? { maxFill: s.maxFill } : {}),
                elapsed_sec: localModeCtl.elapsed.value,
                // Le verrou du champion peut garder une géométrie identique.
                ...(s.frame.liveLayout.stage === 'finalizing' ? { stage: 'finalizing' } : {}),
            },
        }
    })
    const localReveal = computed(() => current.value?.reveal ?? null)
    const stageLive = computed(() => {
        if (current.value?.running) return localLive.value
        const waiting = awaitingLocalJob.value
        const reveal = localReveal.value
        if (waiting) {
            if (!reveal || waiting.projectSlug !== pageSlug.value || waiting.slug !== reveal.slug) return null
            // Le flux compare encore à la commande précédente. Pour le clic
            // connu, seule la commande envoyée compte, même en revenant aux
            // anciennes quantités. Reprise et comparateur gardent leur filtre.
            const sent = localSubmission()
            const matches = sent?.slug === reveal.slug ? sent.matches : !orderChanged.value
            return matches ? reveal : null
        }
        return liveResult.value || (orderChanged.value ? null : reveal)
    })

    return {
        stageLive, localLive, localReveal,
        localComputeRunning: computed(() => Boolean(current.value?.running)),
        localQueued: computed(() => current.value?.phase === 'queued'),
        localFailure: computed(() => current.value?.failure ?? null),
        localHolesLive: computed(() => current.value?.holesLive === true),
        localWalks: computed(() => current.value?.walks || 1),
        localZonePhase: computed(() => current.value?.zone ?? null),
    }
}
