<!--
    U3 passe 1 (PLAN-UI-PRO §U3) - EXTRACTION PURE de ResultModal.vue.
    Aucun changement de rendu : les blocs de template sont deplaces tels
    quels et les styles qui les visent suivent. Toute la logique reste dans
    l'orchestrateur (ResultModal.vue) : ce composant recoit un objet unique
    et le re-expose sous les memes noms, pour que le template n'ait pas eu
    a etre reecrit. La refonte deux volets est la passe 2.
-->
<template>
    <div class="viewer">
            <div class="viewer__toolbar" data-testid="viewer-toolbar">
                <!-- Le pager de tole vit desormais DANS la barre d'outils de
                     la visionneuse, plus au-dessus du dialogue. -->
                <div
                    v-if="resultModalData.isMultiSheet && !isHaveError"
                    class="viewer__sheets list-sheets"
                >
                    <MainButton
                        :theme="themeType.secondary"
                        :icon="iconType.arrowPrev"
                        :isLabelShow=false
                        :size="sizeType.s"
                        trackingTag="result_part_prev"
                        data-testid="sheet-prev"
                        :isDisable="activePart === 0"
                        :label="t('result.prevSheet')"
                        class="controls__prev"
                        @click="$emit('part', activePart - 1)"
                    />
                    <span class="viewer__sheet-label" data-testid="sheet-label">
                        {{ t('result.sheet', { n: activePart + 1, total: currentDxfs.length }) }}
                    </span>
                    <!-- O2 (02/11) : tôle verrouillée d'un résultat utilisable
                         (D25). Le badge fait foi : l'infobulle de la Vue DXF
                         désactivée n'existe pas au tactile (D20). -->
                    <UiBadge
                        v-if="sheetUnlockOffered"
                        tone="accent"
                        dot
                        data-testid="sheet-locked-badge"
                    >{{ t('result.sheetLocked') }}</UiBadge>
                    <MainButton
                        :theme="themeType.secondary"
                        :icon="iconType.arrowNext"
                        :size="sizeType.s"
                        :isLabelShow=false
                        :isDisable="activePart === currentDxfs.length - 1"
                        trackingTag="result_part_next"
                        data-testid="sheet-next"
                        :label="t('result.nextSheet')"
                        class="controls__next"
                        @click="$emit('part', activePart + 1)"
                    />
                </div>
                <div class="viewer__spacer" />
                <MainButton
                    v-if="canZoom && !isFit"
                    :label="t('result.fitView')"
                    :size="sizeType.s"
                    :theme="themeType.secondary"
                    trackingTag="result_fit_view"
                    data-testid="viewer-fit"
                    class="viewer__fit"
                    @click="fitView"
                />
                <UiSegmented
                    v-if="hasColorPreview"
                    class="viewer__mode"
                    :model-value="viewMode"
                    :options="viewOptions"
                    :label="t('result.colorView') + ' / ' + t('result.dxfView')"
                    testid="view-mode"
                    @update:modelValue="selectViewMode"
                />
                <MainButton
                    v-if="!isHaveError"
                    :label="t('common.fullscreen')"
                    :size="sizeType.s"
                    :theme="themeType.secondary"
                    :isLabelShow="false"
                    :icon="iconType.fullscreen"
                    trackingTag="result_fullscreen"
                    data-testid="viewer-fullscreen"
                    class="viewer__fullscreen"
                    @click="updateFullScreen"
                />
            </div>
            <div
                ref="stageEl"
                class="modal__wrapper viewer__stage"
                :class="{ 'viewer__stage--zoomable': canZoom, 'viewer__stage--dragging': dragging }"
                data-testid="viewer-stage"
                @wheel="onWheel"
                @pointerdown="onPointerDown"
                @pointermove="onPointerMove"
                @pointerup="onPointerUp"
                @pointercancel="onPointerUp"
                @dblclick="fitView"
            >
                <LiveNestingView
                    v-if="isInProgress && resultModalData.liveLayout"
                    :result="resultModalData"
                    class="modal__live"
                />
                <div
                    v-else-if="isHaveError"
                    :class="placeholderClasses"
                    class="modal__placeholder"
                >
                    {{ t('result.failed') }}
                </div>
                <template v-else-if="resultModalData.isMultiSheet">
                    <SheetSvgPreview
                        v-if="showColorPreview"
                        :key="`svg-${activeAlt}-${activePart}`"
                        :src="currentSvgs[activePart]"
                        :width="previewSheet.w"
                        :height="previewSheet.h"
                        :origin="axesOrigin"
                        :gap-points="props.d.gapPoints"
                        :class="displayClasses"
                        :style="zoomStyle"
                        class="modal__display modal__svg-preview"
                    />
                    <!-- O2/D24 (02/11) : tôle verrouillée sans aperçu couleur
                         (cas hérité) — un texte, JAMAIS la Vue DXF (aucune
                         requête du DXF verrouillé). -->
                    <div
                        v-else-if="currentSheetLocked"
                        :class="placeholderClasses"
                        class="modal__placeholder modal__placeholder--locked"
                        data-testid="sheet-locked-placeholder"
                    >
                        {{ t('result.sheetLockedNoPreview') }}
                    </div>
                    <DxfViewerComponent
                        v-else
                        :key="`dxf-${activeAlt}-${activePart}-${isFullScreen}`"
                        :dxfUrl="currentDxfs[activePart]"
                        :isFullScreen="isFullScreen"
                        :class="displayClasses"
                        class="modal__display"
                    />
                    <!-- « Télécharger la tôle n » est secondaire : la fenêtre
                         multi-tôles porte toujours « Tout télécharger »
                         (volet du rapport), l'action principale. Deux boutons
                         pleins côte à côte ne disent plus laquelle choisir. -->
                    <!-- D21 : @pointerdown.stop — sinon setPointerCapture de
                         la scène peut avaler le clic. -->
                    <MainButton
                        class="modal__part-download"
                        v-if="resultModalData.isMultiSheet && !isLocal && !currentSheetLocked"
                        :href="currentDxfs[activePart]"
                        :label="t('result.downloadSheet', { n: activePart + 1 })"
                        tag="a"
                        :isDisable="isHaveError || isUnfit"
                        :size="sizeType.s"
                        :theme="themeType.secondary"
                        trackingTag="result_part_download"
                        @pointerdown.stop
                    />
                    <MainButton
                        class="modal__part-download"
                        v-if="resultModalData.isMultiSheet && isLocal && !currentSheetLocked"
                        :label="t('result.downloadSheet', { n: activePart + 1 })"
                        :isDisable="isHaveError || isUnfit"
                        :size="sizeType.s"
                        :theme="themeType.secondary"
                        trackingTag="result_part_download"
                        @pointerdown.stop
                        @click="downloadLocalSheet"
                    />
                    <!-- O2 (02/11) : sur une tôle verrouillée, le téléchargement
                         cède la place au déblocage (résultat utilisable, D25). -->
                    <MainButton
                        v-if="sheetUnlockOffered"
                        class="modal__part-download"
                        :label="checkoutChecking ? t('sub.return.activating') : t(viewGate.importedLock ? 'results.unlockImported' : 'results.unlockSheets', { n: viewGate.total })"
                        :icon="iconType.lock"
                        :isDisable="checkoutChecking"
                        :size="sizeType.s"
                        :theme="themeType.primary"
                        data-testid="sheet-unlock"
                        @pointerdown.stop
                        @click="$emit('unlock-sheets', 'modal_viewer')"
                    />
                </template>
                <SheetSvgPreview
                    v-else-if="showColorPreview"
                    :key="`svg-${activeAlt}-0`"
                    :src="currentSvgs[0]"
                    :width="previewSheet.w"
                    :height="previewSheet.h"
                    :origin="axesOrigin"
                    :gap-points="props.d.gapPoints"
                    :class="displayClasses"
                    :style="zoomStyle"
                    class="modal__display modal__svg-preview"
                />
                <!-- Filet : en mono-tôle la tôle 1 n'est jamais verrouillée,
                     mais la Vue DXF ne s'ouvre en aucun cas sur un nom
                     verrouillé. -->
                <div
                    v-else-if="currentSheetLocked"
                    :class="placeholderClasses"
                    class="modal__placeholder modal__placeholder--locked"
                    data-testid="sheet-locked-placeholder"
                >
                    {{ t('result.sheetLockedNoPreview') }}
                </div>
                <DxfViewerComponent
                    v-else
                    :key="`dxf-${activeAlt}-0-${isFullScreen}`"
                    :dxfUrl="currentDxfs[0]"
                    :isFullScreen="isFullScreen"
                    :class="displayClasses"
                    class="modal__display"
                />
            </div>
    </div>
