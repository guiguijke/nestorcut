<template>
    <div class="content">
        <header class="content__head">
            <div class="content__heading">
                <h1 class="content__title" :title="pageTitle">{{ pageTitle }}</h1>
                <PrivacyChip
                    v-if="!isDemo"
                    :mode="privacyMode"
                    class="content__chip"
                />
                <p v-if="!isDemo && filesCount > 0" class="content__count">{{ partsFilesLine }}</p>
            </div>
            <!-- Fichier de projet `.nestorcut` : projets « Cet appareil » seulement. -->
            <MainButton
                v-if="canSaveProjectFile"
                :theme="themeType.secondary"
                :size="sizeType.s"
                :label="savingProjectFile ? t('projectFile.saving') : t('projectFile.save')"
                :isDisable="savingProjectFile"
                class="content__save"
                data-testid="project-file-save"
                @click="saveToFile"
            />
        </header>
        <p v-if="projectFileError" class="content__error content__error--file" data-testid="project-file-error">{{ projectFileError }}</p>
        <p v-if="privacyStatus" class="content__privacy">{{ privacyStatus }}</p>
        <div v-if="serverArchive && filesGetters.projectSlug === apiPath" class="content__notice" data-testid="project-readonly">
            <ArchiveCopy v-if="!isDemo" :key="pageSlug" :slug="pageSlug" :title="pageTitle" :files="projectFiles" />
            <template v-else>{{ t('privacy.reimport') }}</template>
            <NuxtLink to="/home">{{ t('home.newNesting') }}</NuxtLink>
        </div>
        <div v-if="isDemo && !serverArchive" class="demo-banner">
            <div class="demo-banner__head">
                <span class="demo-banner__badge">{{ t('demo.badge') }}</span>
                <span class="demo-banner__name">{{ t('demo.projectName') }}</span>
            </div>
            <p class="demo-banner__text">
                {{ demoUnlimited ? t('demo.bannerLocal') : t('demo.banner', { n: DEMO_LIMIT }) }}
            </p>
            <p v-if="demoUnlimited" class="demo-banner__remaining">{{ t('demo.unlimitedLocal') }}</p>
            <p v-else class="demo-banner__remaining">{{ t('demo.remaining', { n: demoRemaining, total: DEMO_LIMIT }) }}</p>
        </div>
        <p v-if="preflightLine" class="content__preflight" data-testid="project-preflight">
            {{ preflightLine }}
        </p>
        <!-- Les pièces d'abord : on dépose, on règle les quantités, puis on
             règle la tôle. Le bouton Nest, collant, reste à l'écran partout. -->
        <!-- Lot J8-bis (§9.73 point 22) : l'INFORMATION de bascule « .job
             détecté → passage en Cet appareil » — une seule fois, jamais
             un refus : le projet est créé, dans le bon mode. -->
        <div v-if="jobSwitchedInfo" class="content__notice">
            {{ t('home.jobSwitched') }}
        </div>
        <!-- Lot J10-a (§9.77 point 11) : zone d'exclusion déclarée dans
             le `.job` et non nulle — non honorée, DITE au dépôt. -->
        <div v-if="localImportNotice" class="content__notice content__notice--warn">
            {{ localImportNoticeText }}
        </div>
        <p v-if="isLocalProject && !isDemo && filesCount === 0 && !localImportError" class="content__privacy">
            {{ t('localImport.emptyBrowser') }}
        </p>
        <div v-if="localImportError" ref="importErrorEl" class="content__error" data-testid="import-error">
            {{ localImportErrorText }}
        </div>
        <!-- d6 : borne TECHNIQUE (Σ count > MAX_SHEETS_PER_JOB), tous
             paliers — le plafond Free de 2 tôles n'existe plus (O1). -->
        <div v-if="sheetCountTooHigh" class="content__error" data-testid="max-sheets-error">
            {{ t('nest.error.maxSheets', { n: fmtNumber(MAX_SHEETS_PER_JOB, 0) }) }}
        </div>
        <ProjectFiles
            ref="projectFilesEl"
            :projectFiles="projectFiles"
            :readonly="isDemo || serverArchive"
            :busy="!!(runningJob || awaitingLocalJob || localComputeRunning || nestBusy)"
            :rotation-count="serverArchive ? null : effectiveRotationCount(params?.rotationCount)"
            :local="isLocalProject"
            @addFiles="addFiles"
            class="content__files"
        />
        <div v-if="orderChanged && !runningJob && !localComputeRunning && !nestBusy"
             class="order-notice" data-testid="order-changed">
            <span role="status">{{ t('order.changed') }}</span>
            <button type="button" data-testid="order-open-last" @click="openLastOrder">
                {{ t('order.openLast') }}
            </button>
        </div>
        <section ref="liveSection" class="atelier">
            <div class="atelier__stage stage" :class="{ 'stage--live': stageLive }">
                <div class="stage__head">
                    <h2 class="stage__title">
                        {{ stageHeading }}
                        <span v-if="localComputeRunning" class="stage__meta">
                            · {{ fmtElapsed(localElapsed) }}
                        </span>
                    </h2>
                    <!-- C10/C28 : UNE ligne d'état pendant le calcul — temps
                         écoulé, meilleur score, nombre de recherches en
                         parallèle, arrêt automatique ; la mention remplissage
                         des trous (le live ne le montre plus depuis AA4). -->
                    <p v-if="localComputeRunning" class="stage__status">
                        <template v-if="localZonePhase">
                            {{ t('localCompute.zone', { zone: localZonePhase.zone, attempt: localZonePhase.attempt, attempts: localZonePhase.attempts, step: localZonePhase.step || 1, steps: localZonePhase.steps || 1 }) }}
                            ·
                        </template>
                        <template v-else-if="localQueued">
                            {{ t('localCompute.queued') }}
                            ·
                        </template>
                        {{ statusLine }}
                        <span v-if="holesFillNote" class="stage__holes">
                            · {{ t('live.holesNote') }}
                        </span>
                    </p>
                </div>
                <LiveNestingView
                    v-if="stageLive"
                    :result="stageLive"
                    :job-done="stageJobDone"
                    :local-compute="localComputeRunning"
                    :partial-total="localPartialTotal"
                    :overhang-mm="liveOverhangMm"
                />
                <!-- Calcul sur le serveur terminé : la vue live s'est retirée,
                     la scène montre la première tôle produite et invite à
                     ouvrir le résultat (même fenêtre que la carte). -->
                <div v-else-if="stageResult" class="stage__done" data-testid="stage-result">
                    <button type="button" class="stage__done-thumb" :aria-label="t('live.openResult')" @click="openStageResult">
                        <SheetSvgPreview
                            :src="stageResult.svgs[0]"
                            :width="idleSheet.w"
                            :height="idleSheet.h"
                            :margin="stageResultMargin"
                            class="stage__sheet"
                        />
                    </button>
                    <div class="stage__done-footer">
                        <p class="stage__done-line" data-testid="stage-result-line">{{ stageResultLine }}</p>
                        <MainButton
                            :theme="themeType.secondary"
                            :label="t('live.openResult')"
                            class="stage__done-open"
                            data-testid="stage-result-open"
                            @click="openStageResult"
                        />
                    </div>
                </div>
                <div v-else class="stage__idle" :class="{ 'stage__idle--multi': idlePanes.panes.length > 1 }">
                    <!-- Un panneau par type de tôle déclaré (même disposition que la vue
                         live : livePaneLayout). Une seule tôle : rendu inchangé. -->
                    <div class="stage__panes">
                        <div
                            v-for="(pane, i) in idlePanes.panes"
                            :key="pane.index"
                            class="stage__pane"
                            :style="idlePanes.panes.length > 1 ? { '--pane-w': pane.viewW } : undefined"
                            data-testid="idle-pane"
                        >
                            <svg
                                :viewBox="`0 0 ${pane.viewW} ${pane.viewH}`"
                                class="stage__sheet"
                                :style="idlePanes.panes.length > 1 ? { aspectRatio: `${pane.viewW} / ${pane.viewH}` } : undefined"
                                preserveAspectRatio="xMidYMid meet"
                            >
                                <g :transform="pane.landscape">
                                    <!-- Tôle importée : le vrai contour et les zones interdites
                                         (lus dans IndexedDB, jamais envoyés) à la place du
                                         rectangle de la boîte. -->
                                    <g
                                        v-if="idleShapes[pane.shapeId]"
                                        data-testid="idle-shape"
                                        :transform="`scale(${pane.w / idleShapes[pane.shapeId].w} ${pane.h / idleShapes[pane.shapeId].h})`"
                                    >
                                        <path :d="idleShapes[pane.shapeId].outline" class="stage__sheet-bg" fill-rule="evenodd" vector-effect="non-scaling-stroke" />
                                        <path
                                            v-if="idleShapes[pane.shapeId].zones"
                                            :d="idleShapes[pane.shapeId].zones"
                                            :fill="ZONE_RED"
                                            fill-opacity="0.25"
                                            :stroke="ZONE_RED"
                                            stroke-width="1.2"
                                            fill-rule="evenodd"
                                            vector-effect="non-scaling-stroke"
                                        />
                                    </g>
                                    <rect
                                        v-else
                                        x="0"
                                        y="0"
                                        :width="pane.w"
                                        :height="pane.h"
                                        class="stage__sheet-bg"
                                    />
                                </g>
                                <SheetAxes v-if="i === 0" :width="pane.w" :height="pane.h" />
                            </svg>
                            <p class="stage__dims" :title="pane.label">{{ pane.label }}</p>
                        </div>
                        <p v-if="idlePanes.truncated" class="stage__dims stage__more" data-testid="idle-more">
                            + {{ idlePanes.truncated }}
                        </p>
                    </div>
                </div>
                <!-- C01 (audit UX 2026-09-05) : un calcul en cours (notamment
                     NAVIGATEUR — awaiting_local n'était reconnu nulle part
                     comme « en cours ») doit être annulable AUSSI depuis la
                     vue live, pas seulement depuis la carte résultat. -->
                <div v-if="cancellableLiveSlug" class="live-actions">
                <button
                    v-if="canFinishLive"
                    type="button"
                    class="live-finish"
                    :disabled="liveCancelling"
                    data-testid="live-finish"
                    @click="finishJob(cancellableLiveSlug)"
                >
                    {{ t('live.finishBest') }}
                </button>
                <button
                    type="button"
                    class="live-cancel"
                    :disabled="liveCancelling"
                    data-testid="live-cancel"
                    @click="cancelLiveCompute"
                >
                    {{ liveCancelling ? t('results.cancelling') : t('results.cancel') }}
                </button>
                </div>
            </div>
            <aside v-if="!serverArchive" ref="settingsEl" tabindex="-1" class="atelier__params">
                <MainSettings />
                <div v-if="capacityPanel" ref="capacityPanelEl">
                <CapacityPanel
                    :panel="capacityPanel"
                    @add-sheet="onCapacityAddSheet"
                    @reduce-spacing="onCapacityReduceSpacing"
                    @retry="startsNest"
                />
                </div>
                <FreeNestBanner v-if="!isDemo" />
            </aside>
        </section>
        <!-- AF1 (L3-bis) : UN SEUL message de refus — quand le panneau de
             capacité est affiché, le bandeau rouge sous la scène se tait
             (la mention de remboursement vit dans le panneau). -->
        <div v-if="jobErrorText && !capacityPanel" ref="jobErrorEl" class="content__error" data-testid="job-error">
            <PlacementDiagnostic
                v-if="placementFailure"
                :diagnostic="placementFailure.diagnostic"
                :file-name="placementFailure.fileName"
                :edge-limit="placementFailure.edgeLimit"
                :can-apply-rotation="Boolean(rotationSuggestion)"
                @apply-rotation="applySuggestedRotation"
                :demo="isDemo"
                @reveal="projectFilesEl?.revealFile(placementFailure.diagnostic.slug)"
                @settings="revealSettings"
            />
            <template v-else>{{ jobErrorText }}</template>
        </div>
        <div v-if="isDemo && !serverArchive && demoQuotaReached && !demoUnlimited" class="content__error">
            {{ t('demo.quotaEmpty') }}
        </div>
        <div v-if="nestRequestError && !capacityPanel" class="content__error">
            {{ t(nestRequestError) }}
        </div>
        <div v-if="nestSubmitError" ref="nestRefusalEl" class="content__error" data-testid="nest-refusal">
            {{ t(nestSubmitError, { n: fmtNumber(MAX_SHEETS_PER_JOB, 0), max: MAX_SHEET_FORMATS }) }}
        </div>
        <SheetComparison v-if="isLocalProject && !serverArchive && projectFilesCount" class="format-comparison"
            :key="pageSlug + ':' + unit + ':' + user.id"
            :sheets="projectSheets" :unit="unit" :busy="trialBusy" :blocked="trialBlock"
            :running="trialRunning" :progress="trialProgress" :results="trialResults"
            @start="startTrials" @stop="stopTrials" @open="openTrial" />
        <p v-if="missingTrial" role="status" class="content__error">{{ t('formatTrial.missing') }}</p>
        <div v-if="!serverArchive" class="atelier__cta">
            <MainButton
                :theme="themeType.primary"
                :label="btnLabel"
                :isDisable="btnIsDisable"
                trackingTag="project_nest_start"
                @click="startsNest"
                class="atelier__nest"
            >
                <template v-if="runningJob">
                    <CoresSpinner :cores="runningCores" :size="16" show-count />
                    {{ t('nest.computing') }}
                </template>
            </MainButton>
            <!-- Pièce trop grande : le refus est dit ICI, à côté du bouton
                 grisé, avant tout clic (en bas de page il sortait de l'écran). -->
            <p v-if="edgeOverhangMax !== null && !nestRequestError" class="atelier__cta-hint atelier__cta-hint--refusal" data-testid="edge-overhang-error" role="alert">
                {{ t('project.edgeOverhangTooLarge', { x: fmtLengthValue(-edgeRequestedMm), max: fmtLengthMax(edgeOverhangMax), unit: unitLabel }) }}
            </p>
            <p v-else-if="!sizesIsAvailable && !nestRequestError" class="atelier__cta-hint atelier__cta-hint--refusal" data-testid="min-sheet-error" role="alert">
                {{ minSheetInfo.edge
                    ? t('project.minSheetEdge', { name: minSheetInfo.part?.name, w: fmtLengthValue(minSheetInfo.part?.width), h: fmtLengthValue(minSheetInfo.part?.height), e: fmtLengthValue(edgeRequestedMm), unit: unitLabel })
                        + (minSheetEdgeMax !== null ? ' ' + t('project.edgeMaxHint', { max: fmtLengthMax(minSheetEdgeMax), unit: unitLabel }) : '')
                    : t('project.minSheet', { name: minSheetInfo.part?.name, w: fmtLengthValue(minSheetInfo.part?.width), h: fmtLengthValue(minSheetInfo.part?.height), unit: unitLabel }) }}
            </p>
            <p v-if="missingSheetNames.length && !nestRequestError" class="atelier__cta-hint atelier__cta-hint--refusal" data-testid="sheet-shape-missing" role="alert">
                {{ t('project.sheetShapeMissing', { name: missingSheetNames[0] }) }}
            </p>
            <p v-if="sheetFormatsTooMany && !nestRequestError" class="atelier__cta-hint atelier__cta-hint--refusal" data-testid="too-many-formats" role="alert">
                {{ t('nest.error.tooManyFormats', { max: MAX_SHEET_FORMATS }) }}
            </p>
            <p v-if="ctaHint && (sizesIsAvailable || nestRequestError)" class="atelier__cta-hint">{{ ctaHint }}</p>
            <!-- D26 : INFORMATION sans bouton — un compte Free télécharge
                 les premières tôles seulement ; le dire avant le calcul. -->
            <p v-if="ctaFreeNote && !capacityPanel" class="atelier__cta-hint" data-testid="free-download-note">
                {{ ctaFreeNote }}
            </p>
            <!-- Tôle importée, compte Free : le calcul et l'aperçu sont
                 ouverts, l'export demande Unlimited — dit avant de lancer. -->
            <p v-if="ctaImportedNote && !capacityPanel" class="atelier__cta-hint" data-testid="imported-sheet-note">
                {{ ctaImportedNote }}
            </p>
        </div>
    </div>
</template>

<script setup>
import { themeType } from "~~/constants/theme.constants";
import { computePolicy } from "~/utils/computePolicy";
import { sizeType } from "~~/constants/size.constants";

import { mmToDisplay, equivalentSheetPreset } from "~/utils/units";
import { safetyPatchForTargetMm, edgeDistanceNumber, edgeShiftMm } from "~/utils/spacingParams";
import { overhangMarginMm, minSheetCase } from "~/utils/overhangView";
import { capacityPanelModel } from "~/utils/capacityPanel";
import { firstPartFittingNoSheet, maxEdgeForPartMm, maxOverhangMm } from "~/utils/partSheetFit";
import { buildRotationAngles, effectiveRotationCount, readPieceRotation } from '~/utils/rotationChoice'
import { hasPaidAccess, maxParallelLocalNests } from "~/utils/entitlementUi";
import { freeDownloadNoteVisible, importedSheetLockVisible, sheetDownloadState } from "~/utils/sheetDownloadState";
import { FREE_DOWNLOAD_SHEET_CAP, MAX_SHEETS_PER_JOB, MAX_SHEET_FORMATS } from "~~/shared/constants/payment.constants";
import { capacityReport, stockFirstEstimate, REFERENCE_PACKING } from "~/composables/capacityClient";
import { computeSpacingMargin } from "~/composables/localPayloadBuilder";
import {
    preflightParts,
    preflightSheetsOf,
    sheetFigure,
    SHAPE_UNREADABLE,
    shapeStatsFromShape,
} from "~/utils/preflightModel";
import { isLocalComputeEnabled } from "~/composables/localCompute";
import { finishJob, hasActiveJob, progressFor } from "~/composables/localSolverRegistry";
import { invalidateLocalRecords } from "~/composables/localHydrate";
import { latestOrderJob, quantityChanged } from '~/composables/orderComparison'
import { useFormatTrials } from '~/composables/useFormatTrials'
import { useLocalMode } from "~/composables/useLocalMode";
import { itemGeometryParams } from "~/composables/localGeomError";
import { belongsToProject, pickAwaitingLocal, pickFinishedServerJob, pickLiveJob, pickRunningJob, serverJobState, liveJobDone, isPartialBppFrame } from "~/utils/liveJob";
import { altDensityPctOf } from "~/utils/resultQuality";
import { jobErrorBannerText } from "~/utils/failureReason";
import { useJobScroll } from "~/composables/useJobScroll";
import {
    DEMO_NESTING_LIMIT,
    DEMO_PROJECT_SLUG,
    DEMO_SHEETS,
    DEMO_SPACE_MM,
} from "~~/shared/constants/demo.constants";
import { idlePaneModel } from "~/utils/idlePanes";
import { effectiveSheets, sheetsForProject } from "~/utils/sheetStock";
import { ZONE_RED, shapeToDrawPaths } from "~/utils/sheetDraw";
import { displayShape, engineBinShape } from "~~/app/utils/sheetShape";
import { PRIVACY_CHIP_KEY, PRIVACY_STATUS_KEY, projectPrivacyMode } from "~/utils/privacyMode";

definePageMeta({
    layout: "auth",
    middleware: "auth",
});

const { t, tp, fmtPercent, fmtNumber } = useLocale()
// Part dims arrive in canonical mm; sheet params are display-unit strings —
// displayToMm normalizes them for the fit check.
const { unit, unitLabel, fmtLength, fmtLengthValue, fmtLengthMax, floorLengthMm, displayToMm } = useUnit()
// P5 / F5 : capturé en setup (contexte Nuxt). Passé au fetch du projet
// pendant le SSR — sans ça getProject 401 → /home.
const projectReqHeaders = useRequestHeaders(['cookie'])

const vaultEnabled = computed(() =>
    Boolean(unref(authStore.getters.user)?.encryption?.enabled)
);

const { getters } = globalStore;
const resultsList = computed(() => getters.resultsList);
const route = useRoute();
const pageSlug = computed(() => route.params.slug);
// The currently-running job's live layout stream (engine snapshots pushed
// over SSE): drives the big real-time preview above the settings.
// Filtered by THIS page's project — the layout SSE list can still hold
// the previous project's jobs for a tick after navigation.
const liveResult = computed(() => pickLiveJob(unref(resultsList), unref(pageSlug)));
// C01 (audit UX 2026-09-05) : annulation DEPUIS la vue live. Le calcul
// navigateur (awaiting_local) et le job serveur streamé passent par le
// même registre (cancelJob : POST /cancel + pools par préfixe + retrait
// de file — R-3) ; sans frame encore arrivée, le bouton reste visible
// tant que le slug du job local est connu.
const awaitingLocalJob = computed(() => pickAwaitingLocal(unref(resultsList), unref(pageSlug)));
const cancellableLiveSlug = computed(() =>
    unref(awaitingLocalJob)?.slug || unref(liveResult)?.slug || null);
const liveCancelling = ref(false);
const canFinishLive = computed(() => {
    const job = progressFor(unref(pageSlug));
    return job?.phase === 'running' && job.canFinish && job.slug === cancellableLiveSlug.value;
});
// AA2 (vérif L1 2026-09-05) : un NOUVEAU calcul réarme le bouton Annuler
// (l'ancien liveCancelling=true ne repassait jamais à faux après une
// annulation réussie — « Annulation… » désactivé au calcul suivant).
watch(cancellableLiveSlug, () => {
    liveCancelling.value = false;
});
const cancelLiveCompute = async () => {
    const slug = unref(cancellableLiveSlug);
    if (!slug || liveCancelling.value) return;
    liveCancelling.value = true;
    try {
        const { cancelJob } = await import('~/composables/localSolverRegistry');
        await cancelJob(slug);
        // AA2 : le bouton Nest doit redevenir actif avec les MÊMES
        // paramètres après une annulation.
        resetLastParams();
    } catch (e) {
        console.warn('cancel failed', e);
    } finally {
        liveCancelling.value = false;
    }
};
// AA2 : annulation venue d'AILLEURS (autre appareil/onglet, carte
// résultat) — le flux SSE mappe « cancelled » en failed mais pose
// wasCancelled : réarmer le bouton Nest quand c'est un job de CE projet.
watch(
    () => unref(resultsList).some((r) => r.wasCancelled && belongsToProject(r, unref(pageSlug))),
    (cancelled) => {
        if (cancelled) resetLastParams();
    },
);
// The job currently being computed (if any): drives the animated state of
// the nest button (spinning wheel + vcore count while the engine works).
const runningJob = computed(() => {
    const fromSse = pickRunningJob(unref(resultsList), unref(pageSlug))
    if (fromSse) return fromSse
    return hasActiveJob(unref(pageSlug)) ? { isInProgress: true } : null
});
const runningCores = computed(() => {
    // C10 : un job LOCAL n'a pas de `compute` côté SSE (awaiting_local) —
    // les cœurs réels sont le pool de walks du navigateur.
    if (unref(localComputeRunning)) {
        return Math.min(8, Math.max(1, Number(unref(localWalks)) || 1));
    }
    const n = unref(runningJob)?.compute?.vcores;
    return Math.min(8, Math.max(1, Number(n) || 1));
});

// Mode Local productisé (J-077/J-082) : quand le worker Python a PRÉPARÉ un
// job local (status awaiting_local), on le résout dans le navigateur et les
// RÉSULTATS restent 100 % navigateur (IndexedDB) — le serveur ne reçoit que
// la comptabilité (local-quota) ou le refund (local-fail). Le rendu (modal,
// couleurs, rapport, téléchargements) est hydraté depuis IndexedDB par
// localHydrate ; rien ne dépend des artefacts serveur pour ces jobs.
// Échec ⇒ message i18n propre + refund (jamais de crash de page).
const localModeCtl = useLocalMode(null);
const localComputeRunning = ref(false);
const localComputeError = ref(null);
// Reveal final pour la vue live au retour du solve (J-082) — et pendant le
// solve, les frames layout streamées par le moteur WASM (J-084) alimentent
// `localLive`, consommé par LiveNestingView exactement comme le flux SSE
// serveur (mêmes champs : worker/stage/feasible/strip_width/items/bias +
// sheets/isSpp ajoutés par runInWorker).
const localReveal = ref(null);
// Frame layout brute + compteur de combinaisons (événements séparés du
// moteur : layout ~2 Hz, evals ~1 Hz par walk, agrégés par le pool —
// banque anti-reset, piège #10). Fusionnés dans `localLive` pour que la
// vue affiche AUSSI les stats en mode local (progress/compute étaient
// null → compteur et ×N cœurs jamais visibles).
const localLiveFrame = ref(null);
const localEvals = ref(null);
// Remplissage maximum : dernière progression { lots, cible, phase } (null sinon).
const localMaxFill = ref(null);
// Remplissage maximum : les images en direct montrent déjà les trous remplis (gabarits des blocs).
const localHolesLive = ref(false);
// J-093 : taille effective du pool de walks (injectée dans les frames live).
const localWalks = ref(1);
const localElapsed = localModeCtl.elapsed;
const localLive = computed(() => {
    if (!localLiveFrame.value) return null;
    return {
        ...localLiveFrame.value,
        compute: { vcores: localWalks.value },
        progress: {
            evals: localEvals.value,
            ...(localMaxFill.value ? { maxFill: localMaxFill.value } : {}),
            elapsed_sec: localElapsed.value,
            // P4 : le champion lock ignore une frame `finalizing` (même
            // géométrie) — porter le stage ici pour que LiveNestingView
            // affiche « Finalisation… » pendant le worker.
            ...(localLiveFrame.value.liveLayout?.stage === 'finalizing'
                ? { stage: 'finalizing' }
                : {}),
        },
    };
});
// The live section sits at the TOP of the page (above the files grid, which
// is 8 screens tall on the demo) and the failure banner sits right under it:
// useJobScroll brings each of them into view, once per job.
const liveSection = ref(null);
const projectFilesEl = ref(null);
const settingsEl = ref(null);
function revealSettings() {
    settingsEl.value?.focus({ preventScroll: true })
    settingsEl.value?.scrollIntoView({ block: 'start' })
}
const jobErrorEl = ref(null);
const nestRefusalEl = ref(null);
const importErrorEl = ref(null);
const serverJob = computed(() => serverJobState(unref(resultsList), unref(pageSlug)));
const jobScroll = useJobScroll({
    projectSlug: () => unref(pageSlug),
    progress: () => progressFor(unref(pageSlug)),
    serverSlug: () => unref(liveResult)?.slug,
    serverJob: () => unref(serverJob),
    liveEl: liveSection,
    failureEl: jobErrorEl,
    // Refus de la demande de Nest (409, 5xx) : message sous l'atelier, sans job
    // à suivre — le composable l'amène à l'écran après un clic de cette page.
    refusal: () => filesStore.getters.nestRefusals,
    refusalEl: nestRefusalEl,
    // Fichier refusé à l'import (.job illisible) : message en tête de page, que
    // le composable amène à l'écran après un dépôt de CETTE page. Le store pose un
    // objet de paramètres neuf à chaque refus, ce qui distingue deux refus au même texte.
    importPosted: () => (filesStore.getters.localImportError ? filesStore.getters.localImportErrorParams : null),
    importEl: importErrorEl,
    target: import.meta.client ? window : null,
    // Le job échoué n'a rien produit et le message propose de réessayer : Nest
    // redevient actif avec les MÊMES réglages (comme après une annulation, AA2).
    onFailed: () => resetLastParams(),
});

// AF6 : un projet « cet appareil » ne peut PAS réessayer en mode serveur —
// les messages d'erreur locaux prennent leurs variantes dédiées.
// Lot E0 : géométrie d'une pièce refusée par le moteur — { slug, part } du
// registre, traduit en { file, part } (nom du fichier, rang 1-based).
const localGeom = ref(null);
const localGeomParams = computed(() =>
    itemGeometryParams(localGeom.value, projectFiles.value)
);
// Lot A1 (audit P3-4/P3-6d) : paramètres des refus ACTIONNABLES du builder
// local — { name, width, height } pour une pièce/bloc trop grand pour toute
// tôle déclarée, chiffres de bande pour un espacement trop grand. Comme
// localGeom, ils viennent du registre (progressFor les expose).
const localTooLarge = ref(null);
const localSpacingTooLarge = ref(null);
// Distance au bord : détail du refus du constructeur (maxOverhangMm / maxEdgeMm, en mm).
const localEdgeDetail = ref(null);
// Chiffres d'un refus « distance au bord » (mm -> unité d'affichage) pour la phrase.
const edgeRefusalParams = (detail) => {
    const mm = detail.maxOverhangMm ?? detail.maxEdgeMm
    return Number.isFinite(Number(mm))
        ? { max: fmtLengthMax(Number(mm)), unit: unitLabel.value }
        : null
};
const localErrorText = computed(() => localModeCtl.mapError(localComputeError.value, {
    localOnly: unref(isLocalProject),
    params: localComputeError.value === 'item_geometry' || localComputeError.value === 'item_unplaceable'
        ? localGeomParams.value
        : localComputeError.value === 'part_too_large' && localTooLarge.value
            ? {
                file: localTooLarge.value.name,
                w: localTooLarge.value.width,
                h: localTooLarge.value.height,
                ...(localTooLarge.value.margin != null
                    ? { space: localTooLarge.value.space, margin: localTooLarge.value.margin } : {}),
                ...(localTooLarge.value.shape ? { shape: true } : {}),
            }
        : (localComputeError.value === 'edge_overhang_too_large' || localComputeError.value === 'edge_too_large')
            && localEdgeDetail.value
            ? edgeRefusalParams(localEdgeDetail.value)
            : null,
}));
// Bandeau d'échec : le registre local quand il connaît le job (il nomme la
// pièce), sinon le flux serveur : job du worker, ou job local après rechargement.
// Une correction invalide aussi le message simple du même calcul. Le flux
// serveur peut encore répéter le refus après l'édition de la commande.
const diagnosticAttempt = ref(null)
const stalePlacementSlug = computed(() => {
    const attempt = diagnosticAttempt.value
    if (!attempt || serverArchive.value) return null
    const p = progressFor(pageSlug.value)
    if (p?.phase !== 'error' || !p.diagnostic) return null
    return attempt.edited || p.slug === attempt.previous ? p.slug : null
})
const jobErrorText = computed(() => {
    const stale = stalePlacementSlug.value
    return jobErrorBannerText({
        localErrorText: localComputeError.value && !stale ? localErrorText.value : '',
        serverJob: stale && stale === serverJob.value?.slug ? null : unref(serverJob),
        t,
        mapLocalError: (code, params) => localModeCtl.mapError(code, { localOnly: unref(isLocalProject), params: params || null }),
        files: projectFiles.value,
        edgeParams: edgeRefusalParams,
    });
});
// Z1 (vérif 2026-09-05) : payload unfit du dernier job local refusé (les
// leviers du pré-contrôle) — le registre le porte sur la phase error.
const localUnfit = ref(null);
const attemptedLocalJobs = new Set();
const trialSlugs = new Set()
const localZonePhase = ref(null);
// Job local en file (cap tier atteint) : affiché dans la ligne d'état.
const localQueued = computed(() => {
    const p = progressFor(unref(pageSlug));
    return p?.phase === 'queued';
});
// Registre GLOBAL des solves locaux (survit à la navigation entre projets —
// la page ne possède plus les calculs, elle s'abonne : ensureJob est
// idempotent, refresh/re-navigation = no-op ; le 409 concurrent_limit sert
// de file d'attente côté serveur, le registre file côté client).
const activeLocalSlug = ref(null);
watch(
    () => pickAwaitingLocal(unref(resultsList), unref(pageSlug)),
    async (job) => {
        if (!job || !isLocalComputeEnabled() || attemptedLocalJobs.has(job.slug) || trialSlugs.has(job.slug)) return;
        attemptedLocalJobs.add(job.slug);
        // Garde anti-rejoue : un résultat déjà livré dans CE navigateur
        // (refresh après complétion, quota posté en retard) ne repart pas.
        try {
            const { getLocalResult } = await import('~/composables/localResultsStore');
            if (await getLocalResult(job.slug)) return;
        } catch { /* store indisponible : on solve (comportement historique) */ }
        const { ensureJob } = await import('~/composables/localSolverRegistry');
        const { maxParallelLocalNests } = await import('~/utils/entitlementUi');
        const user = useNuxtData('user').value;
        activeLocalSlug.value = job.slug;
        ensureJob(job, {
            projectSlug: job.projectSlug || unref(pageSlug),
            reuseTerminal: trialSlugs.has(job.slug),
            maxConcurrent: maxParallelLocalNests(user),
        });
    },
    { immediate: true }
);
// Progression réactive : le registre continue de vivre même quand la page
// est démontée — en y revenant, l'état (frame live, compteur, phase zones)
// est déjà là, sans redémarrer le calcul.
watch(
    () => progressFor(unref(pageSlug)),
    async (p) => {
        // Do NOT wipe live on a missed beat (p null while SSE reconnects):
        // that unmounts LiveNestingView (v-if), drops the champion lock,
        // and the next mid-search frame paints as a new −X (constat:
        // compact 92 % → tas 85 %). Isolation clear is on pageSlug change.
        if (!p) return;
        localComputeError.value = p.phase === 'error'
            ? (p.error === 'memory_cap' ? 'memory_cap'
              : p.error === 'entity_limit' ? 'entity_limit'
              : p.error === 'geometry_missing' ? 'geometry_missing'
              : p.error === 'sheet_shape_missing' ? 'sheet_shape_missing'
              : p.error === 'sheet_shape_unreadable' ? 'sheet_shape_unreadable'
              : p.error === 'all_alternatives_invalid' ? 'all_alternatives_invalid'
              : p.error === 'cut_geometry_unverified' ? 'cut_geometry_unverified'
              : p.error === 'capacity_exceeded' ? 'capacity_exceeded'
              : p.error === 'item_geometry' ? 'item_geometry'
              : p.error === 'item_unplaceable' ? 'item_unplaceable'
              : p.error === 'part_too_large' ? 'part_too_large'
              : p.error === 'spacing_too_large' ? 'spacing_too_large'
              : p.error === 'max_fill_unlimited' ? 'max_fill_unlimited'
              : p.error === 'max_fill_invalid' ? 'max_fill_invalid'
              : p.error === 'max_fill_none' ? 'max_fill_none'
              : p.error === 'strip_height' ? 'strip_height'
              : p.error === 'edge_overhang_too_large' ? 'edge_overhang_too_large'
              : p.error === 'edge_too_large' ? 'edge_too_large'
              : p.error === 'edge_offset_failed' ? 'edge_offset_failed'
              : p.error === 'cancelled' ? null
              : 'crash')
            : null;
        localUnfit.value = p.phase === 'error' ? (p.unfit || null) : null;
        localGeom.value = p.phase === 'error' ? (p.geom || null) : null;
        localTooLarge.value = p.phase === 'error' ? (p.tooLarge || null) : null;
        localSpacingTooLarge.value = p.phase === 'error' ? (p.spacingTooLarge || null) : null;
        localEdgeDetail.value = p.phase === 'error' ? (p.edgeDetail || null) : null;
        if (p.phase === 'queued' || p.phase === 'running' || p.phase === 'finalizing') {
            if (!localComputeRunning.value) {
                localComputeRunning.value = true;
                localModeCtl.startTimer();
            }
        } else {
            localModeCtl.stopTimer();
            localComputeRunning.value = false;
        }
        localWalks.value = p.walks || 1;
        localEvals.value = p.evals ?? null;
        localMaxFill.value = p.maxFill ?? null;
        localHolesLive.value = p.holesLive === true;
        localZonePhase.value = p.zone ?? null;
        localLiveFrame.value = p.frame
            ? {
                slug: p.slug,
                itemMap: p.itemMap || [],
                liveLayout: p.frame,
            }
            : localLiveFrame.value;
        if (p.phase === 'done' && p.result?.liveLayout) {
            invalidateLocalRecords();
            localReveal.value = {
                slug: p.slug,
                itemMap: p.result.itemMap || p.itemMap || [],
                liveLayout: p.result.liveLayout,
                compute: { vcores: p.walks || 1 },
                progress: { evals: p.evals ?? null },
            };
        }
    },
    { deep: true, immediate: true }
);
const { getters: filesGetters, actions } = filesStore;
const params = computed(() => filesGetters.params);
const { setProjectFiles, setProjectName, nest, getProject, consumePendingLocalFiles, resetLastParams } = actions;
const filesCount = computed(() => filesGetters.filesCount);
// C06 : « 900 pièces · 2 fichiers » — les deux compteurs honnêtes.
const projectFilesCount = computed(() => (filesGetters.projectFiles || []).length);
// Formes des tôles importées, lues d'IndexedDB (voir le watcher plus bas) :
// { [shapeId]: { widthMm, heightMm, usableAreaMm2, perimeterMm } | null | SHAPE_UNREADABLE }.
// Absent = pas encore lu ; null = enregistrement absent ou inutilisable ; SHAPE_UNREADABLE =
// lecture refusée. Des nombres seulement, bruts : aucun suivi profond de Vue.
const shapeStats = shallowRef({});
const preflightSheets = computed(() => preflightSheetsOf(unref(projectSheets), unref(shapeStats), displayToMm));
// Distance au bord demandée (mm), ou null : champ vide, illisible, ou champ grisé
// (démo, fichier DWG, calcul navigateur coupé : la requête ne le porte pas, voir
// edgeBlock du store, même règle que le serveur).
const edgeRequestedMm = computed(() => {
    if (unref(filesGetters.edgeBlock) !== null) return null
    const n = edgeDistanceNumber(unref(params)?.edgeDistance)
    if (n === null) return null
    const edgeMm = displayToMm(n)
    // Un bord égal à l'espacement n'est pas un réglage : comme un champ vide
    // (ni option edge, ni contrôle propre au bord).
    const spaceMm = displayToMm(Number(String(unref(params)?.space ?? '0').replace(',', '.')) || 0)
    return edgeShiftMm(spaceMm, edgeMm) === 0 ? null : edgeMm
})
// Marge d'affichage (mm) d'une pièce qui dépasse du bord : vue live d'après les
// réglages en cours, aperçu d'un résultat d'après le record qui l'a produit.
const liveOverhangMm = computed(() => overhangMarginMm(unref(edgeRequestedMm)));
const stageResultMargin = computed(() => overhangMarginMm(unref(stageResult)?.localRecord?.requestedEdgeMm));
const preflightReport = computed(() => {
    // Remplissage maximum : l'estimation ne porte que sur les fiches fixes
    // (une fiche cochée n'a pas de quantité à estimer).
    const files = (projectFiles.value || []).filter((f) => f.ratio == null)
    if (!unref(filesCount) || !files.length) return null
    const model = unref(preflightSheets)
    // Tôle importée : pas un seul chiffre tant que sa forme n'est pas lue (en attente,
    // absente ou illisible). Sans tôle importée : les chiffres d'avant, inchangés.
    if (model.imported && model.state !== 'ready') return null
    const parts = preflightParts(files, model.imported)
    const p = unref(params)
    // Espacement du calcul : demandé + marge de courbes (0 pour des rectangles, un
    // espacement 0, ou une fiche de projet « cet appareil », qui n'a pas d'anneaux).
    const spaceMm = displayToMm(Number(String(p.space ?? '0').replace(',', '.')) || 0)
    const curveMargin = computeSpacingMargin(files.filter((f) => Number(f.count) > 0), spaceMm)
    // Bord réglé : même marge de courbes que l'espacement (elle s'ajoute aux deux).
    // Non réglé : l'appel d'avant, à trois arguments.
    const edgeMm = unref(edgeRequestedMm)
    const edge = edgeMm === null ? {} : { edge: edgeMm + curveMargin }
    const report = edgeMm === null
        ? capacityReport(parts, model.sheets, spaceMm + curveMargin)
        : capacityReport(parts, model.sheets, spaceMm + curveMargin, edge)
    // Tôle illimitée : « ≈ n tôles » remplit le stock d'abord ; sans elle, le
    // rapport tel quel.
    return stockFirstEstimate(report, parts, model.sheets, spaceMm + curveMargin, edge)
})
// Le chiffre « ≈ n tôles » : sans tôle importée toujours, comme avant ; avec une
// tôle importée seulement si la forme est lue et que le rapport existe.
const sheetCountFigure = computed(() => sheetFigure({
    imported: unref(preflightSheets).imported,
    state: unref(preflightSheets).state,
    report: unref(preflightReport),
}));
const hasSheetcamFile = computed(() => (projectFiles.value || []).some((f) => f.sheetcamJobName && Number(f.count) > 0));
// Tôle importée absente de ce navigateur : dit en clair, Nest grisé. (Une lecture
// REFUSÉE ne grise rien : le calcul relit et porte son propre message.)
const missingSheetNames = computed(() => unref(preflightSheets).missing);
// Remplissage maximum : les fiches cochées n'ont pas de quantité ; on dit les pièces
// fixes et le nombre de fiches cochées, jamais une somme de proportions.
const fixedPartsCount = computed(() => filesGetters.fixedPartsCount);
const partsBits = (nParts) => {
    if (!unref(maxFillOn)) return [tp('unit.part', nParts)];
    const fixed = Number(unref(fixedPartsCount)) || 0;
    return [...(fixed > 0 ? [tp('unit.part', fixed)] : []), tp('project.maxFillCards', Number(filesGetters.maxFillCount) || 0)];
};
const partsFilesLine = computed(() => {
    const nParts = unref(filesCount)
    if (!nParts) return ''
    // Lot J11-a (A3) : le compte de « fichiers » est celui des FICHIERS
    // DÉPOSÉS, pas des fiches — un `.job` à quatre sections reste UN
    // fichier déposé. Sur un projet local, on regroupe par `.job` ; les
    // fiches sans `.job` comptent pour leur fichier.
    const files = projectFiles.value || []
    const jobNames = new Set()
    let nFiles = 0
    for (const f of files) {
        if (f.sheetcamJobName) {
            if (!jobNames.has(f.sheetcamJobName)) { jobNames.add(f.sheetcamJobName); nFiles += 1 }
            continue
        }
        nFiles += 1
    }
    if (nFiles === files.length) return `${partsBits(nParts).join(' · ')} · ${tp('unit.file', nFiles)}`
    return `${partsBits(nParts).join(' · ')} · ${tp('unit.depositedFile', nFiles)}`
})
// U2 : carte pré-vol — réponse avant le calcul, recalculée à chaque réglage.
// Pluriel accordé ; l'aire est omise si inconnue (jamais « — m² »).
const preflightLine = computed(() => {
    const files = projectFiles.value || []
    const nParts = unref(filesCount)
    if (!nParts || !files.length) return ''
    const report = preflightReport.value
    const figure = unref(sheetCountFigure)
    const nSheets = figure.n
    // Lot J11-bis (R6) : le MÊME compte que l'en-tête — fichiers
    // DÉPOSÉS, pas fiches (un .job à N sections = 1 fichier déposé).
    const jobNames = new Set()
    let nFiles = 0
    for (const f of files) {
        if (f.sheetcamJobName) {
            if (!jobNames.has(f.sheetcamJobName)) { jobNames.add(f.sheetcamJobName); nFiles += 1 }
            continue
        }
        nFiles += 1
    }
    const bits = [
        ...partsBits(nParts),
        nFiles === files.length ? tp('unit.file', nFiles) : tp('unit.depositedFile', nFiles),
    ]
    if (report?.totalInflatedMm2 > 0) {
        bits.push(t('project.preflightArea', { area: fmtNumber(report.totalInflatedMm2 / 1e6, 2) }))
    }
    // Ni nombre de tôles ni densité tant que le chiffre n'est pas juste (forme
    // pas lue ou illisible). Sous remplissage maximum, le nombre de tôles est celui
    // qui est déclaré : aucune estimation.
    if (figure.show && !unref(maxFillOn)) {
        bits.push(tp('project.preflightSheets', nSheets))
        bits.push(t('project.preflightDensity', { pct: Math.round((REFERENCE_PACKING || 0.85) * 100) }))
    }
    return bits.join(' · ')
})
// Remplissage maximum : au moins une fiche cochée « Insérer le maximum de pièces ».
const maxFillOn = computed(() => Number(filesGetters.maxFillCount) > 0)
// Tôles déclarées (quantités saisies) : ce que le remplissage maximum remplit.
// Défini plus bas avec les tôles du projet ; lu seulement à l'affichage.
const declaredSheetCount = computed(() =>
    unref(computedSheets).reduce((sum, s) => sum + Math.max(0, Math.trunc(Number(s?.count)) || 0), 0))
const ctaHint = computed(() => {
    if (!unref(filesCount)) return ''
    // La tôle n'est pas estimée : le remplissage remplit toutes celles qui sont déclarées.
    if (unref(maxFillOn)) {
        return unref(declaredSheetCount) > 0 ? tp('project.maxFillLine', unref(declaredSheetCount)) : ''
    }
    const figure = unref(sheetCountFigure)
    if (!figure.show) return ''
    const n = figure.n
    const modeKey = PRIVACY_CHIP_KEY[privacyMode.value]
    const mode = modeKey ? t(modeKey) : ''
    return tp('nest.ctaHint', n, { mode })
})
const isNewParams = computed(() => filesGetters.isNewParams);
const nestRequestError = computed(() => filesGetters.nestRequestError);
// R-2 (audit 2026-08-31 §R-1) : erreur de soumission (409 concurrent_limit,
// 5xx…) autrement muette + verrou de double soumission pendant le POST.
const nestSubmitError = computed(() => filesGetters.nestError);
const nestBusy = computed(() => filesGetters.nestBusy);
watch(nestBusy, (busy) => {
    if (busy && !trialRunning.value) jobScroll.expectJob();
});
const localImportError = computed(() => filesGetters.localImportError);

// Lot J10-a : information de dépôt (zone d'exclusion Work/keepout).
const localImportNotice = computed(() => filesGetters.localImportNotice);
const localImportNoticeText = computed(() => {
    const key = localImportNotice.value;
    if (!key) return '';
    const { ambiguousNames, ...raw } = filesGetters.localImportNoticeParams || {};
    const params = Object.fromEntries(
        Object.entries(raw).map(([k, v]) => [k, typeof v === 'number' ? fmtNumber(v, 0) : v]),
    );
    const notice = t(key, params);
    return ambiguousNames ? `${notice} ${t('jobImport.ambiguousDrawings', { names: ambiguousNames })}` : notice;
});
// Lot J8-bis (point 22) : information de bascule « .job détecté → Cet
// appareil », posée par l'écran de création (sessionStorage), une fois.
const jobSwitchedInfo = ref(false);
// Lot 2a : un refus d'import peut porter des nombres (entités, budget) —
// formatés dans la locale (piège #24 : « 1 200 entités », pas « 1200 »).
const browserMessages = {
    'localImport.dwgRejected': 'files.importError.dwgMissing',
    'localImport.parseError': 'localImport.parseErrorDevice',
    'localImport.tooManyEntities': 'localImport.tooManyEntitiesDevice',
    'localImport.tooManyEntitiesAtLeast': 'localImport.tooManyEntitiesAtLeastDevice',
    'localImport.tooHeavy': 'localImport.tooHeavyDevice',
};
const localImportErrorText = computed(() => {
    const key = localImportError.value;
    if (!key) return '';
    // `filesGetters` est un proxy réactif : il DÉRÉFÉRENCE déjà les refs —
    // un `.value` ici rend undefined et le message affiche « {n} entités »
    // (constaté dans le navigateur avant correction).
    const raw = filesGetters.localImportErrorParams || {};
    const params = Object.fromEntries(
        Object.entries(raw).map(([k, v]) => [k, typeof v === 'number' ? fmtNumber(v, 0) : v]),
    );
    // Lot J6 : les raisons d'un refus de dessin arrivent en CODES stables
    // (sheetcamJobDrawing.*) — l'atelier lit « un contour ouvert », pas une
    // clé technique.
    if (Array.isArray(raw.reasonCodes) && raw.reasonCodes.length) {
        params.reasons = raw.reasonCodes.map((c) => t(c)).join(', ');
    }
    return t(browserOnly && Object.hasOwn(browserMessages, key) ? browserMessages[key] : key, params);
});
const demoQuotaReached = computed(() => filesGetters.demoQuotaReached);
const slug = pageSlug;
const apiPath = computed(() => API_ROUTES.PROJECT(unref(slug)));

// Shared read-only demo project: files are not editable, but quantities AND
// nesting settings are — the demo plays like a regular project. Only the
// compute profile (4 vcores, 90 s, 3 directions) and the monthly demo quota
// stay server-imposed. Route slug is the source of truth: [slug].vue is
// reused on SPA navigation, so a setup-time fetch of the demo must never
// keep isDemo true on the next project.
const isDemo = computed(() => unref(pageSlug) === DEMO_PROJECT_SLUG);
// J-090 : projet « 100 % privé » — fichiers en IndexedDB, jamais uploadés.
const isLocalProject = computed(() =>
    Boolean(filesGetters.projectLocal && filesGetters.projectSlug === unref(apiPath))
);
const { browserOnly } = computePolicy(useRuntimeConfig().public);
const serverArchive = computed(() => browserOnly && !isLocalProject.value);
const privacyMode = computed(() =>
    projectPrivacyMode(
        { local: isLocalProject.value, isDemo: isDemo.value },
        vaultEnabled.value,
    )
);
const privacyStatus = computed(() => {
    if (isDemo.value) return ''
    const key = PRIVACY_STATUS_KEY[privacyMode.value]
    return key ? t(key) : ''
});
const DEMO_LIMIT = DEMO_NESTING_LIMIT;
const user = computed(() => unref(authStore.getters.user) || {});
const demoRemaining = computed(() => Number(user.value.demoRemaining ?? DEMO_LIMIT));
const demoUnlimited = computed(() => Boolean(user.value.demoUnlimited));

// Pre-fill the demo settings (converted to the user's display unit) — only
// on the first visit of this page instance, so manual tweaks survive the
// live updates but a fresh visit starts from the curated defaults again.
const demoDefaultsApplied = ref(false);
const applyDemoDefaults = () => {
    // mm -> display unit, rounded for the input fields (the 0.001" precision
    // is a UI matter; canonical geometry stays mm server-side). The sheet is
    // a metric standard (1500×3000, X×Y): in inch mode, snap to the equivalent
    // US standard (120×60, the 5×10 ft pair, orientation preserved) instead
    // of an unreadable 118.11×59.055.
    const mmToDisp = (mm) => {
        const v = mmToDisplay(mm, unit.value);
        return unit.value === 'inch' ? String(Math.round(v * 1000) / 1000) : String(v);
    };
    const sheetDims = (sheet) =>
        equivalentSheetPreset(sheet.width, sheet.height, 'mm', unit.value) || {
            width: mmToDisp(sheet.width),
            height: mmToDisp(sheet.height),
        };
    // D'abord : range les réglages du projet quitté avant que la démo ne les écrase.
    // Ils ne vaudront que pour le chemin de la démo.
    actions.markCuratedDefaults(API_ROUTES.PROJECT(DEMO_PROJECT_SLUG));
    actions.updateParams({
        sheets: DEMO_SHEETS.map((sheet) => ({
            ...sheetDims(sheet),
            count: String(sheet.count),
        })),
        // B.4 : la démo règle les deux causes de l'espacement (kerf nul +
        // sécurité de DEMO_SPACE_MM) — espacement = 2 × kerf + sécurité, donc
        // l'effectif DEMO_SPACE_MM (2 mm) est reconstitué par updateKerfSafety,
        // pas écrit en dur.
        addOutShape: false,
        fillHoles: true,
        rotationCount: 4,
        // La démo n'hérite jamais d'une distance au bord laissée par un autre projet.
        edgeDistance: '',
    });
    actions.updateKerfSafety({ kerf: '0', safety: mmToDisp(DEMO_SPACE_MM) });
};
watch(isDemo, (val) => {
    if (val && unref(pageSlug) === DEMO_PROJECT_SLUG && !demoDefaultsApplied.value) {
        demoDefaultsApplied.value = true;
        applyDemoDefaults();
    }
}, { immediate: true });

const pageTitle = computed(() => {
    if (isDemo.value) return t('demo.projectName')
    if (filesGetters.projectSlug !== unref(apiPath)) return ''
    return filesGetters.projectName || t('project.files', { n: unref(filesCount) })
});

// La commande sauvegardée avec le dernier plan reste la référence, même
// après rechargement, annulation ou refus du calcul suivant.
const lastOrder = computed(() => isLocalProject.value
    ? latestOrderJob(resultsList.value, pageSlug.value)
    : null)
const orderChanged = computed(() => !!lastOrder.value && quantityChanged(lastOrder.value, filesGetters.requestBody))
const openLastOrder = () => {
    if (!lastOrder.value) return
    globalStore.actions.setModalResultData(lastOrder.value)
    resultDialog.value = true
}
const stageLive = computed(() => {
    if (unref(localComputeRunning) && unref(localLive)) return unref(localLive)
    return unref(liveResult) || (orderChanged.value ? null : unref(localReveal)) || null
});

// Le job entier est fini : sur l'appareil, plus aucun calcul en cours, le bouton
// est libéré (job du serveur reçu) ET le résultat reçu est ce que la scène
// affiche. Sur le serveur la vue se retire à la fin : ce signal peut ne jamais
// être vrai.
const stageJobDone = computed(() => liveJobDone({
    computeRunning: unref(localComputeRunning),
    jobPending: !!unref(runningJob) || !!unref(awaitingLocalJob),
    stage: unref(stageLive),
    reveal: unref(localReveal),
}));

// Résultat du dernier calcul serveur, tant que les réglages sont ceux qui l'ont
// produit : dès qu'on en change, la scène redevient « prête » (le bouton Nest
// est de nouveau actif, le résultat affiché ne serait plus celui des réglages).
const stageResult = computed(() => {
    if (unref(stageLive) || unref(isNewParams)) return null
    return pickFinishedServerJob(unref(resultsList), unref(pageSlug))
});
const stageResultLine = computed(() => {
    const job = unref(stageResult)
    if (!job) return ''
    const alt = job.alternatives?.[0]
    const sheetN = alt?.layoutCount || job.svgs.length
    const bits = []
    const pct = altDensityPctOf(alt)
    if (pct != null) bits.push(`${fmtPercent(pct)} ${t('result.densityShort')}`)
    bits.push(sheetN === 1 ? t('result.sheetCountOne') : t('result.sheetCount', { n: sheetN }))
    return bits.join(' · ')
});
const resultDialog = useResultDialog();
const openStageResult = () => {
    const job = unref(stageResult)
    if (!job) return
    globalStore.actions.setModalResultData(job)
    resultDialog.value = true
};

const stageHeading = computed(() => {
    if (unref(localComputeRunning)) return t('localCompute.title')
    if (unref(stageLive)) return t('live.title')
    if (unref(stageResult)) return t('live.finished')
    return t('live.ready')
});

// C10/C28 : ligne d'état du calcul local — « Recherche · 22 s · meilleur
// 55,4 % · 4 recherches en parallèle · arrêt automatique dès stagnation ».
const fmtElapsed = (sec) => {
    const n = Number(sec) || 0;
    if (n < 60) return `${n.toFixed(0)} s`;
    const min = Math.floor(n / 60);
    return `${min} min ${String(Math.floor(n % 60)).padStart(2, '0')}`;
};
// Pièces demandées au total (donné par le calcul local), ou null.
const localPartialTotal = computed(() => {
    const n = Number(unref(localLive)?.liveLayout?.requested);
    return Number.isFinite(n) && n > 0 ? n : null;
});
const bestDensityPct = computed(() => {
    // Pas de « meilleur X % » pour une disposition partielle (il manque des pièces).
    const frame = unref(localLive)?.liveLayout;
    if (isPartialBppFrame(frame)) return null;
    // Remplissage maximum : l'image courante est celle du dernier sens qui progresse,
    // pas forcément la meilleure ; la ligne des lots dit l'avancement (piège 7).
    if (frame?.lots != null) return null;
    const d = frame?.density;
    return (typeof d === 'number' && d > 0) ? d * 100 : null;
});
const statusLine = computed(() => {
    const score = unref(bestDensityPct);
    const n = Math.max(1, Number(unref(localWalks)) || 1);
    const time = fmtElapsed(unref(localElapsed));
    return score != null
        ? t('live.statusLine', { time, score: fmtPercent(score), n })
        : t('live.statusLine.noScore', { time, n });
});
// AA4/C28 : la vue live ne montre pas le remplissage des trous (il arrive
// au post-pass du résultat final) — le dire tant que le réglage est actif.
// Sauf au remplissage maximum quand tous les trous sont remplis par des
// gabarits : les images en direct les montrent déjà remplis.
const holesFillNote = computed(() => {
    if (unref(params)?.fillHoles === false || unref(localHolesLive)) return false;
    // Au remplissage maximum, attendre une image du calcul en cours : le
    // gabarit et son indicateur holesLive arrivent après la préparation.
    const currentFrame = progressFor(unref(pageSlug))?.frame;
    return !unref(maxFillOn) || (currentFrame?.items?.length ?? 0) > 0;
});

// Première tôle (vignette du résultat serveur, qui n'en montre qu'une).
const idleSheet = computed(() => {
    const s = unref(currentSheets)[0] || { width: 1000, height: 2000 }
    const w = Number(String(s.width).replace(',', '.')) || 1000
    const h = Number(String(s.height).replace(',', '.')) || 2000
    return { w, h }
});
// Scène au repos : un panneau par type de tôle (quantité > 0), taille et
// libellé arrondis comme la ligne des réglages (fmtLength, unité d'affichage).
const idlePanes = computed(() =>
    idlePaneModel(unref(projectSheets), {
        formatSize: (w, h) => `${fmtLength(displayToMm(w))} × ${fmtLength(displayToMm(h))}`,
    })
);

const projectFiles = computed(() => {
    if (filesGetters.projectSlug !== unref(apiPath)) return []
    return filesGetters.projectFiles || []
})
const currentSheets = computed(() => {
    const p = unref(params);
    if (Array.isArray(p.sheets) && p.sheets.length > 0) return p.sheets;
    // Legacy params shape (before multi-sheet).
    return [{ width: p.widthPlate ?? 0, height: p.heightPlate ?? 0 }];
})
// Les tôles telles que CE projet les lit : la quantité illimitée ne vaut que
// pour un projet « Cet appareil » (ailleurs la clé est ignorée).
const projectSheets = computed(() => sheetsForProject(unref(currentSheets), !unref(filesGetters.projectDemo)));
// Pour les contrôles et l'estimation : une tôle illimitée porte sa quantité
// effective, jamais la quantité saisie. Sans tôle illimitée : les mêmes lignes.
const computedSheets = computed(() => effectiveSheets(unref(projectSheets)));
// J2 : tôles importées au repos — la forme vient du navigateur (IndexedDB), pas
// des réglages (qui ne portent que shapeId, nom et boîte). Illisible ou absente :
// le panneau garde son rectangle. Une entrée par shapeId des panneaux affichés.
const idleShapes = ref({});
// Formes à relire : celles des panneaux dessinés (la scène en montre six au
// plus) ET de toute tôle importée qui servira (jusqu'à dix formats) : l'estimation
// a besoin des secondes aussi.
const shapeIdsWanted = computed(() => [...new Set([
    ...idlePanes.value.panes.map((p) => p.shapeId),
    ...unref(computedSheets).filter((s) => Math.trunc(Number(s?.count)) > 0).map((s) => s?.shapeId),
].filter((id) => typeof id === "string" && id))]);
// Relecture d'une forme dont la LECTURE a été refusée (IndexedDB fermée un instant) :
// une fois, environ une seconde plus tard, puis à chaque retour de la fenêtre au premier plan.
const shapeRetryTick = ref(0);
let shapeRetried = false;
let shapeRetryTimer = null;
let shapeBaseKey = "";
const retryUnreadableShapes = () => {
    if (Object.values(shapeStats.value).some((v) => v === SHAPE_UNREADABLE)) shapeRetryTick.value++;
};
onMounted(() => window.addEventListener("focus", retryUnreadableShapes));
onBeforeUnmount(() => {
    window.removeEventListener("focus", retryUnreadableShapes);
    clearTimeout(shapeRetryTimer);
});
watch(
    // La révision de forme (une retouche garde le même shapeId) fait relire le dessin.
    () => [shapeIdsWanted.value.join("|"), filesStore.getters.shapeRevision, shapeRetryTick.value].join("#"),
    async (fullKey) => {
        const [key, revisionKey] = fullKey.split("#");
        const baseKey = `${key}#${revisionKey}`;
        if (baseKey !== shapeBaseKey) {
            shapeBaseKey = baseKey;
            shapeRetried = false;
        }
        const revision = filesStore.getters.shapeRevision;
        const ids = [...new Set(key.split("|").filter(Boolean))];
        idleShapes.value = {};
        shapeStats.value = {};
        if (!ids.length || !import.meta.client) return;
        const { getSheet } = await import("~/composables/localSheetsStore");
        const loaded = {};
        // Les mêmes lectures servent l'estimation, trois états : lue ; absente ou
        // inutilisable (null) ; lecture refusée (SHAPE_UNREADABLE). Jamais la boîte des réglages.
        const stats = {};
        for (const id of ids) {
            stats[id] = null;
            let record;
            try {
                record = await getSheet(id);
            } catch {
                stats[id] = SHAPE_UNREADABLE;
                continue;
            }
            if (!record) continue;
            let shape;
            try {
                shape = engineBinShape(record);
            } catch {
                continue; // inutilisable : comme absente
            }
            stats[id] = markRaw(shapeStatsFromShape(shape));
            try {
                const paths = shapeToDrawPaths(displayShape(shape), shape.heightMm);
                if (paths) loaded[id] = { w: shape.widthMm, h: shape.heightMm, ...paths };
            } catch {
                // dessin impossible : rectangle au repos, l'estimation garde ses nombres
            }
        }
        // Obsolète si la liste des tôles a changé pendant la lecture.
        const now = shapeIdsWanted.value;
        if (revision !== filesStore.getters.shapeRevision) return; // retouchée pendant la lecture : la relecture suivante prend la main
        if (now.length === ids.length && now.every((id) => ids.includes(id))) {
            idleShapes.value = loaded;
            shapeStats.value = stats;
            if (!shapeRetried && Object.values(stats).includes(SHAPE_UNREADABLE)) {
                shapeRetried = true;
                clearTimeout(shapeRetryTimer);
                shapeRetryTimer = setTimeout(retryUnreadableShapes, 1000);
            }
        }
    },
    { immediate: true }
);
// Chaque pièce (un bloc = une pièce) doit tenir dans au moins une tôle avec
// quantité, dans un sens ou l'autre : la plus grande largeur et la plus grande
// hauteur de pièces différentes ne se posent pas ensemble sur une tôle.
// Fiches vues par les contrôles de tôle : une fiche cochée part avec au moins une
// pièce, quelle que soit sa quantité gardée.
const fitFiles = computed(() => (projectFiles.value || []).map((f) => (f.ratio != null && !(Number(f.count) > 0) ? { ...f, count: 1 } : f)))
const partFitsNoSheet = computed(() => firstPartFittingNoSheet({
    files: fitFiles.value,
    sheets: unref(computedSheets),
    toMm: displayToMm,
    rotationCount: unref(params)?.rotationCount,
    ...(unref(edgeRequestedMm) !== null ? { edgeMm: unref(edgeRequestedMm) } : {}),
}));
// Même contrôle SANS le bord : la pièce trop grande de toute façon est celle qu'il
// faut changer d'abord (comme le constructeur) ; le message « bord » ne vaut que
// si le bord est la cause. Sans bord réglé, c'est le même appel (même résultat).
const partFitsNoSheetPlain = computed(() => unref(edgeRequestedMm) === null
    ? partFitsNoSheet.value
    : firstPartFittingNoSheet({
        files: fitFiles.value,
        sheets: unref(computedSheets),
        toMm: displayToMm,
        rotationCount: unref(params)?.rotationCount,
    }));
const minSheetInfo = computed(() => minSheetCase(unref(edgeRequestedMm), partFitsNoSheet.value, partFitsNoSheetPlain.value));
// Le bord est la cause : le plus grand bord qui laisse tenir cette pièce (tôles
// rectangulaires seulement, un peu sous l'ajustement exact, marge de courbes
// ôtée comme le constructeur). Tôle importée : aucun chiffre.
const minSheetEdgeMax = computed(() => {
    const info = minSheetInfo.value
    if (!info?.edge || !info.part) return null
    const files = fitFiles.value.filter((f) => Number(f.count) > 0)
    const p = unref(params)
    const spaceMm = displayToMm(Number(String(p?.space ?? '0').replace(',', '.')) || 0)
    return maxEdgeForPartMm(info.part, { sheets: unref(computedSheets), toMm: displayToMm, marginMm: computeSpacingMargin(files, spaceMm) })
});
// Bord négatif : plafond de dépassement (voir partSheetFit.maxOverhangMm). Une
// pièce qui a moins de 1 % de matière sur la tôle est signalée au rapport.
const edgeOverhangMax = computed(() => {
    const e = unref(edgeRequestedMm)
    if (e === null || !(e < 0)) return null
    const max = Number(maxOverhangMm(fitFiles.value))
    if (!Number.isFinite(max)) return null
    // Plafond arrondi vers le bas à la précision affichée : jamais une valeur
    // annoncée que l'utilisateur ne pourrait pas retaper.
    const cap = floorLengthMm(max)
    return -e > cap + 1e-9 ? cap : null
})
const sizesIsAvailable = computed(() => partFitsNoSheet.value === null && unref(edgeOverhangMax) === null);
// Retry only the read denied for this route. Never replay the original
// navigation, its pending uploads or a request to start a calculation.
watch(useVaultUnlockRevision(), () => {
    if (pageSlug.value && filesGetters.vaultBlockedPath === apiPath.value) {
        return getProject(apiPath.value)
    }
})
// [slug].vue is reused across projects: load THIS slug on every change
// (home → new local project after visiting the demo used to keep marine files).
watch(pageSlug, async (s, prev, onCleanup) => {
    if (!s) return
    if (import.meta.client) onCleanup(() => actions.leaveProject(API_ROUTES.PROJECT(s)))
    if (prev && prev !== s) {
        localModeCtl.stopTimer()
        localComputeRunning.value = false
        localComputeError.value = null
        localUnfit.value = null
        localGeom.value = null
        localWalks.value = 1
        localEvals.value = null
        localHolesLive.value = false
        localZonePhase.value = null
        localLiveFrame.value = null
        localReveal.value = null
    }
    await getProject(
        API_ROUTES.PROJECT(s),
        import.meta.server ? { headers: projectReqHeaders } : {},
    )
    if (s !== unref(pageSlug)) return
    const pending = consumePendingLocalFiles()
    // Lot J8-e : les fichiers en attente se consomment dans les DEUX modes —
    // au-delà du premier lot, la création serveur reporte le reste ici, et
    // `addFiles` route par mode (serveur : envoi par lots automatiques).
    if (pending.length) {
        await actions.addFiles(pending, s)
    }
    // Lot J8-bis (point 22) : l'information de bascule posée par l'écran de
    // création survit à la navigation — affichée UNE fois, puis oubliée
    // (sessionStorage : rien de persistant, rien ne quitte la machine).
    try {
        if (sessionStorage.getItem('nestorcut-job-switched') === '1') {
            sessionStorage.removeItem('nestorcut-job-switched')
            jobSwitchedInfo.value = true
        }
    } catch { /* pas de session : pas d'info, pas de panne */ }
    trackEvent("page_view", {
        page: "project",
        projectSlug: s,
    })
}, { immediate: true })
const btnLabel = computed(() => {
    if (orderChanged.value) return maxFillOn.value
        ? t('order.reoptimizeMax')
        : tp('order.reoptimize', filesCount.value)
    // Une fiche cochée « Insérer le maximum de pièces » : on ne compte pas de pièces.
    if (unref(maxFillOn)) return t('settings.nestMax')
    return tp('settings.nestFiles', unref(filesCount))
})
// ---------------------------------------------------------------------------
// Z1 (vérif 2026-09-05) : bandeau « refus capacité » — leviers chiffrés du
// pré-contrôle + actions correctives. Sources : 422 de l'API (nestUnfit,
// aucun quota consommé) ou refus navigateur (localUnfit, job refundé).
// ---------------------------------------------------------------------------
const nestUnfit = computed(() => filesGetters.nestUnfit);
const capacityPanelEl = ref(null);
const capacityPanel = computed(() => {
    const unfit = (localComputeError.value === 'capacity_exceeded' && localUnfit.value)
        || unref(nestUnfit)
        || null;
    if (!unfit) return null;
    const p = unref(params);
    const spaceNum = Number(String(p.space ?? '0').replace(',', '.')) || 0;
    const kerfNum = Number(String(p.kerf ?? '0').replace(',', '.')) || 0;
    return capacityPanelModel(unfit, {
        sheets: unref(computedSheets),
        spaceMm: displayToMm(spaceNum),
        kerfMm: displayToMm(kerfNum),
        // Une seule source : le chiffre du bouton. Sans chiffre (forme pas lue ou
        // illisible), null : le panneau garde celui du refus. De même avec un `.job`
        // sur une tôle importée : la page ne connaît pas la réserve d'amorce.
        preflightSheets: unref(preflightSheets).imported && hasSheetcamFile.value
            ? null : unref(sheetCountFigure).panelSheets,
    });
});
// C04 : le panneau est ancré sous le bouton Nest — sur un petit viewport il
// peut quand même naître hors écran : on l'amène à l'écran une fois.
watch(capacityPanel, (v) => {
    if (!v) return;
    requestAnimationFrame(() => {
        capacityPanelEl.value?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    });
});
// D26 / d1 : palier COURANT pour l'information « Free : les 2 premières
// tôles ». `useNuxtData('user')` (cache réactif, AGENTS #30) prime sur le store
// auth, qui ne bouge qu'à setUser() : une souscription confirmée ailleurs
// (refreshNuxtData) retire l'information sans recharger. K et démo passent
// AVANT l'utilisateur (sheetDownloadState) — le contexte est explicite.
const config = useRuntimeConfig();
const { data: userData } = useNuxtData('user');
const downloadUser = computed(() => unref(userData) || unref(user));
const downloadState = computed(() => sheetDownloadState(unref(downloadUser), {
    paidPlansDisabled: config.public.paidPlansDisabled,
    projectSlug: unref(pageSlug),
}));

// Fichier de projet `.nestorcut` (note du coffre « Fichier de projet nestorcut ») :
// projets « Cet appareil » seulement (décision du 27/11), toutes les offres. Le
// fichier n'emporte ni résultat ni fichier de coupe : il ne débloque rien.
const canSaveProjectFile = computed(() =>
    isLocalProject.value && !isDemo.value && unref(projectFilesCount) > 0
);
const savingProjectFile = ref(false);
const projectFileError = ref('');
watch(pageSlug, () => { projectFileError.value = ''; });
const saveToFile = async () => {
    if (savingProjectFile.value) return;
    savingProjectFile.value = true;
    projectFileError.value = '';
    try {
        const { saveProjectFile } = await import('~/composables/projectFileClient');
        await saveProjectFile({
            slug: unref(pageSlug),
            title: unref(pageTitle),
            unit: unref(unit),
            appVersion: config.public.appVersion,
            settings: actions.projectFileSettings(),
        });
    } catch (err) {
        console.error('Project file save failed:', err);
        projectFileError.value = t('projectFile.error.save');
    } finally {
        savingProjectFile.value = false;
    }
};
const freeDownloadNoteText = computed(() =>
    t('nest.capacity.freeDownloadNote', { cap: FREE_DOWNLOAD_SHEET_CAP }));
// Sous le bouton Nest : pré-vol (tôles nécessaires estimées avant le calcul).
// Essai Free d'une tôle importée (20/11) : annoncé AVANT le calcul. La tôle
// importée porte un shapeId dans les réglages du projet ; sa note remplace
// celle des « 2 premières tôles » (qui ne dirait pas la vérité : ici aucun
// fichier n'est livré).
// Seulement une tôle importée qui SERVIRA : une quantité 0 est écartée du
// payload (localPayloadBuilder.js:1143-1145, pas de shapedSheets, donc pas de
// verrou à la sortie) — le job est ordinaire, aucune note.
const projectHasImportedSheet = computed(() => unref(computedSheets).some((s) => Boolean(s?.shapeId) && Number(s?.count) > 0));
const ctaImportedNote = computed(() =>
    importedSheetLockVisible(unref(downloadState), unref(projectHasImportedSheet))
        ? t('nest.importedSheetNote') : '');
const ctaFreeNote = computed(() =>
    !unref(ctaImportedNote) && freeDownloadNoteVisible(unref(downloadState), unref(maxFillOn)
        ? unref(declaredSheetCount)
        : (unref(sheetCountFigure).show ? unref(preflightReport)?.sheetsNeeded : undefined))
        ? unref(freeDownloadNoteText) : '');
// Pas de note Free dans le panneau de refus : rien n'est calculé ni livré, la
// limite de téléchargement ne concerne pas ce refus.
// D11 : « Ajouter environ k tôles et relancer » — ajoute k au premier format
// actif (le plan est calculé par capacityPanelModel), ferme le panneau, trace
// le clic, puis RELANCE : le bouton Nest respecte ses gardes (btnIsDisable).
const onCapacityAddSheet = async () => {
    const panel = unref(capacityPanel);
    const next = panel?.nextSheets;
    if (!next) return;
    trackEvent('capacity_add_sheets_click', {
        surface: 'project',
        k: String(panel.addSheets ?? 1),
        plan: hasPaidAccess(unref(downloadUser)) ? 'paid' : 'free',
    });
    actions.updateParams({ sheets: next });
    localComputeError.value = null;
    actions.dismissNestUnfit();
    // Laisser le temps aux calculs dérivés (isNewParams, pré-vol) de voir les
    // nouveaux réglages avant de relancer.
    await nextTick();
    startsNest();
};
// Réduction de l'espacement (logique inchangée) : rend true si les réglages
// ont été modifiés. Appelée par le bouton du panneau de la page ET par la
// demande posée depuis la fenêtre de résultat (useCapacityActionRequest).
const applyReduceSpacing = (mm) => {
    if (mm == null || !Number.isFinite(Number(mm))) return false;
    const p = unref(params);
    // B.4 : le levier réduit la SÉCURITÉ — le kerf décrit l'outil physique,
    // on n'y touche pas. Effectif cible = 2 × kerf + nouvelle sécurité (règle
    // du 13/09) ; si la cible ne permet pas les deux kerfs, le levier est
    // masqué en amont (capacityPanel), on ne fait rien ici.
    const kerfMm = displayToMm(Number(String(p.kerf ?? '0').replace(',', '.')) || 0);
    const patch = safetyPatchForTargetMm(kerfMm, Number(mm));
    if (!patch) return false;
    const disp = mmToDisplay(patch.safetyMm, unit.value);
    actions.updateKerfSafety({
        safety: unit.value === 'inch' ? String(Math.round(disp * 10000) / 10000) : String(disp),
    });
    return true;
};
const onCapacityReduceSpacing = () => {
    if (!applyReduceSpacing(unref(capacityPanel)?.reduceSpacingToMm)) return;
    localComputeError.value = null;
    actions.dismissNestUnfit();
};
// D11 : la fenêtre de résultat (UserResults) n'écrit AUCUN réglage — elle pose
// une demande, que seule la page du projet du job applique avec SES fonctions
// (ajout + relance ; réduction par updateKerfSafety, sans relance — comme les
// boutons du panneau de la page). [slug].vue est réutilisé entre projets
// (#47) : une demande pour un autre projet est laissée telle quelle.
const capacityActionRequest = useCapacityActionRequest();
watch(capacityActionRequest, async (req) => {
    if (!req || req.projectSlug !== unref(pageSlug)) return;
    capacityActionRequest.value = null;
    if (req.action === 'add_sheets') {
        if (!Array.isArray(req.nextSheets)) return;
        actions.updateParams({ sheets: req.nextSheets });
        localComputeError.value = null;
        actions.dismissNestUnfit();
        await nextTick();
        startsNest();
    } else if (req.action === 'reduce_spacing') {
        if (!applyReduceSpacing(Number(req.mm))) return;
        localComputeError.value = null;
        actions.dismissNestUnfit();
    }
});
// d6 (02/11) : le plafond Free de 2 tôles par job n'existe plus (O1) ; reste
// la borne TECHNIQUE (Σ count > MAX_SHEETS_PER_JOB), la même pour tous les
// paliers, démo comprise. Le SERVEUR la refuse à l'enqueue (400
// too_many_sheets, avant toute charge) — ceci n'est que le miroir UX.
const sheetCountTooHigh = computed(() => filesGetters.sheetCountTooHigh)
// Plus de formats que le serveur n'en prend (MAX_SHEET_FORMATS) : refusé avant
// le POST, jamais tronqué en silence.
const sheetFormatsTooMany = computed(() => filesGetters.sheetFormatsTooMany)
const trialBusy = computed(() => Boolean(nestBusy.value || runningJob.value || awaitingLocalJob.value || localComputeRunning.value))
const trialBlock = computed(() => {
    if (maxFillOn.value) return t('formatTrial.fixed')
    if (projectSheets.value.some(sheet => sheet.shapeId)) return t('formatTrial.rectangle')
    if (!filesCount.value) return t('project.needFiles')
    return nestRequestError.value ? t(nestRequestError.value) : ''
})
const missingTrial = ref(false)
const { results: trialResults, progress: trialProgress, running: trialRunning, start: startTrials, stop: stopTrials } = useFormatTrials({
    project: pageSlug, unit, request: () => filesGetters.requestBody,
    geometry: () => projectFiles.value.map(f => f.parts),
    disabled: () => trialBusy.value || trialBlock.value || !isLocalProject.value,
    submit: nest, attempted: trialSlugs,
    concurrency: () => maxParallelLocalNests(downloadUser.value),
    errorText: code => code === 'submission' ? t(nestSubmitError.value || 'nest.error.generic')
        : code === 'unverified' ? t('report.notVerified')
        : !code ? t('formatTrial.missing') : localModeCtl.mapError(code, { localOnly: true }),
})
watch(trialResults, () => { missingTrial.value = false })
const openTrial = slug => {
    const job = resultsList.value.find(item => item.slug === slug && belongsToProject(item, pageSlug.value))
    const trial = trialResults.value.find(row => row.slug === slug)
    if (!trial || !latestOrderJob([job], pageSlug.value) || !job.alternatives?.[trial.option]) {
        missingTrial.value = true
        return
    }
    missingTrial.value = false
    globalStore.actions.setModalResultData({ ...job, comparisonOption: trial.option })
    resultDialog.value = true
}
const btnIsDisable = computed(() => {
    if (trialRunning.value) return true
    if (serverArchive.value) return true
    return Boolean(unref(nestRequestError)) || unref(filesCount) < 1 || !unref(isNewParams) || !unref(resultsList) || !unref(sizesIsAvailable) || unref(missingSheetNames).length > 0 || unref(sheetFormatsTooMany) || unref(sheetCountTooHigh) || unref(nestBusy)
})
const addFiles = (files) => {
    jobScroll.expectImport()
    actions.addFiles(files, unref(slug))
}

// Les mesures portent sur la demande lancée ici, jamais sur une ancienne
// erreur du registre ni sur une commande modifiée pendant le calcul.
watch(pageSlug, () => { diagnosticAttempt.value = null })
watch([
    () => filesGetters.requestBody, () => filesGetters.shapeRevision,
    // Épingler les angles courants remplace aussi l'héritage, même si les
    // angles transmis à ce calcul restent les mêmes.
    () => projectFiles.value.map(f => [f.parts, f.rotation]),
], () => {
    if (diagnosticAttempt.value) diagnosticAttempt.value.edited = true
})

const placementFailure = computed(() => {
    if (!diagnosticAttempt.value || stalePlacementSlug.value || serverArchive.value || nestBusy.value || nestSubmitError.value) return null
    const progress = progressFor(pageSlug.value)
    if (progress?.phase !== 'error' || !progress.diagnostic) return null
    const diagnostic = progress.diagnostic
    const file = projectFiles.value.find(f => f.slug === diagnostic.slug)
    if (!file || file.expired) return null
    return {
        diagnostic,
        fileName: file.name || file.fileName,
        edgeLimit: progress.error === 'edge_too_large' ? progress.edgeDetail?.maxEdgeMm : null,
    }
})

// La suggestion élargit la liste de cette seule fiche, sans retirer les
// orientations déjà permises ni changer le réglage des autres pièces.
const rotationSuggestion = computed(() => {
    const d = placementFailure.value?.diagnostic
    const angle = d?.alternative?.angle
    if (!Number.isInteger(angle) || angle < 0 || angle >= 360 || d.kind === 'shape' || d.edge < 0) return null
    const index = projectFiles.value.findIndex(file => file.slug === d.slug)
    if (index < 0) return null
    const raw = projectFiles.value[index].rotation
    const current = raw == null ? buildRotationAngles(params.value?.rotationCount) : readPieceRotation(raw)
    if (!current || current.includes(angle)) return null
    return { index, slug: d.slug, value: JSON.stringify([...current, angle]) }
})

function applySuggestedRotation() {
    const suggestion = rotationSuggestion.value
    if (!suggestion) return
    actions.updateRotation(suggestion.value, suggestion.index)
    projectFilesEl.value?.revealFile(suggestion.slug)
}

const startsNest = () => {
    if (btnIsDisable.value) return;
    diagnosticAttempt.value = { previous: progressFor(pageSlug.value)?.slug, edited: false }
    nest(unref(slug));
}
</script>

<style lang="scss" scoped>
.content {
    text-align: left;

    &__head {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: var(--sp-2) var(--sp-4);
        margin-bottom: var(--sp-2);
    }

    &__heading {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-1) var(--sp-3);
        min-width: 0;
        flex: 1 1 16rem;
    }

    &__title {
        display: -webkit-box;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
        margin: 0;
        font-family: var(--font-display);
        font-size: var(--fs-22);
        font-weight: 600;
        line-height: var(--lh-title);
        color: var(--text);
        min-width: 0;
        overflow: hidden;
        overflow-wrap: anywhere;
    }

    &__privacy {
        margin: 0 0 16px;
        font-size: var(--fs-13);
        line-height: 1.45;
        color: var(--label-secondary);
        max-width: 42rem;
    }

    &__save {
        max-width: 100%;
        border: 1px solid var(--border-strong);
    }

    &__count {
        margin: 0;
        font-size: var(--fs-13);
        color: var(--text-2);
        flex-basis: 100%;
    }

    &__preflight {
        margin: 0 0 12px;
        padding: 10px 14px;
        font-size: var(--fs-13);
        line-height: 1.45;
        color: var(--label-secondary);
        background: var(--fill-tertiary);
        border-radius: var(--radius);
        font-variant-numeric: tabular-nums;
    }

    &__files {
        margin-bottom: 20px;
    }

    &__error {
        margin-top: 16px;
        padding: 12px;
        background-color: var(--error-background);
        border: solid 1px var(--error-border);
        color: var(--label-secondary);
        border-radius: var(--radius-l);
    }

    // Lot J8-bis : l'INFORMATION de bascule n'est pas une erreur — teinte
    // neutre-bleue, couleurs EXPLICITES lisibles sur les deux thèmes
    // (piège #21 : jamais les vars de thème seules pour un texte qui doit
    // rester lisible).
    // Lot J10-a : la variante AVERTISSEMENT de l'information (zone
    // d'exclusion) — ambre, distincte du neutre-bleu de la bascule.
    &__notice--warn {
        background-color: rgba(217, 119, 6, 0.10);
        border-color: rgba(217, 119, 6, 0.45);
    }

    &__notice {
        margin-top: 16px;
        padding: 12px;
        background-color: rgba(110, 168, 255, 0.10);
        border: solid 1px rgba(110, 168, 255, 0.45);
        color: var(--label-secondary);
        border-radius: var(--radius-l);
    }

}

