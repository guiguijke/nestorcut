<template>
    <button type="button" class="rotation" data-testid="piece-rotation" aria-haspopup="dialog"
            :class="{ 'rotation--custom': !inherits, 'rotation--error': !angles }"
            :title="description" :aria-label="description">
        <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor"
             stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M3 9a7 7 0 1 1 1 5 M3 4v5h5"/>
        </svg>
        <span>{{ summary }}</span>
    </button>
</template>

<script setup>
import { buildRotationAngles, readPieceRotation } from '~/utils/rotationChoice'

const props = defineProps({
    file: { type: Object, required: true },
    rotationCount: { type: [Number, String], required: true },
})
const { t } = useLocale()
const inherits = computed(() => props.file.rotation == null)
const angles = computed(() => inherits.value
    ? buildRotationAngles(props.rotationCount)
    : readPieceRotation(props.file.rotation))
const summary = computed(() => {
    const a = angles.value
    if (!a) return t('pieceRotation.invalid')
    if (inherits.value) return t('pieceRotation.project') + ' · ' + (a.length === 1 ? '0°' : a.length)
    if (a.length === 1) return t('pieceRotation.fixed') + ' · ' + a[0] + '°'
    if (a.length === 2) return a.join('° / ') + '°'
    return t('pieceRotation.count', { n: a.length })
})
const description = computed(() => {
    const a = angles.value
    const detail = a && a.length > 1 && a.length <= 8 && (inherits.value || a.length > 2)
        ? ' · ' + a.join('°, ') + '°' : ''
    return [t('settings.rotations'), props.file.name || props.file.fileName, summary.value + detail].join(' · ')
})
</script>

<style scoped>
.rotation {
    position: relative;
    z-index: 1;
    display: inline-flex;
    align-items: center;
    align-self: center;
    gap: 5px;
    max-width: 100%;
    min-height: 32px;
    padding: 4px 8px;
    margin: 3px 0;
    border-radius: var(--radius);
    border: 1px solid var(--border-strong);
    color: var(--text-2);
    background: var(--surface);
    font: inherit;
    font-size: var(--fs-12);
    font-weight: 600;
    cursor: pointer;
}
.rotation svg { flex: none; }
.rotation--custom { color: var(--info); background: var(--info-bg); border-color: currentColor; }
.rotation--error { color: var(--danger); background: var(--danger-bg); }
.rotation:hover { border-color: currentColor; text-decoration: underline; }
.rotation:focus-visible { box-shadow: var(--focus-ring); }
</style>
