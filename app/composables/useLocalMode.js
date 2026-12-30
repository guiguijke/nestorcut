/**
 * PR5 (Phase 2/3/4) : état du mode de calcul côté UI.
 *  - `mode` / `canToggle` / `reason` depuis /api/local-mode (source de vérité
 *    serveur, J-078) ;
 *  - erreurs propres i18n (entityLimit / memory / crash → propose serveur) ;
 *  - progression + temps écoulé (budget navigateur 10–15 s, J-079).
 * Tout est inerte si le flag est OFF (isLocalComputeEnabled false).
 */
import { isLocalComputeEnabled } from './localCompute'
import { useLocale } from './useLocale'
import { computePolicy } from '../utils/computePolicy.js'

export function useLocalMode(projectSlug) {
    const { t, fmtNumber, locale } = useLocale()
    const browserOnly = typeof useRuntimeConfig === 'function' && computePolicy(useRuntimeConfig().public).browserOnly
    const forced = () => ({ mode: 'local', canToggle: false, reason: 'browser_only', loaded: true })
    const state = useState(`localmode-${projectSlug}`, () => ({
        mode: 'server',
        canToggle: false,
        reason: 'choice',
        loaded: false,
    }))
    if (browserOnly) state.value = forced()
    const error = useState(`localmode-err-${projectSlug}`, () => null)
    const startedAt = useState(`localmode-t0-${projectSlug}`, () => null)
    const elapsed = ref(0)
    let timer = null

    async function load(choice) {
        if (browserOnly) return
        if (!isLocalComputeEnabled()) return
        try {
            const q = projectSlug ? `?project=${projectSlug}` : ''
            state.value = { ...(await $fetch(`/api/local-mode${q}`)), loaded: true }
        } catch {
            state.value = { mode: 'server', canToggle: false, reason: 'choice', loaded: true }
        }
    }

    function setMode(m) {
        if (!browserOnly && state.value.canToggle) state.value.mode = m
    }

    // Traduit un échec local en message i18n proposant le mode serveur.
    // `localOnly` (AF6, L3-bis) : un projet « cet appareil » n'a AUCUNE
    // géométrie côté serveur — les conseils « réessayez en mode serveur »
    // sont impossibles à suivre : variantes dédiées.
    function mapError(err, { localOnly = false, params = null } = {}) {
        localOnly = localOnly || browserOnly
        // Lot E0 : le moteur a refusé la géométrie d'une pièce — le message
        // NOMME le fichier et le rang de la pièce. Jamais `crashLocal` :
        // « arrêté de façon inattendue » n'aide personne à corriger un
        // contour.
        if (err === 'item_geometry') {
            return params
                ? t('localMode.itemGeometry', params)
                : t('localMode.itemGeometryUnknown')
        }
        // Lot A : aucune position valide pour UNE pièce (cote exacte de la
        // tôle) — nomme aussi le fichier et le rang, et dit ce qu'on peut
        // changer, au lieu d'un « arrêté de façon inattendue ».
        if (err === 'item_unplaceable') {
            return params
                ? t('localMode.itemUnplaceable', params)
                : t('localMode.itemUnplaceableUnknown')
        }
        if (err === 'memory_cap') {
            return localOnly ? t('localMode.memoryLocal') : t('localMode.memorySuggest')
        }
        if (err === 'entity_limit') {
            return localOnly ? t('localMode.entityLimitLocal') : t('localMode.entityLimit')
        }
        // J-090 : géométrie d'un projet local absente de CE navigateur.
        if (err === 'geometry_missing') return t('localImport.missingGeometry')
        // Tôle importée absente de CE navigateur (ou inutilisable : aire utile nulle).
        if (err === 'sheet_shape_missing') return t('localImport.missingSheetShape')
        // Le navigateur n'a pas pu RELIRE la tôle (stockage fermé ou refusé) : autre cause, autre conseil.
        if (err === 'sheet_shape_unreadable') return t('localImport.unreadableSheetShape')
        if (err === 'publication_unconfirmed') return t('localMode.publicationUnconfirmed')
        if (err === 'local_storage_failed') return t('localMode.storageFailed')
        // Lot A1 (audit P3-4) : pièce/bloc trop grand pour toute tôle
        // déclarée à cet espacement — le message NOMME le fichier et son
        // étendue mesurée, comme item_geometry nomme sa pièce. Jamais le
        // générique « arrêté de façon inattendue ».
        if (err === 'part_too_large') {
            // La boîte de la tôle importée suffisait : c'est son CONTOUR qui refuse.
            // Marge de courbes > 0 : la phrase la dit (« 2 mm, plus 0,10 mm »), la
            // décision de la garde se prend avec demandé + marge.
            if (params?.margin != null) {
                const m = Number(params.margin)
                const margin = locale.value === 'en' ? m.toFixed(2) : m.toFixed(2).replace('.', ',')
                const key = params.shape ? 'localMode.partTooLargeShapeMargin' : 'localMode.partTooLargeMargin'
                return t(key, { file: params.file, w: params.w, h: params.h, space: fmtNumber(params.space, 2), margin })
            }
            if (params?.shape) {
                return t('localMode.partTooLargeShape', { file: params.file, w: params.w, h: params.h })
            }
            return params
                ? t('localMode.partTooLarge', params)
                : t('localMode.partTooLargePlain')
        }
        // Lot A1 (audit P3-6d) : espacement plus grand que la bande initiale
        // de l'instance — les leviers sont l'espacement et le stock.
        if (err === 'spacing_too_large') return t('localMode.spacingTooLarge')
        // Remplissage maximum : refus du constructeur (le serveur les refuse déjà).
        if (err === 'max_fill_unlimited') return t('file.maxFillUnlimited')
        if (err === 'max_fill_invalid') return t('failure.maxFillInvalid')
        if (err === 'max_fill_none') return t('failure.maxFillNone')
        // La tôle est trop petite pour que le moteur y construise une zone : sa phrase
        // brute (« leaves no room for item separation 0 ») est fausse à espacement 0.
        if (err === 'strip_height') return t('localMode.stripTooSmall')
        // Distance au bord : trois refus du constructeur, chacun dit pourquoi et,
        // quand le détail est connu, quelle valeur passerait.
        if (err === 'edge_overhang_too_large') {
            return params?.max != null
                ? t('localMode.edgeOverhangTooLarge', params)
                : t('localMode.edgeOverhangTooLargePlain')
        }
        if (err === 'edge_too_large') {
            return params?.max != null
                ? t('localMode.edgeTooLarge', params)
                : t('localMode.edgeTooLargePlain')
        }
        if (err === 'edge_offset_failed') return t('localMode.edgeOffsetFailed')
        if (err === 'cut_geometry_unverified') return t('results.cutGeometryUnverified')
        if (err === 'crash') {
            return localOnly ? t('localMode.crashLocal') : t('localMode.crashError')
        }
        // V8 (vérif 2026-09-04) : toutes les alternatives rejetées par la
        // garde physique (chevauchement/doublons mesurés) — job refundé.
        if (err === 'all_alternatives_invalid') {
            return localOnly ? t('localMode.allInvalidLocal') : t('localMode.allInvalid')
        }
        // Plan 2026-09-05 §1.2a : refus de capacité (aire gonflée par
        // l'espacement) — phrase actionnable avec les leviers.
        if (err === 'capacity_exceeded') return t('localMode.capacityExceeded')
        return t('localCompute.error')
    }

    function startTimer() {
        startedAt.value = Date.now()
        elapsed.value = 0
        stopTimer()
        timer = setInterval(() => {
            elapsed.value = Math.round((Date.now() - startedAt.value) / 100) / 10
        }, 100)
    }
    function stopTimer() {
        if (timer) clearInterval(timer)
        timer = null
    }

    // Budget navigateur explicite (reco spike 10–15 s) — borne affichée.
    const BROWSER_BUDGET_SEC = 15

    onBeforeUnmount(stopTimer)

    return {
        state, error, elapsed,
        BROWSER_BUDGET_SEC,
        load, setMode, mapError, startTimer, stopTimer,
        enabled: isLocalComputeEnabled,
    }
}