// Z1 (vérif 2026-09-05) : bandeau refus capacité — leviers chiffrés +
// actions correctives (même famille visuelle que le bandeau unfit du
// modal ResultModal).
.capacity-panel {
    margin-top: 12px;
    padding: 14px 16px;
    background-color: var(--error-background);
    border: solid 1px var(--error-border);
    border-radius: var(--radius-l);
    max-width: 42rem;

    &__title {
        font-size: var(--fs-14);
        font-weight: 600;
        color: var(--label-primary);
    }

    &__levers {
        margin: 10px 0 0;
        padding-left: 18px;
        font-size: var(--fs-13);
        line-height: 1.6;
        color: var(--label-secondary);
    }

    &__refunded {
        margin: 4px 0 0;
        font-size: var(--fs-12);
        color: var(--label-tertiary);
    }

    &__floor {
        margin: 10px 0 0;
        font-size: var(--fs-13);
        line-height: 1.5;
        color: var(--label-secondary);
        font-style: italic;
    }

    &__actions {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        margin-top: 12px;
    }
}

.order-notice {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
    padding: var(--sp-2) var(--sp-3);
    margin-bottom: var(--sp-3);
    color: var(--label-primary);
    background: var(--info-bg);
    border-left: 3px solid var(--info);
    border-radius: var(--radius-s);
    font-size: var(--fs-13);
    line-height: 1.45;

    span { flex: 1 1 20rem; }
    button {
        min-height: 36px;
        color: var(--accent-primary);
        font-weight: 600;
        text-decoration: underline;
        cursor: pointer;
    }
}

