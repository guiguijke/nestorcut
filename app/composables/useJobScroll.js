/**
 * Défilements automatiques de la page projet pendant un job.
 *
 * Vue live (décision J-038) : quand un job se met à diffuser, sa section est
 * amenée à l'écran UNE fois par job (la garde mémorise les slugs), donc ni à
 * chaque frame ni au retour sur un projet. Deux sources comptent : le flux
 * serveur et le calcul navigateur.
 *
 * Échec d'un job, local ou serveur : le bandeau qui dit la cause est SOUS
 * l'atelier, donc hors écran quand la page est restée défilée. On l'amène à
 * l'écran UNE fois, sur la transition « en cours » -> « erreur » du même job vue
 * par cette instance de page : jamais au retour sur un job déjà échoué, jamais
 * pour le job d'un autre projet (piège 47, `progress` et `serverJob` ne rendent
 * que ceux de la page). Les deux défilements suivent la même règle : un geste
 * antérieur au départ de la vue live ne compte plus, puisque c'est nous qui avons
 * déplacé la page ensuite.
 *
 * Un job serveur peut échouer entre deux ticks du flux (1 Hz) et apparaître
 * directement en erreur : `expectJob()`, appelé quand la demande part, désigne le
 * premier nouveau slug du projet comme ce job-là.
 *
 * Refus d'une demande de Nest par le serveur (409 concurrent_limit, 5xx) : le
 * message est sous l'atelier, donc hors écran, et aucun job n'existe pour
 * défiler. `refusal()` compte les refus posés (le texte peut être identique d'un
 * refus au suivant) ; `expectJob()` arme le défilement, donc seul un refus qui
 * suit un clic de CETTE page défile (jamais au retour sur la page ni au
 * rechargement). Un refus = au plus un défilement, seulement si le message n'est
 * pas déjà entier à l'écran.
 *
 * Fichier refusé à l'import (un `.job` dont un dessin ne se décode pas) : le
 * message est en tête de page, au-dessus du dépôt et des fiches, donc hors écran
 * quand la page est défilée sur une longue liste. Même règle que le refus de Nest :
 * `expectImport()`, appelé au dépôt de CETTE page, arme le défilement ; le refus
 * suivant amène le message à l'écran s'il n'y est pas déjà entier, sauf si
 * l'utilisateur a défilé lui-même entre le dépôt et le refus. Jamais au retour sur
 * la page, ni pour un refus que cette page n'a pas demandé.
 *
 * La page ne fournit que ses refs : tout le reste est ici pour que les tests
 * exécutent le vrai code (app/tests/useJobScroll.test.js).
 */
import { nextTick, onActivated, watch } from 'vue'
import { isActiveLocalPhase } from '../utils/liveJob'
import {
    createLiveScrollGate,
    failureScrollNeeded,
    isWhollyInView,
    liveScrollSlug,
    scrolledJobSlugs,
    watchUserScroll,
} from '../utils/liveScroll'

// KeepAlive appelle ce hook une fois le panneau remis dans le document,
// y compris à la première ouverture. Zéro est une position à restaurer.
export function useProjectScroll(panel, target) {
    onActivated(() => {
        if (panel.active.value && target && target.scrollY !== panel.scroll) {
            target.scrollTo({ top: panel.scroll, behavior: 'instant' })
        }
    })
}

/**
 * @param projectSlug () => projet affiché (la page est réutilisée d'un projet à l'autre)
 * @param progress   () => job du registre local pour le projet affiché, ou null
 * @param serverSlug () => slug du job qui diffuse par le flux serveur, ou null
 * @param serverJob  () => { slug, phase } du dernier job vu par le flux serveur
 *                   (`serverJobState`), ou null
 * @param liveEl     ref de la section live
 * @param failureEl  ref du bandeau d'échec (null tant qu'il n'est pas rendu)
 * @param refusal    () => nombre de refus de soumission posés par le store
 * @param refusalEl  ref du message de refus (null tant qu'il n'est pas rendu)
 * @param importPosted () => refus d'import posé par le store (texte et paramètres,
 *                   objet neuf à chaque refus), ou une valeur vide quand il n'y en a pas
 * @param importEl   ref du message de refus d'import (null tant qu'il n'est pas rendu)
 * @param target     window côté navigateur, null au rendu serveur (ne fait rien)
 * @param active     () => cet éditeur est celui affiché dans la fenêtre
 * @param onFailed   (slug) => job en échec vu par cette page, transition ou retour
 *                   dessus, défilement ou non
 * @param seen       slugs déjà amenés à l'écran (survit au démontage de la page)
 * @returns {{ expectJob: () => void, expectImport: () => void }}
 */
