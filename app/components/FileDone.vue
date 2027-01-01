<template>
    <div class="file">
        <!-- D-PRV-10 : fichier expiré (géométrie purgée à 24 h) — compteur
             et preview masqués, réimport nécessaire pour renester. -->
        <template v-if="file.expired">
            <div class="file__display file__placeholder" :title="t('files.expired')" />
            <p class="file__name" :title="file.name">
                {{ file.name }}
            </p>
            <p class="file__expired">{{ t('files.expired') }}</p>
        </template>
        <template v-else>
            <SvgDisplay :size="sizeType.s" :src="file.svgUrl" class="file__display" preserve-colors />
            <FileParts @click="openModal()" :parts="file.parts" :block="file.block" class="file__parts" />
            <p class="file__name" :title="file.name">
                {{ file.name }}
            </p>
            <details v-if="file.dxfLayers?.length" class="file__layers" data-testid="dxf-layers-summary">
                <summary>{{ layerText.title }} · {{ file.dxfLayers.length }}</summary>
                <p v-for="layer of file.dxfLayers" :key="layer.name">
                    <bdi>{{ layer.name }}</bdi> · {{ layerText[layer.role] }} → <bdi>{{ layer.output || layerText.excluded }}</bdi>
                </p>
            </details>
            <!-- Lot J8-c : provenance compacte pour une fiche issue d'un
                 `.job` — une puce « .job » et, en ligne secondaire, le NOM
                 DU FICHIER DÉPOSÉ. Le titre reste le nom du DESSIN (celui
                 que SheetCam rouvrira dans le `.job` rendu) : l'atelier voit
                 d'un coup d'œil quelle fiche vient de quel `.job` quand il
                 en dépose cinq d'un coup. Une fiche DXF ordinaire n'a ni
                 puce ni ligne — sa carte est inchangée. -->
            <p v-if="file.source === 'job'" class="file__origin" data-testid="file-job-origin">
                <!-- Lot J11-bis (R3) : l'aperçu des amorces (vignette
                     enrichie d'une fiche .job) porte SON badge du registre. -->
                <NewBadge feature="lead-preview" />
                <span class="file__job-chip">.job</span>
                <span v-if="file.sheetcamJobName" class="file__origin-name" :title="file.sheetcamJobName">{{ file.sheetcamJobName }}</span>
            </p>
            <!-- Lot 2c : UNE ligne de constats sous le nom (perte de matière,
                 unité supposée, tracés ouverts). Rien à dire ⇒ rien affiché :
                 pas de « 0 avertissement », pas de pastille verte. -->
            <p
                v-if="findingLine"
                :class="`file__findings--${findingLine.level}`"
                :title="t('import.findingsTitle')"
                class="file__findings"
                @click="openModal()"
            >
                {{ findingLine.line }}
            </p>
            <!-- Remplissage maximum : cochée, la proportion REMPLACE la quantité
                 (grisée, gardée, elle revient en décochant). -->
            <div :class="['file__counter', 'counter', { 'counter--off': maxFillOn }]">
                <span class="counter__label" data-testid="file-quantity-label">{{ t('file.quantityLabel') }}</span>
                <MainButton :size="sizeType.s" :icon="iconType.minus" :isDisable="file.count < 1 || maxFillOn" :isLabelShow="false"
                    trackingTag="file_decrement" @click="decrement(fileIndex, $event)" :label="t('file.decrement')" class="counter__btn" />
                <input
                    type="number"
                    v-model="count"
                    min="0"
                    max="999"
                    class="counter__value"
                    :disabled="maxFillOn"
                    :aria-label="t('file.quantity', { name: file.name })"
                    @blur="onCountBlur"
                />
                <MainButton :size="sizeType.s" :icon="iconType.plus" :isLabelShow="false" :isDisable="file.count >= 999 || maxFillOn"
                    trackingTag="file_increment" @click="increment(fileIndex, $event)" :label="t('file.increment')" class="counter__btn" />
            </div>
            <PieceRotationButton
                v-if="rotationCount != null && !file.expired"
                :file="file"
                :rotation-count="rotationCount"
                @click="emit('rotate', file)"
            />
            <div v-if="canEdit" class="file__maxfill">
                <label :class="['file__maxfill-check', { 'file__maxfill-check--off': maxFillDisabled }]" data-testid="file-max-fill">
                    <input
                        type="checkbox"
                        :checked="maxFillOn"
                        :disabled="maxFillDisabled"
                        :aria-label="t('file.maxFillAria', { name: file.name })"
                        :aria-describedby="maxFillReason ? reasonId : undefined"
                        @change="onToggleMaxFill($event.target.checked)"
                    />
                    <span>{{ t('file.maxFill') }}</span>
                </label>
                <label v-if="maxFillOn && maxFillCount >= 2" class="file__ratio" data-testid="file-ratio">
                    <span class="counter__label" :title="t('file.ratioHint')">{{ t('file.ratioLabel') }}</span>
                    <input
                        type="number"
                        min="1"
                        max="999"
                        step="1"
                        class="counter__value file__ratio-value"
                        :value="file.ratio"
                        :aria-label="t('file.ratio', { name: file.name })"
                        :title="t('file.ratioHint')"
                        @input="updateRatio($event.target.value, fileIndex)"
                    />
                </label>
                <label v-if="maxFillOn && maxFillCount >= 2 && !exactFill" class="file__ratio" data-testid="file-priority">
                    <span class="counter__label" :title="t('file.priorityHint')">{{ t('file.priorityLabel') }}</span>
                    <select class="counter__value" :value="file.maxFillPriority ?? ''"
                        :aria-label="t('file.priority', { name: file.name })" :title="t('file.priorityHint')"
                        @change="updateMaxFillPriority($event.target.value, fileIndex)">
                        <option value="">{{ t('file.priorityDefault') }}</option>
                        <option v-for="rank in priorityOptions" :key="rank" :value="rank">{{ rank }}</option>
                    </select>
                </label>
                <p v-if="maxFillReason" :id="reasonId" :class="['file__maxfill-reason', { 'file__maxfill-reason--sr': !reasonVisible }]" data-testid="file-max-fill-reason">
                    {{ maxFillReason }}
                </p>
            </div>
            <!-- Lot E4-b/E4-c : les actions d'import avancé vivent SUR LA
                 FICHE — « Échelle » (et sa réinitialisation quand un facteur
                 est appliqué), « Éclater » pour un dessin multi-pièces.
                 z-index au-dessus de `file__area` (l'overlay qui ouvre le
                 détail), comme le compteur. -->
            <div v-if="canEdit" class="file__actions">
                <MainButton
                    :size="sizeType.s"
                    :label="t('files.scaleAction')"
                    :theme="themeType.secondary"
                    trackingTag="file_scale"
                    data-testid="file-scale"
                    class="file__action"
                    @click="$emit('scale')"
                />
                <MainButton
                    v-if="file.importScaleApplied"
                    :size="sizeType.s"
                    :label="t('files.resetScaleAction')"
                    :theme="themeType.secondary"
                    trackingTag="file_scale_reset"
                    data-testid="file-scale-reset"
                    class="file__action"
                    @click="$emit('resetScale')"
                />
                <MainButton
                    v-if="(file.parts || []).length > 1"
                    :size="sizeType.s"
                    :label="t('files.explodeAction')"
                    :theme="themeType.secondary"
                    trackingTag="file_explode"
                    data-testid="file-explode"
                    class="file__action"
                    @click="$emit('explode')"
                />
            </div>
            <div @click="openModal()" class="file__area" />
        </template>
    </div>