.atelier {
    display: flex;
    flex-direction: column;
    gap: 20px;
    margin-bottom: 8px;

    @media (min-width: 900px) {
        display: grid;
        grid-template-columns: minmax(0, 1fr) 340px;
        gap: 24px;
        align-items: start;
    }

    &__params {
        display: flex;
        flex-direction: column;
        gap: 12px;
    }

    &__nest {
        width: 100%;

        :deep(.button) {
            width: 100%;
        }
    }

    // Bloc collant : dernier enfant de la page, donc collé en bas de l'écran
    // pendant tout le défilement (pièces, tôle, réglages), au repos en fin de
    // page. Sur PC il s'aligne sur la colonne des réglages.
    // Keep the normal action below the open comparison on narrow screens.
    .format-comparison[open] ~ &__cta {
        position: static;
        box-shadow: none;
    }

    &__cta {
        position: sticky;
        bottom: 0;
        z-index: 2;
        padding: 8px 0 10px;
        background: var(--background-primary);
        box-shadow: 0 -8px 12px -8px color-mix(in srgb, var(--label-primary) 14%, transparent);

        // Dès 900 px la barre n'est plus collante : collée en bas de l'écran,
        // elle recouvrait la dernière fiche de pièce (quantité, échelle).
        // Elle reste alignée sur la colonne des réglages, sous l'atelier.
        @media (min-width: 900px) {
            position: static;
            width: 340px;
            margin-left: auto;
            padding: 0 0 10px;
            box-shadow: none;
            background: transparent;
        }

        // Entre 480 et 1318 px le bouton « Support » est fixé en bas à droite.
        @media (min-width: 480px) and (max-width: 1318px) {
            padding-right: 104px;
        }
    }

    &__cta-hint {
        margin: 6px 0 0;
        font-size: var(--fs-12);
        color: var(--label-secondary);
        text-align: center;

        &--refusal {
            padding: 8px 10px;
            background-color: var(--error-background);
            border: solid 1px var(--error-border);
            border-radius: var(--radius-l);
            font-size: var(--fs-13);
            text-align: left;
        }
    }
}