</template>

<script setup>
import { iconType } from '~~/constants/icon.constants'
import { sizeType } from '~~/constants/size.constants'
import { themeType } from '~~/constants/theme.constants'

const props = defineProps({ d: { type: Object, required: true } })
const emit = defineEmits(['view-mode', 'toggle-fullscreen', 'download-sheet', 'part', 'unlock-sheets'])

const t = (...a) => props.d.t(...a)
const resultModalData = computed(() => props.d.resultModalData)
const isInProgress = computed(() => props.d.isInProgress)
const isHaveError = computed(() => props.d.isHaveError)
const isUnfit = computed(() => props.d.isUnfit)
const isLocal = computed(() => props.d.isLocal)
const isFullScreen = computed(() => props.d.isFullScreen)
const hasColorPreview = computed(() => props.d.hasColorPreview)
const showColorPreview = computed(() => props.d.showColorPreview)
const viewMode = computed(() => props.d.viewMode)
const currentSvgs = computed(() => props.d.currentSvgs)
const currentDxfs = computed(() => props.d.currentDxfs)
const activeAlt = computed(() => props.d.activeAlt)
const activePart = computed(() => props.d.activePart)
const previewSheet = computed(() => props.d.previewSheet)
// Zéro des fichiers choisi au téléchargement : le repère X/Y de l'aperçu couleur
// le suit (centre de la tôle ou coin bas-gauche, défaut).
const axesOrigin = computed(() => (props.d.origin === 'center' ? 'center' : 'corner'))
const displayClasses = computed(() => props.d.displayClasses)
const placeholderClasses = computed(() => props.d.placeholderClasses)
// O2 (02/11) : verrou de la tôle affichée (alternative affichée, d4).
const currentSheetLocked = computed(() => Boolean(props.d.currentSheetLocked))
const sheetUnlockOffered = computed(() => Boolean(props.d.sheetUnlockOffered))
const viewGate = computed(() => props.d.viewGate || { total: 0 })
const checkoutChecking = computed(() => Boolean(props.d.checkoutChecking))

