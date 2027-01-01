<template>
    <!-- U3 passe 2 : espace de resultat plein ecran (24 px de marge) —
         onglets d'alternatives en haut, visionneuse 2/3 a gauche, rapport
         1/3 a droite (le rapport defile, jamais le dialogue). Sous 768 px
         les deux volets s'empilent, visionneuse d'abord. -->
    <DialogWrapper trackingTag="result" fullscreen>
        <div class="modal result-space" data-testid="result-space">
            <LazyManualEditor v-if="editing && editable" :record="sourceRecord" :index="activeAlt"
                          :initial-sheet="activePart" :allowed="allowedCopy" @cancel="editing = false" @saved="showSaved" />
            <span v-show="!editing" class="result-space__alts-wrap">
                <ResultAlternatives
                    class="result-space__alts"
                    :d="bundle"
                    @select="selectAlt"
                />
                <HelpDot v-if="(alternatives || []).length >= 2" topic="alternatives" />
            </span>
            <p v-if="unsafeCut" class="order-warning" role="alert" data-testid="unsafe-cut-detail">
                {{ t('results.cutGeometryUnverified') }}
                <button v-if="orderReturn" type="button" class="order-return" @click="returnToComparison">
                    {{ t('order.return') }}
                </button>
            </p>
            <div v-else v-show="!editing" :key="resultModalData.slug" class="result-space__panes">
                <ResultViewer
                    :key="viewCopy ? 'manual' : 'original'"
                    class="result-space__viewer"
                    :d="bundle"
                    @view-mode="selectViewMode"
                    @toggle-fullscreen="updateFullScreen"
                    @download-sheet="downloadLocalSheet"
                    @part="updatePartPage"
                    @unlock-sheets="onUnlockSheets"
                />
                <ResultReport
                    ref="reportChild"
                    class="result-space__report"
                    :d="bundle"
                    @unfit-add-sheet="onUnfitAddSheet"
                    @unfit-reduce-spacing="onUnfitReduceSpacing"
                    @unfit-open-project="onUnfitOpenProject"
                    @unlock-sheets="onUnlockSheets"
                    @export="onExportIntent"
                    @download-all="downloadAll"
                    @download-single="downloadLocalSingle"
                    @download-positions="downloadLocalPositionsCsv"
                    @report-pdf="onReportPdfDownload"
                    @origin="setOrigin"
                    @locate-gap="toggleGap"
                    @download-job="downloadLocalSheetJob"
                    @download-all-jobs="downloadLocalAllJobs"
                    @copy-slug="copySlug"
                    @close="resultDialog = false"
                >
                    <template #comparison>
                        <div v-if="editable" class="manual-bar">
                            <button v-if="savedCopy" type="button" class="order-return" data-testid="manual-toggle"
                                    @click="viewCopy = !viewCopy">{{ viewCopy ? labels.original : labels.open }}</button>
                            <button type="button" class="order-return" data-testid="manual-edit"
                                    @click="editPlan">{{ savedCopy ? labels.resume : labels.edit }}</button>
                        </div>
                        <small v-else-if="ownResult && usable && !sourceRecord?.manual">{{ labels.scope }}</small>
                        <p v-if="orderIsDifferent" class="order-warning" role="status" data-testid="order-outdated">
                            {{ t('order.outdated') }}
                        </p>
                        <button v-if="orderReturn" type="button" class="order-return"
                                data-testid="order-return" @click="returnToComparison">
                            {{ t('order.return') }}
                        </button>
                        <OrderComparison v-else-if="!viewCopy && orderComparison"
                                         :comparison="orderComparison" :option="activeAlt"
                                         :reoptimization="resultModalData.localRecord?.reoptimization"
                                         :can-open="Boolean(previousOrder)" @previous="openPreviousOrder" />
                    </template>
                </ResultReport>
            </div>
            <p v-if="pdfError" role="alert">{{ pdfError }}</p>
            <p v-else-if="pdfBusy" role="status">{{ t('reportPdf.working') }}</p>
        </div>
    </DialogWrapper>
</template>

<script setup>
import { composeThinPartsLine } from '~/composables/importFindings'
import { toRaw } from 'vue'
import { manualLabels } from '~/utils/manualLabels'
import { copyRecord } from '~/utils/manualLayout'
import { currentOrderOwner } from '~/composables/orderComparison'
import { getLocalResult } from '~/composables/localResultsStore'
import { hydrateLocalItem, invalidateLocalRecords } from '~/composables/localHydrate'
import { filesStore as fallbackStore } from '~/composables/files'
import { usePanelFiles, usePanel, useWorkspace } from '~/utils/projectWorkspace'
const filesStore = usePanelFiles(fallbackStore)
import { compareOrders, latestOrderJob, quantityChanged } from '~/composables/orderComparison'
import { altDensityPctOf, whyFirstKind } from '~/utils/resultQuality'
import { fmtOffcut, offcutFor, offcutLengths, zoneBadge } from '~/utils/reportLayout'
import { clearanceBadges, clearanceLocation } from '~/utils/cutClearanceView'
import { sheetNumberFromFileName } from '~~/shared/constants/sheetDownload.constants'
import { edgeReportModel, overhangMarginMm, widenSvgViewBox } from '~/utils/overhangView'
import { fixedOrderDemand, numbersMissingReason, reportPlacementCounts } from '~/utils/reportPdfModel'
import { iconType } from '~~/constants/icon.constants'
import { sizeType } from '~~/constants/size.constants'
import { themeType } from '~~/constants/theme.constants'
import { statusType } from '~~/constants/status.constants'
import { trackEvent } from '~/utils/track'
import { intlTag } from '~/utils/i18n'
import { SQMM_PER_SQIN, fmtLengthValue as fmtLengthValueRaw, fmtReportGap } from '~/utils/units'
import { directionWordKey, displayDirectionArrow } from '~/utils/sheetView'
import { onMounted, nextTick } from 'vue'
import { reportExportState, reportPdfState } from '~/utils/reportExport'
import { cachedReportTemplate, hasCachedReportTemplate, isCurrentReportAccount, syncReportTemplate } from '~/composables/reportTemplate'
import { capacityPanelModel } from '~/utils/capacityPanel'
import { sheetsForProject } from '~/utils/sheetStock'
import { hasSupply, materialBySupply, supplyColumn } from '~/utils/reportSupply'
import { flagOn } from '~/utils/runtimeFlag'
import { maxDownloadableSheet, relaunchFreeNoteKind, sheetDownloadState } from '~/utils/sheetDownloadState'
import {
    altJobNames,
    altLayoutCount,
    altSheetNames,
    lockedSheetsTrackData,
    resultHasImportedSheet,
    sheetGateModel,
} from '~/utils/sheetDownloadGate'
import { isOnJobProject } from '~/utils/resultNav'
import { csvCell } from '~/utils/partPositions'
import { cardLabel, maxFillLines } from '~/utils/maxFillReport'
import { previewPartColors } from '~/utils/sheetSvgReport'
import { DXF_ORIGIN_UNSUPPORTED } from '~/utils/dxfOrigin'
import { effectiveOrigin, originChoiceOffered } from '~/utils/originChoice'
import { createLockedClickGuard, guardedLockedClick, resolveLockedClick, runLockedDownload } from '~/utils/userRefresh'
import { failureDetailText, isLocalJob } from '~/utils/failureReason'
import { useLocalMode } from '~/composables/useLocalMode'
import { FREE_DOWNLOAD_SHEET_CAP } from '~~/shared/constants/payment.constants'

// Z1/Z3 (vérif 2026-09-05) : actions correctives des bandeaux unfit /
// partiel — écoutées par UserResults (ajout tôle / réduction espacement).
// D11/D12 (02/11) : chaque action porte le projet du job (UserResults ne
// relance que sur la page de CE projet, sinon « Ouvrir le projet »).
const emit = defineEmits(['unfit-add-sheet', 'unfit-reduce-spacing', 'unfit-open-project'])

const panel = usePanel()
const { getters: globalGetters } = globalStore
const getters = panel ? {
    get resultModalData() { return panel.result.value },
    get resultsList() { return panel.rows.value },
} : globalGetters
const activeAlt = ref(0)
const editing = ref(false)
const workspace = useWorkspace()
function editPlan() {
    // A card on the dashboard is a preview, not an editing lease.
    if (!panel && workspace) {
        workspace.editResult(getters.resultModalData, activeAlt.value)
        return
    }
    editing.value = true
}
const viewCopy = ref(false)
const freshRecord = shallowRef(null)
const sourceRecord = computed(() => freshRecord.value || toRaw(getters.resultModalData?.localRecord))
const savedCopy = computed(() => sourceRecord.value?.copies?.[activeAlt.value])
const ownResult = computed(() => {
    const r = sourceRecord.value, s = r?.orderSnapshot
    return Boolean(s?.ownerId && s.ownerId === currentOrderOwner() && r.slug === getters.resultModalData?.slug
        && s.jobSlug === r.slug && s.projectSlug === r.projectSlug && r.projectSlug === getters.resultModalData?.projectSlug)
})
const resultModalData = computed(() => {
    const original = getters.resultModalData
    const r = sourceRecord.value
    if (!viewCopy.value || !savedCopy.value || !ownResult.value) {
        const alt = original?.alternatives?.[activeAlt.value]
        if (!alt) return original
        const count = altLayoutCount(original, activeAlt.value) ?? alt.dxfs?.length ?? 0
        return { ...original, isMultiSheet: count > 1 }
    }
    const copy = copyRecord(r, savedCopy.value, activeAlt.value)
    const data = hydrateLocalItem(original, copy)
    return { ...data, requested: copy.requested, placed: copy.placed,
        isMultiSheet: savedCopy.value.alt.layoutCount > 1 }
})
const { t, tp, locale, fmtPercent, fmtNumber } = useLocale()
const labels = computed(() => manualLabels[locale.value] || manualLabels.en)
const exportSlug = computed(() => (resultModalData.value?.slug || 'job') + (viewCopy.value ? '_edit' : ''))
const { unit, fmtArea: fmtAreaUnit, fmtLength, fmtLengthValue, fmtLengthMax, unitLabel, displayToMm } = useUnit()