</template>
<script setup>
import { usePanelFiles } from '~/utils/projectWorkspace'
const projectFilesStore = usePanelFiles(filesStore)
import { sizeType } from '~~/constants/size.constants'
import { iconType } from '~~/constants/icon.constants'
import { themeType } from '~~/constants/theme.constants'
import { composeCardLine } from '~/composables/importFindings'
import { trackEvent } from '~/utils/track'
import { useId, unref } from 'vue'
import { dxfLayerText } from '~/utils/dxfLayerText'

const { t, fmtNumber, locale } = useLocale()
const layerText = computed(() => dxfLayerText(unref(locale)))

const props = defineProps({
    file: {
        type: Object,
        required: true,
    },
    fileIndex: {
        type: Number,
        required: true,
    },
    rotationCount: { type: [Number, String], default: null },
    // Lot E4-b/E4-c : sans les actions (projet démo, lecture seule).
    canEdit: {
        type: Boolean,
        default: true,
    },
    // La raison de la case grisée est dite en clair sur cette carte seulement (choisie par la liste).
    showReason: {
        type: Boolean,
        default: true,
    },
})

const count = computed({
    get: () => props.file.count,
    set: value => updateCount(value, props.fileIndex),
});

// Remplissage maximum : la case est grisée (avec sa raison dite en clair) quand le
// projet ne la permet pas ; une fiche déjà cochée peut toujours être décochée.
const reasonId = useId()
const maxFillOn = computed(() => props.file.ratio != null)
const maxFillBlock = computed(() => unref(projectFilesStore.getters.maxFillBlock))
const maxFillCount = computed(() => unref(projectFilesStore.getters.maxFillCount))
const exactFill = computed(() => unref(projectFilesStore.getters.params)?.maxFillExact === true)
const priorityOptions = computed(() => {
    const ranks = Array.from({ length: Math.min(999, maxFillCount.value) }, (_, i) => i + 1)
    if (props.file.maxFillPriority > ranks.length) ranks.push(props.file.maxFillPriority)
    return ranks
})
const maxFillDisabled = computed(() => !maxFillOn.value && maxFillBlock.value !== null)
const maxFillReason = computed(() => {
    if (maxFillOn.value || maxFillBlock.value === null) return ''
    return maxFillBlock.value === 'unlimited' ? t('file.maxFillUnlimited') : t('file.maxFillLocalOnly')
})
// La raison est la même sur toutes les cartes : lisible sur celle que la liste désigne,
// gardée (hors écran) sur les autres pour l'aria-describedby de leur case.
const reasonVisible = computed(() => props.showReason)
const onToggleMaxFill = (checked) => {
    trackEvent('click_file_max_fill')
    toggleMaxFill(props.fileIndex, checked)
}

