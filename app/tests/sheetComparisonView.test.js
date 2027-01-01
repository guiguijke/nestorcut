import { resolve } from 'node:path'
import { nextTick, reactive, ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountSfc } from './helpers/mountSfc'
import * as i18n from '../utils/i18n'
import * as units from '../utils/units'
import * as sheetComparison from '../utils/sheetComparison'
import * as reportExport from '../utils/reportExport'
import * as runtimeFlag from '../utils/runtimeFlag'
import * as userRefresh from '../utils/userRefresh'

afterEach(() => vi.unstubAllGlobals())

async function setup() {
    const locale = ref('fr')
    const user = ref({ compute: { level: 'free' } })
    const paywall = vi.fn()
    const props = reactive({
        sheets: [{ width: '1000', height: '2000', count: '1' }], unit: 'mm',
        canOpen: () => true, onStart: vi.fn(), onOpen: vi.fn(), onStop: vi.fn(), results: [],
    })
    class TestDocument { activeElement = null }
    vi.stubGlobal('Document', TestDocument)
    vi.stubGlobal('document', new TestDocument())
    const view = await mountSfc(resolve(__dirname, '../components/SheetComparison.vue'), {
        props,
        globals: {
            useLocale: () => ({
                t: (key, params) => i18n.translate(key, locale.value, params), locale,
                fmtNumber: (n, digits) => i18n.formatNumber(n, locale.value, digits),
                fmtPercent: (n, digits) => i18n.formatPercent(n, locale.value, digits),
            }),
            useRuntimeConfig: () => ({ public: { paidPlansDisabled: false } }),
            useNuxtData: () => ({ data: user }),
            useBuyCreditsOpener: () => paywall,
            useUserRefresh: () => ({ refreshIfOlderThan: () => true }),
        },
        modules: {
            '~/utils/sheetComparison': sheetComparison, '~/utils/i18n': i18n,
            '~/utils/units': units, '~/utils/reportExport': reportExport,
            '~/utils/runtimeFlag': runtimeFlag, '~/utils/userRefresh': userRefresh,
        },
    })
    const find = id => view.byTestId('sheet-comparison-' + id)
    view.byTestId('sheet-comparison').props.onToggle({ target: { open: true } })
    await nextTick()
    const change = async (id, value) => {
        // Vue's v-model directive reads activeElement when the bound value changes.
        find(id).getRootNode = () => document
        find(id).props['onUpdate:modelValue'](value)
        await nextTick()
    }
    const finish = async () => {
        await view.click(find('start'))
        props.results = [2, 1].map((sheets, index) => ({
            index, slug: 'layout-' + index, sheets, complete: true, placed: 30, density: 63.5,
        }))
        await nextTick()
    }
    return { view, props, find, change, finish, paywall, user }
}

