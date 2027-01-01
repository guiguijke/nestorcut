<template>
    <details class="compare" data-testid="sheet-comparison" @toggle="initialize">
        <summary data-testid="sheet-comparison-toggle">
            {{ t('sheetCompare.title') }}
            <span v-if="running"> · {{ progressText }}</span>
        </summary>
        <div class="workspace">
            <p>{{ t('sheetCompare.intro') }}</p>
            <div class="common">
                <label>{{ t('reportPdf.field.material') }}
                    <input v-model.trim="material" data-testid="sheet-comparison-material" maxlength="90"
                           :disabled="running">
                </label>
                <label>{{ t('sheetCompare.load') }}
                    <input v-model="loading" data-testid="sheet-comparison-load" inputmode="decimal" placeholder="0">
                </label>
            </div>
            <small>{{ t('sheetCompare.changeHint') }}</small>
            <fieldset v-for="(row, i) of choices" :key="i">
                <legend>{{ t('settings.sheet', { n: i + 1 }) }}</legend>
                <div class="fields">
                    <label v-for="key in ['width', 'height', 'price', 'stock', 'change']" :key="key">
                        {{ labels[key] }}
                        <input v-model="row[key]" :data-testid="'sheet-comparison-' + key + '-' + i"
                               :inputmode="key === 'stock' ? 'numeric' : 'decimal'"
                               :placeholder="key === 'change' ? '0' : undefined"
                               :disabled="running && ['width', 'height'].includes(key)">
                    </label>
                </div>
            </fieldset>
            <div class="actions">
                <button v-if="choices.length < 3" type="button" data-testid="sheet-comparison-add"
                        :disabled="running" @click="add">{{ t('settings.addSheet') }}</button>
                <button v-else type="button" :disabled="running" @click="choices.pop()">
                    {{ t('sheetCompare.remove') }}
                </button>
                <small>{{ t('sheetCompare.stockHint') }}</small>
            </div>
            <div class="actions">
                <button v-if="running" type="button" data-testid="sheet-comparison-stop" @click="emit('stop')">
                    {{ t('common.cancel') }}
                </button>
                <button v-else type="button" class="start" data-testid="sheet-comparison-start"
                        :disabled="!canStart" @click="start">
                    {{ t('sheetCompare.run', { n: choices.length }) }}
                </button>
                <small>{{ t('sheetCompare.jobs') }}</small>
            </div>
            <p v-if="notice" role="status" class="notice">{{ notice }}</p>
            <section v-if="report" data-testid="sheet-comparison-results">
                <p class="basis" role="status">{{ basis }}</p>
                <div class="cards">
                    <article v-for="card of cards" :key="card.index" :class="{ winner: card.winner }"
                             :data-testid="'sheet-comparison-row-' + card.index">
                        <header>
                            <strong>{{ card.name }}</strong>
                            <span v-if="card.state">{{ card.state }}</span>
                        </header>
                        <dl>
                            <template v-for="[key, value] of card.metrics" :key="key">
                                <dt>{{ key }}</dt><dd>{{ value }}</dd>
                            </template>
                        </dl>
                        <button v-if="card.slug" type="button" :disabled="running || !canOpen(card.slug)"
                                :data-testid="'sheet-comparison-open-' + card.index" @click="emit('open', card.slug)">
                            {{ t('sheetCompare.open') }}
                        </button>
                    </article>
                </div>
                <p class="note">{{ method }}</p>
                <div class="actions" v-if="!running">
                    <button type="button" data-testid="sheet-comparison-print" @click="printQuote">
                        {{ t('sheetCompare.print') }}
                    </button>
                    <button type="button" data-testid="sheet-comparison-csv" :disabled="csvState === 'disabled'" @click="exportCsv">
                        <span v-if="csvState === 'locked'">🔒</span> {{ t('report.csv') }}
                    </button>
                </div>
            </section>
        </div>
        <Teleport v-if="printTarget && report" :to="printTarget">
            <section id="sheet-comparison-print">
                <h1>NestorCut · {{ t('sheetCompare.title') }}</h1>
                <p>{{ material }} · {{ labels.load }} {{ money(report.load) }}</p>
                <p>{{ basis }}</p>
                <table>
                    <thead><tr>
                        <th>{{ t('report.sheet.format') }}</th>
                        <th v-for="card in cards" :key="card.index">{{ card.name }}<br>{{ card.state }}</th>
                    </tr></thead>
                    <tbody>
                        <tr v-for="([label], i) of cards[0].metrics" :key="label">
                            <th>{{ label }}</th>
                            <td v-for="card in cards" :key="card.index">{{ card.metrics[i][1] }}</td>
                        </tr>
                    </tbody>
                </table>
                <p>{{ method }}</p>
            </section>
        </Teleport>
    </details>