.stage {
    min-width: 0;
    padding: var(--sp-4);
    border: 1px solid var(--border);
    border-radius: var(--radius-l);
    background: var(--surface);
    box-shadow: var(--shadow-s);

    &__head {
        margin-bottom: var(--sp-3);
        padding-inline-start: var(--sp-3);
        border-inline-start: 3px solid var(--accent);
    }

    &__title {
        margin: 0;
        font-size: var(--fs-16);
        font-weight: 600;
        line-height: var(--lh-title);
        color: var(--text);
    }

    &__meta {
        margin-left: 8px;
        font-size: var(--fs-12);
        font-weight: 500;
        color: var(--accent-primary);
        font-variant-numeric: tabular-nums;
    }

    &__status {
        margin: 6px 0 0;
        font-size: var(--fs-13);
        color: var(--label-secondary);
    }

    &__idle {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 8px;
    }

    &--live {
        min-height: 60vh;

        :deep(.live) {
            min-height: 60vh;
        }
    }

    &__done {
        display: flex;
        flex-direction: column;
        gap: var(--sp-3);
    }

    &__done-thumb {
        display: block;
        width: 100%;
        padding: 0;
        border: none;
        background: none;
        cursor: pointer;
    }

    &__done-line {
        margin: 0;
        font-size: var(--fs-14);
        font-weight: 600;
        color: var(--label-primary);
        font-variant-numeric: tabular-nums;
    }

    &__done-footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: var(--sp-2) var(--sp-3);
        padding-top: var(--sp-3);
        border-top: 1px solid var(--border);
    }

    &__done-open {
        max-width: 100%;
        border: 1px solid var(--border-strong);
    }

    &__panes {
        display: flex;
        align-items: flex-end;
        justify-content: center;
        gap: 12px;
        width: 100%;
    }

    &__pane {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 8px;
        min-width: 0;
        width: 100%;
    }

    // Plusieurs tôles : colonnes proportionnelles à la largeur affichée (même
    // échelle pour toutes) ; sur téléphone elles passent à la ligne, deux par ligne.
    // Plancher : la colonne d'une petite tôle ne devient pas plus étroite que
    // son étiquette (un disque de 500 mm à côté de deux tôles de 3 m).
    &__idle--multi &__pane {
        flex: var(--pane-w) 1 0;
        width: auto;
        min-width: 4.5rem;
    }

    // Deux lignes réservées : les tôles gardent leur ligne de base quand un
    // nom long passe à la ligne dans une colonne et pas dans l'autre.
    &__idle--multi &__dims {
        min-height: 2.6em;
    }

    &__idle--multi &__sheet {
        min-height: 0;
        max-height: none;
    }

    &__more {
        flex: none;
        align-self: center;
    }

    &__idle--multi &__more {
        min-height: 0;
    }

    @media (max-width: 640px) {
        &__idle--multi &__panes {
            flex-wrap: wrap;
        }

        &__idle--multi &__pane {
            flex: 1 1 42%;
        }
    }

    &__sheet {
        width: 100%;
        min-height: 280px;
        max-height: min(52vh, 560px);
        border: 1px solid var(--border);
        border-radius: var(--radius-l);
        background: var(--surface);
    }

    &__sheet-bg {
        fill: var(--surface);
        stroke: var(--accent);
        stroke-width: 1;
    }

    &__ready {
        margin: 4px 0 0;
        font-size: var(--fs-14);
        font-weight: 600;
        color: var(--label-primary);
    }

    // L'étiquette passe à la ligne au lieu d'être coupée : le nom complet reste
    // lisible sur un téléphone, où l'infobulle n'existe pas.
    &__dims {
        margin: 0;
        max-width: 100%;
        overflow-wrap: anywhere;
        text-align: center;
        line-height: 1.3;
        font-size: var(--fs-12);
        color: var(--label-tertiary);
        font-variant-numeric: tabular-nums;
    }
}

