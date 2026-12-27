<template>
        <section class="diagnostic" data-testid="dxf-dialog" :aria-busy="working">
            <h2>{{ dxfInspectorTitle(locale) }}</h2>
            <p>{{ text.scope }}</p>
            <p>{{ text.types }}</p>
            <div class="actions">
                <input ref="picker" hidden type="file" accept=".dxf" data-testid="dxf-input" @change="pickFile">
                <button type="button" class="primary" :disabled="working" @click="picker.click()">{{ text.choose }}</button>
                <select v-if="available.length" :aria-label="text.project" :disabled="working" data-testid="dxf-project" @change="pickStored">
                    <option value="">{{ text.project }}</option>
                    <option v-for="file in available" :key="file.slug" :value="file.slug">{{ file.name }}</option>
                </select>
                <strong v-if="name">{{ name }}</strong>
            </div>
            <p v-if="working" role="status">{{ text.reading }}</p>
            <p v-if="error" class="warning" role="alert">{{ text[error] }}</p>
            <template v-if="current">
                <p v-if="current.skipped.length" class="warning">{{ text.skipped }} · {{ current.skipped.join(', ') }}</p>
                <p v-if="current.assumed" class="warning">{{ text.assumed }}</p>
                <p v-if="current.curvedPolyline && current.parts" class="warning" role="status">{{ text.polyarc }}</p>
                <p v-if="!current.parts" class="warning">{{ text.refused }}</p>
                <div class="summary">
                    <button v-for="s in summaries" :key="s.key" type="button" :aria-pressed="s.report === current"
                        :disabled="!copy || working" :data-testid="'dxf-' + s.key" @click="view(s.report)">
                        <b>{{ text[s.key] }}</b>
                        <span v-for="key in ['open', 'cross', 'duplicate', 'parts', 'holes']" :key="key">
                            {{ text[key] }} <b>{{ s.report.counts[key] ?? s.report.parts?.[key] ?? '—' }}</b>
                        </span>
                    </button>
                </div>
                <div v-if="current.entities" class="review">
                    <div class="drawing" :class="{ 'has-detail': issue }">
                        <svg :viewBox="box.view" role="img" :aria-label="name" data-testid="dxf-view">
                            <g transform="scale(1,-1)" fill="none" stroke="currentColor">
                                <path :d="current.path" stroke-width="1.25" vector-effect="non-scaling-stroke" />
                                <g v-if="issue" stroke="var(--danger)" stroke-width="2.5">
                                    <path :d="issue.path" vector-effect="non-scaling-stroke" />
                                    <circle :cx="issue.at[0]" :cy="issue.at[1]" :r="box.r" vector-effect="non-scaling-stroke" />
                                    <circle v-if="issue.end" :cx="issue.end[0]" :cy="issue.end[1]" :r="box.r" vector-effect="non-scaling-stroke" />
                                </g>
                            </g>
                        </svg>
                        <button v-if="issue" type="button" class="zoom" @click="detail = !detail">{{ detail ? text.fit : text.zoom }}</button>
                    </div>
                    <div class="problems">
                        <p v-if="!current.issues.length && !current.curvedPolyline" role="status">{{ text.clean }}</p>
                        <p v-if="issueCount > current.issues.length">{{ text.first }}</p>
                        <div class="list">
                            <button v-for="(problem, i) of current.issues" :key="i" type="button"
                                :aria-pressed="issue === problem" :disabled="working"
                                :data-testid="'dxf-issue-' + problem.kind" @click="select(i)">
                                <b>{{ text[problem.kind] }} · {{ text.layer }} {{ problem.layer }}</b>
                                <span>{{ problem.type }} #{{ problem.id }}{{ problem.other && problem.other !== problem.id ? ' / #' + problem.other : '' }}</span>
                                <span>X {{ mm(problem.at[0]) }} · Y {{ mm(problem.at[1]) }}</span>
                                <span>{{ text.length }} {{ mm(problem.length) }} <template v-if="problem.gap != null">· {{ text.gap }} {{ mm(problem.gap) }}</template></span>
                            </button>
                        </div>
                        <template v-if="issue && !copy">
                            <button v-if="issue.edit && current.parts" type="button" class="primary" :disabled="working"
                                data-testid="dxf-preview" @click="preview">
                                {{ issue.kind === 'open' ? text.close : text.remove }}
                            </button>
                            <p v-else>{{ text.advise }}</p>
                        </template>
                    </div>
                </div>
                <template v-if="copy">
                    <p><strong>{{ copyName }}</strong> · {{ text.keep }}</p>
                    <div class="actions">
                        <button type="button" data-testid="dxf-undo" @click="undo">{{ text.undo }}</button>
                        <button type="button" data-testid="dxf-download" @click="download">{{ text.save }}</button>
                        <button type="button" class="primary" :disabled="busy" data-testid="dxf-add" @click="add">{{ text.add }}</button>
                    </div>
                </template>
            </template>
        </section>
