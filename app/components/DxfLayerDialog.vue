<template>
    <DialogWrapper :is-modal-open="visible" lock-scroll backdrop="dim" @update:is-modal-open="cancel">
        <section class="layers" data-testid="dxf-layers-dialog" :aria-busy="request.busy">
            <header>
                <h2>{{ text.title }}</h2>
                <bdi>{{ request.name }}</bdi>
            </header>
            <template v-if="request.layers.length">
                <p>{{ text.hint }}</p>
                <div class="review">
                    <div class="preview">
                        <svg v-if="paths.some(Boolean)" :viewBox="request.viewBox" role="img"
                             :aria-label="text.preview" data-testid="dxf-layers-preview">
                            <path v-for="(path, i) of paths" :key="i" :d="path" :class="roles[i]"
                                  :opacity="active == null || i === active ? 1 : .26"
                                  vector-effect="non-scaling-stroke" />
                        </svg>
                        <span v-else>{{ text.hidden }}</span>
                        <ul :aria-label="text.legend" data-testid="dxf-layers-legend">
                            <li v-for="role of all" :key="role" :class="role">
                                {{ text[role] }} <b>{{ counts[role] }}</b>
                            </li>
                        </ul>
                    </div>
                    <div class="list" @mouseleave="active = null">
                        <label v-for="(layer, i) of request.layers" :key="layer.name"
                               :class="roles[i]" @mouseenter="active = i">
                            <span class="name"><bdi>{{ layer.name }}</bdi> · {{ layer.count }}</span>
                            <select :value="roles[i]" :disabled="request.busy"
                                    :aria-label="layer.name" :data-testid="'dxf-layers-role-' + i"
                                    @focus="active = i" @blur="active = null" @change="changeRole(i, $event.target.value)">
                                <option v-for="role of all" :key="role" :value="role"
                                        :disabled="layer.supported === false && role !== 'info'">
                                    {{ text[role] }}
                                </option>
                            </select>
                            <small v-if="layer.supported === false">{{ text.onlyInfo }} · {{ layer.types?.join(', ') }}</small>
                            <small v-if="!paths[i]">{{ text.hidden }}</small>
                            <small :data-testid="'dxf-layers-output-' + i">→ <bdi>{{ outputs[i] || text.excluded }}</bdi></small>
                        </label>
                    </div>
                </div>
                <p class="note">{{ text.note }}</p>
            </template>
            <p v-if="error" class="error" role="alert" data-testid="dxf-layers-error">{{ text[error] || text.unsupported }}</p>
            <p v-if="classic">{{ text.classicHint }}</p>
            <footer>
                <button type="button" :disabled="request.busy" data-testid="dxf-layers-cancel" @click="cancel">
                    {{ text.cancel }}
                </button>
                <button v-if="classic" type="button" :disabled="request.busy" data-testid="dxf-layers-classic" @click="emit('classic')">
                    {{ text.classic }}
                </button>
                <button v-if="request.layers.length" type="button" class="primary" data-testid="dxf-layers-apply"
                        :disabled="request.busy || !!error" @click="apply">
                    {{ request.busy ? text.busy : text.apply }}
                </button>
            </footer>
        </section>
    </DialogWrapper>
</template>

<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { layerOutputNames } from '~/utils/dxfLayers'
import { dxfLayerText } from '~/utils/dxfLayerText'

const props = defineProps({ request: { type: Object, required: true } })
const emit = defineEmits(['apply', 'cancel', 'classic'])
const { locale } = useLocale()
const text = computed(() => dxfLayerText(locale.value))
const visible = ref(false)
onMounted(() => { visible.value = true })
const active = ref(null)
const all = ['cut', 'mark', 'info']
const roles = ref([])
const edited = ref(false)
watch(() => props.request.layers, layers => {
    roles.value = layers.map(layer => layer.role)
    edited.value = false
    active.value = null
}, { immediate: true })
watch(() => props.request.error, () => { edited.value = false })