.demo-banner {
    margin: 0 0 16px;
    padding: 10px 16px;
    text-align: left;
    border: 1px solid color-mix(in srgb, var(--accent-primary) 35%, transparent);
    border-radius: var(--radius-l);
    background: color-mix(in srgb, var(--accent-primary) 7%, transparent);

    &__head {
        display: flex;
        align-items: center;
        gap: 10px;
        margin-bottom: 6px;
    }

    &__badge {
        padding: 2px 9px;
        border-radius: var(--radius-s);
        background: var(--accent-primary);
        color: var(--background-primary);
        font-size: var(--fs-12);
        font-weight: 800;
        text-transform: uppercase;
        letter-spacing: 0.04em;
    }

    &__name {
        font-weight: 700;
        color: var(--label-primary);
    }

    &__text {
        font-size: var(--fs-13);
        color: var(--label-secondary);
    }

    &__remaining {
        margin-top: 8px;
        font-size: var(--fs-13);
        font-weight: 600;
        color: var(--accent-primary);
    }
}

/* C01 (audit UX 2026-09-05) : annulation d'un calcul en cours depuis la
   vue live — même action que la carte résultat, discret sous la scène. */
.live-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 10px;
    align-self: flex-start;
}
.live-finish,
.live-cancel {
    padding: 6px 14px;
    font-size: var(--fs-13);
    font-weight: 600;
    font-family: inherit;
    color: var(--label-secondary);
    background: transparent;
    border: 1px solid var(--label-tertiary);
    border-radius: var(--radius-l);
    cursor: pointer;
    transition: color 0.15s ease, border-color 0.15s ease;

    &.live-finish {
        color: var(--accent-primary);
        border-color: currentColor;
        &:hover:not(:disabled) {
            background: color-mix(in srgb, var(--accent-primary) 10%, transparent);
        }
    }

    &.live-cancel:hover:not(:disabled) {
        color: var(--error-text);
        border-color: var(--error-text);
    }

    &:disabled {
        opacity: 0.6;
        cursor: default;
    }
}
</style>
