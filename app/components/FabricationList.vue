<template>
    <button type="button" class="csv" data-testid="csv-open" :disabled="busy" @click="open = true">
        {{ msg.title }}
    </button>
    <button v-if="undo.length" type="button" class="csv" data-testid="csv-undo" :disabled="busy" @click="restore">
        {{ msg.undo }} ({{ undo.length }})
    </button>
    <p v-if="notice" role="status" class="notice">{{ msg[notice] }}</p>

    <DialogWrapper :isModalOpen="open" backdrop="dim" lock-scroll @update:isModalOpen="close">
        <section class="list" data-testid="csv-dialog">
            <h2>{{ msg.title }}</h2>
            <p>{{ msg.scope }}</p>
            <div class="bar">
                <button type="button" class="csv" :disabled="busy || loading" @click="input.click()">
                    {{ msg.choose }}
                </button>
                <input ref="input" type="file" accept=".csv" hidden data-testid="csv-input" @change="read" />
                <button type="button" class="csv" :disabled="!eligible" data-testid="csv-template" @click="download">
                    {{ msg.template }} ({{ eligible }})
                </button>
            </div>
            <bdi v-if="filename">{{ filename }}</bdi>
            <p v-if="problem" role="alert" class="error">
                <span v-if="problem.line">{{ msg.line }} {{ problem.line }} · </span>{{ msg[problem.code] }}
            </p>
            <template v-if="csv">
                <div class="mapping">
                    <label v-for="field in ['reference', 'quantity']" :key="field">
                        {{ msg[field] }}
                        <select v-model="mapping[field]" :data-testid="'csv-' + field">
                            <option :value="-1">{{ msg.column }}</option>
                            <option v-for="(column, index) in csv.columns" :key="index" :value="index"
                                    :disabled="index === csv.id">
                                {{ index + 1 }} · {{ column }}
                            </option>
                        </select>
                    </label>
                </div>
                <p v-if="!preview">{{ msg.map }}</p>
                <template v-else>
                    <div class="bar" role="status">
                        <span>{{ msg.changes }} ({{ preview.changes.length }})</span>
                        <label v-if="preview.errors.length" class="error">
                            <input v-model="errorsOnly" type="checkbox" />
                            {{ msg.errors }} ({{ preview.errors.length }})
                        </label>
                    </div>
                    <div class="preview" tabindex="0">
                        <table data-testid="csv-preview">
                            <thead><tr>
                                <th>{{ msg.line }}</th><th>{{ msg.reference }}</th>
                                <th>{{ msg.file }}</th><th>{{ msg.quantity }}</th>
                            </tr></thead>
                            <tbody>
                                <tr v-for="row in shown" :key="row.line">
                                    <td>{{ row.line }}</td>
                                    <td><bdi>{{ row.name || '—' }}</bdi></td>
                                    <td :class="{ same: !row.errors.length && row.name === row.file?.name }">
                                        <bdi>{{ row.file?.name || '—' }}</bdi>
                                        <small v-for="error in row.errors" :key="error" class="error">{{ msg[error] }}</small>
                                    </td>
                                    <td :class="{ change: !row.errors.length && row.count !== row.file?.count }">
                                        {{ row.file?.count ?? '—' }} → <bdi>{{ row.raw || '—' }}</bdi>
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                </template>
            </template>
            <div class="bar actions">
                <button type="button" class="csv" @click="close">{{ t('common.cancel') }}</button>
                <button type="button" class="csv apply" data-testid="csv-apply"
                        :disabled="busy || !preview?.changes.length" @click="apply">{{ msg.apply }}</button>
            </div>
        </section>
    </DialogWrapper>
</template>

<script setup>
import { usePanelFiles } from '~/utils/projectWorkspace'
const projectFilesStore = usePanelFiles(filesStore)
import {
    editableFabricationFile, fabricationTemplate, previewFabricationList, readFabricationCsv,
} from '~/utils/fabricationList'
import { fabricationListMessages } from '~/utils/fabricationListMessages'

const props = defineProps({
    files: { type: Array, required: true },
    busy: Boolean,
})
const { t, locale } = useLocale()
const msg = computed(() => fabricationListMessages[locale.value] || fabricationListMessages.en)
const path = computed(() => projectFilesStore.getters.projectSlug)
const eligible = computed(() => props.files.filter(editableFabricationFile).length)
const input = ref(null)
const open = ref(false)
const filename = ref('')
const loading = ref(false)
const csv = shallowRef(null)
const problem = ref(null)
const notice = ref('')
const errorsOnly = ref(false)
const mapping = reactive({ reference: -1, quantity: -1 })
const preview = computed(() => csv.value && previewFabricationList(
    csv.value, props.files, mapping.reference, mapping.quantity
))
const shown = computed(() => errorsOnly.value ? preview.value.errors : preview.value.rows)
const undo = shallowRef([])
let request = 0