// Lot 2c : la ligne de constats, composée par les règles du §4 du
// catalogue (gravité d'abord, trois fragments au plus, « et N autres »).
const findingLine = computed(() =>
    composeCardLine(props.file.findings, t, (v) => fmtNumber(v, 0), (v) => fmtNumber(v, 2)),
)

const emit = defineEmits(['openModal', 'scale', 'resetScale', 'explode', 'rotate'])

const { actions } = projectFilesStore
const { increment, decrement, updateCount, toggleMaxFill, updateRatio, updateMaxFillPriority } = actions

const openModal = () => {
    emit('openModal')
}
</script>

<style lang="scss" scoped>
.file {
    display: flex;
    flex-wrap: wrap;
    position: relative;
    $self: &;
    padding: 12px;
    border-radius: var(--radius-l);
    border: 1px solid var(--separator-secondary);
    box-shadow:
        0 1px 2px color-mix(in srgb, var(--label-primary) 4%, transparent),
        0 4px 12px color-mix(in srgb, var(--label-primary) 5%, transparent);
    transition: border-color 0.3s;

    &__parts {
        width: calc(100% - 80px);
        margin-left: 12px;
        height: 64px;
        position: relative;
        z-index: 1;
    }

    &__display {
        width: 64px;
        height: 64px;
    }

    &__findings {
        flex-basis: 100%;
        margin-top: 4px;
        font-size: var(--fs-12);
        cursor: pointer;
        color: var(--label-secondary);

        &--attention {
            color: var(--warning-text, #B45309);
        }
    }
    &__name {
        width: 100%;
        margin-top: 10px;
        margin-bottom: 10px;
        color: var(--label-secondary);
        transition: color 0.3s;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    // Lot J8-c : ligne de provenance `.job` — puce + nom du fichier déposé.
    // Couleurs EXPLICITES (piège #21 : jamais les vars de thème seules pour
    // un texte qui doit rester lisible) : le fond de puce garde une teinte
    // bleue translucide qui passe sur les deux thèmes.
    &__origin {
        width: 100%;
        margin-top: -4px;
        margin-bottom: 8px;
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
        font-size: var(--fs-12);
    }

    &__layers {
        width: 100%;
        min-width: 0;
        z-index: 1;
        margin: -4px 0 8px;
        font-size: var(--fs-12);
        overflow-wrap: anywhere;
        color: var(--text-2);
        summary { color: var(--accent); cursor: pointer; font-weight: 600; }
        p { margin-top: 4px; }
    }

    &__job-chip {
        flex: none;
        padding: 1px 6px;
        border-radius: 4px;
        font-weight: 600;
        color: #6ea8ff;
        background: rgba(110, 168, 255, 0.14);
        border: 1px solid rgba(110, 168, 255, 0.45);
    }

    &__origin-name {
        color: var(--label-tertiary);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    &__btn {
        opacity: 0;
        position: absolute;
        top: 8px;
        right: 8px;
        transition: opacity 0.3s;
    }

    &__area {
        position: absolute;
        top: 0;
        right: 0;
        bottom: 0;
        left: 0;
        cursor: pointer;
    }

    &__placeholder {
        display: flex;
        align-items: center;
        justify-content: center;
        border-radius: var(--radius);
        background-color: var(--fill-tertiary, rgba(127, 127, 127, 0.12));
        color: var(--label-tertiary);
        font-size: var(--fs-12);
        text-align: center;
        padding: 4px;
    }

    &__expired {
        width: 100%;
        margin-top: 8px;
        font-size: var(--fs-12);
        color: var(--label-tertiary);
    }

    &__counter {
        position: relative;
        z-index: 1;
        margin-right: 8px;
    }

    // Remplissage maximum : sous le compteur, au-dessus du calque qui ouvre le
    // détail (comme le compteur).
    &__maxfill {
        position: relative;
        z-index: 1;
        width: 100%;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px 12px;
        margin-top: 10px;
    }

    &__maxfill-check {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: var(--fs-12);
        color: var(--label-secondary);
        cursor: pointer;

        &--off {
            opacity: 0.55;
            cursor: not-allowed;
        }
    }

    &__maxfill-reason {
        flex-basis: 100%;
        margin: 0;
        font-size: var(--fs-12);
        color: var(--label-tertiary);
    }

    &__maxfill-reason--sr {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip: rect(0 0 0 0);
        white-space: nowrap;
    }

    &__ratio {
        display: inline-flex;
        align-items: center;
    }

    &__ratio-value {
        margin-left: 4px;
        margin-right: 0;
        width: 48px;
    }

    &__actions {
        position: relative;
        z-index: 1;
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin-top: 10px;
    }

    &__action {
        padding: 2px 8px;
        font-size: var(--fs-12);
    }

    @media (hover: hover) {
        &:hover {
            border-color: var(--separator-primary);

            #{$self}__name {
                color: var(--label-primary);
            }

            #{$self}__btn {
                opacity: 1;
            }
        }
    }
}

.counter {
    display: flex;
    align-items: center;

    // Quantité grisée par une fiche cochée « Insérer le maximum de pièces ».
    &--off {
        opacity: 0.5;
    }

    &__label {
        margin-right: 8px;
        font-size: var(--fs-12);
        color: var(--label-secondary);
    }

    &__value {
        padding-left: 4px;
        padding-right: 4px;
        color: var(--label-secondary);
        margin-left: 8px;
        margin-right: 8px;
        text-align: center;
        width: 36px;
        height: 30px;
        border: solid 1px var(--separator-secondary);
        border-radius: var(--radius);
        color: var(--accent-primary);
        outline: none;
        background-color: transparent;
        font-family: $sf_mono;

        &::-webkit-outer-spin-button,
        &::-webkit-inner-spin-button {
            -webkit-appearance: none;
            margin: 0;
        }

        -moz-appearance: textfield;
    }
}
</style>