// J-082 : job Mode Local hydraté depuis IndexedDB — les téléchargements
// passent par les contenus persistés (localDownloads), jamais par une URL
// serveur (il n'y a pas de fichiers GridFS pour ces jobs).
const isLocal = computed(() => Boolean(unref(resultModalData)?.isLocal))
const localRecord = computed(() => unref(resultModalData)?.localRecord || null)
// O2/d4 (02/11) : chaque téléchargement local passe le plafond du palier
// COURANT (`maxSheet`, lu au clic) au point d'étranglement localDownloads.
// `sheet_locked` est un filet (l'interface ne propose jamais une tôle
// verrouillée) : il ouvre la fenêtre d'abonnement au lieu d'un échec muet.
const currentMaxSheet = () => maxDownloadableSheet(unref(downloadState))
// Palier périmé (accordé ou payé pendant que l'onglet restait ouvert) : avant
// d'ouvrir la fenêtre d'abonnement, on relit l'utilisateur (au plus toutes les
// 5 s, userRefresh.js). 'proceed' = le compte est ouvert.
const userRefresh = useUserRefresh()
const lockedClickOutcome = () => resolveLockedClick({
    refreshIfOlderThan: userRefresh.refreshIfOlderThan,
    readState: () => unref(downloadState),
})
// Un `sheet_locked` (filet) : palier relu, puis UN seul nouvel essai (runLockedDownload,
// pur et testé) ; un second refus ouvre la fenêtre d'abonnement — pas de boucle.
// Gardes : un clic en cours de résolution ignore les suivants ; après l'attente,
// rien ne part si la fenêtre est fermée, a changé de résultat ou est démontée.
const unlockGuard = createLockedClickGuard()
const downloadGuard = createLockedClickGuard()
const exportGuard = createLockedClickGuard()
let unmounted = false
onBeforeUnmount(() => { unmounted = true })
// Une ouverture de la fenêtre = un numéro : un clic d'une ouverture précédente
// du même résultat n'ouvre rien dans la suivante.
let openSeq = 0
const stillCurrent = () => {
    const slug = unref(resultModalData)?.slug
    const seq = openSeq
    const owner = viewCopy.value && currentOrderOwner()
    return () => !unmounted && seq === openSeq && Boolean(unref(resultDialog)) && unref(resultModalData)?.slug === slug
        && (!owner || currentOrderOwner() === owner)
}
const runDownload = (run, label = 'local download failed') => runLockedDownload({
    run,
    resolve: lockedClickOutcome,
    paywall: () => openUnlockPaywall('modal_actions'),
    // Recentrage impossible : un message, et RIEN n'est livré (jamais un
    // fichier au coin quand le centre est demandé).
    warn: (e) => {
        console.warn(label, e)
        if (e?.message === DXF_ORIGIN_UNSUPPORTED) showToast(t('results.origin.error'), 'alert')
        if (e?.message === 'cut_geometry_unverified') showToast(t('results.cutGeometryUnverified'), 'alert')
    },
    guard: downloadGuard,
    isCurrent: stillCurrent(),
})
// L'option et la tôle sont celles du CLIC : un second essai après l'attente ne
// livre pas celles choisies entre-temps.
// Zéro des fichiers (lot positions) : lu au CLIC (à côté de `alt`), comme
// l'option et la tôle : un second essai après l'attente du palier livre le zéro
// choisi au clic, pas celui d'un instant plus tard. 'center' seulement quand le
// choix est proposé pour ce résultat (local, sans `.job`).
const { origin: originChoice, setOrigin } = useOriginChoice()
const currentOrigin = () => effectiveOrigin(unref(originOffered), unref(originChoice))
const downloadLocalSingle = () => {
    const record = localRecord.value
    const alt = unref(activeAlt)
    const origin = currentOrigin()
    return runDownload(() => {
        downloadLocalDxf(record, alt, 0, { maxSheet: currentMaxSheet(), origin })
    })
}
const downloadLocalSheet = () => {
    const record = localRecord.value
    const alt = unref(activeAlt)
    const part = unref(activePart)
    const origin = currentOrigin()
    return runDownload(() => {
        downloadLocalDxf(record, alt, part, { maxSheet: currentMaxSheet(), origin })
    })
}
const downloadAll = () => {
    if (!isLocal.value) return downloadArchive()
    const origin = currentOrigin()
    const altId = activeAlt.value
    const record = { ...localRecord.value, slug: exportSlug.value + '-option-' + (altId + 1) }
    return runDownload(() => {
        downloadLocalZip(record, null, { altId, maxSheet: currentMaxSheet(), origin })
    })
}
// CSV des positions de l'option à l'écran : même verrou et même chemin que les
// boutons DXF (runDownload : palier relu, déblocage, fenêtre d'abonnement).
const downloadLocalPositionsCsv = () => {
    const record = viewCopy.value ? { ...localRecord.value, slug: exportSlug.value } : localRecord.value
    const alt = unref(activeAlt)
    const origin = currentOrigin()
    return runDownload(() => {
        downloadLocalPositions(record, alt, {
            maxSheet: currentMaxSheet(),
            origin,
            headers: {
                sheet: t('positions.csv.sheet'),
                part: t('positions.csv.part'),
                x: t('positions.csv.x'),
                y: t('positions.csv.y'),
                diameter: t('positions.csv.diameter'),
                rotation: t('positions.csv.rotation'),
            },
        })
    }, 'local positions download failed')
}
// Lot J4 : le `.job` SheetCam de la TOLE A L'ECRAN (`activePart`), comme le
// telechargement DXF d'une tole juste au-dessus — un `.job` ne porte qu'une
// seule `[Work]`, donc une tole = un fichier.
const downloadLocalAllJobs = () => {
    const alt = unref(activeAlt)
    return runDownload(() => {
        downloadLocalJobs(unref(localRecord), alt, { maxSheet: currentMaxSheet() })
    }, 'local job download failed')
}
const downloadLocalSheetJob = () => {
    const alt = unref(activeAlt)
    const part = unref(activePart)
    return runDownload(() => {
        downloadLocalJob(unref(localRecord), alt, part, { maxSheet: currentMaxSheet() })
    }, 'local job download failed')
}

// Report export gating (D-RAP-11): content visible on every plan; exports
// (copy / CSV) are Unlimited+. COMMERCIAL gate, 100% client-side — the
// report is on screen anyway, a free user could retype the numbers (A3).
// Plan from the already-loaded user payload (J-044), never a new endpoint.
// useNuxtData returns { data: Ref } — destructure it (same pattern as
// useUnit.js); unref'ing the wrapper itself never sees .compute and locks
// every tier, paid included.
const { data: userData } = useNuxtData('user')
// D19 (02/11) : flag lu string-safe (AGENTS #29 : l'override runtime arrive
// en chaîne 'true').
const config = useRuntimeConfig()
const exportState = computed(() =>
    reportExportState(
        unref(userData)?.compute?.level ?? null,
        flagOn(config.public.paidPlansDisabled),
    )
)
const exportLocked = computed(() => unref(exportState) === 'locked')
const exportDisabled = computed(() => unref(exportState) === 'disabled')
// D13 (02/11) : ouvreur de la fenêtre d'abonnement AVEC son contexte
// (capturé dans le setup, appelé dans les gestionnaires de clic).
const openBuyCredits = useBuyCreditsOpener()
// Locked state: the click opens the EXISTING paywall dialog (explicit label
// + CTA, J-054) instead of running the export.
// Palier périmé : relu d'abord (userRefresh.js) ; si le compte est ouvert
// maintenant, l'export demandé part, sans fenêtre d'abonnement.
const onExportClick = async (action, trackingTag, beforePaywall = null) => {
    if (unref(exportLocked)) {
        await guardedLockedClick({
            guard: exportGuard,
            resolve: () => resolveLockedClick({
                refreshIfOlderThan: userRefresh.refreshIfOlderThan,
                readState: () => unref(exportState),
            }),
            isCurrent: stillCurrent(),
            onProceed: action,
            onPaywall: () => {
                // Rappel facultatif (ex. fermer la fenêtre du PDF, sinon l'abonnement s'ouvre derrière).
                if (typeof beforePaywall === 'function') beforePaywall()
                trackEvent(trackingTag)
                openBuyCredits({ source: 'export' })
            },
        })
        return
    }
    action()
}

const resultDialog = panel?.dialog ?? useResultDialog()

// Une ancienne version du serveur peut ignorer ?option et renvoyer le ZIP
// par défaut. Ne remettre le fichier que si cette réponse confirme le choix.
const archiveRequest = shallowRef(null)
function cancelArchive() {
    archiveRequest.value?.abort()
    archiveRequest.value = null
}
watch([resultDialog, activeAlt, currentOrderOwner, () => getters.resultModalData?.slug], cancelArchive, { flush: 'sync' })
onBeforeUnmount(cancelArchive)
async function downloadArchive() {
    const { slug, zipDownloadUrl, alternatives } = resultModalData.value
    if (archiveRequest.value || !zipDownloadUrl || !alternatives?.[activeAlt.value] || !usable.value) return
    const option = activeAlt.value + 1
    const stem = `nesting-${slug}-option-${option}`
    const names = [stem + '.zip', stem + '-sheets-1-' + FREE_DOWNLOAD_SHEET_CAP + '.zip']
    const request = new AbortController()
    archiveRequest.value = request
    const timer = setTimeout(() => request.abort(), 120_000)
    try {
        const response = await fetch(zipDownloadUrl + '?option=' + option, {
            signal: request.signal, mode: 'same-origin', cache: 'no-store', redirect: 'error',
        })
        const header = response.headers.get('Content-Disposition')
        const name = names.find(n => header === 'attachment; filename=' + n)
        if (response.status !== 200 || !name || response.headers.get('Content-Type') !== 'application/zip') {
            request.abort()
            throw new Error('archive_option_unconfirmed')
        }
        const blob = await response.blob()
        if (!blob.size || request.signal.aborted) throw new Error('archive_unavailable')
        if (archiveRequest.value === request) saveReportFile(blob, name)
    } catch {
        if (archiveRequest.value === request) showToast(t('home.error.unexpected'), 'alert')
    } finally {
        clearTimeout(timer)
        if (archiveRequest.value === request) archiveRequest.value = null
    }
}

// The "Nesting report" button on a result card opens this modal already
// scrolled to the quoting report (the card click opens the sheet preview).
const scrollToReportFlag = panel?.report ?? useResultScrollToReport()
// U3 : le bloc rapport est passe dans ResultReport — on garde une poignee
// sur l'enfant pour le scrollIntoView de l'ouverture « Rapport de nesting ».
const reportChild = ref(null)

