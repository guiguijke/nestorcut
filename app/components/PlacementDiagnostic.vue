<template>
    <section class="placement" data-testid="placement-diagnostic" :data-kind="d.kind">
        <div role="alert">
            <h3>{{ t('placement.' + d.kind) }}</h3>
            <p class="placement__name">
                <bdi>{{ fileName }}</bdi> · {{ d.block ? t('placement.block') : t('placement.part', { n: d.part + 1 }) }}
            </p>
        </div>

        <div class="placement__body">
            <!-- The rotated envelope is not a cut preview. No rectangular
                 drawing for a shaped sheet or an intentional overhang. -->
            <svg v-if="showBox" :viewBox="viewBox" aria-hidden="true">
                <rect :width="d.sheetWidth" :height="d.sheetHeight" class="placement__sheet" />
                <rect :x="(d.sheetWidth - d.minWidth) / 2" :y="(d.sheetHeight - d.minHeight) / 2"
                      :width="d.minWidth" :height="d.minHeight" class="placement__limit" />
                <rect :x="(d.sheetWidth - d.width) / 2" :y="(d.sheetHeight - d.height) / 2"
                      :width="d.width" :height="d.height" class="placement__box" />
            </svg>
            <dl>
                <div>
                    <dt>{{ t('placement.extent', { angle: fmtNumber(d.angle, 3) }) }}</dt>
                    <dd>{{ size(d.width, d.height) }}</dd>
                </div>
                <div>
                    <dt>{{ t('placement.sheet', { n: d.sheet + 1 }) }}</dt>
                    <dd>{{ size(d.sheetWidth, d.sheetHeight) }}</dd>
                </div>
                <div v-if="showBox">
                    <dt>{{ t('placement.required') }}</dt>
                    <dd>{{ size(d.minWidth, d.minHeight, minimum) }}</dd>
                </div>
                <div v-if="showBox && d.kind === 'too_large'" class="placement__critical">
                    <dt>{{ t('placement.shortfall') }}</dt>
                    <dd>X +{{ minimum(d.missingWidth) }} · Y +{{ minimum(d.missingHeight) }} {{ unitLabel }}</dd>
                </div>
                <div v-else-if="showBox && d.slackWidth >= 0 && d.slackHeight >= 0">
                    <dt>{{ t('placement.spare') }}</dt>
                    <dd>X {{ lower(d.slackWidth) }} · Y {{ lower(d.slackHeight) }} {{ unitLabel }}</dd>
                </div>
            </dl>
        </div>
        <p>{{ t('placement.clearances', { edge: length(d.edge), gap: length(d.space) }) }}
            <template v-if="d.margin > 0">{{ t('placement.margin', { value: length(d.margin) }) }}</template>
        </p>
        <p v-if="edgeLimit != null">{{ t('placement.edgeLimit', { value: fmtLengthMax(edgeLimit) + ' ' + unitLabel }) }}</p>
        <p v-if="showBox && d.alternative" class="placement__tip" data-testid="placement-rotation">
            {{ t('placement.rotation', { angle: fmtNumber(d.alternative.angle, 3), n: d.alternative.sheet + 1,
                size: size(d.alternative.sheetWidth, d.alternative.sheetHeight) }) }}
        </p>
        <p v-else class="placement__tip">{{ t('placement.' + d.kind + 'Tip') }}</p>
        <p>{{ t('placement.manual') }} <template v-if="!demo">{{ t('nest.capacity.refunded') }}</template></p>

        <div class="placement__actions">
            <button v-if="showBox && d.alternative && canApplyRotation" type="button"
                    data-testid="placement-apply-rotation" @click="$emit('apply-rotation')">
                {{ t('placement.applyRotation', { angle: fmtNumber(d.alternative.angle, 3) }) }}
            </button>
            <button type="button" data-testid="placement-file" @click="$emit('reveal')">{{ t('placement.show') }}</button>
            <button type="button" data-testid="placement-settings" @click="$emit('settings')">{{ t('placement.settings') }}</button>
        </div>
    </section>
</template>

<script setup>
const props = defineProps({
    diagnostic: { type: Object, required: true },
    fileName: { type: String, required: true },
    edgeLimit: Number,
    demo: Boolean,
    canApplyRotation: Boolean,
})
defineEmits(['reveal', 'settings', 'apply-rotation'])
const { t, fmtNumber } = useLocale()
const { unit, unitLabel, mmToDisplay, fmtLengthMax, fmtLengthValue } = useUnit()
const d = computed(() => props.diagnostic)
const showBox = computed(() => d.value.kind !== 'shape' && d.value.edge >= 0)
const viewBox = computed(() => {
    const { sheetWidth, sheetHeight, minWidth, minHeight } = d.value
    const width = Math.max(sheetWidth, minWidth)
    const height = Math.max(sheetHeight, minHeight)
    const pad = Math.max(width, height) * 0.045
    return [(sheetWidth - width) / 2 - pad, (sheetHeight - height) / 2 - pad, width + 2 * pad, height + 2 * pad].join(' ')
})
const precision = computed(() => unit.value === 'inch' ? 4 : 3)
const measured = mm => fmtLengthValue(mm, precision.value)
const length = mm => measured(mm) + ' ' + unitLabel.value
const lower = mm => fmtLengthMax(mm, precision.value)
// A required dimension must never be rounded down, especially in inches.
function minimum(mm) {
    const scale = 10 ** precision.value
    const value = Math.max(0, Math.ceil(mmToDisplay(mm) * scale - 1e-9) / scale)
    return fmtNumber(value, precision.value)
}
const size = (w, h, format = measured) => format(w) + ' × ' + format(h) + ' ' + unitLabel.value
</script>

<style scoped>
.placement { display: grid; gap: var(--sp-2); overflow-wrap: anywhere; color: var(--text); line-height: 1.45; }
.placement h3, .placement p, .placement dl, .placement dd { margin: 0; }
.placement h3 { font-weight: 650; font-size: var(--fs-18); }
.placement__name, .placement__tip { font-weight: 600; }
.placement__body { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-3); padding: var(--sp-3); border-radius: var(--radius); background: var(--surface); }
.placement svg { width: 8rem; height: 5rem; }
.placement rect { vector-effect: non-scaling-stroke; stroke-width: 1.5; }
.placement__sheet { stroke: var(--text-2); fill: var(--surface-2); }
.placement__box { fill: var(--info); fill-opacity: 0.26; stroke: var(--info); }
.placement__limit { stroke: var(--danger); stroke-dasharray: 4 3; fill: none; }
.placement dl { flex: 1 1 18rem; min-width: 0; max-width: 33rem; font-variant-numeric: tabular-nums; }
.placement dl div { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0 var(--sp-3); }
.placement dd, .placement__critical { font-weight: 600; }
.placement__critical { color: var(--danger); }
.placement__actions { display: flex; gap: var(--sp-2); flex-wrap: wrap; }
.placement button { background: var(--surface); color: inherit; border: 1px solid var(--text-2); border-radius: var(--radius); padding: var(--sp-2) var(--sp-3); cursor: pointer; font: inherit; }
.placement button:hover { background: var(--surface-2); text-decoration: underline; }
.placement button:focus-visible { box-shadow: var(--focus-ring); }
</style>