export function useJobScroll({ projectSlug = () => null, progress, serverSlug, serverJob = () => null, liveEl, failureEl, refusal = () => 0, refusalEl = null, importPosted = () => null, importEl = null, target, active = () => true, onFailed, seen = scrolledJobSlugs }) {
    if (!target) return { expectJob() {}, expectImport() {} }
    const gate = createLiveScrollGate(seen)
    const behavior = () => (target.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth')
    let liveDepartedSlug = null
    let expected = null
    let refusalExpectedFor = null
    let importExpectedFor = null
    // KeepAlive conserve les calculs et leurs erreurs. Seule la vue affichée
    // écoute la fenêtre. Un aller-retour invalide aussi les nextTick en attente.
    let gesture = null
    watch(active, (visible, _, cleanup) => {
        if (!visible) return
        gesture = watchUserScroll(target)
        cleanup(() => {
            gesture.stop()
            gesture = null
            liveDepartedSlug = expected = refusalExpectedFor = importExpectedFor = null
        })
    }, { immediate: true, flush: 'sync' })
    const visible = (view, el) => view && view === gesture && el && el.isConnected !== false

    watch(
        () => liveScrollSlug({ serverSlug: serverSlug(), job: progress() }),
        async (slug) => {
            if (!gate.claim(slug)) return
            const view = gesture
            await nextTick()
            if (!visible(view, liveEl.value)) return
            gesture.reset()
            liveDepartedSlug = slug
            liveEl.value.scrollIntoView({ behavior: behavior(), block: 'start' })
        },
    )

    // Le registre local et le flux SSE peuvent annoncer le même échec,
    // dans les deux ordres, y compris pendant le défilement animé. Ne garder
    // que les derniers déplacements, même si le projet reste ouvert des jours.
    const maxRecentFailures = 32
    const scrolledFailures = new Set()
    const bringFailureIntoView = async (slug) => {
        const view = gesture
        await nextTick()
        const el = failureEl.value
        if (!visible(view, el) || scrolledFailures.has(slug)) return
        const userMoved = gesture.moved()
        const needed = failureScrollNeeded({
            banner: el.getBoundingClientRect(),
            section: visible(view, liveEl.value) ? liveEl.value.getBoundingClientRect() : null,
            viewportHeight: target.innerHeight,
            heading: liveDepartedSlug === slug && !userMoved,
            userMoved,
        })
        if (needed) {
            scrolledFailures.add(slug)
            if (scrolledFailures.size > maxRecentFailures) {
                scrolledFailures.delete(scrolledFailures.values().next().value)
            }
            if (liveDepartedSlug === slug) liveDepartedSlug = null
            el.scrollIntoView({ behavior: behavior(), block: 'center' })
        }
    }

    // Projet du dernier clic sur Nest vu par cette page, consommé par son refus.
    watch(refusal, async () => {
        const view = gesture
        const armed = refusalExpectedFor
        refusalExpectedFor = null
        if (armed === null || armed !== projectSlug()) return
        await nextTick()
        const el = refusalEl?.value
        if (!visible(view, el) || isWhollyInView(el.getBoundingClientRect(), target.innerHeight)) return
        el.scrollIntoView({ behavior: behavior(), block: 'center' })
    })

    // Projet du dernier dépôt vu par cette page, consommé par son refus d'import.
    watch(importPosted, async (posted) => {
        const view = gesture
        const armed = importExpectedFor
        if (!posted) return
        importExpectedFor = null
        if (armed === null || armed !== projectSlug() || !view || view.moved()) return
        await nextTick()
        const el = importEl?.value
        if (!visible(view, el) || view.moved() || isWhollyInView(el.getBoundingClientRect(), target.innerHeight)) return
        el.scrollIntoView({ behavior: behavior(), block: 'center' })
    })

    const isExpectedServerJob = (slug) => {
        if (!expected) return false
        if (expected.project !== projectSlug()) {
            expected = null
            return false
        }
        if (!slug || slug === expected.before) return false
        expected = null
        return true
    }

    const followFailure = (job, server = false) => {
        let runningSlug = null
        let runningView = null
        watch(
            // Le registre local reste suivi en arrière-plan. Le flux serveur
            // s'interrompt : au retour seule une nouvelle ligne « en cours »
            // (même slug, même phase) confirme que le calcul tourne encore.
            [() => job()?.slug, () => job()?.phase, () => server && job()?.phase === 'running' ? job() : null],
            ([slug, phase]) => {
                const expectedNow = server && isExpectedServerJob(slug)
                if (isActiveLocalPhase(phase)) {
                    if (runningSlug !== slug) scrolledFailures.delete(slug)
                    if (runningSlug !== slug || runningView !== gesture) {
                        runningSlug = slug
                        runningView = gesture
                        liveDepartedSlug = null
                        gesture?.reset()
                    }
                    return
                }
                const followed = runningSlug === slug && (!server || runningView === gesture)
                const justFailed = phase === 'error' && (followed || expectedNow)
                runningSlug = null
                runningView = null
                if (phase === 'error') onFailed?.(slug)
                if (justFailed) bringFailureIntoView(slug)
            },
            { immediate: true },
        )
    }
    followFailure(progress)
    followFailure(serverJob, true)

    return {
        expectImport() {
            if (!gesture) return
            importExpectedFor = projectSlug() ?? ''
            gesture.reset()
        },
        expectJob() {
            if (!gesture) return
            expected = { before: serverJob()?.slug ?? null, project: projectSlug() }
            refusalExpectedFor = projectSlug() ?? ''
            liveDepartedSlug = null
            gesture.reset()
        },
    }
}