const isHaveError = computed(() => {
    return unref(resultModalData).status === statusType.failed
})
// Plan 2026-09-05 §1.2c — verdict UNIQUE calculé depuis le rapport (plus
// jamais de badges contradictoires « Overlap-free ✓ / Inside sheet ✗ /
// All parts placed ✓ » sur un résultat hors tôle).
// Distance au bord demandée (mm) par le calcul qui a produit ce résultat
// (« Cet appareil » : le record la garde seulement quand elle diffère de l'espacement).
const requestedEdgeMm = computed(() => unref(resultModalData)?.localRecord?.requestedEdgeMm)
// Bord réellement garanti (mm) quand le décalage d'une tôle importée a dû être
// raccourci : présent dans le record seulement si l'écart dépasse 1e-6 mm.
const edgeAppliedMm = computed(() => {
    const v = unref(resultModalData)?.localRecord?.edgeAppliedMm
    return v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null
})
const activeVerdict = computed(() => {
    const r = unref(activeReport)
    if (!r) return 'valid'
    if (r.insideSheet === false || r.overlapFree === false || r.zoneClear === false
        || (r.duplicatePoses || 0) > 0) return 'unfit'
    if ((r.unplaced || 0) > 0) return 'partial'
    if (r.verifyStatus === 'skipped') return 'unverified'
    return 'valid'
})
const isUnfit = computed(() => unref(activeVerdict) === 'unfit')
// Z3 (vérif 2026-09-05) : solution partielle — bandeau ambre avec leviers
// (le posé est découpage : jamais le bandeau rouge unfit).
const isPartial = computed(() => unref(activeVerdict) === 'partial')
const partialUnplacedCount = computed(() => unref(unfitData)?.unplaced ?? 0)
const partialHasLevers = computed(() => {
    const u = unref(unfitData) || {}
    return Boolean(u.sheetsNeeded || u.maxParts != null || u.maxSpacingMm != null)
})
const unfitData = computed(() => {
    // Leviers : du job (pré-contrôle / moteur infaisable) ou dérivés du
    // rapport (gap négatif = dépassement mesuré).
    const jobUnfit = unref(resultModalData).unfit || null
    const r = unref(activeReport) || {}
    // Rapport avec champs de bord : le dépassement est celui AU-DELÀ du permis
    // (edgeGapMm), jamais un écart pièce-pièce. Sinon, le chemin d'avant.
    const edgeModel = edgeReportModel(r, unref(requestedEdgeMm))
    const overflowMm = edgeModel
        ? edgeModel.outsideMm
        : (typeof r.smallestGapMm === 'number' && r.smallestGapMm < 0)
            ? Math.abs(r.smallestGapMm) : null
    return {
        sheetsNeeded: jobUnfit?.sheetsNeeded ?? null,
        maxParts: jobUnfit?.maxPartsAtSpacing ?? null,
        maxSpacingMm: jobUnfit?.maxSpacingForFitMm ?? null,
        maxSpacingZeroFits: jobUnfit?.maxSpacingZeroFits === true,
        unplaced: r.unplaced ?? jobUnfit?.unplaced ?? null,
        overflowMm,
        reason: jobUnfit?.reason ?? (overflowMm != null ? 'strip' : 'layout'),
    }
})
// U3 passe 3 : le volet rapport reutilise `CapacityPanel` (le panneau de
// leviers de la page projet) pour le refus et le partiel. Le MODELE est le
// meme (`capacityPanelModel`) : memes planchers d'espacement, meme garde de
// kerf, meme calcul de « ajouter une tole » a partir des reglages courants
// du projet — plus de seconde implementation dans le rapport.
const capacityPanel = computed(() => {
    const u = unref(unfitData)
    if (!u) return null
    const p = filesStore.getters.params || {}
    const num = (v) => Number(String(v ?? '0').replace(',', '.')) || 0
    return capacityPanelModel({
        reason: u.reason,
        sheetsNeeded: u.sheetsNeeded,
        maxPartsAtSpacing: u.maxParts,
        maxSpacingForFitMm: u.maxSpacingMm,
        maxSpacingZeroFits: u.maxSpacingZeroFits,
        unplaced: u.unplaced,
    }, {
        // Quantité illimitée : lue pour un projet « Cet appareil » seulement
        // (pas de « Ajouter des tôles » alors).
        sheets: sheetsForProject(p.sheets || [], !unref(filesStore.getters.projectDemo)),
        spaceMm: displayToMm(num(p.space)),
        kerfMm: displayToMm(num(p.kerf)),
    })
})

const isInProgress = computed(() => {
    const status = unref(resultModalData).status
    return status === statusType.unfinished || status === statusType.pending
})
const isFullScreen = panel?.fullscreen ?? useFullScreen()
const updateFullScreen = () => {
    isFullScreen.value = !unref(isFullScreen)
    localStorage.setItem('isFullScreen', unref(isFullScreen))
}
onMounted(() => {
    activePart.value = 0
    isFullScreen.value = localStorage.getItem('isFullScreen') === 'true'
})

function resetResultView(isOpen, option = 0) {
    // Fabrication en cours d'un autre résultat : abandonnée, ses suites ne touchent plus rien ici.
    pdfToken += 1
    pdfBusy.value = false
    pdfError.value = ''
    if (isOpen) {
        openSeq += 1
        activePart.value = 0
        activeAlt.value = option
        viewMode.value = 'color'
        // §2.4 (02/11) : `locked_sheets_view` au plus une fois par ouverture.
        // La session de suivi n'est ARMÉE qu'ici, après la remise à zéro de
        // l'alternative et de la tôle : le watcher des verrous, s'il passe
        // avant celui-ci, ne juge jamais un état périmé.
        viewTracked = false
        viewSession = true
        trackLockedView()
        // Le rapport s'ouvre toujours en haut (la tôle d'abord) : l'ancien
        // scrollIntoView du bouton « Rapport de nesting » faisait défiler la
        // fenêtre entière, et coupait le haut du rapport même à 1280 px.
        scrollToReportFlag.value = false
    } else {
        viewSession = false
    }
}
const orderReturn = ref(null)
watch(resultDialog, (isOpen) => {
    orderReturn.value = null
    const option = getters.resultModalData?.comparisonOption
    resetResultView(isOpen, Number.isInteger(option) ? option : 0)
})

// Alternative layouts (best density first). When empty (legacy jobs), the
// flat dxfs/svgs of the result are used.
const alternatives = computed(() => unref(resultModalData).alternatives || [])
const unsafeCut = computed(() => {
    const alt = alternatives.value[activeAlt.value]
    if (!alt) return alternatives.value.length > 0 || activeAlt.value !== 0
    return isLocal.value && (alt.unsafeCut || !localRecord.value?.alternatives?.[activeAlt.value])
})
const currentDxfs = computed(() => {
    const alts = unref(alternatives)
    if (alts.length > 0) return alts[unref(activeAlt)]?.dxfs || []
    return unref(resultModalData).dxfs || []
})
const selectAlt = (altId) => {
    activeAlt.value = altId
    activePart.value = 0
    trackEvent('result_alt_selected', { altId })
}

// Colored per-part SVG preview (default) vs raw DXF inspection view. The
// SVGs are generated server-side with the same colors as the live view; the
// downloadable production DXF is never recolored.
const viewMode = ref('color') // 'color' | 'dxf'
const currentSvgs = computed(() => {
    const alts = unref(alternatives)
    if (alts.length > 0) return alts[unref(activeAlt)]?.svgs || []
    return unref(resultModalData).svgs || []
})
// Legacy jobs have no server SVGs — they silently stay on the DXF viewer.
const hasColorPreview = computed(() => !unref(isInProgress) && !unref(isHaveError) && unref(currentSvgs).length > 0)
// d5 (02/11) : la Vue DXF d'une tôle verrouillée est indisponible — le mode
// EFFECTIF y est forcé en couleur ; le choix de l'utilisateur (`viewMode`)
// est gardé et revient sur une tôle autorisée.
const showColorPreview = computed(() => unref(hasColorPreview) && unref(effectiveViewMode) === 'color')
const selectViewMode = (mode) => {
    viewMode.value = mode
    trackEvent('result_view_mode', { mode })
}

// ---- nesting report (measured verification, per active alternative) ------
const activeReport = computed(() => unref(alternatives)[unref(activeAlt)]?.report || null)
const activeCounts = computed(() => reportPlacementCounts(unref(resultModalData), unref(activeReport)))
const allPlaced = computed(() => {
    const { requested, placed } = unref(activeCounts)
    return requested != null && requested === placed && !unref(isUnfit) && !unref(isPartial)
})
// AB2 (L2-bis) : options écartées au filet final (diagnostic conservé).
const discardedCount = computed(() => unref(resultModalData).discardedCount || 0)
// C03 : seed absent → masqué (pas de « seed — »).
const activeAltSeed = computed(() => unref(alternatives)[unref(activeAlt)]?.seed ?? null)
// C02 (audit UX 2026-09-05) : la barre unique est la DENSITÉ MATIÈRE
// (plus = mieux). L'ancienne « Sheet utilization » (emprise/tôle, MOINS =
// mieux) se lisait à l'envers et dévalorisait la Grille proposée en
// premier ; les jobs antérieurs sans densité n'affichent plus de barre.
// AA1 (vérif L1 2026-09-05) : UNE définition MESURÉE — totals.densityPct
// du rapport vérifié (Σ aires pièces / Σ aires tôles), identique pour la
// grille et le moteur. Repli sur alt.density SEULEMENT si l'alternative
// n'a pas de rapport (jobs antérieurs).
const altDensityPct = altDensityPctOf
const densityPct = computed(() => altDensityPct(unref(alternatives)[unref(activeAlt)]))
const freeAreaMm2 = computed(() => {
    const r = unref(activeReport)
    if (!r) return 0
    return Math.max(0, (r.sheetAreaMm2 || 0) - (r.partsAreaMm2 || 0))
})