// D20 : sur une tôle verrouillée, « Vue DXF » est désactivée (attribut +
// aria-disabled) ; l'infobulle n'est qu'un complément, le badge fait foi.
const viewOptions = computed(() => ([
    { value: 'color', label: t('result.colorView') },
    {
        value: 'dxf',
        label: t('result.dxfView'),
        disabled: unref(currentSheetLocked),
        hint: unref(currentSheetLocked) ? t('result.dxfViewLocked') : undefined,
    },
]))
const selectViewMode = (mode) => emit('view-mode', mode)

// ---------------------------------------------------------------------------
// U3 passe 3 : zoom molette + glisser sur l'apercu COULEUR (le mode DXF a
// deja la navigation de dxf-viewer). Borne x0,5 - x8 ; double-clic ou
// « Ajuster » remet a plat. Tant qu'on est ajuste, AUCUNE transformation
// n'est ecrite : le rendu par defaut reste exactement celui d'avant, donc
// le diff pixel du harnais reste comparable d'un build a l'autre.
// ---------------------------------------------------------------------------
const ZOOM_MIN = 0.5
const ZOOM_MAX = 8
const zoom = ref(1)
const panX = ref(0)
const panY = ref(0)
const dragging = ref(false)
const stageEl = ref(null)
let dragFrom = null

const canZoom = computed(() => Boolean(
    unref(showColorPreview) && !unref(isHaveError) && !unref(isInProgress),
))
const isFit = computed(() => zoom.value === 1 && panX.value === 0 && panY.value === 0)
const zoomStyle = computed(() => (unref(isFit)
    ? undefined
    : { transform: `translate(${panX.value}px, ${panY.value}px) scale(${zoom.value})` }))

const fitView = () => {
    zoom.value = 1
    panX.value = 0
    panY.value = 0
}
// Changer d'alternative, de tole ou de mode de vue rend le cadrage
// precedent sans objet.
watch([() => unref(activeAlt), () => unref(activePart), () => unref(viewMode)], fitView)
watch(() => props.d.gapPoints, (points) => { if (points) fitView() })

