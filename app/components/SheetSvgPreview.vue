<template>
    <!-- U1 passe 2 (a11y) : miniature DÉCORATIVE — les données de la carte
         (densité, tôles, état) portent l'information ; le SVG est masqué
         aux lecteurs d'écran au lieu d'un rôle img sans nom. -->
    <svg
        v-if="w && h"
        :viewBox="viewBox"
        class="sheet-preview"
        preserveAspectRatio="xMidYMid meet"
        aria-hidden="true"
    >
        <g :transform="transform">
            <image
                :href="imageSrc"
                :x="-m"
                :y="-m"
                :width="w + 2 * m"
                :height="h + 2 * m"
                preserveAspectRatio="none"
            />
        </g>
        <SheetAxes :width="w" :height="h" :origin="origin" />
        <g v-if="gap" data-testid="gap-marker" pointer-events="none" fill="none">
            <g v-for="(color, i) in ['#fff', '#a70057']" :key="color" :stroke="color"
               :stroke-width="i ? 2 : 5" stroke-linecap="round">
                <line :x1="gap.a[0]" :y1="gap.a[1]" :x2="gap.b[0]" :y2="gap.b[1]" vector-effect="non-scaling-stroke" />
                <circle :cx="gap.x" :cy="gap.y" :r="gap.radius" vector-effect="non-scaling-stroke" />
            </g>
        </g>
    </svg>
    <img
        v-else
        :src="previewSrc"
        class="sheet-preview sheet-preview--raw"
        alt=""
    />
</template>

<script setup>
import { engineToDisplay, sheetDisplaySize, sheetLandscapeTransform } from '~/utils/sheetView'
import { overhangMarginMm, viewBoxWithMargin, widenSvgDataUri } from '~/utils/overhangView'

const props = defineProps({
    src: { type: String, required: true },
    width: { type: Number, default: 0 },
    height: { type: Number, default: 0 },
    // Zéro des fichiers livrés, pour le repère X/Y : 'corner' (défaut) | 'center'.
    origin: { type: String, default: 'corner' },
    gapPoints: { type: Array, default: null },
    // Marge d'affichage (mm) autour de la tôle pour une pièce qui dépasse du bord
    // (distance au bord négative). null = la lire sur le résultat ouvert ; 0 = aucune.
    margin: { type: Number, default: null },
})

const w = computed(() => Number(props.width) || 0)
const h = computed(() => Number(props.height) || 0)
// Résultat « Cet appareil » : le record garde la distance au bord demandée.
const m = computed(() => {
    if (props.margin !== null) return Math.max(0, Number(props.margin) || 0)
    return overhangMarginMm(globalStore.getters.resultModalData?.localRecord?.requestedEdgeMm)
})
// Un aperçu refusé pendant le verrouillage reste en erreur dans le navigateur.
// Seul un déverrouillage réussi relance la lecture des SVG d’archive.
const unlockRevision = useVaultUnlockRevision()
const previewSrc = computed(() => {
    const src = props.src
    if (!src?.startsWith('/api/files/result/svg/') || !unlockRevision.value) return src
    return src + (src.includes('?') ? '&' : '?') + 'rev=' + unlockRevision.value
})
const imageSrc = computed(() => widenSvgDataUri(previewSrc.value, m.value))
const viewBox = computed(() => {
    const { viewW, viewH } = sheetDisplaySize(w.value, h.value)
    return viewBoxWithMargin(viewW, viewH, m.value)
})
const transform = computed(() => sheetLandscapeTransform(w.value, h.value))
const gap = computed(() => {
    if (!props.gapPoints) return null
    const [a, b] = props.gapPoints.map(([x, y]) => engineToDisplay(x, y, w.value, h.value))
    return {
        a, b, x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2,
        radius: Math.hypot(a[0] - b[0], a[1] - b[1]) / 2 + Math.max(w.value, h.value) * 0.016,
    }
})
</script>

<style scoped>
.sheet-preview {
    display: block;
    width: 100%;
    height: 100%;
    background: var(--surface);
}
.sheet-preview--raw {
    object-fit: contain;
}
</style>