function close() {
    request++
    open.value = false
    loading.value = false
    filename.value = ''
    csv.value = problem.value = null
}

watch(path, () => {
    close()
    undo.value = []
    notice.value = ''
})
watch(preview, () => { errorsOnly.value = false })
// A subsequent edit to an affected piece invalidates the batch undo.
watchEffect(() => {
    if (!undo.value.length) return
    const bySlug = new Map(props.files.map(file => [file.slug, file]))
    if (undo.value.some(({ slug, from }) => {
        const file = bySlug.get(slug)
        return !file || file.count !== from || !editableFabricationFile(file)
    })) {
        undo.value = []
        notice.value = ''
    }
})

async function read(event) {
    const file = event.target.files[0]
    event.target.value = ''
    if (!file || props.busy) return
    const current = ++request
    loading.value = true
    csv.value = problem.value = null
    filename.value = file.name
    try {
        const data = await readFabricationCsv(file)
        if (current !== request) return
        mapping.reference = data.reference
        mapping.quantity = data.quantity
        csv.value = data
    } catch (error) {
        if (current === request) problem.value = { code: msg.value[error.code] ? error.code : 'format', line: error.line }
    } finally {
        if (current === request) loading.value = false
    }
}

function download() {
    const blob = new Blob([fabricationTemplate(props.files)], { type: 'text/csv;charset=utf-8' })
    const link = document.createElement('a')
    link.href = URL.createObjectURL(blob)
    link.download = 'NestorCut.csv'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

function apply() {
    const changes = preview.value?.changes
    if (props.busy || !changes?.length) return
    if (!projectFilesStore.actions.updateFabricationCounts(path.value, changes)) {
        problem.value = { code: 'stale' }
        return
    }
    undo.value = changes.map(({ slug, from, to }) => ({ slug, from: to, to: from }))
    notice.value = 'applied'
    close()
}

function restore() {
    if (props.busy || !undo.value.length) return
    notice.value = projectFilesStore.actions.updateFabricationCounts(path.value, undo.value) ? 'restored' : 'stale'
    undo.value = []
}
</script>

<style scoped>
.csv, select {
    min-height: 36px;
    padding: 8px 12px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    background: var(--surface);
    color: var(--text);
    font-size: var(--fs-13);
    font-weight: 600;
    cursor: pointer;
}
.csv:hover:not(:disabled) { border-color: var(--accent); }
.csv:disabled { cursor: default; opacity: .6; }
.apply { background: var(--accent); color: var(--on-accent); border-color: var(--accent); }
.notice { width: 100%; color: var(--text-2); font-size: var(--fs-13); }
.list {
    box-sizing: border-box;
    width: min(720px, 88vw);
    padding: var(--sp-4);
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--sp-3);
    color: var(--text);
    font-size: var(--fs-13);
    overflow-wrap: anywhere;
}
h2 { font-size: var(--fs-18); padding-right: 32px; }
p, h2 { margin: 0; }
.bar { display: flex; flex-wrap: wrap; gap: var(--sp-2); align-items: center; }
.actions { justify-content: flex-end; }
.mapping { display: grid; grid-template-columns: 1fr 1fr; gap: var(--sp-2); }
.mapping label { min-width: 0; }
select { display: block; width: 100%; margin-top: 4px; }
.preview { max-height: 35vh; overflow: auto; }
table { width: 100%; border-collapse: collapse; text-align: left; }
th, td { padding: 6px; border-bottom: 1px solid var(--border); }
th { position: sticky; top: 0; background: var(--surface-2); }
small { display: block; font-size: inherit; }
.change { font-weight: 700; color: var(--accent); }
.error { color: var(--danger, #bc4840); }
@media (max-width: 500px) {
    .list { padding-inline: var(--sp-2); }
    table, thead, tbody { display: block; }
    thead { position: sticky; top: 0; }
    tr { display: grid; grid-template-columns: 3.5em minmax(0, 1fr) 6em; border-bottom: 1px solid var(--border); }
    th, td { padding-inline: 3px; border: 0; }
    th:nth-child(3), td.same { display: none; }
    td:nth-child(3) { grid-area: 2 / 2 / 3 / -1; padding-top: 0; color: var(--text-2); }
    td:nth-child(4) { grid-area: 1 / 3; }
}
</style>