const paths = computed(() => props.request.layers.map(layer => layer.paths.join(' ')))
const selection = computed(() => props.request.layers.map(({ name }, i) => ({ name, role: roles.value[i] })))
const outputs = computed(() => layerOutputNames(selection.value))
const counts = computed(() => {
    const totals = { cut: 0, mark: 0, info: 0 }
    props.request.layers.forEach((layer, i) => { totals[roles.value[i]] += layer.count })
    return totals
})
const error = computed(() => {
    if (!props.request.layers.length) return props.request.error || 'unsupported'
    if (props.request.layers.some((l, i) => l.supported === false && roles.value[i] !== 'info')) return 'unsupported'
    if (!counts.value.cut) return 'noCut'
    return edited.value ? null : props.request.error
})
const classic = computed(() => !props.request.layers.length || ['unsupported', 'limit'].includes(error.value))

function changeRole(i, role) {
    roles.value[i] = role
    edited.value = true
}
function cancel() {
    if (!props.request.busy) emit('cancel')
}
function apply() {
    if (!props.request.busy && !error.value) {
        edited.value = false
        emit('apply', selection.value)
    }
}
</script>

<style scoped>
.layers {
    width: min(94vw, 940px);
    padding: 22px;
    color: var(--text);
    text-align: left;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 14px;
    overflow-wrap: anywhere;
}
header { padding-right: 28px; }
h2 { font-size: var(--fs-18); }
header bdi, p, small { color: var(--text-2); }
.review { display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr); gap: 14px; }
.preview, .list { height: clamp(270px, 43vh, 480px); border-radius: var(--radius); border: 1px solid var(--border); }
.preview {
    display: grid;
    grid-template-rows: minmax(0, 1fr) auto;
    background: var(--surface-2);
    color: var(--text-2);
    place-items: center;
}
svg { display: block; width: 100%; height: 100%; padding: 12px; }
.cut { --line: var(--accent); }
.mark { --line: var(--warn); }
.info { --line: var(--text-3); }
path { stroke: var(--line); stroke-width: 2; fill: none; stroke-linejoin: round; }
path.info { stroke-dasharray: 4 3; stroke-width: 1.5; }
ul {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    list-style: none;
    gap: 6px 14px;
    width: 100%;
    margin: 0;
    padding: 10px;
    border-top: 1px solid var(--border);
    font-size: var(--fs-13);
    background: var(--surface);
}
li { display: flex; align-items: center; gap: 5px; }
li::before { content: ''; width: 14px; border-top: 3px solid var(--line); }
li.info::before { border-top-style: dashed; }
.list { display: flex; flex-direction: column; gap: 8px; overflow: auto; border: 0; }
label {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 4px 10px;
    padding: 10px 12px;
    border-radius: var(--radius);
    background: var(--surface);
    border: 1px solid var(--border);
    border-left: 4px solid var(--line);
}
label:hover, label:focus-within { background: var(--surface-2); }
.name { font-weight: 600; }
small { grid-column: 1 / -1; font-size: var(--fs-12); }
footer { display: flex; gap: 8px; justify-content: flex-end; flex-wrap: wrap; }
button, select {
    max-width: 100%;
    min-height: 36px;
    padding: 6px 10px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    font: inherit;
    color: var(--text);
    background: var(--surface);
    cursor: pointer;
}
button { font-weight: 600; }
button.primary { color: var(--on-accent); background: var(--accent); border-color: var(--accent); }
button:enabled:hover, select:enabled:hover { border-color: var(--accent); }
.primary:enabled:hover { background: var(--accent-hover); }
:disabled { opacity: .6; cursor: default; }
.note { padding: 10px 12px; font-size: var(--fs-13); background: var(--info-bg); color: var(--info); border-radius: var(--radius); }
.error { color: var(--danger); }
@media (max-width: 720px) {
    .layers { padding: 16px; gap: 10px; }
    .review { grid-template-columns: minmax(0, 1fr); gap: 10px; }
    .preview { height: 28vh; min-height: 180px; }
    .list { height: auto; max-height: 30vh; }
    label { padding: 8px; gap: 3px 6px; }
    footer button { flex-grow: 1; }
}
</style>