// ---- quoting report (per-sheet measured metrics, ADDITIVE report fields) --
// Legacy jobs have no report.sheets: only the classic block above is shown.
const reportSheets = computed(() => {
    const sheets = unref(activeReport)?.sheets
    return Array.isArray(sheets) ? sheets : []
})
const previewSheet = computed(() => {
    const s = unref(reportSheets)[unref(activePart)] || unref(reportSheets)[0]
    if (s?.widthMm && s?.heightMm) return { w: s.widthMm, h: s.heightMm }
    const live = unref(resultModalData)?.liveLayout?.sheets?.[0]
    if (Array.isArray(live) && live.length >= 2) return { w: Number(live[0]), h: Number(live[1]) }
    const p = unref(resultModalData)?.params?.sheets?.[0]
    if (p) return { w: Number(p.width) || 0, h: Number(p.height) || 0 }
    return { w: 0, h: 0 }
})
const reportTotals = computed(() => unref(activeReport)?.totals || null)
// Une seule unité de surface dans tout le rapport : mm² ou m² se décide sur
// la plus grande aire en jeu (les tôles), pas valeur par valeur — sinon la
// même ligne dit « 221 598 mm² de pièces · 1,78 m² libres ».
const areaScaleMm2 = computed(() => {
    const r = unref(activeReport)
    if (!r) return 0
    const sheetsArea = (Array.isArray(r.sheets) ? r.sheets : [])
        .reduce((sum, s) => sum + (Number(s?.widthMm) || 0) * (Number(s?.heightMm) || 0), 0)
    return Math.max(Number(r.sheetAreaMm2) || 0, Number(r.totals?.partsAreaMm2) || 0, sheetsArea)
})
const fmtArea = (mm2) => fmtAreaUnit(mm2, unref(areaScaleMm2))
const activeReportOffcut = computed(() => offcutFor(unref(alternatives)[unref(activeAlt)]))
const offcutDims = (off) => fmtOffcut(off, unref(unit), unref(locale))
// "3 × 48\" × 96\"" per distinct sheet format (mixed-format jobs aggregated).
const materialFormats = computed(() => {
    const totals = unref(reportTotals)
    if (!totals || !Array.isArray(totals.formats)) return ''
    // Tôle importée : la boîte reste la TAILLE, l'étiquette dit que ce n'est
    // pas un rectangle (l'aire à commander est l'aire utile, pas la boîte).
    const formatText = (f) => `${f.count} × ${fmtLength(f.widthMm)} × ${fmtLength(f.heightMm)}${f.shaped ? ` (${t('settings.sheetShape.badge')})` : ''}`
    // Tôle illimitée : « du stock » et « à prévoir » à part (depuis les lignes).
    if (hasSupply(unref(reportSheets))) return materialBySupply(unref(reportSheets), formatText, t)
    return totals.formats.map(formatText).join(' + ')
})

const offcutText = (off) => {
    if (!off) return '—'
    if (off.reusable == null) return offcutDims(off)
    const label = off.reusable ? t('report.offcut.reusable') : t('report.offcut.scrap')
    return `${offcutDims(off)} (${fmtArea(off.areaMm2)}, ${label})`
}

// "3 376 in² (23.45 ft²)" stacked on two lines in the per-sheet table:
// keeps both units (shop floor reads in², purchasing reads ft²) without
// widening the table past the modal. mm mode: single line, sub is null.
const fmtAreaStacked = (mm2) => {
    const s = fmtArea(mm2)
    const m = s.match(/^(.+?)\s*(\([^)]+\))$/)
    return m ? { main: m[1], sub: m[2] } : { main: s, sub: null }
}

const buildReportText = () => {
    const totals = unref(reportTotals)
    // Lot J11-a (B3) : le NOM DU PROJET d'abord, le slug technique en
    // « Détails techniques » — l'atelier lit un nom, pas un identifiant.
    const projectLabel = (globalGetters.projectsList || [])
        .find((p) => p.slug === unref(resultModalData).projectSlug)?.name
    const name = `${projectLabel || unref(resultModalData).slug} · ${t('result.option', { n: unref(activeAlt) + 1 })} · ${unref(resultModalData).slug}`
    const lines = [
        t('report.text.title', { name }),
        t('report.text.material', { formats: unref(materialFormats) }),
        t('report.text.totals', {
            sheets: totals.sheetCount,
            parts: fmtArea(totals.partsAreaMm2),
            free: fmtArea(totals.freeAreaMm2),
            pct: totals.densityPct != null ? fmtNumber(totals.densityPct) : '—',
        }),
    ]
    // Remplissage maximum : la même phrase que l'écran (lots, pièces en plus, pièces fixes).
    const [mfHead, ...mfRest] = unref(maxFillSentences)
    if (mfHead) lines.push(t('report.text.maxFill', { text: mfHead.text }), ...mfRest.map((s) => s.text))
    for (const s of unref(reportSheets)) {
        lines.push(t('report.text.sheetLine', {
            i: s.index + 1,
            w: fmtLength(s.widthMm),
            h: fmtLength(s.heightMm) + (s.shaped ? ` (${t('settings.sheetShape.badge')})` : ''),
            n: s.partCount,
            used: fmtArea(s.partsAreaMm2),
            free: fmtArea(s.freeAreaMm2),
            pct: s.densityPct != null ? fmtNumber(s.densityPct) : '—',
            offcut: offcutText(s.offcut),
        }))
    }
    return lines.join('\n')
}

const copied = ref(false)
let copiedTimer = null
const copyReport = async () => {
    const text = buildReportText()
    let ok = true
    try {
        await navigator.clipboard.writeText(text)
    } catch {
        // Clipboard API unavailable (non-secure context): legacy fallback.
        const ta = document.createElement('textarea')
        ta.value = text
        document.body.appendChild(ta)
        ta.select()
        ok = document.execCommand('copy')
        ta.remove()
    }
    // Copie refusée (Safari après une attente réseau) : ne pas annoncer « copié ».
    if (!ok) return
    copied.value = true
    trackEvent('report_copied', { altId: unref(activeAlt) })
    clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => { copied.value = false }, 2000)
}

