<template>
    <section class="edit-plan" data-testid="manual-editor" @keydown.esc.stop.prevent="close">
        <header>
            <strong>{{ l.title }}</strong>
            <button type="button" :disabled="saving" @click="close">{{ l.cancel }}</button>
        </header>
        <p v-if="!plan" role="status">{{ l[error || 'busy'] }}</p>
        <template v-else>
            <div class="workspace">
                <div class="canvas">
                    <div class="summary" data-testid="manual-summary">
                        <strong>{{ l.used }} {{ occupied }} / {{ plan.sheets.length }}</strong>
                        <span>{{ l.pieces }} {{ total }} · {{ l.locked }} {{ locks }}</span>
                    </div>
                    <svg ref="canvas" tabindex="0" role="group" :aria-label="l.help"
                         :viewBox="viewBox" @pointermove="move" @pointerup="end"
                         @pointercancel="cancelDrag" @keydown="nudge">
                        <g :transform="'translate(0 '+sheet.height+') scale(1 -1)'">
                            <rect :width="sheet.width" :height="sheet.height" fill="white" stroke="#859cb7" vector-effect="non-scaling-stroke" />
                            <rect v-if="plan.edge > 0" :x="plan.edge" :y="plan.edge" fill="none" stroke="#87a0b7"
                                  :width="sheet.width - 2*plan.edge" :height="sheet.height - 2*plan.edge"
                                  stroke-dasharray="4 3" vector-effect="non-scaling-stroke" />
                            <path v-for="(p, i) of sheet.items" :key="p.key" :data-key="p.key"
                                  :transform="'translate('+p.x+' '+p.y+') rotate('+degrees(p.angle)+')'"
                                  :class="{ selected: i === selection, locked: p.locked, bad: conflicts.has(p.key) }"
                                  :d="paths[p.id]" fill-rule="evenodd" vector-effect="non-scaling-stroke"
                                  @pointerdown.prevent="start($event, i)">
                                <title>{{ plan.parts[p.id].name }} · {{ i + 1 }}</title>
                            </path>
                        </g>
                    </svg>
                </div>
                <aside>
                    <label v-if="plan.sheets.length > 1">{{ l.sheet }}
                        <select data-testid="manual-sheet" :value="page" :disabled="busy || !!drag" @change="changePage(Number($event.target.value))">
                            <option v-for="(s,i) in plan.sheets" :key="i" :value="i">{{ sheetLabel(s, i) }}</option>
                        </select>
                    </label>
                    <p v-if="!item">{{ l.empty }}</p>
                    <template v-else>
                    <label>{{ l.part }}
                        <select v-model.number="selection" :disabled="busy || !!drag" data-testid="manual-part">
                            <option v-for="(p,i) in sheet.items" :key="p.key" :value="i">
                                {{ i+1 }} · {{ plan.parts[p.id].name }} {{ p.locked ? '🔒' : '' }}
                            </option>
                        </select>
                    </label>
                    <p>{{ l.centre }} ({{ unitLabel }})</p>
                    <div class="coordinates">
                        <label v-for="a of ['x','y']" :key="a">{{ a.toUpperCase() }}
                            <input type="number" step="any" :data-testid="'manual-'+a"
                                   :disabled="frozen" :value="Number(mmToDisplay(position[a]).toFixed(5))"
                                   @change="coordinate(a, $event.target)" />
                        </label>
                        <label>°
                            <select :disabled="frozen || angles.length < 2" :value="angle" data-testid="manual-angle"
                                    @change="replace(turned(part, item, Number($event.target.value)))">
                                <option v-for="a in angles" :key="a" :value="a">{{ a }}°</option>
                            </select>
                        </label>
                    </div>
                    <div class="history">
                        <button type="button" :disabled="busy || !!drag" :aria-pressed="item.locked" data-testid="manual-lock"
                                @click="replace({ ...item, locked: !item.locked })">
                            {{ item.locked ? l.unlock : l.lock }}
                        </button>
                        <button type="button" :disabled="frozen" data-testid="manual-snap" @click="act('snap')">{{ l.snap }}</button>
                    </div>
                    <div class="transfer">
                        <label v-if="plan.sheets.length > 1">{{ l.target }}
                            <select data-testid="manual-target" v-model.number="target" :disabled="busy || !!drag">
                                <option v-for="(s,i) in plan.sheets" :key="i" :value="i">{{ sheetLabel(s, i) }}</option>
                            </select>
                        </label>
                        <button v-if="plan.sheets.length > 1" type="button" data-testid="manual-transfer"
                                :disabled="frozen || target === page" @click="act('transfer')">{{ l.transfer }}</button>
                        <button type="button" data-testid="manual-add" :disabled="busy || !!drag || !canAdd"
                                @click="confirming = true">{{ l.add }}</button>
                        <div v-if="confirming" class="confirm" role="group" :aria-label="l.add">
                            <strong>{{ part.name }} · {{ quantity }} → {{ quantity + 1 }}</strong>
                            <p>{{ l.copyOnly }} · {{ l.sheet }} {{ target+1 }}</p>
                            <div class="history">
                                <button type="button" data-testid="manual-confirm-add" :disabled="busy || !!drag" @click="act('add')">{{ l.confirm }}</button>
                                <button type="button" @click="confirming = false">{{ l.undo }}</button>
                            </div>
                        </div>
                    </div>
                    </template>
                    <div class="history">
                        <button type="button" :disabled="busy || !!drag || !past.length" data-testid="manual-undo"
                                @click="step(past, future)">↶ {{ l.undo }}</button>
                        <button type="button" :disabled="busy || !!drag || !future.length" @click="step(future, past)">↷ {{ l.redo }}</button>
                    </div>
                    <button type="button" data-testid="manual-reset" :disabled="busy || !!drag" @click="change(original)">{{ l.reset }}</button>
                    <p>{{ l.help }}</p>
                    <button type="button" :disabled="busy || !!drag || !free" data-testid="manual-optimize" @click="check(true)">
                        {{ l.opt }}
                    </button>
                    <button v-if="locks" type="button" :disabled="busy || !!drag" data-testid="manual-free" @click="optimizeFree">{{ l.free }}</button>
                    <div role="status" data-testid="manual-status" :class="{ danger: error || issues.length }">
                        {{ l[error || (busy || drag ? 'busy' : issues[0]?.reason || info || 'valid')] }}
                        <button v-if="firstProblem" type="button" :disabled="busy || !!drag" @click="locate">
                            {{ l.sheet }} {{ firstProblem[0]+1 }} · {{ l.part }} {{ firstProblem[1]+1 }}
                        </button>
                    </div>
                    <button class="save" type="button" data-testid="manual-save" :disabled="!valid || !!drag || busy" @click="save">
                        {{ l.save }}
                    </button>
                    <small>{{ l.note }}</small>
                </aside>
            </div>
        </template>
    </section>