</template>

<script setup>
import { sheetChoices, readSheetChoices, quoteSheets, sheetQuoteCsv } from '~/utils/sheetComparison'
import { fmtArea, fmtLengthValue, unitLabel } from '~/utils/units'
import { intlTag } from '~/utils/i18n'
import { reportExportState } from '~/utils/reportExport'
import { flagOn } from '~/utils/runtimeFlag'
import { createLockedClickGuard, guardedLockedClick, resolveLockedClick } from '~/utils/userRefresh'

const props = defineProps({
    sheets: { type: Array, required: true },
    unit: { type: String, required: true },
    busy: Boolean,
    blocked: String,
    running: Boolean,
    canOpen: { type: Function, required: true },
    progress: Number,
    results: { type: Array, default: () => [] },
})
const emit = defineEmits(['start', 'stop', 'open'])
const { t, fmtPercent, fmtNumber, locale } = useLocale()
const material = ref('')
const loading = ref('')
const choices = ref([])
const submitted = ref('')
const printTarget = ref(null)

function initialize(event) {
    if (!event.target.open || choices.value.length) return
    const presets = sheetChoices(props.sheets, props.unit)
    choices.value = presets.slice(0, props.sheets.length >= 3 ? 3 : 2)
}
function add() {
    const next = sheetChoices([...choices.value, ...props.sheets], props.unit)
    choices.value.push(next[2] || { width: '', height: '', price: '', stock: '', change: '' })
}
const labels = computed(() => ({
    width: t('settings.width') + ' ' + unitLabel(props.unit),
    height: t('settings.height') + ' ' + unitLabel(props.unit),
    price: t('sheetCompare.price'),
    stock: t('report.supply.stock'),
    load: t('sheetCompare.load'),
    change: t('sheetCompare.change'),
}))
const input = computed(() => readSheetChoices(choices.value, props.unit, loading.value))
const canStart = computed(() => !props.busy && !props.running && !props.blocked && !input.value.error)
const dimensions = computed(() => JSON.stringify(input.value.formats))
function start() {
    if (!canStart.value) return
    submitted.value = dimensions.value
    emit('start', input.value.formats)
}
const stale = computed(() => submitted.value && submitted.value !== dimensions.value)
const progressText = computed(() => t('sheetCompare.progress', { n: props.progress, total: choices.value.length }))
const notice = computed(() => {
    if (props.running) return progressText.value
    if (input.value.error) return t(input.value.error)
    if (props.blocked) return props.blocked
    if (stale.value && props.results.length) return t('sheetCompare.changed')
    return ''
})
const report = computed(() => {
    if (!submitted.value || stale.value || !props.results.length) return null
    return quoteSheets(input.value, props.results)
})
const currency = computed(() => new Intl.NumberFormat(intlTag(locale.value), { style: 'currency', currency: 'EUR' }))
const money = cents => cents == null ? '—' : currency.value.format(cents / 100)
const number = value => Number.isFinite(value) ? fmtNumber(value, 0) : '—'
const method = computed(() => t('sheetCompare.method') + ' ' + t('sheetCompare.timing'))
const basis = computed(() => {
    const { finished, differentBudgets, ranked, money: priced, saving, savingPct } = report.value
    if (!finished) return t('sheetCompare.unfinished')
    if (differentBudgets) return t('sheetCompare.differentBudgets')
    if (!ranked) return t('sheetCompare.notRanked')
    if (!priced) return t('sheetCompare.byArea')
    if (report.value.wasteTieBreak) return t('sheetCompare.wasteTie')
    return saving > 0
        ? t('sheetCompare.saving', { amount: money(saving), percent: savingPct < 0.01 ? '< ' + fmtPercent(0.01, 2) : fmtPercent(savingPct, savingPct < 0.1 ? 2 : 1) })
        : t('sheetCompare.tie')
})

