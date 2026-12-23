<template>
    <div class="editor" data-testid="piece-rotation-editor">
        <header>
            <h2>{{ t('settings.rotations') }}</h2>
            <bdi>{{ file.name || file.fileName }}</bdi>
        </header>
        <p>{{ t(file.block ? 'pieceRotation.block' : 'pieceRotation.scope') }}</p>

        <div class="choices" role="group" :aria-label="t('settings.rotations')">
            <button v-for="choice in choices" :key="choice.id" type="button"
                    :data-testid="'piece-rotation-' + choice.id"
                    :aria-pressed="choice.id === mode" @click="mode = choice.id">
                {{ choice.label }}
            </button>
        </div>

        <label v-if="mode === 'fixed'">
            {{ t('pieceRotation.fixedHint') }}
            <input data-testid="piece-rotation-angle" type="text" inputmode="numeric"
                   :value="fixed" :aria-invalid="!angles" @input="fixed = $event.target.value" />
        </label>
        <label v-else-if="mode === 'custom'">
            {{ t('pieceRotation.listHint') }}
            <textarea data-testid="piece-rotation-angles" rows="2" placeholder="0, 30, 180"
                      :value="custom" :aria-invalid="!angles" @input="custom = $event.target.value" />
        </label>
        <p v-if="angles && mode !== 'fixed'" class="preview" data-testid="piece-rotation-preview">{{ preview }}</p>
        <p v-if="!angles" role="alert">{{ t('pieceRotation.error') }}</p>
        <div class="actions">
            <button type="button" data-testid="piece-rotation-cancel" @click="emit('cancel')">
                {{ t('common.cancel') }}
            </button>
            <button type="button" data-testid="piece-rotation-apply" class="apply" :disabled="!angles" @click="apply">
                {{ t('importPreview.apply') }}
            </button>
        </div>
    </div>
</template>

<script setup>
import { buildRotationAngles, parsePieceAngles, readPieceRotation } from '~/utils/rotationChoice'

const props = defineProps({
    file: { type: Object, required: true },
    rotationCount: { type: [Number, String], required: true },
})
const emit = defineEmits(['apply', 'cancel'])
const { t } = useLocale()
const project = computed(() => buildRotationAngles(props.rotationCount))
const presets = [2, 4, 8]
const choices = computed(() => [
    { id: 'inherit', label: t('pieceRotation.project') + ' · ' + (project.value.length === 1 ? '0°' : project.value.length) },
    { id: 'fixed', label: t('pieceRotation.fixed') },
    ...presets.map(n => ({ id: n, label: n === 2 ? '0° / 180°' : t('pieceRotation.count', { n }) })),
    { id: 'custom', label: t('pieceRotation.custom') },
])

// Un brouillon par ouverture. Taper un angle de préréglage ne doit ni
// fermer le champ ni modifier la fiche avant le clic sur « Appliquer ».
const initial = props.file.rotation == null ? project.value : readPieceRotation(props.file.rotation)
function initialMode() {
    if (props.file.rotation == null) return 'inherit'
    if (initial?.length === 1) return 'fixed'
    return presets.find(n => initial?.join() === buildRotationAngles(n).join()) ?? 'custom'
}
const mode = ref(initialMode())
const fixed = ref(String(initial?.[0] ?? 0))
const custom = ref(initial?.join(', ') ?? '')
const angles = computed(() => {
    if (mode.value === 'inherit') return project.value
    if (mode.value === 'custom') return parsePieceAngles(custom.value)
    if (mode.value === 'fixed') {
        const value = fixed.value.trim()
        return /^\d{1,3}$/.test(value) && Number(value) < 360 ? [Number(value)] : null
    }
    return buildRotationAngles(mode.value)
})
const preview = computed(() => {
    const list = angles.value
    if (list.length > 12) return list.slice(0, 5).join('° · ') + '° … ' + list.at(-1) + '°'
    return list.join('° · ') + '°'
})
function apply() {
    if (!angles.value) return
    emit('apply', mode.value === 'inherit' ? null : JSON.stringify(angles.value))
}
</script>

<style scoped>
.editor {
    display: grid;
    gap: var(--sp-3);
    width: min(27rem, 94vw);
    padding: var(--sp-4);
    text-align: left;
    color: var(--text);
    overflow-wrap: anywhere;
}
header { padding-right: 32px; }
h2 { margin: 0; font-size: var(--fs-18); font-weight: 650; }
bdi { color: var(--text-2); }
p { margin: 0; }
.choices { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--sp-2); }
button, input, textarea {
    min-height: 40px;
    background: var(--surface);
    color: inherit;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    padding: var(--sp-2);
    font: inherit;
}
button { cursor: pointer; font-weight: 600; }
button:hover { border-color: var(--accent); }
button[aria-pressed="true"] { border-color: var(--info); color: var(--info); background: var(--info-bg); box-shadow: inset 0 0 0 1px currentColor; }
button:focus-visible, input:focus, textarea:focus { box-shadow: var(--focus-ring); }
.preview { color: var(--info); font-variant-numeric: tabular-nums; }
label { display: grid; gap: var(--sp-1); }
input, textarea { width: 100%; min-width: 0; font-size: 16px; resize: vertical; }
[aria-invalid="true"] { border-color: var(--danger); }
[role="alert"] { color: var(--danger); }
.actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: var(--sp-2); }
.actions button { padding-inline: var(--sp-4); }
.apply { background: var(--accent); color: var(--on-accent); border-color: var(--accent); }
.apply:hover { background: var(--accent-hover); }
.apply:disabled { background: var(--surface-2); color: var(--text-3); border-color: var(--border); cursor: default; }
</style>