</template>

<script setup>
import { toRaw } from 'vue'
import { manualLabels } from '~/utils/manualLabels'
import { applyEdits, applyManualAction, centre, copyPayload, degrees, locateItem, manualLayout,
    manualSolution, occupiedSlots, turned, verifiedCopy } from '~/utils/manualLayout'
import { realSheetDims } from '~/composables/localBridge'
import { saveManualCopy } from '~/composables/localResultsStore'
import { assembleBrowserArtifactsOffThread } from '~/composables/finalizeClient'

const props = defineProps({
    record: { type: Object, required: true }, index: { type: Number, required: true },
    initialSheet: { type: Number, default: 0 }, allowed: { type: Function, required: true },
})
const emit = defineEmits(['cancel', 'saved'])
const { locale } = useLocale()
const l = computed(() => manualLabels[locale.value] || manualLabels.en)
const { unitLabel, mmToDisplay, displayToMm } = useUnit()
const record = toRaw(props.record), index = props.index
const option = record.manual.options[index]
const sourceSlots = record.copies?.[index]?.sheets
const startSlot = sourceSlots && occupiedSlots(sourceSlots)[props.initialSheet]
const page = ref(startSlot ?? Math.max(0, Math.min(props.initialSheet, option.length - 1)))
const target = ref(page.value === 0 && option.length > 1 ? 1 : 0)
const confirming = ref(false)
const selection = ref(0), canvas = ref(null), plan = shallowRef(null)
const past = shallowReactive([]), future = shallowReactive([])
const sheet = computed(() => plan.value.sheets[page.value])
const item = computed(() => sheet.value.items[selection.value])
const part = computed(() => plan.value.parts[item.value.id])
const position = computed(() => centre(part.value, item.value))
const angles = computed(() => part.value.angles ?? [0, 90, 180, 270])
const angle = computed(() => angles.value.find(a => Math.abs(Math.sin((a - degrees(item.value.angle))*Math.PI/360)) < 1e-6))
const paths = shallowRef({})
const busy = ref(true), saving = ref(false), valid = ref(false), drag = shallowRef(null)
const frozen = computed(() => busy.value || !!drag.value || !item.value || item.value.locked)
const issues = shallowRef([]), info = ref(''), error = ref('')
const conflicts = computed(() => new Set(issues.value.flatMap(i => i.keys)))
const firstProblem = computed(() => issues.value.length ? locateItem(plan.value, issues.value[0]?.keys[0]) : null)
const occupied = computed(() => occupiedSlots(plan.value.sheets).length)
const total = computed(() => plan.value.sheets.reduce((n, s) => n + s.items.length, 0))
const quantity = computed(() => plan.value.sheets.reduce((n, s) => n + s.items.filter(p => p.id === item.value.id).length, 0))
const canAdd = computed(() => {
    const slug = part.value.slug
    const request = record.orderSnapshot.files.find(f => f.slug === slug)
    if (!request || request.mode !== 'fixed' || Object.values(plan.value.parts).filter(p => p.slug === slug).length !== 1) return false
    return request.requested + (plan.value.additions || []).filter(a => a.id === item.value.id).length === quantity.value
})
function sheetLabel(s, i) {
    const size = v => Number(mmToDisplay(v).toFixed(4))
    return (i+1) + ' · ' + size(s.width) + ' × ' + size(s.height) + ' ' + unitLabel.value + ' · ' + s.items.length
}
watch([page, selection, target, plan], () => { confirming.value = false }, { flush: 'sync' })
const locks = computed(() => plan.value.sheets.reduce((n, s) => n + s.items.filter(p => p.locked).length, 0))
const free = computed(() => plan.value.sheets.some(s => s.items.some(p => !p.locked)))
const viewBox = computed(() => {
    const { width, height } = sheet.value, m = Math.max(width, height) * 0.025
    return [-m, -m, width + 2*m, height + 2*m].join(' ')
})

