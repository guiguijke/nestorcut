<template>
    <details class="orders" data-testid="order-comparison">
        <summary data-testid="order-comparison-toggle">
            {{ t('order.compare') }}
            <span class="orders__line">
                {{ t('report.placement.placed') }} {{ number(comparison.before.placed) }} → {{ number(comparison.after.placed) }}
                · {{ t('live.sheets') }} {{ number(comparison.before.sheets) }} → {{ number(comparison.after.sheets) }}
            </span>
            <small v-if="option === 0 && reoptimization?.candidate === 'kept' && reoptimization.from === comparison.previousSlug"
                   data-testid="order-reused">{{ t('order.reused') }}</small>
        </summary>
        <table data-testid="order-comparison-table" :aria-label="t('order.compare')">
            <thead>
                <tr>
                    <td></td>
                    <th scope="col">
                        {{ t('order.previous') }}
                        <small v-if="comparison.previousAltCount > 1">
                            {{ t('result.option', { n: comparison.previousAltId + 1 }) }}
                        </small>
                    </th>
                    <th scope="col">
                        {{ t('order.shown') }}
                        <small>{{ t('result.option', { n: option + 1 }) }}</small>
                    </th>
                </tr>
            </thead>
            <tbody>
                <tr v-for="metric in metrics" :key="metric.key">
                    <th scope="row">{{ t(metric.label) }}</th>
                    <td>{{ metric.before }}</td>
                    <td :class="{ changed: metric.before !== metric.after }">{{ metric.after }}</td>
                </tr>
            </tbody>
            <tbody>
                <tr class="orders__section">
                    <th scope="col">{{ t('report.placement.part') }}</th>
                    <th colspan="2" scope="colgroup">{{ t('order.perPart') }}</th>
                </tr>
                <tr v-for="row in comparison.rows" :key="row.key" data-testid="order-comparison-row">
                    <th scope="row"><bdi>{{ row.name }}</bdi></th>
                    <td v-for="side in sides" :key="side" :class="{ changed: side === 'after' && changed(row) }">
                        <template v-if="row[side]">
                            {{ mode(row[side]) }} → {{ number(row[side].placed) }}
                            <small v-if="row[side].priority">
                                {{ t('report.placement.ranked', { n: row[side].priority }) }}
                            </small>
                            <small v-if="row[side].extra">
                                {{ t('report.placement.extra', { n: number(row[side].extra) }) }}
                            </small>
                        </template>
                        <template v-else>—</template>
                    </td>
                </tr>
            </tbody>
        </table>
        <button v-if="canOpen" type="button" class="orders__open" data-testid="order-open-previous"
                @click="emit('previous')">
            {{ t('order.openPrevious') }}<template v-if="previousDate"> · {{ previousDate }}</template>
        </button>
        <p v-else class="orders__missing">{{ t('order.unavailable') }}</p>
    </details>
</template>

<script setup>
import { intlTag } from '~/utils/i18n'

const props = defineProps({
    comparison: { type: Object, required: true },
    option: { type: Number, required: true },
    reoptimization: Object,
    canOpen: Boolean,
})
const emit = defineEmits(['previous'])
const { t, fmtNumber, fmtPercent, locale } = useLocale()
const { fmtArea } = useUnit()
const sides = ['before', 'after']
const number = n => Number.isFinite(n) ? fmtNumber(n, 0) : '—'
const previousDate = computed(() => {
    const time = props.comparison.previousCreatedAt
    if (!time || !Number.isFinite(new Date(time).getTime())) return ''
    return new Intl.DateTimeFormat(intlTag(locale.value), {
        dateStyle: 'short', timeStyle: 'short',
    }).format(new Date(time))
})
function mode(row) {
    if (row.mode === 'fixed') return number(row.requested)
    if (row.mode === 'exact') return t('order.exact', { n: number(row.ratio) })
    return row.ratio > 1 ? t('order.maxRatio', { n: number(row.ratio) }) : t('order.max')
}
function changed(row) {
    return ['requested', 'placed', 'extra', 'mode', 'priority', 'ratio']
        .some(key => row.before?.[key] !== row.after?.[key])
}
const metrics = computed(() => {
    const { before, after } = props.comparison
    const scale = Math.max(before.offcutMm2 || 0, after.offcutMm2 || 0)
    const area = mm2 => Number.isFinite(mm2) ? fmtArea(mm2, scale) : '—'
    const rows = []
    function add(key, label, format = number) {
        rows.push({ key, label, before: format(before[key]), after: format(after[key]) })
    }
    add('requested', 'order.fixed')
    add('placed', 'report.placement.placed')
    if (before.unplaced > 0 || after.unplaced > 0) add('unplaced', 'order.unplaced')
    if (before.lots != null || after.lots != null) {
        add('lots', 'order.lots')
        add('extra', 'order.extra')
    }
    add('sheets', 'live.sheets')
    if (before.newSheets != null || after.newSheets != null) add('newSheets', 'report.supply.new')
    if (before.densityPct != null || after.densityPct != null) {
        add('densityPct', 'result.densityFull', pct => Number.isFinite(pct) ? fmtPercent(pct) : '—')
    }
    if (before.offcutMm2 != null || after.offcutMm2 != null) add('offcutMm2', 'order.offcut', area)
    return rows
})
</script>

<style scoped>
.orders {
    color: var(--label-primary);
    text-align: left;
    line-height: 1.4;
    font-size: var(--fs-13);
    font-variant-numeric: tabular-nums;
    overflow-wrap: anywhere;
    border: 1px solid var(--separator-secondary);
    border-radius: var(--radius);
}
summary {
    padding: var(--sp-2) var(--sp-3);
    color: var(--accent-primary);
    font-weight: 650;
    cursor: pointer;
    background: var(--info-bg);
    border-radius: inherit;
}
.orders__line { display: block; color: var(--label-primary); font-weight: 500; }
table { border-collapse: collapse; table-layout: fixed; width: 100%; }
th, td { padding: 6px; border-bottom: 1px solid var(--separator-secondary); text-align: right; }
th:first-child, td:first-child { width: 39%; text-align: left; }
tbody th { font-weight: 500; }
.orders__section, thead { background-color: var(--fill-tertiary); }
.orders__section th { font-weight: 650; }
small { display: block; color: var(--label-secondary); font-size: var(--fs-12); font-weight: 400; }
.changed { font-weight: 700; background: var(--info-bg); }
.orders__open, .orders__missing { width: 100%; padding: var(--sp-3); font-size: inherit; }
.orders__open { cursor: pointer; color: var(--accent-primary); text-decoration: underline; font-weight: 600; }
.orders__missing { color: var(--label-secondary); }
</style>