// CSV v1: comma separator, dot decimals, i18n headers with the display unit
// in the header name; values in the display unit (in / mm, in² / mm²).
// `csvCell` (utils/partPositions) : la cellule partagée avec le CSV des positions.
const exportCsv = () => {
    const sheets = unref(reportSheets)
    const totals = unref(reportTotals)
    const isInch = unref(unit) === 'inch'
    const lenUnit = isInch ? 'in' : 'mm'
    const areaUnit = isInch ? 'in2' : 'mm2'
    // CSV = chemin MACHINE : l'util brut, sans locale — la virgule
    // décimale FR/IT y casserait les colonnes (relecture A L2). Mais
    // l'UNITÉ reste : sans elle, un utilisateur en pouces exporte des
    // millimètres sous un en-tête « in » (relecture de la révision).
    const csvLen = (mm) => fmtLengthValueRaw(mm, unref(unit))
    const csvArea = (mm2) => (isInch ? (mm2 / SQMM_PER_SQIN).toFixed(1) : String(Math.round(mm2)))
    const reusableLabel = (off) => (off.reusable ? t('report.offcut.reusable') : t('report.offcut.scrap'))
    // Colonne « Origine » : seulement pour un calcul à tôle illimitée.
    const supply = supplyColumn(sheets, t)
    const headers = [
        t('report.sheet.num'),
        `${t('report.sheet.format')} W (${lenUnit})`,
        `${t('report.sheet.format')} H (${lenUnit})`,
        t('report.sheet.parts'),
        `${t('report.sheet.used')} (${areaUnit})`,
        `${t('report.sheet.free')} (${areaUnit})`,
        `${t('report.sheet.density')} (%)`,
        `${t('report.sheet.offcut')} W (${lenUnit})`,
        `${t('report.sheet.offcut')} H (${lenUnit})`,
        `${t('report.sheet.offcut')} (${areaUnit})`,
        t('report.offcut.reusable'),
        ...(supply ? [supply.header] : []),
    ]
    const rows = sheets.map((s, i) => [
        s.index + 1,
        csvLen(s.widthMm), csvLen(s.heightMm),
        s.partCount,
        csvArea(s.partsAreaMm2), csvArea(s.freeAreaMm2),
        s.densityPct != null ? s.densityPct.toFixed(1) : '',
        ...offcutLengths(s.offcut, unref(unit)),
        s.offcut ? csvArea(s.offcut.areaMm2) : '',
        s.offcut?.reusable != null ? reusableLabel(s.offcut) : '',
        ...(supply ? [supply.cells[i]] : []),
    ])
    if (totals) {
        rows.push([
            t('report.total'), '', '',
            sheets.reduce((acc, s) => acc + s.partCount, 0),
            csvArea(totals.partsAreaMm2), csvArea(totals.freeAreaMm2),
            totals.densityPct != null ? totals.densityPct.toFixed(1) : '',
            '', '', '', '',
            ...(supply ? [''] : []),
        ])
    }
    // Remplissage maximum : une ligne par phrase, sous le tableau.
    for (const [i, s] of unref(maxFillSentences).entries()) rows.push([i === 0 ? t('report.maxFillTitle') : '', s.text])
    // BOM: Excel opens UTF-8 (French accents) correctly.
    const csv = '\uFEFF' + [headers, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')
    const slug = exportSlug.value.replace(/[^a-zA-Z0-9_-]+/g, '-')
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
    saveReportFile(blob, `nesting-report-${slug}-alt${unref(activeAlt) + 1}.csv`)
    trackEvent('report_csv_exported', { altId: unref(activeAlt) })
}
function saveReportFile(blob, filename) {
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    a.click()
    // m-7 (audit 2026-08-31 §R-m.7) : la révocation immédiate pouvait
    // avorter le téléchargement sur certains navigateurs — même filet que
    // localDownloads (grâce 1 s).
    setTimeout(() => URL.revokeObjectURL(url), 1000)
}
// ---- Rapport PDF -------------------------------------------------------------------
// Le modèle du profil est relu au clic sur cet appareil.
const pdfBusy = ref(false)
const pdfError = ref('')
const pdfState = computed(() => reportPdfState(
    unref(userData)?.compute?.level ?? null,
    flagOn(config.public.paidPlansDisabled),
))
const advancedPdfEnabled = () => unref(pdfState).advanced === 'enabled'

// Entrées du modèle qui ne dépendent ni du verrou ni des images.
const reportPdfInput = () => {
    const data = unref(resultModalData)
    const altIdx = unref(activeAlt)
    const recAlt = unref(localRecord)?.alternatives?.[altIdx]
    const names = recAlt?.fileNames || {}
    const projectFiles = unref(onJobProject) ? (filesStore.getters.projectFiles || []) : []
    const fileName = (slug) => names[slug] || projectFiles.find((f) => f.slug === slug)?.name || slug
    // Deux commandes de même total peuvent permuter les quantités. Le PDF
    // d'un résultat rouvert ne doit jamais les emprunter au projet à l'écran.
    const snapshot = latestOrderJob([data], data?.projectSlug)?.localRecord.orderSnapshot
    const requestedBySlug = fixedOrderDemand(snapshot, data?.requested)
    const projectLabel = (globalGetters.projectsList || []).find((p) => p.slug === data.projectSlug)?.name
    const rawEdge = unref(requestedEdgeMm)
    const edgeMm = rawEdge != null && rawEdge !== '' && Number.isFinite(Number(rawEdge)) ? Number(rawEdge) : null
    return {
        t,
        tp,
        fmtLength,
        fmtArea,
        fmtPercent,
        fmtNumber,
        nameOf: fileName,
        unit: unref(unit) === 'inch' ? 'inch' : 'mm',
        locale: unref(locale),
        offcut: unref(activeReportOffcut),
        projectName: viewCopy.value ? [projectLabel, labels.value.copy].filter(Boolean).join(' · ') : projectLabel || '',
        resultId: String(data.slug || ''),
        optionNumber: altIdx + 1,
        dateText: new Date().toLocaleDateString(intlTag(unref(locale)), { year: 'numeric', month: 'long', day: 'numeric' }),
        requested: unref(activeCounts).requested,
        placed: unref(activeCounts).placed,
        report: unref(activeReport),
        sheets: unref(reportSheets),
        totals: unref(reportTotals),
        materialFormats: unref(materialFormats),
        // Remplissage maximum : les lots passent en remarque, pas en coche.
        badges: unref(reportBadges).filter((b) => !b.quantityCheck),
        maxFillLines: unref(maxFillSentences),
        unfit: unref(isUnfit),
        edgeMm,
        slugs: Array.isArray(recAlt?.svgSlugs) ? recAlt.svgSlugs : null,
        poses: Array.isArray(recAlt?.svgPoses) ? recAlt.svgPoses : null,
        densityPct: unref(densityPct),
        slugsMissing: numbersMissingReason(unref(isLocal), unref(localRecord)),
        requestedBySlug,
    }
}

// Aperçu de chaque tôle : le SVG brut du record local quand il existe, sinon ce
// que l'écran affiche (data URI ou URL d'un résultat serveur).
const reportPdfSvgSources = () => {
    const rawSvgs = unref(localRecord)?.alternatives?.[unref(activeAlt)]?.svgs
    const shown = unref(currentSvgs)
    // Pièces qui dépassent du bord : même cadre élargi qu'à l'écran (sinon rognées).
    const margin = overhangMarginMm(unref(requestedEdgeMm))
    return shown.map((src, i) => (typeof rawSvgs?.[i] === 'string' ? widenSvgViewBox(rawSvgs[i], margin) : src))
}

let pdfToken = 0

const makeReportPdf = async ({ advanced, branding, fields }) => {
    if (unref(pdfBusy)) return
    // Tout ce qui dépend du clic est lu AVANT le premier await.
    const isCurrent = stillCurrent()
    const token = (pdfToken += 1)
    const accountId = unref(userData)?.id
    const live = () => token === pdfToken && isCurrent() && unref(userData)?.id === accountId
        && (!advanced || isCurrentReportAccount(accountId))
    const slug = exportSlug.value
    const altId = unref(activeAlt)
    const input = reportPdfInput()
    const sources = reportPdfSvgSources()
    const wantAdvanced = advanced === true
    pdfError.value = ''
    // Avancé demandé mais offre déjà perdue : message, pas de PDF de base à la place.
    if (wantAdvanced && !advancedPdfEnabled()) {
        pdfError.value = t('reportPdf.error.offer')
        return
    }
    pdfBusy.value = true
    try {
        const { generateReportPdf, reportPdfFileName, downloadPdfBytes } = await import('~/composables/reportPdfExport')
        const out = await generateReportPdf({
            input,
            svgSources: sources,
            wantAdvanced,
            stillAdvanced: advancedPdfEnabled,
            branding,
            fields,
        })
        if (!live()) return
        if (wantAdvanced && !out.advanced) {
            // Offre perdue pendant la fabrication : on le dit, rien n'est téléchargé.
            pdfError.value = t('reportPdf.error.offer')
            return
        }
        downloadPdfBytes(out.bytes, reportPdfFileName(slug, altId + 1))
        // Suivi sans contenu (deux noms, comme le CSV : seulement l'option).
        trackEvent(out.advanced ? 'report_pdf_advanced_exported' : 'report_pdf_exported', { altId })
    } catch (e) {
        if (!live()) return
        console.warn('report pdf failed', e)
        pdfError.value = t('reportPdf.error')
    } finally {
        if (token === pdfToken) pdfBusy.value = false
    }
}

const onReportPdfDownload = async () => {
    if (unref(pdfBusy)) return
    const id = unref(userData)?.id
    const isCurrent = stillCurrent()
    if (id && advancedPdfEnabled() && !hasCachedReportTemplate(id)) {
        const token = ++pdfToken
        pdfBusy.value = true
        try {
            if (navigator.onLine !== false) await syncReportTemplate(id)
            if (!hasCachedReportTemplate(id)) throw new Error('Report template unavailable')
        } catch {
            if (token === pdfToken && isCurrent()) pdfError.value = t('reportPdf.template.error')
            return
        } finally {
            if (token === pdfToken) pdfBusy.value = false
        }
        if (!isCurrent() || token !== pdfToken || id !== unref(userData)?.id) return
    }
    const saved = cachedReportTemplate(id)
    const advanced = saved.mode === 'advanced' && advancedPdfEnabled()
    return makeReportPdf({ advanced, branding: advanced ? saved.branding : null, fields: advanced ? saved.fields : null })
}
// Lot E2 : constat de nesting « pièces plus fines que l'espacement ». Le
// moteur les a préparées autrement (repli du lot E0) et le job est livré :
// c'est une information, pas une erreur.
const thinPartsLine = computed(() => {
    const list = unref(resultModalData)?.thinParts
    if (!Array.isArray(list) || !list.length) return null
    return composeThinPartsLine(list, filesStore.getters.projectFiles, t, unref(resultModalData)?.thinCount)
})

// Nom d'une fiche : celui gardé avec le résultat, sinon celui du projet à l'écran, sinon le slug.
const cardNameOf = (slug) => {
    const names = unref(localRecord)?.alternatives?.[unref(activeAlt)]?.fileNames || {}
    const projectFiles = unref(onJobProject) ? (filesStore.getters.projectFiles || []) : []
    return names[slug] || projectFiles.find((f) => f.slug === slug)?.name || slug
}
// Les quantités et priorités viennent du calcul enregistré, même si les fiches
// du projet ont changé depuis. Les phrases restent disponibles pour les exports.
const recordedMaxFill = computed(() => unref(activeReport)?.maxFill)
const maxFillSentences = computed(() => maxFillLines(unref(recordedMaxFill), { t, tp, nameOf: cardNameOf }))
const placementRows = computed(() => {
    const fill = unref(recordedMaxFill)
    if (!fill?.fiches?.length) return []
    const alt = unref(localRecord)?.alternatives?.[unref(activeAlt)]
    const colors = previewPartColors(alt?.svgs, alt?.svgSlugs)
    const identity = (f) => ({ slug: f.slug, name: cardLabel(cardNameOf(f.slug)), color: colors.get(f.slug) })
    return [
        ...fill.fiches.map((f) => ({
            ...identity(f), mode: 'maximum', placed: f.posees, ratio: f.proportion, extra: f.enPlus,
            priority: !fill.exact && fill.fiches.length > 1 ? f.priority : undefined,
        })),
        ...(fill.fixes || []).map((f) => ({
            ...identity(f), mode: 'fixed', placed: f.posees, requested: f.demandees, missing: f.manquantes > 0,
        })),
    ]
})
const placementBatches = computed(() => {
    const fill = unref(recordedMaxFill)
    return fill?.fiches?.length > 1 ? tp('live.maxFillLots', Number(fill.lots) || 0) : ''
})
const placementPriorityNote = computed(() => {
    const fill = unref(recordedMaxFill)
    if (!fill?.fiches?.length) return ''
    if (fill.fiches.length === 1) return t('report.placement.single')
    if (fill.exact) return t('report.placement.exact')
    if (fill.fiches.some((f) => f.priority === undefined)) return t('report.placement.oldPriority')
    return ''
})

const reportBadges = computed(() => {
    const r = unref(activeReport)
    if (!r) return []
    const badges = []
    if (r.overlapFree != null) badges.push({ ok: r.overlapFree, label: t('report.overlapFree') })
    if (r.insideSheet != null) badges.push({ ok: r.insideSheet, label: t('report.insideSheet') })
    // Tôle importée : aucune pièce sur une zone interdite (vert) ou le compte
    // des pièces fautives (rouge). Absent d'un job sans zone interdite.
    const zoneB = zoneBadge(r, t, tp)
    if (zoneB) badges.push(zoneB)
    const edgeModel = edgeReportModel(r, unref(requestedEdgeMm))
    if (r.cutClearance) {
        badges.push(...clearanceBadges(r, {
            t, unit: unit.value, locale: locale.value, unitLabel: unitLabel.value, appliedMm: edgeAppliedMm.value,
        }))
    } else if (edgeModel) {
        // Rapport avec champs de bord : l'écart pièce-pièce / zone ne parle plus du
        // bord ; le dépassement est celui au-delà du permis.
        const dec = unitLabel.value === '"' ? 4 : 2
        if (edgeModel.outsideMm !== null) {
            badges.push({ ok: false, label: t('report.outsideBy', { v: fmtLengthValue(edgeModel.outsideMm, dec), unit: unitLabel.value }) })
        }
        if (r.spacingOk != null) {
            badges.push({
                ok: r.spacingOk,
                label: r.smallestGapMm != null
                    ? t('report.spacing', { v: fmtReportGap(r, unref(unit), unref(locale)), unit: unitLabel.value })
                    : t('report.spacingKept'),
            })
        }
        if (edgeModel.edge) {
            const { ok, kind, valueMm } = edgeModel.edge
            const appliedMm = unref(edgeAppliedMm)
            // Une seule ligne simple à côté du badge du bord : le bord garanti
            // quand le décalage de la tôle a été raccourci.
            const base = t(kind === 'overhang' ? 'report.edgeOverhang' : 'report.edgeAtLeast', { v: fmtLengthValue(valueMm, dec), unit: unitLabel.value })
            badges.push({
                ok,
                label: appliedMm === null
                    ? base
                    : `${base} — ${t('report.edgeApplied', { v: fmtLengthValue(appliedMm, dec), unit: unitLabel.value })}`,
            })
        } else if (unref(edgeAppliedMm) !== null) {
            badges.push({ ok: true, label: t('report.edgeApplied', { v: fmtLengthValue(unref(edgeAppliedMm), dec), unit: unitLabel.value }) })
        }
    } else if (r.smallestGapMm != null && r.smallestGapMm < 0) {
        // §1.2c : un gap NÉGATIF est un dépassement hors tôle, pas un
        // espacement — libellé dédié, jamais « Gap ≥ −4 mm ».
        const over = fmtLengthValue(Math.abs(r.smallestGapMm), unitLabel.value === '"' ? 4 : 2)
        badges.push({ ok: false, label: t('report.outsideBy', { v: over, unit: unitLabel.value }) })
    } else if (r.spacingOk != null && r.smallestGapMm != null) {
        const gap = fmtReportGap(r, unref(unit), unref(locale))
        badges.push({ ok: r.spacingOk, label: t('report.spacing', { v: gap, unit: unitLabel.value }) })
    }
    // A3/U1 : une tôle au-delà du plafond de vérification ne doit JAMAIS
    // paraître « validée par absence de badge » — badge explicite.
    if (r.verifyStatus === 'skipped' || (r.overlapFree == null && r.spacingOk == null)) {
        badges.push({ ok: false, label: t('report.notVerified') })
    }
    // A4 : pose dupliquée = même pièce posée deux fois (la garde anti-perte
    // par total y était aveugle).
    if (r.duplicatePoses > 0) badges.push({ ok: false, label: t('report.duplicates', { n: r.duplicatePoses }) })
    // C03 (audit UX 2026-09-05) : plus de badge post-pass ici — le post-pass
    // (rollback et erreurs compris) vit dans les détails techniques
    // repliés : un résultat découpable n'affiche jamais de rouge
    // « Post-pass … rollback ».
    // §1.2c : « All parts placed » n'est JAMAIS vert quand le verdict est
    // unfit (pièces posées mais hors tôle = pas découpables).
    // Le remplissage maximum détaille déjà ses quantités par fiche dans le rapport.
    if (!unref(placementRows).length && unref(allPlaced)) {
        badges.push({
            ok: true,
            label: tp('report.allPlaced', unref(activeCounts).placed),
            quantityCheck: true,
        })
    }
    // X2 (vérif tour 4) : solution partielle — le compte non placé est un
    // badge visible, jamais un job en erreur.
    const unplaced = r.unplaced || 0
    if (unplaced > 0) {
        badges.push({ ok: false, label: t('report.unplaced', { n: unplaced }), quantityCheck: true })
    }
    return badges
})
// Plan « dernière tôle » 2026-09-09 : trace de la FINITION de la tôle
// partielle (le moteur la refait en SPP de la direction demandée). Elle
// remplace l'ancienne ligne de compaction −X.
const activeFinish = computed(() => {
    const alts = unref(alternatives)
    return (alts[unref(activeAlt)] || alts[0])?.finish || null
})
// C03 : lignes techniques du post-pass (repliées, jamais en badge).
const postPassLines = computed(() => {
    const pp = unref(activeReport)?.postPass
    const fin = unref(activeFinish)
    if (!pp && !fin) return []
    const lines = []
    if (fin && fin.kept === 'spp') {
        const b = fin.before || {}
        const a = fin.after || {}
        const L = (v) => fmtLengthValue(Number(v) || 0)
        if (fin.bias === 'balanced') {
            lines.push(t('report.finish.balanced', {
                bw: L(b.xMax), bh: L(b.yMax), aw: L(a.xMax), ah: L(a.yMax),
                unit: unref(unitLabel),
            }))
        } else {
            const key = fin.bias === 'bottom' ? 'yMax' : 'xMax'
            lines.push(t(`report.finish.${fin.bias === 'bottom' ? 'bottom' : 'left'}`, {
                before: L(b[key]), after: L(a[key]), unit: unref(unitLabel),
            }))
        }
    } else if (fin && fin.kept === 'bpp') {
        lines.push(t('report.finish.kept', { reason: fin.reason || '' }))
    }
    if (!pp) return lines
    if ((pp.residualMoved || 0) > 0 || pp.compactRollback || (pp.errors || []).length) {
        lines.push(t('report.postPass', {
            n: pp.residualMoved || 0,
            rb: pp.compactRollback ? ' · rollback' : '',
            e: (pp.errors || []).length ? ` · ${(pp.errors || []).length} err` : '',
        }))
    }
    return lines
})
const hasTechDetails = computed(() => Boolean(
    unref(activeFinish)
    || unref(activeAltSeed)
    || unref(activeReport)?.iterations
    || unref(activeReport)?.vcores
    || unref(postPassLines).length
    // Lot J11-bis (R4) : le slug vit dans les détails techniques — la
    // section existe donc dès qu'il y a un identifiant à montrer.
    || unref(resultModalData)?.slug
))
const formatDensity = (density) => {
    if (density == null) return '—'
    return fmtPercent(density * 100)
}
// C02 : un seul indicateur de qualité par option, dans le bon sens —
// tôles · densité matière · chute estimée. Remplace « 55% used »
// (emprise, moins = mieux, lu comme une utilisation).
const altQualityLine = (alt) => {
    const parts = [altSheetsCount(alt)]
    const d = altDensityPct(alt)
    if (d != null) parts.push(`${fmtPercent(d)} ${t('result.densityShort')}`)
    const off = offcutFor(alt)
    if (off) parts.push(t('result.offcutShort', { dims: offcutDims(off) }))
    return parts.join(' · ')
}
// Tooltip: what this option is good for, incl. its clean offcut size.
const strategyLabel = (strategy) => {
    // Directional alternatives are tagged by the engine (left/bottom/
    // balanced); legacy names (max offcut, compact) pass through translated
    // when known, raw otherwise.
    // The label follows the drawing axes; only the arrow rotates with the preview.
    const key = `alts.strategy.${strategy}`
    const translated = t(key)
    const name = translated === key ? strategy : translated
    const arrow = displayDirectionArrow(strategy, previewSheet.value.w, previewSheet.value.h)
    return arrow ? `${arrow} ${name}` : name
}
const altTitle = (alt) => {
    const parts = []
    if (alt.strategy) {
        parts.push(strategyLabel(alt.strategy))
        const screenEdge = directionWordKey(alt.strategy, previewSheet.value.w, previewSheet.value.h)
        if (screenEdge) parts.push(t(screenEdge))
    }
    const best = offcutFor(alt)
    if (best) parts.push(t('result.cleanOffcut', { dims: offcutDims(best) }))
    // §2.2d : la chute réutilisable PAR TÔLE — c'est ce que l'utilisateur
    // compare entre deux alternatives multi-tôles (la matière réellement
    // économisée), pas seulement la meilleure chute de l'alternative.
    const sheets = alt?.report?.sheets || []
    sheets.forEach((s, i) => {
        const off = s?.offcut
        if (!off || !(off.areaMm2 > 1)) return
        parts.push(t('result.sheetOffcut', { n: i + 1, dims: offcutDims(off) })
            + (off.reusable === false ? ` · ${t('report.offcut.scrap')}` : ''))
    })
    return parts.join('\n') || t('result.layoutOption')
}
// §2.2d : le nombre de tôles de l'alternative dans la ligne du sélecteur.
const altSheetsCount = (alt) => (alt.layoutCount > 1
    ? t('result.sheetsCount', { n: alt.layoutCount })
    : t('result.sheetsCountOne'))
const displayClasses = computed(() => ({
    'modal__display--is-fullscreen': unref(isFullScreen) && !unref(isHaveError)
}))
const placeholderClasses = computed(() => ({
    'modal__placeholder--is-fullscreen':
        unref(isFullScreen) && !unref(isHaveError)
}))
const name = computed(() => {
    // Lot J11-bis (R4) : l'en-tête du rapport montre le NOM DU PROJET —
    // le slug technique reste copiable (le clipboard prend resultModalData.slug)
    // mais l'atelier lit un nom, pas un identifiant.
    const projectLabel = (globalGetters.projectsList || [])
        .find((p) => p.slug === unref(resultModalData).projectSlug)?.name
    if (projectLabel) return projectLabel
    const endPart = unref(resultModalData).isMultiSheet ? `.zip` : `.dxf`
    return unref(resultModalData).slug + endPart
})
const headlineTitle = computed(() => {
    const alts = unref(alternatives)
    const alt = alts[unref(activeAlt)] || alts[0]
    const strategy = viewCopy.value ? labels.value.copy
        : alt?.strategy ? strategyLabel(alt.strategy) : t('result.option', { n: (alt?.altId ?? 0) + 1 })
    // C02 : qualité = densité matière (plus = mieux) + chute réutilisable.
    const quality = []
    const density = altDensityPct(alt)
    if (density != null) quality.push(`${t('result.densityFull')} ${fmtPercent(density)}`)
    // La chute n'est plus répétée ici : le bloc « Material to plan » la porte.
    const score = quality.join(' · ')
    return score ? `${strategy} · ${score}` : strategy
})
// C02 : sous-titre explicatif de la méthode (Grille vs Compaction) —
// masqué quand la stratégie est inconnue.
const activeStrategyExplain = computed(() => {
    const alts = unref(alternatives)
    const alt = alts[unref(activeAlt)] || alts[0]
    const s = alt?.strategy
    if (!s) return null
    const key = `alts.explain.${s}`
    const translated = t(key)
    return translated === key ? null : translated
})

// AA1 (vérif L1 2026-09-05) : justification du rang 0, VÉRIFIÉE — « plus
// grande chute propre » si et seulement si la chute du rang 0 est
// maximale (à 1 mm² près) ; sinon la vraie raison de proposer la Grille
// en premier : des rangées régulières, des découpes prévisibles.
const whyFirstLine = computed(() => {
    if (viewCopy.value || unsafeCut.value) return null
    const alts = unref(alternatives)
    if (!alts || alts.length < 2 || unref(isHaveError)) return null
    if (unref(activeAlt) !== 0) return null
    const kind = whyFirstKind(alts)
    if (!kind) return null
    return kind === 'offcut' ? t('result.whyFirst') : t('result.whyFirstGrid')
})
const activePart = ref(0)
const updatePartPage = (partIndex) => {
    if (partIndex < 0 || partIndex >= unref(currentDxfs).length) return
    activePart.value = partIndex
}

// ---------------------------------------------------------------------------
// O2 (02/11) : verrou de téléchargement des tôles (spec §2.4, §3.13). Le
// palier est celui du MOMENT (useNuxtData('user'), d1) ; K et démo passent
// explicitement (les défauts verrouilleraient en silence). L'identité d'une
// tôle se lit dans son NOM (d4). La visionneuse et le ZIP utilisent les
// mêmes DXF de l’option affichée. Les .job gardent leur propre ordre.
// ---------------------------------------------------------------------------
const route = useRoute()
const downloadState = computed(() => sheetDownloadState(unref(userData), {
    paidPlansDisabled: config.public.paidPlansDisabled,
    projectSlug: unref(resultModalData)?.projectSlug ?? null,
}))
// Essai Free d'une tôle importée (20/11) : lu dans le rapport STOCKÉ du
// résultat (resultHasImportedSheet), pas dans les réglages du projet. Compte
// verrouillé + tôle importée : tout le job est verrouillé (gate.importedLock),
// aperçu couleur, rapport et densité restent visibles.
const hasImportedSheet = computed(() => resultHasImportedSheet(unref(resultModalData)))
const importedOpts = computed(() => ({ importedSheet: unref(hasImportedSheet) }))
const activeJobNames = computed(() => altJobNames(unref(resultModalData), unref(activeAlt)))
const jobGate = computed(() => sheetGateModel(
    unref(activeJobNames), unref(downloadState), null, unref(importedOpts)))
const sheetcamJobError = computed(() => unref(alternatives)[unref(activeAlt)]?.sheetcamJobError
    ?? unref(resultModalData)?.sheetcamJobError ?? null)
const viewGate = computed(() => sheetGateModel(
    altSheetNames(unref(resultModalData), unref(activeAlt)),
    unref(downloadState),
    altLayoutCount(unref(resultModalData), unref(activeAlt)),
    unref(importedOpts),
))
const downloadGate = viewGate
const importedLock = computed(() => unref(downloadGate).importedLock || unref(jobGate).importedLock)
const currentSheetLocked = computed(() => Boolean(unref(viewGate).locked[unref(activePart)]))
// D25 : pas de vente sur un résultat inutilisable (même condition que les
// boutons de téléchargement) — le verrou, lui, reste en place. Un résultat
// serveur PURGÉ (24 h, D-PRV-10) n'a plus de fichiers : « Débloquer » y
// vendrait un téléchargement qui n'existe plus (C2-9).
const usable = computed(() =>
    !unref(isHaveError) && !unref(isUnfit) && !unsafeCut.value && !unref(resultModalData)?.purgedAt)
// Une copie compactée peut avoir moins de tôles que le plan à rééditer.
const sourceGate = computed(() => sheetGateModel(
    altSheetNames(getters.resultModalData, activeAlt.value),
    downloadState.value,
    altLayoutCount(getters.resultModalData, activeAlt.value),
    { importedSheet: resultHasImportedSheet(getters.resultModalData) },
))
const editable = computed(() => Boolean(resultDialog.value && ownResult.value && usable.value
    && isLocal.value && sourceRecord.value?.manual?.options?.[activeAlt.value]?.length
    && !sourceGate.value.anyLocked && sourceGate.value.total === sourceGate.value.locked.length
    && !viewGate.value.anyLocked && viewGate.value.total === viewGate.value.locked.length))
if (panel) {
    watch([editable, panel.startEdit], ([canEdit, requested]) => {
        if (canEdit && requested) {
            panel.startEdit.value = false
            editing.value = true
        }
    }, { flush: 'post' })
}
function allowedCopy(current) {
    return editable.value && editing.value && current.slug === sourceRecord.value.slug
        && current.orderSnapshot?.ownerId === currentOrderOwner()
}
function showSaved(record) {
    invalidateLocalRecords()
    if (!allowedCopy(record)) return
    resetCopyView()
    freshRecord.value = record
    editing.value = false
    viewCopy.value = true
}
watch([activeAlt, editable], () => {
    editing.value = viewCopy.value = false
}, { flush: 'sync' })
watch([resultDialog, () => getters.resultModalData?.slug], async ([open, slug], _, onCleanup) => {
    editing.value = viewCopy.value = false
    freshRecord.value = null
    if (!open || !ownResult.value || !sourceRecord.value.manual) return
    let active = true
    onCleanup(() => { active = false })
    const snapshot = sourceRecord.value
    const latest = await getLocalResult(slug).catch(() => null)
    if (active && !editing.value && !freshRecord.value && latest?.createdAt === snapshot.createdAt) freshRecord.value = latest
}, { immediate: true })
function resetCopyView() {
    activePart.value = 0
    pdfToken++
    pdfBusy.value = false
    pdfError.value = ''
}
watch(viewCopy, resetCopyView)
// Zéro des fichiers : proposé seulement pour un résultat local sans `.job`.
const originOffered = computed(() => originChoiceOffered({
    isLocal: unref(isLocal),
    hasJobs: unref(activeJobNames).length > 0,
    usable: unref(usable),
}))
// Le DXF, la tôle affichée et les deux points doivent désigner le même
// fichier. Un ancien tableau de DXF peut avoir sauté une tôle.
const gapLocation = computed(() => {
    const c = activeReport.value?.cutClearance
    const n = c?.pair?.sheet
    if (!n || !usable.value || viewGate.value.locked[n - 1] !== false || !currentSvgs.value[n - 1]) return null
    const dxf = localRecord.value?.alternatives?.[activeAlt.value]?.dxfs?.[n - 1]
    if (sheetNumberFromFileName(dxf?.fileName) !== n) return null
    return clearanceLocation(c, dxf, { t, origin: currentOrigin(), unit: unit.value, locale: locale.value, unitLabel: unitLabel.value })
})
const locatingGap = ref(false)
watch([activeAlt, activePart, viewMode, resultDialog, viewCopy], () => { locatingGap.value = false }, { flush: 'sync' })
function toggleGap() {
    if (!gapLocation.value) return
    updatePartPage(gapLocation.value.sheet - 1)
    viewMode.value = 'color'
    locatingGap.value = !locatingGap.value
}
// Bouton « Positions (CSV) » : résultat local dont l'option à l'écran a gardé
// ses positions (un résultat d'avant cette version n'en a pas : pas de bouton).
const positionsOffered = computed(() => unref(isLocal) && unref(usable)
    && Boolean(unref(alternatives)[unref(activeAlt)]?.hasPositions))
// Tôles laissées de côté par le plafond sur l'option à l'écran (même condition que
// le bouton DXF « tôles 1-N ») : le bouton et le nom du fichier le disent.
const positionsPartial = computed(() => unref(viewGate).anyLocked && !unref(viewGate).importedLock)
const unlockOffered = computed(() =>
    unref(usable) && (unref(downloadGate).anyLocked || unref(jobGate).anyLocked))
const sheetUnlockOffered = computed(() =>
    unref(usable) && unref(currentSheetLocked) && Boolean(unref(resultModalData)?.isMultiSheet))
const unlockTotal = computed(() => Math.max(unref(downloadGate).total, unref(jobGate).total))
// D17 : retour de Checkout en cours de vérification — les « Débloquer » sont
// désactivés (un second clic finirait en 409 subscription_exists).
const checkoutReturnState = useCheckoutReturnState()
const checkoutChecking = computed(() => unref(checkoutReturnState) === 'checking')
const effectiveViewMode = computed(() => (unref(currentSheetLocked) ? 'color' : unref(viewMode)))
// D12 : la page affichée est-elle celle du projet du job ? (le store porte
// le CHEMIN d'API, jamais le slug nu — resultNav.js).
const onJobProject = computed(() => isOnJobProject(
    panel?.slug ?? route.params.slug,
    filesStore.getters.projectSlug,
    unref(resultModalData)?.projectSlug,
))
// L'ancienne proposition reste consultable avec ses propres fichiers et
// verrous. Le changement de plan n'écrit jamais dans la commande du projet.
const orderIsDifferent = computed(() => resultDialog.value && isLocal.value && onJobProject.value
    && quantityChanged(resultModalData.value, filesStore.getters.requestBody))
const orderComparison = computed(() => resultDialog.value && isLocal.value && !orderReturn.value
    ? compareOrders(resultModalData.value, activeAlt.value)
    : null)
function findOrder(slug) {
    if (!slug) return null
    const job = getters.resultsList.find(item => item.slug === slug)
    return job && latestOrderJob([job], resultModalData.value.projectSlug)
}
const previousOrder = computed(() => findOrder(orderComparison.value?.previousSlug))
function showOrder(job, alt) {
    if (panel) panel.showResult(job)
    else globalStore.actions.setModalResultData(job)
    resetResultView(true, alt)
}
function openPreviousOrder() {
    const job = previousOrder.value
    if (!job) return
    const alt = orderComparison.value.previousAltId
    orderReturn.value = { slug: resultModalData.value.slug, alt: activeAlt.value }
    showOrder(job, alt)
}
function returnToComparison() {
    const job = findOrder(orderReturn.value?.slug)
    if (!job) {
        resultDialog.value = false
        return
    }
    const alt = orderReturn.value.alt
    orderReturn.value = null
    showOrder(job, alt)
}
// D10 : refus de capacité rouvert depuis la carte — panneau d'actions au
// lieu des lignes brutes (« capacity_exceeded »).
const capacityErrorPanel = computed(() =>
    unref(isHaveError) && Boolean(unref(capacityPanel)) && unref(unfitData)?.reason === 'capacity')
// Cause de l'échec : la règle du bandeau de la page projet (message traduit, pièce
// nommée si son fichier est connu, jamais la trace brute du moteur natif).
const localModeCtl = useLocalMode()
const failureDetail = computed(() => failureDetailText(
    unref(resultModalData),
    t,
    (code, params) => localModeCtl.mapError(code, { localOnly: isLocalJob(unref(resultModalData)), params: params || null }),
    unref(onJobProject) ? (filesStore.getters.projectFiles || []) : [],
    // Refus « distance au bord » d'un job « Nos serveurs » : le chiffre du détail.
    (detail) => {
        const mm = Number(detail.maxOverhangMm ?? detail.maxEdgeMm)
        return Number.isFinite(mm) ? { max: fmtLengthMax(mm), unit: unitLabel.value } : null
    },
))
// D26 : information Free avant de relancer un calcul. La règle (propriétaire,
// 20/11) : en Free, les 2 premières tôles d'un calcul à tôles rectangulaires ;
// les fichiers d'un calcul à tôle importée sont pour les comptes payants.
//  - tôle importée reconnue sur le résultat : la phrase du verrou le dit déjà,
//    pas de seconde note ;
//  - refus de capacité (ni rapport ni frame : le résultat ne dit rien) : la
//    relance partira des réglages ACTUELS du projet — s'ils portent une tôle
//    importée qui servira, c'est la note « tôle importée », jamais « les 2
//    premières tôles » ;
//  - sinon la note des 2 premières tôles, comme avant.
const projectHasImportedSheet = computed(() => unref(onJobProject)
    && (filesStore.getters.params?.sheets || []).some((s) => Boolean(s?.shapeId) && Number(s?.count) > 0))
const freeDownloadNote = computed(() => {
    const kind = relaunchFreeNoteKind(unref(downloadState), {
        sheetsNeeded: unref(capacityPanel)?.levers?.sheetsNeeded,
        resultImported: unref(hasImportedSheet),
        projectImported: unref(projectHasImportedSheet),
    })
    if (kind === 'imported') return t('nest.importedSheetNote')
    if (kind === 'first_sheets') return t('nest.capacity.freeDownloadNote', { cap: FREE_DOWNLOAD_SHEET_CAP })
    return ''
})

// Bouton « Débloquer » : relit d'abord le palier ; s'il est ouvert, l'interface
// déverrouillée apparaît seule (le cache `user` est réactif), sans fenêtre.
const onUnlockSheets = async (surface) => {
    if (unref(checkoutChecking)) return
    await guardedLockedClick({
        guard: unlockGuard,
        resolve: lockedClickOutcome,
        isCurrent: stillCurrent(),
        onPaywall: () => openUnlockPaywall(surface),
    })
}
const openUnlockPaywall = (surface) => {
    if (unref(checkoutChecking)) return
    const gate = surface === 'modal_viewer'
        ? unref(viewGate)
        : { ...unref(downloadGate), total: unref(unlockTotal) }
    trackEvent('locked_sheets_unlock_click', lockedSheetsTrackData(surface, gate, unref(isLocal)))
    // La fenêtre de résultat RESTE ouverte sous la fenêtre d'abonnement
    // (précédent de l'export verrouillé).
    openBuyCredits({
        source: 'locked_sheets',
        lockedSheets: {
            total: gate.total,
            cap: gate.cap,
            importedSheet: gate.importedLock === true,
            resultSlug: unref(resultModalData)?.slug,
            projectSlug: unref(resultModalData)?.projectSlug ?? null,
        },
    })
}

// `locked_sheets_view` au plus une fois par ouverture : « modal » quand le
// bouton « Débloquer » de la rangée est affiché, sinon « modal_viewer » à la
// première tôle verrouillée d'un résultat utilisable. Surveiller les DEUX
// garantit qu'aucun `locked_sheets_unlock_click` ne part sans vue préalable
// (alternative ≠ 0, ou alternative utilisable choisie après l'ouverture).
let viewTracked = false
let viewSession = false
const trackLockedView = () => {
    if (!viewSession || viewTracked || !unref(resultDialog)) return
    if (unref(unlockOffered)) {
        viewTracked = true
        trackEvent('locked_sheets_view', lockedSheetsTrackData('modal', unref(downloadGate), unref(isLocal)))
    } else if (unref(sheetUnlockOffered)) {
        viewTracked = true
        trackEvent('locked_sheets_view', lockedSheetsTrackData('modal_viewer', unref(viewGate), unref(isLocal)))
    }
}
watch([unlockOffered, sheetUnlockOffered], trackLockedView)

// D11/D12 : la fenêtre n'écrit AUCUN réglage — elle transmet l'intention et
// le projet du job ; UserResults décide (page du projet ou « Ouvrir »).
const onUnfitAddSheet = () => {
    const panel = unref(capacityPanel)
    emit('unfit-add-sheet', {
        projectSlug: unref(resultModalData)?.projectSlug ?? null,
        nextSheets: panel?.nextSheets ?? null,
        addSheets: panel?.addSheets ?? null,
    })
}
const onUnfitReduceSpacing = (mm) => {
    emit('unfit-reduce-spacing', { projectSlug: unref(resultModalData)?.projectSlug ?? null, mm })
}
const onUnfitOpenProject = () => {
    emit('unfit-open-project', { projectSlug: unref(resultModalData)?.projectSlug ?? null })
}
// ---------------------------------------------------------------------------
// U3 passe 1 : les trois enfants sont PUREMENT presentatifs — toute la
// logique reste ici et leur est passee dans un objet unique, qu'ils
// re-exposent sous les memes noms. C'est ce qui permet d'avoir DEPLACE les
// blocs de template sans en reecrire une ligne (donc sans changer le rendu).
// ---------------------------------------------------------------------------
const bundle = computed(() => ({
    t,
    fmtPercent,
    fmtNumber,
    fmtArea,
    fmtLength,
    fmtLengthValue,
    fmtAreaStacked,
    unitLabel: unref(unitLabel),
    unit: unref(unit),
    locale: unref(locale),
    resultModalData: unref(resultModalData),
    activeCounts: unref(activeCounts),
    allPlaced: unref(allPlaced),
    alternatives: unref(alternatives),
    activeAlt: unref(activeAlt),
    archiveBusy: Boolean(archiveRequest.value),
    copyLabel: viewCopy.value ? labels.value.copy : null,
    activePart: unref(activePart),
    isHaveError: unref(isHaveError),
    isInProgress: unref(isInProgress),
    isUnfit: unref(isUnfit),
    isPartial: unref(isPartial),
    isLocal: unref(isLocal),
    isFullScreen: unref(isFullScreen),
    partialHasLevers: unref(partialHasLevers),
    partialUnplacedCount: unref(partialUnplacedCount),
    unfitData: unref(unfitData),
    capacityPanel: unref(capacityPanel),
    hasColorPreview: unref(hasColorPreview),
    showColorPreview: unref(showColorPreview),
    // O2 (02/11) : valeur EFFECTIVE (couleur forcée sur une tôle verrouillée).
    viewMode: unref(effectiveViewMode),
    // O2 (02/11) : verrou des tôles (§3.13).
    downloadGate: unref(downloadGate),
    jobGate: unref(jobGate),
    activeJobCount: unref(activeJobNames).length,
    sheetcamJobError: unref(sheetcamJobError),
    importedLock: unref(importedLock),
    viewGate: unref(viewGate),
    currentSheetLocked: unref(currentSheetLocked),
    usable: unref(usable),
    unlockOffered: unref(unlockOffered),
    originOffered: unref(originOffered),
    origin: effectiveOrigin(unref(originOffered), unref(originChoice)),
    positionsOffered: unref(positionsOffered),
    positionsPartial: unref(positionsPartial),
    positionsCap: unref(viewGate).cap,
    sheetUnlockOffered: unref(sheetUnlockOffered),
    unlockTotal: unref(unlockTotal),
    checkoutChecking: unref(checkoutChecking),
    onJobProject: unref(onJobProject),
    capacityErrorPanel: unref(capacityErrorPanel),
    freeDownloadNote: unref(freeDownloadNote),
    failureDetail: unref(failureDetail),
    currentSvgs: unref(currentSvgs),
    currentDxfs: unref(currentDxfs),
    previewSheet: unref(previewSheet),
    displayClasses: unref(displayClasses),
    placeholderClasses: unref(placeholderClasses),
    activeReport: unref(activeReport),
    activeReportOffcut: unref(activeReportOffcut),
    activeAltSeed: unref(activeAltSeed),
    densityPct: unref(densityPct),
    freeAreaMm2: unref(freeAreaMm2),
    reportTotals: unref(reportTotals),
    reportSheets: unref(reportSheets),
    reportBadges: unref(reportBadges),
    gapLocation: gapLocation.value,
    gapPoints: locatingGap.value && gapLocation.value?.sheet === activePart.value + 1 ? gapLocation.value.points : null,
    placementRows: unref(placementRows),
    placementBatches: unref(placementBatches),
    placementPriorityNote: unref(placementPriorityNote),
    placementCeiling: unref(recordedMaxFill)?.ceilingHit === true,
    // Lot E2 : « pièces plus fines que l'espacement » — le job les nomme
    // (champ additif `thinParts`), la ligne est composée ici.
    thinPartsLine: unref(thinPartsLine),
    materialFormats: unref(materialFormats),
    postPassLines: unref(postPassLines),
    hasTechDetails: unref(hasTechDetails),
    discardedCount: unref(discardedCount),
    exportLocked: unref(exportLocked),
    exportDisabled: unref(exportDisabled),
    copied: unref(copied),
    whyFirstLine: unref(whyFirstLine),
    altTitle,
    strategyLabel,
    altQualityLine,
    headlineTitle: unref(headlineTitle),
    activeStrategyExplain: unref(activeStrategyExplain),
    name: unref(name),
    // Lot J11-bis (R4) : le slug technique vit dans les détails
    // techniques — l'en-tête montre le nom du projet.
    resultSlug: String(unref(resultModalData).slug || ''),
}))

// U3 passe 2 : le slug n'est plus une ligne morte — il se copie.
const { show: showToast } = useToast()
const copySlug = async () => {
    const slug = String(unref(resultModalData).slug || '')
    try {
        await navigator.clipboard.writeText(slug)
    } catch {
        const ta = document.createElement('textarea')
        ta.value = slug
        document.body.appendChild(ta)
        ta.select()
        document.execCommand('copy')
        ta.remove()
    }
    showToast(t('result.slugCopied'))
    trackEvent('result_slug_copied')
}

// L'enfant n'exprime qu'une INTENTION d'export ; la politique (paywall
// D-RAP-11) reste ici, ou elle a toujours ete.
const onExportIntent = ({ action, trackingTag }) => {
    onExportClick(action === 'csv' ? exportCsv : copyReport, trackingTag)
}
</script>

<style lang="scss" scoped>
.order-warning {
    padding: var(--sp-2);
    border-left: 3px solid var(--info);
    color: var(--label-primary);
    background: var(--info-bg);
    font-size: var(--fs-13);
    text-align: left;
}
.manual-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.order-return {
    padding: var(--sp-2);
    font-weight: 600;
    color: var(--accent-primary);
    cursor: pointer;
    text-decoration: underline;
}

/* U3 passe 2 — l'espace de resultat. Le dialogue est plein ecran ; c'est
   le volet rapport qui defile, jamais la boite. */
.result-space {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    padding: 44px var(--sp-4) var(--sp-4);
    flex: 1 0 auto;
    box-sizing: border-box;

    // Grand écran : la fenêtre ne défile pas, le rapport défile dans son volet.
    @media (min-width: 768px) {
        flex: 1 1 auto;
        height: 100%;
        min-height: 0;
    }

    &__alts {
        flex: 0 0 auto;
    }

    /* Sous 768 px : les deux volets s'EMPILENT (visionneuse d'abord) et
       c'est la colonne qui defile — surtout pas deux zones de defilement
       imbriquees, ni une grille a hauteur fixe (le rapport se peignait
       par-dessus la visionneuse). */
    &__panes {
        flex: 1 1 auto;
        min-height: 0;
        display: flex;
        flex-direction: column;
        gap: var(--sp-3);

        // Sous 768 px : aucune zone de défilement ici, c'est la fenêtre
        // (DialogWrapper) qui défile.
        @media (min-width: 768px) {
            display: grid;
            grid-template-columns: 2fr minmax(320px, 1fr);
            grid-template-rows: minmax(0, 1fr);
            overflow: hidden;
        }
    }

    &__viewer {
        min-width: 0;
        min-height: 55vh;

        @media (min-width: 768px) {
            min-height: 0;
        }
    }

    &__report {
        min-width: 0;
        flex: 0 0 auto;
        border: 1px solid var(--separator-secondary);
        border-radius: var(--radius-l);
        padding: var(--sp-3);
        background-color: var(--fill-tertiary);

        /* Volet droit : c'est LUI qui defile en deux colonnes. */
        @media (min-width: 768px) {
            min-height: 0;
            overflow-y: auto;
            overscroll-behavior: contain;
        }
    }
}
</style>