let original, built, worker, seq = 0, closed = false, pending = null
function current() { return !closed && props.index === index && props.allowed(record) }
function close() { if (!saving.value) emit('cancel') }
import { usePanel, withPanelWrite } from '~/utils/projectWorkspace'
const panel = usePanel()
function escape(event) {
    if (panel && !panel.active.value) return
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    close()
}
onBeforeUnmount(() => {
    closed = true
    document.removeEventListener('keydown', escape, true)
    worker?.terminate()
})
onMounted(async () => {
    document.addEventListener('keydown', escape, true)
    try {
        const { buildClientPayload } = await import('~/composables/localJobPrivate')
        built = await buildClientPayload(record.manual.input)
        if (!current() || built.sheetcam || JSON.stringify(built.revisions) !== JSON.stringify(record.resumeSeed.revisions)) {
            throw new Error('conflict')
        }
        original = manualLayout(built, option, realSheetDims)
        const copy = record.copies?.[index]
        paths.value = Object.fromEntries(Object.entries(original.parts).map(([id, p]) =>
            [id, [p.coords, ...p.holes].map(ring => 'M' + ring.join('L') + 'Z').join(' ')]))
        plan.value = copy ? applyEdits(original, copy.sheets, false, { transfer: true, additions: copy.additions }) : original
        worker = new Worker(new URL('../workers/manual.worker.js', import.meta.url), { type: 'module' })
        worker.onmessage = ({ data }) => {
            if (data.id !== seq || !current()) return
            busy.value = false
            const request = pending
            pending = null
            if (request && (!data.ok || !data.sheets)) {
                error.value = 'noPlace'
                valid.value = request.valid
                issues.value = request.issues
                return
            }
            if (data.sheets && data.ok) {
                try {
                    const next = request?.action
                        ? applyManualAction(plan.value, data.sheets, request.action)
                        : applyEdits(request?.base || plan.value, data.sheets, true, { transfer: true })
                    if (JSON.stringify(plan.value.sheets) === JSON.stringify(next.sheets)) info.value = 'noGain'
                    else remember(next, request?.action?.newKey)
                } catch { error.value = 'invalid'; return }
            }
            issues.value = data.issues
            valid.value = data.ok
        }
        worker.onerror = fail
        check()
        await nextTick()
        canvas.value?.focus()
    } catch (e) {
        busy.value = false
        error.value = e?.message === 'unsupported' ? 'unsupported' : 'conflict'
    }
})
function fail() {
    busy.value = valid.value = false
    error.value = 'invalid'
}
function check(optimize = false, action = null, base = plan.value) {
    confirming.value = false
    pending = action || optimize ? { action, base, valid: valid.value, issues: issues.value } : null
    valid.value = false
    error.value = info.value = ''
    issues.value = []
    busy.value = true
    try { worker.postMessage({ id: ++seq, plan: base, optimize, action }) } catch { fail() }
}
function act(type) {
    if (busy.value || drag.value || !item.value) return
    const action = { type, key: item.value.key, target: type === 'snap' ? page.value : target.value }
    if (type === 'add') {
        if (!confirming.value || !canAdd.value) return
        action.newKey = 'extra-' + (plan.value.additions?.length || 0)
    } else if (frozen.value) return
    check(false, action)
}
function optimizeFree() {
    const sheets = plan.value.sheets.map(s => ({ ...s, items: s.items.map(p => ({ ...p, locked: false })) }))
    check(true, null, { ...plan.value, sheets })
}
function restore(next, key = item.value?.key) {
    plan.value = next
    const location = locateItem(next, key) || [occupiedSlots(next.sheets)[0] ?? 0, 0]
    if (page.value !== location[0]) changePage(location[0])
    selection.value = location[1]
}
function remember(next, key) {
    past.push(plan.value)
    if (past.length > 60) past.shift()
    future.length = 0
    restore(next, key)
}
function change(next) {
    remember(next)
    check()
}
function step(from, to) {
    to.push(plan.value)
    restore(from.pop())
    check()
}
function changePage(i) {
    target.value = page.value
    page.value = i
    selection.value = 0
}
function locate() {
    const [i, j] = firstProblem.value
    changePage(i)
    selection.value = j
}
function replacing(p) {
    const sheets = plan.value.sheets.slice()
    const items = sheet.value.items.slice()
    items[selection.value] = p
    sheets[page.value] = { ...sheet.value, items }
    return { ...plan.value, sheets }
}
function replace(p) { change(replacing(p)) }
function coordinate(axis, field) {
    const value = displayToMm(field.valueAsNumber)
    if (frozen.value || !field.value || !Number.isFinite(value)) {
        field.value = mmToDisplay(position.value[axis]).toFixed(5)
        return
    }
    replace({ ...item.value, [axis]: item.value[axis] + value - position.value[axis] })
}
function pointer(e) {
    return new DOMPoint(e.clientX, e.clientY).matrixTransform(canvas.value.getScreenCTM().inverse())
}
function start(e, i) {
    if (busy.value || drag.value || e.button !== 0) return
    selection.value = i
    canvas.value.focus()
    if (item.value.locked) return
    canvas.value.setPointerCapture(e.pointerId)
    drag.value = { id: e.pointerId, point: pointer(e), start: item.value, old: plan.value }
}
function move(e) {
    const d = drag.value
    if (!d || d.id !== e.pointerId) return
    const { x, y } = pointer(e)
    plan.value = replacing({ ...d.start, x: d.start.x + (x-d.point.x), y: d.start.y - (y-d.point.y) })
}
function cancelDrag() {
    if (drag.value) plan.value = drag.value.old
    drag.value = null
}
function end(e) {
    const d = drag.value
    if (!d || d.id !== e.pointerId) return
    move(e)
    const next = plan.value, changed = item.value.x !== d.start.x || item.value.y !== d.start.y
    cancelDrag()
    if (changed) change(next)
}
function nudge(e) {
    const delta = { ArrowRight: [1,0], ArrowLeft: [-1,0], ArrowUp: [0,1], ArrowDown: [0,-1] }[e.key]
    if (!delta || frozen.value) return
    e.preventDefault()
    const step = displayToMm(unitLabel.value === 'mm' ? 0.1 : 0.005) * (e.shiftKey ? 10 : 1)
    replace({ ...item.value, x: item.value.x + delta[0]*step, y: item.value.y + delta[1]*step })
}
function save() { return withPanelWrite(panel, saveCopy) }
async function saveCopy() {
    if (!valid.value || drag.value || busy.value || !current()) return
    busy.value = saving.value = true
    error.value = ''
    try {
        const candidate = applyEdits(original, plan.value.sheets, false, { transfer: true, additions: plan.value.additions })
        const out = await assembleBrowserArtifactsOffThread({
            manual: true, result: manualSolution(candidate, option), sources: built.sources,
            payload: { ...copyPayload(built.payload, candidate.additions), cutSources: built.cutSources, meta: null,
                ...(built.layerPlans ? { layerPlans: built.layerPlans } : {}) },
            jobSlug: record.slug + '_edit', withPositions: true,
        })
        const copy = verifiedCopy(out, candidate, index, built.fileNames)
        if (!current()) return
        const updated = await saveManualCopy(record, index, copy, r => current() && props.allowed(r))
        if (current()) emit('saved', updated)
    } catch (e) {
        error.value = e?.name === 'QuotaExceededError' ? 'storage' : e?.message === 'conflict' ? 'conflict' : 'invalid'
    } finally { saving.value = busy.value = false }
}
</script>