const onWheel = (event) => {
    if (!unref(canZoom)) return
    event.preventDefault()
    const el = stageEl.value
    if (!el) return
    const rect = el.getBoundingClientRect()
    // origine de la transformation = centre de la scene
    const mx = event.clientX - rect.left - rect.width / 2
    const my = event.clientY - rect.top - rect.height / 2
    const z0 = zoom.value
    const z1 = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z0 * Math.exp(-event.deltaY / 400)))
    if (z1 === z0) return
    // le point sous le curseur ne bouge pas
    const u = (mx - panX.value) / z0
    const v = (my - panY.value) / z0
    zoom.value = z1
    panX.value = mx - u * z1
    panY.value = my - v * z1
}

const onPointerDown = (event) => {
    if (!unref(canZoom) || event.button !== 0) return
    dragging.value = true
    dragFrom = { x: event.clientX, y: event.clientY, px: panX.value, py: panY.value }
    event.currentTarget.setPointerCapture?.(event.pointerId)
}
const onPointerMove = (event) => {
    if (!dragging.value || !dragFrom) return
    panX.value = dragFrom.px + (event.clientX - dragFrom.x)
    panY.value = dragFrom.py + (event.clientY - dragFrom.y)
}
const onPointerUp = (event) => {
    if (!dragging.value) return
    dragging.value = false
    dragFrom = null
    event.currentTarget?.releasePointerCapture?.(event.pointerId)
}
const updateFullScreen = () => emit('toggle-fullscreen')
const downloadLocalSheet = () => emit('download-sheet')
</script>

<style lang="scss" scoped>
/* U3 passe 2 : la visionneuse occupe son volet — barre d'outils en haut,
   scene qui prend le reste. Le bouton plein ecran est dans la barre, il ne
   flotte plus au-dessus du dessin. */
.viewer {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    min-height: 0;

    &__toolbar {
        display: flex;
        align-items: center;
        gap: var(--sp-2);
        flex-wrap: wrap;
        flex: 0 0 auto;
    }

    &__spacer {
        flex: 1 1 auto;
    }

    &__sheets {
        display: flex;
        align-items: center;
        gap: var(--sp-2);
    }

    &__sheet-label {
        font-size: var(--fs-13);
        font-weight: 600;
        color: var(--label-primary);
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
    }

    &__mode,
    &__fit {
        flex: 0 0 auto;
    }

    &__stage {
        flex: 1 1 auto;
        min-height: 0;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: var(--sp-2);
        border: 1px solid var(--separator-secondary);
        border-radius: var(--radius-l);
        background-color: var(--fill-tertiary);
        padding: var(--sp-3);
        overflow: hidden;

        /* U3 passe 3 : molette = zoom, glisser = deplacement. */
        &--zoomable {
            cursor: grab;
            touch-action: none;
        }

        &--dragging {
            cursor: grabbing;
            user-select: none;
        }
    }
}
.modal {
    &__wrapper {
        position: relative;
    }

    &__fullscreen {
        display: none;

        @media (min-width: 567px) {
            position: absolute;
            top: 8px;
            right: 8px;
            display: block;
        }
    }

    &__display {
        cursor: inherit;
    }

    // Colored sheet preview (server SVG, per-part colors): keeps its own
    // white CAD background, never upscaled beyond its box.
    &__svg-preview {
        object-fit: contain;
        background: var(--surface);
        border: 1px solid var(--border);
        border-radius: var(--radius-l);
    }

    /* U3 passe 2 : l'affichage suit la scene (le volet 2/3) au lieu de
       tailles fixes calculees sur le viewport. */
    &__display,
    &__placeholder {
        width: 100%;
        height: 100%;
        max-width: 100%;
        max-height: 100%;
        min-height: 240px;
    }

    &__placeholder {
        display: flex;
        align-items: center;
        justify-content: center;
        text-align: center;
        border-radius: var(--radius-l);
        background-color: var(--error-background);
        border: solid 1px var(--error-border);
        color: var(--label-primary);
    }

    /* O2 (02/11) : tôle verrouillée sans aperçu — information, pas erreur. */
    &__placeholder--locked {
        padding: var(--sp-3);
        background-color: var(--fill-tertiary);
        border-color: var(--separator-secondary);
        color: var(--label-secondary);
    }

    &__part-download {
        margin-left: auto;
        margin-right: auto;
        margin-top: 8px;
    }
}

</style>