function cardStatus({ result, complete, winner }) {
    if (!result) return t('sheetCompare.skipped')
    if (complete) return winner ? t('sheetCompare.best') : t('sheetCompare.complete')
    if (result.reason === 'search') return t('sheetCompare.noSolution')
    if (result.reason === 'geometry') return t('sheetCompare.geometry') + ' ' + result.error
    if (result.reason === 'interrupted') return [t('sheetCompare.interrupted'), result.error].filter(Boolean).join(' ')
    return result.error || t('sheetCompare.incomplete')
}

const cards = computed(() => report.value.rows.map(row => {
    const { index, result, complete, winner } = row
    const length = mm => fmtLengthValue(mm, props.unit, 6, locale.value)
    const name = length(row.width) + ' × ' + length(row.height) + ' ' + unitLabel(props.unit)
    const state = cardStatus(row)
    const metrics = [
        [t('sheetCompare.option'), number(result?.option + 1)],
        [t('report.placement.placed'), number(result?.placed)],
        [t('live.sheets'), number(result?.sheets)],
        [t('result.densityFull'), Number.isFinite(result?.density) ? fmtPercent(result.density) : '—'],
        [t('sheetCompare.budget'), number(result?.budgetSec)],
        [t('sheetCompare.elapsed'), Number.isFinite(result?.elapsedMs) ? fmtNumber(result.elapsedMs / 1000, 3) : '—'],
        [t('sheetCompare.area'), complete ? fmtArea(row.area, props.unit, locale.value) : '—'],
        [labels.value.price, money(row.price)],
        [labels.value.stock, number(row.stock)],
        [t('sheetCompare.purchase'), number(row.extra) + ' · ' + money(row.purchase)],
        [t('sheetCompare.material'), money(row.material)],
        [t('sheetCompare.wasteArea'), row.wasteArea == null ? '—' : fmtArea(row.wasteArea, props.unit, locale.value)],
        [t('sheetCompare.wasteCost'), money(row.wasteCost)],
        [t('sheetCompare.handling'), money(row.handling)],
        [labels.value.change, money(row.change)],
        [t('sheetCompare.changes'), number(row.changes)],
        [t('sheetCompare.changeCost'), money(row.changeCost)],
        [t('sheetCompare.difference'), money(row.difference)],
        [t('report.total'), money(row.total)],
    ]
    return { index, name, state, winner, metrics, slug: result?.slug }
}))

async function printQuote() {
    printTarget.value = document.body
    await nextTick()
    try { window.print() } finally { printTarget.value = null }
}

