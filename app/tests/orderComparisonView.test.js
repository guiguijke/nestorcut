import { describe, expect, it, vi } from 'vitest'
import { resolve } from 'node:path'
import { nextTick, reactive, ref } from 'vue'
import { mountSfc } from './helpers/mountSfc'
import * as i18n from '../utils/i18n'
import { fmtArea } from '../utils/units'

async function mountComparison() {
    const locale = ref('fr')
    const comparison = reactive({
        previousSlug: 'previous', previousAltId: 0, previousAltCount: 2, previousCreatedAt: Date.UTC(2026, 8, 24),
        before: { requested: 90, placed: 90, sheets: 2, newSheets: null, offcutMm2: null, extra: 0, lots: null },
        after: { requested: 89, placed: 89, sheets: 2, newSheets: 0, offcutMm2: 10000, extra: 0, lots: null },
        rows: [{
            key: 'id-1', name: 'rectangle.dxf',
            before: { mode: 'fixed', requested: 90, placed: 90 },
            after: { mode: 'fixed', requested: 89, placed: 89 },
        }],
    })
    const onPrevious = vi.fn()
    const props = reactive({ comparison, option: 1, canOpen: true, onPrevious, reoptimization: null })
    const view = await mountSfc(resolve(__dirname, '../components/OrderComparison.vue'), {
        props,
        modules: { '~/utils/i18n': i18n },
        globals: {
            useLocale: () => ({
                t: (key, params) => i18n.translate(key, locale.value, params),
                fmtNumber: n => i18n.formatNumber(n, locale.value, 0), locale,
                fmtPercent: n => i18n.formatPercent(n, locale.value),
            }),
            useUnit: () => ({ fmtArea: (area, scale) => fmtArea(area, 'mm', locale.value, scale) }),
        },
    })
    return { view, props, comparison, onPrevious, locale }
}

describe('saved order comparison', () => {
    it('shows the displayed option, honest quantities and unknown stock separately from zero', async () => {
        const { view, comparison, onPrevious } = await mountComparison()
        expect(view.textOf(view.byTestId('order-comparison-toggle'))).toContain('90 → 89')
        expect(view.textOf(view.byTestId('order-comparison-row'))).toBe('rectangle.dxf 90 → 90 89 → 89')
        const table = view.textOf(view.byTestId('order-comparison-table'))
        expect(table).toContain('Plan précédent Option 1 Plan affiché Option 2')
        expect(table).toContain('À prévoir — 0')
        expect(table).toContain('— 10 000 mm²')
        expect(table).not.toContain('Lots complets')
        expect(onPrevious).not.toHaveBeenCalled()
        await view.click(view.byTestId('order-open-previous'))
        expect(onPrevious).toHaveBeenCalledOnce()
        expect(comparison.before.requested).toBe(90)
        comparison.after.placed = 86
        comparison.rows[0].after.placed = 86
        await nextTick()
        expect(view.textOf(view.byTestId('order-comparison-row'))).toContain('89 → 86')
        expect(view.textOf(view.byTestId('order-comparison-toggle'))).toContain('90 → 86')
    })

    it('shows missing quantities on either side only if there are any', async () => {
        const { view, comparison } = await mountComparison()
        comparison.before.unplaced = 0
        comparison.after.unplaced = 0
        await nextTick()
        expect(view.text()).not.toContain('Non placées')
        Object.assign(comparison.after, { requested: 101, placed: 91, unplaced: 10 })
        Object.assign(comparison.rows[0].after, { requested: 101, placed: 91 })
        await nextTick()
        expect(view.text()).toContain('Non placées 0 10')
        expect(view.text()).toContain('101 → 91')
        comparison.after.unplaced = 0
        comparison.before.unplaced = 3
        await nextTick()
        expect(view.text()).toContain('Non placées 3 0')
    })

    it('shows report percentages and credits reuse only for the retained layout', async () => {
        const { view, props, comparison } = await mountComparison()
        comparison.before.densityPct = 72.61
        comparison.after.densityPct = 74.19
        comparison.after.offcutMm2 = null
        props.reoptimization = { from: 'previous', candidate: 'kept' }
        await nextTick()
        expect(view.text()).toContain('Densité matière 72,6 % 74,2 %')
        expect(view.text()).not.toContain('Plus grande chute')
        expect(view.byTestId('order-reused')).toBeNull()
        props.option = 0
        comparison.before.densityPct = null
        await nextTick()
        expect(view.text()).toContain('Densité matière — 74,2 %')
        expect(view.textOf(view.byTestId('order-reused'))).toContain('Plan précédent adapté')
        props.reoptimization.candidate = 'outscored'
        await nextTick()
        expect(view.byTestId('order-reused')).toBeNull()
    })

    it('separates exact sets and prioritized extras and does not invent a demand for maximum fill', async () => {
        const { view, comparison } = await mountComparison()
        Object.assign(comparison.before, { requested: 0, placed: 10, lots: 5 })
        Object.assign(comparison.after, { requested: 0, placed: 11, lots: 5, extra: 1 })
        comparison.rows[0].before = { mode: 'exact', ratio: 2, placed: 10, extra: 0 }
        comparison.rows[0].after = { mode: 'max', ratio: 2, placed: 11, priority: 1, extra: 1 }
        await nextTick()
        expect(view.text()).toContain('Lots complets 5 5')
        expect(view.text()).toContain('En plus des lots 0 1')
        expect(view.text()).toContain('Lots × 2 → 10 Max. × 2 → 11')
        expect(view.text()).toContain('Priorité d’ajout 1')
        expect(view.text()).toContain('+1 en plus')
    })

    it('distinguishes an added reference from zero and hides navigation when the plan is gone', async () => {
        const { view, props, comparison, locale } = await mountComparison()
        props.canOpen = false
        comparison.rows[0].before = null
        comparison.rows[0].after.placed = 0
        await nextTick()
        expect(view.byTestId('order-open-previous')).toBeNull()
        expect(view.text()).toContain('Plan précédent indisponible')
        expect(view.text()).toContain('rectangle.dxf — 89 → 0')
        for (const language of i18n.LOCALES) {
            locale.value = language
            await nextTick()
            expect(view.text()).not.toMatch(/order\.|undefined|NaN|\{n\}/)
        }
    })
})