</template>

<script setup>
import { computed, ref, shallowRef } from 'vue'
import { MAX_UPLOAD_FILE_BYTES } from '~~/shared/constants/upload.constants'
import { geoCanonicalDxf, geoImportFile } from '~/composables/geometryClient'
import { expandPartArcs } from '~/composables/arcImport'
import { getLocalFile } from '~/composables/localFilesStore'
import { dxfInspectorTitle, dxfDiagnosticText } from '~/utils/dxfDiagnosticText'
import { inspectDxf, applyDxfEdit, dxfEditAccepted, dxfPartCounts, dxfCopyName } from '~/utils/dxfDiagnostics'

const props = defineProps({ projectFiles: { type: Array, required: true }, busy: Boolean })
const emit = defineEmits(['import', 'close'])
const { locale, fmtNumber } = useLocale()
const text = computed(() => dxfDiagnosticText(locale.value))
const available = computed(() => props.projectFiles.filter(f => f.local && !f.expired && f.source !== 'job'
    && !f.dxfLayers?.some(layer => layer.role === 'mark')
    && !f.sheetcamDrawingName && !f.sheetcamJobName && /\.dxf$/i.test(f.name)))

const picker = ref(null)
const working = ref(false)
const name = ref('')
const error = ref('')
const original = shallowRef(null)
const copy = shallowRef(null)
const current = shallowRef(null)
const index = ref(0)
const detail = ref(false)
const issue = computed(() => current.value?.issues[index.value])
const issueCount = computed(() => Object.values(current.value.counts).reduce((a, b) => a + b, 0))
const copyName = computed(() => dxfCopyName(name.value, props.projectFiles))
const summaries = computed(() => [
    { key: 'before', report: original.value },
    ...(copy.value ? [{ key: 'after', report: copy.value }] : []),
])
function mm(n) {
    return fmtNumber(n, Math.abs(n) < 0.001 && n !== 0 ? 6 : 3) + ' mm'
}

const box = computed(() => {
    const [x0, y0, x1, y1] = current.value.bounds
    const scale = Math.max(x1 - x0, y1 - y0, 0.001)
    if (detail.value && issue.value) {
        const { at, gap } = issue.value
        const side = Math.max(0.001, Math.min(scale / 6, gap ? gap * 5 : scale / 12))
        return { view: [at[0] - side / 2, -at[1] - side / 2, side, side].join(' '), r: side * 0.025 }
    }
    const pad = 0.08 * scale
    return { view: [x0 - pad, -y1 - pad, x1 - x0 + pad * 2, y1 - y0 + pad * 2].join(' '), r: scale * 0.018 }
})

function select(i) {
    index.value = i
    error.value = ''
}

function view(report) {
    current.value = report
    detail.value = false
    select(0)
}

async function analyze(bytes) {
    const report = inspectDxf(bytes)
    // Même import limité que la fiche de pièce, sans créer de fiche ni écrire
    // en base. Un refus du moteur laisse le diagnostic consultable en lecture.
    let parts = null
    try {
        const original = await geoImportFile(bytes)
        const converted = report.curvedPolyline && !original?.refusal
            ? await expandPartArcs(await geoCanonicalDxf(bytes), { initial: original }) : null
        parts = dxfPartCounts(converted?.imported || original)
    } catch { /* lecture seule */ }
    return { ...report, bytes, parts }
}