function download() {
    const price = value => value == null ? '' : (value / 100).toFixed(2)
    const headers = [
        t('reportPdf.field.material'), t('report.sheet.format'), t('sheetCompare.status'),
        t('report.placement.placed'), t('live.sheets'), t('result.densityFull') + ' (%)',
        t('sheetCompare.area') + ' (m²)', labels.value.price, labels.value.stock, labels.value.load,
        t('report.supply.new'), t('sheetCompare.purchase') + ' (€)', t('sheetCompare.material') + ' (€)',
        t('sheetCompare.handling') + ' (€)', t('report.total') + ' (€)', t('sheetCompare.title'),
        labels.value.change, t('sheetCompare.changes'), t('sheetCompare.changeCost') + ' (€)',
        t('sheetCompare.wasteArea') + ' (m²)', t('sheetCompare.wasteCost') + ' (€)',
        t('sheetCompare.option'), t('sheetCompare.difference') + ' (€)', t('sheetCompare.budget'), t('sheetCompare.elapsed'),
    ]
    const rows = report.value.rows.map((r, i) => [
        material.value, cards.value[i].name, cards.value[i].state || t('sheetCompare.complete'),
        r.result?.placed, r.result?.sheets, r.result?.density,
        r.complete ? Number((r.area / 1e6).toFixed(8)) : '', price(r.price), r.stock, price(report.value.load),
        r.extra, price(r.purchase), price(r.material), price(r.handling), price(r.total), basis.value,
        price(r.change), r.changes, price(r.changeCost),
        r.wasteArea == null ? '' : Number((r.wasteArea / 1e6).toFixed(8)), price(r.wasteCost),
        r.result?.option == null ? '' : r.result.option + 1, price(r.difference), r.result?.budgetSec,
        r.result?.elapsedMs == null ? '' : (r.result.elapsedMs / 1000).toFixed(3),
    ])
    const blob = new Blob([sheetQuoteCsv(headers, rows)], { type: 'text/csv;charset=utf-8' })
    const link = document.createElement('a')
    link.href = URL.createObjectURL(blob)
    link.download = 'NestorCut-comparison.csv'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

// Keep the report's existing CSV entitlement, including a plan changed in another tab.
const { data: user } = useNuxtData('user')
const config = useRuntimeConfig()
const csvState = computed(() => reportExportState(user.value?.compute?.level, flagOn(config.public.paidPlansDisabled)))
const openBuyCredits = useBuyCreditsOpener()
const guard = createLockedClickGuard()
const refresh = useUserRefresh()
let mounted = true
onBeforeUnmount(() => { mounted = false })
function exportCsv() {
    if (csvState.value === 'enabled') return download()
    if (csvState.value !== 'locked') return
    const current = report.value
    return guardedLockedClick({
        guard,
        resolve: () => resolveLockedClick({
            refreshIfOlderThan: refresh.refreshIfOlderThan,
            readState: () => csvState.value,
        }),
        isCurrent: () => mounted && current === report.value && !props.running,
        onProceed: download,
        onPaywall: () => openBuyCredits({ source: 'export' }),
    })
}
</script>

<style scoped>
.compare {
    margin: 16px 0;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-l);
    color: var(--text);
    font-size: var(--fs-14);
    line-height: 1.45;
    overflow-wrap: anywhere;
    font-variant-numeric: tabular-nums;
    container-type: inline-size;
}
summary {
    padding: 14px 16px;
    color: var(--accent);
    background: var(--info-bg);
    border-radius: inherit;
    cursor: pointer;
    font-weight: 650;
}
.workspace, section, article { display: grid; gap: 12px; }
.workspace { padding: 16px; }
p, dl, dd, fieldset { margin: 0; }
fieldset, article {
    min-width: 0;
    padding: 12px;
    border: 1px solid var(--separator-secondary);
    border-radius: var(--radius);
}
fieldset, .notice { background: var(--fill-tertiary); }
legend, header { font-weight: 650; }
legend { padding: 0 6px; }
.common, .fields, .cards { display: grid; gap: 12px; }
.common { grid-template-columns: 2fr 1fr; }
.fields { grid-template-columns: 1fr 1fr 1.1fr 0.8fr 1.5fr; }
.cards { grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr)); }
label, small, .note, dt { color: var(--text-2); font-size: var(--fs-13); }
label { min-width: 0; display: flex; flex-direction: column; justify-content: flex-end; gap: 4px; }
input, button {
    background: var(--surface);
    color: var(--text);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    padding: 8px 10px;
    font: inherit;
    min-height: 38px;
}
input { min-width: 0; width: 100%; font-size: var(--fs-16); box-sizing: border-box; }
.actions { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.actions small { flex: 1 1 245px; }
button { cursor: pointer; font-weight: 600; }
button:disabled, input:disabled { opacity: .6; cursor: default; }
button:hover:not(:disabled), .winner { border-color: var(--accent); }
.start { background: var(--accent); color: var(--on-accent); border-color: var(--accent); }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.notice, .basis { padding: 10px; border-radius: var(--radius); }
.basis, .winner { background: var(--info-bg); }
.basis, .winner header { font-weight: 650; color: var(--accent); }
header span { display: block; font-size: var(--fs-13); }
dl { display: grid; grid-template-columns: 1fr 1fr; align-content: start; gap: 6px; }
dd { text-align: right; }
dt:last-of-type, dd:last-of-type { font-weight: 700; font-size: var(--fs-16); color: var(--text); }
article { grid-template-rows: auto 1fr auto; }
article button { align-self: end; }
@container (min-width: 611px) {
    article header { min-height: 3em; }
}
@container (max-width: 610px) {
    .fields { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .fields label:last-child { grid-column: 1 / -1; }
    .common { grid-template-columns: 1fr; }
    .workspace { padding: 10px; }
}
#sheet-comparison-print { display: none; }
@media print {
    :global(body:has(> #sheet-comparison-print) > :not(#sheet-comparison-print)) { display: none !important; }
    #sheet-comparison-print { display: block; color: black; background: white; font: 10pt/1.3 sans-serif; overflow-wrap: anywhere; }
    #sheet-comparison-print table { width: 100%; table-layout: fixed; border-collapse: collapse; margin: 1em 0; }
    #sheet-comparison-print th, #sheet-comparison-print td { border: 1px solid #bbb; padding: 4pt; text-align: right; }
    #sheet-comparison-print th:first-child { text-align: left; }
}
</style>