describe('sheet comparison in the project', () => {
    it('updates replacement charges and unused material on screen, print and CSV without a new run', async () => {
        const { view, props, find, change, finish, user } = await setup()
        await change('price-0', '34')
        await change('price-1', '75')
        await change('load', '4')
        await finish()
        for (const result of props.results) result.partsAreaMm2 = 2000000
        await change('change-0', '3,00')
        expect(props.onStart).toHaveBeenCalledOnce()
        expect(view.textOf(find('results'))).toContain('À coût égal')
        expect(view.textOf(find('row-1'))).toContain('Meilleur choix')
        expect(view.textOf(find('row-0'))).not.toContain('Meilleur choix')
        expect(view.textOf(find('row-0'))).toContain('Changements de tôle 1 Frais de changement 3,00 €')
        expect(view.textOf(find('row-1'))).toContain('Dont perte matière 27,00 €')
        expect(view.textOf(find('row-0'))).toContain('Total 79,00 €')
        user.value.compute.level = 'standard'
        await nextTick()
        document.body = { children: [] }
        let printed
        vi.stubGlobal('window', { print: () => { printed = view.textOf(document.body) } })
        await view.click(find('print'))
        expect(printed).toContain('Dont perte matière 27,00 € 34,00 €')
        document.createElement = () => ({ click: vi.fn() })
        const createObjectURL = vi.fn(() => 'blob:quote')
        vi.stubGlobal('URL', { createObjectURL, revokeObjectURL: vi.fn() })
        await view.click(find('csv'))
        const [header, a, b] = (await createObjectURL.mock.calls[0][0].text()).split('\r\n')
        expect(header).toContain('Prix par changement (€),Changements de tôle,Frais de changement (€),Surface en chute (m²),Dont perte matière (€)')
        expect(a).toContain(',0.00,0,0.00,1.125,27.00,')
        expect(b).toContain(',3.00,1,3.00,2,34.00,')
        await change('change-0', '-1')
        expect(find('results')).toBeFalsy()
        await change('change-0', '')
        expect(view.textOf(find('row-0'))).toContain('Total 76,00 €')
        expect(props.onStart).toHaveBeenCalledOnce()
    })
    it('does not round a one-cent saving down to zero percent', async () => {
        const { view, find, change, finish } = await setup()
        await change('price-0', '34')
        await change('price-1', '75')
        await change('load', '4')
        await change('change-0', '3,01')
        await finish()
        expect(view.textOf(find('results'))).toContain('0,01 € (0,01 %)')
    })
    it('shows the priced option, actual duration, search budget and exact price differences on screen, print and CSV', async () => {
        const { view, props, find, change, finish, user } = await setup()
        await change('price-0', '34')
        await change('price-1', '75.01')
        await change('load', '4')
        await finish()
        Object.assign(props.results[0], { option: 1, elapsedMs: 14501, budgetSec: 13 })
        Object.assign(props.results[1], { option: 0, elapsedMs: 5250, budgetSec: 13 })
        user.value.compute.level = 'standard'
        await nextTick()
        expect(view.textOf(find('row-0'))).toContain('Option du plan 2')
        expect(view.textOf(find('row-0'))).toContain('Budget de recherche (s) 13 Temps écoulé (s) 14,501')
        expect(view.textOf(find('row-1'))).toContain('Écart au coût minimal 3,01 €')

        document.body = { children: [] }
        let printed
        vi.stubGlobal('window', { print: () => { printed = view.textOf(document.body) } })
        await view.click(find('print'))
        expect(printed).toContain('Option du plan 2 1')
        expect(printed).toContain('Budget de recherche (s) 13 13 Temps écoulé (s) 14,501 5,25')
        expect(printed).toContain('Écart au coût minimal 0,00 € 3,01 €')
        expect(view.textOf(document.body)).toBe('')

        document.createElement = () => ({ click: vi.fn() })
        const createObjectURL = vi.fn(() => 'blob:quote')
        vi.stubGlobal('URL', { createObjectURL, revokeObjectURL: vi.fn() })
        await view.click(find('csv'))
        const [header, a, b] = (await createObjectURL.mock.calls[0][0].text()).split('\r\n')
        expect(header).toContain('Option du plan,Écart au coût minimal (€),Budget de recherche (s),Temps écoulé (s)')
        expect(a).toMatch(/,2,0\.00,13,14\.501$/)
        expect(b).toMatch(/,1,3\.01,13,5\.250$/)
    })

    it('states why a search is excluded and avoids ranking interrupted or unequal trials', async () => {
        const { view, props, find, finish } = await setup()
        await finish()
        props.results[0].budgetSec = 13
        props.results[1].budgetSec = 10
        await nextTick()
        expect(view.textOf(find('results'))).toContain('Les budgets de recherche ne sont pas comparables')
        expect(view.textOf(find('results'))).not.toContain('Meilleur choix')
        for (const [reason, text] of [
            ['search', 'Un autre placement reste possible'],
            ['geometry', 'Format incompatible avec ces réglages'],
            ['interrupted', 'Calcul interrompu'],
        ]) {
            props.results[1] = { index: 1, reason, error: 'refusal' }
            await nextTick()
            expect(view.textOf(find('row-1'))).toContain(text)
            expect(view.textOf(find('results'))).not.toContain('Meilleur choix')
        }
    })

    it('waits for the selected layout and disables it again after deletion', async () => {
        const { props, find, finish } = await setup()
        const available = ref([])
        props.canOpen = slug => available.value.includes(slug)
        await finish()
        expect(find('open-1').props.disabled).toBe(true)
        available.value = ['layout-1']
        await nextTick()
        expect(find('open-1').props.disabled).toBe(false)
        expect(find('open-0').props.disabled).toBe(true)
        available.value = []
        await nextTick()
        expect(find('open-1').props.disabled).toBe(true)
    })

    it('sends only dimensions, reprices in place, opens the matching result and hides stale quotes', async () => {
        const { view, props, find, change, finish } = await setup()
        await change('price-0', '34')
        await change('price-1', '75')
        await change('load', '4')
        await finish()
        expect(props.onStart).toHaveBeenCalledWith([{ width: 1000, height: 2000 }, { width: 1250, height: 2500 }])
        expect(view.textOf(find('row-0'))).toContain('Meilleur choix')
        expect(view.textOf(find('row-0'))).toContain('Total 76,00 €')
        await change('load', '10')
        expect(view.textOf(find('row-1'))).toContain('Meilleur choix')
        expect(view.textOf(find('row-1'))).toContain('Total 85,00 €')
        expect(props.onStart).toHaveBeenCalledOnce()
        await view.click(find('open-1'))
        expect(props.onOpen).toHaveBeenCalledWith('layout-1')
        await change('width-1', '1800')
        expect(find('results')).toBeNull()
        expect(props.sheets).toEqual([{ width: '1000', height: '2000', count: '1' }])
    })

    it('prevents invalid submissions and keeps cancellation available while running', async () => {
        const { view, props, find, change } = await setup()
        await view.click(find('add'))
        expect(find('width-2')).toBeTruthy()
        await change('price-2', '-1')
        expect(find('start').props.disabled).toBe(true)
        await view.click(find('start'))
        expect(props.onStart).not.toHaveBeenCalled()
        props.running = true
        props.progress = 1
        await nextTick()
        expect(find('width-2').props.disabled).toBe(true)
        await view.click(find('stop'))
        expect(props.onStop).toHaveBeenCalledOnce()
    })

    it('respects the report CSV entitlement and leaves the comparison visible', async () => {
        const { view, find, finish, paywall, user } = await setup()
        await finish()
        await view.click(find('csv'))
        expect(paywall).toHaveBeenCalledWith({ source: 'export' })
        expect(view.textOf(find('results'))).toContain('Comparaison par surface')
        user.value.compute.level = 'standard'
        await nextTick()
        const link = { click: vi.fn() }
        document.createElement = () => link
        const url = { createObjectURL: vi.fn(() => 'blob:quote'), revokeObjectURL: vi.fn() }
        vi.stubGlobal('URL', url)
        await view.click(find('csv'))
        expect(link.click).toHaveBeenCalledOnce()
        expect(paywall).toHaveBeenCalledOnce()
        const csv = await url.createObjectURL.mock.calls[0][0].text()
        expect(csv).toContain('1000 × 2000 mm')
        expect(csv).toContain('1250 × 2500 mm')
    })
})