<style scoped>
.edit-plan { height: 100%; min-height: 0; display: flex; flex-direction: column; gap: 12px; color: #233852; font-size: 14px; }
header, .history, .coordinates { display: flex; align-items: center; gap: 8px; }
header { flex-wrap: wrap; padding-right: 36px; justify-content: space-between; font-size: 17px; }
.workspace { display: grid; grid-template-columns: minmax(0, 1fr) 294px; gap: 16px; flex: 1; min-height: 0; }
.canvas { background: #e9eff6; border-radius: 10px; overflow: hidden; min-height: 0; display: grid; grid-template-rows: auto minmax(0, 1fr); }
.summary { display: flex; flex-wrap: wrap; gap: 6px 16px; justify-content: space-between; padding: 10px 14px; color: #33516c; }
.transfer, .confirm { display: grid; gap: 8px; padding: 10px; border-radius: 8px; background: #e9eff6; }
.confirm { background: white; overflow-wrap: anywhere; }
.transfer button { color: #075484; }
.confirm button:first-child { background: #126858; color: white; }
.transfer select { text-overflow: ellipsis; }
.coordinates input, select { box-sizing: border-box; }
svg { width: 100%; height: 100%; touch-action: none; user-select: none; }
path { cursor: grab; stroke: #236494; fill: #b6dcea; stroke-width: 1; }
path.locked { cursor: pointer; fill: #71819e; stroke: #273955; }
path.selected { fill: #61d5b9; stroke: #00624f; stroke-width: 2; }
path.bad { fill: #ffb1ab; stroke: #ac291c; }
path.selected.bad { stroke-width: 3; }
aside { display: flex; flex-direction: column; gap: 10px; overflow: auto; padding: 3px 8px 10px 3px; }
label { display: grid; gap: 4px; font-size: 13px; font-weight: 600; }
button, select, input { font: inherit; color: inherit; min-height: 35px; border-radius: 6px; background: white; border: 1px solid #b0bed1; padding: 5px 8px; }
select, input { width: 100%; min-width: 0; }
button { font-size: 14px; font-weight: 600; cursor: pointer; }
button:hover:not(:disabled), button[aria-pressed=true] { border-color: #196c8c; background: #e0eff8; }
button.save { color: white; background: #126858; border-color: #126858; }
button.save:hover:not(:disabled) { background: #085146; }
:disabled { opacity: .55; cursor: default; }
:focus-visible { outline: 2px solid #1675c4; outline-offset: -2px; }
.history > *, .coordinates > * { flex: 1; min-width: 0; }
p, small { margin: 0; font-size: 13px; line-height: 1.4; }
[role=status] { color: #126858; font-weight: 600; display: grid; gap: 4px; }
.danger[role=status] { color: #ae2418; }
@media (max-width: 760px) {
    .workspace { display: flex; flex-direction: column; overflow: auto; }
    .canvas { min-height: 32vh; flex-shrink: 0; height: 36vh; }
    aside { overflow: visible; }
}
</style>