async function load(file, stored) {
    if (!file || working.value) return
    original.value = copy.value = null
    view(null)
    name.value = file.name
    working.value = true
    try {
        if (!/\.dxf$/i.test(file.name)) throw Error('format')
        if (file.size > MAX_UPLOAD_FILE_BYTES) throw Error('limit')
        let buffer
        if (stored) {
            const record = await getLocalFile(file.slug)
            // The repair tool rewrites one drawing. A cutting-only copy
            // would silently drop the separate marking geometry.
            if (!record?.dxfBytes || record.layerPlan?.marks || record.sheetcam
                || record.source === 'job' || record.sheetcamJobBytes) throw Error('format')
            buffer = record.dxfBytes
        } else buffer = await file.arrayBuffer()
        original.value = await analyze(new Uint8Array(buffer))
        view(original.value)
    } catch (e) {
        error.value = e.message === 'limit' ? 'limit' : 'format'
    } finally { working.value = false }
}

function pickFile({ target }) {
    const file = target.files[0]
    target.value = ''
    load(file, false)
}

function pickStored({ target }) {
    const file = available.value.find(f => f.slug === target.value)
    target.value = ''
    load(file, true)
}

async function preview() {
    const before = original.value
    const problem = issue.value
    if (working.value || copy.value || !problem?.edit) return
    working.value = true
    error.value = ''
    try {
        const after = await analyze(applyDxfEdit(before.bytes, problem.edit))
        if (!dxfEditAccepted(before, after, problem)) {
            error.value = 'rejected'
            return
        }
        copy.value = after
        view(after)
    } catch {
        error.value = 'rejected'
    } finally { working.value = false }
}

function undo() {
    copy.value = null
    view(original.value)
}

function correctedFile() {
    return new File([copy.value.bytes], copyName.value, { type: 'image/vnd.dxf' })
}

function download() {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(correctedFile())
    a.download = copyName.value
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 5000)
}

function add() {
    if (!copy.value || props.busy) return
    emit('import', [correctedFile()])
    emit('close')
}
</script>

<style scoped>
.diagnostic {
    color: var(--text);
    width: min(94vw, 940px);
    padding: 22px;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
    overflow-wrap: anywhere;
}
h2 { font-size: var(--fs-18); margin-right: 32px; }
p { color: var(--label-secondary); }
.warning { color: var(--danger); }
.actions, .summary button {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px 14px;
}
button, select {
    max-width: 100%;
    font: inherit;
    border-radius: var(--radius);
    background-color: var(--surface);
    border: 1px solid var(--border-strong);
    color: var(--text);
    padding: 8px 12px;
    cursor: pointer;
}
button:disabled { cursor: default; }
button.primary { color: var(--surface); background-color: var(--accent); border-color: var(--accent); font-weight: 600; }
button.primary:disabled { opacity: .6; }
button:enabled:hover, select:enabled:hover, button[aria-pressed=true] { border-color: var(--accent); }
button[aria-pressed=true] { box-shadow: inset 3px 0 var(--accent); }
.summary, .list { display: grid; gap: 6px; font-size: var(--fs-13); }
.summary button > b { min-width: 80px; text-align: left; }
.review { display: grid; gap: 16px; grid-template-columns: minmax(0, 1fr) minmax(280px, 36%); }
.drawing { position: relative; border-radius: var(--radius); background: var(--surface); border: 1px solid var(--border-strong); }
.drawing svg { width: 100%; height: 100%; position: absolute; inset: 0; }
.drawing.has-detail svg { height: calc(100% - 46px); }
.zoom { position: absolute; right: 8px; bottom: 8px; font-size: var(--fs-13); }
.problems { display: flex; flex-direction: column; gap: 10px; height: clamp(270px, 41vh, 480px); }
.list { overflow: auto; }
.list button { display: grid; gap: 2px; text-align: left; }
.list span { color: var(--label-secondary); }
@media (max-width: 720px) {
    .diagnostic { padding: 16px; }
    .review { grid-template-columns: minmax(0, 1fr); }
    .drawing { height: 30vh; }
    .problems { height: auto; }
    .list { max-height: 28vh; }
}
</style>
