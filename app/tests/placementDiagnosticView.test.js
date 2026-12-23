import { describe, expect, it, vi } from 'vitest'
import { resolve } from 'node:path'
import { ref } from 'vue'
import { mountSfc } from './helpers/mountSfc'
import { translate, formatNumber } from '../utils/i18n/index'
import { fmtLengthValue, fmtLengthMax, mmToDisplay, unitLabel } from '../utils/units'

const initial = {
    kind: 'too_large', slug: 'opaque', part: 1, block: false, angle: 0,
    width: 110, height: 50, sheetWidth: 100, sheetHeight: 150, sheet: 0,
    minWidth: 114, minHeight: 54, missingWidth: 14, missingHeight: 0,
    slackWidth: -14, slackHeight: 96, edge: 2, margin: 0, space: 3,
    alternative: { angle: 90, sheet: 0, sheetWidth: 100, sheetHeight: 150 },
}

function display(diagnostic = {}, props = {}, unit = 'mm') {
    return mountSfc(resolve(__dirname, '../components/PlacementDiagnostic.vue'), {
        props: { fileName: 'plaque.dxf', diagnostic: { ...initial, ...diagnostic }, ...props },
        globals: {
            useLocale: () => ({
                t: (key, params) => translate(key, 'fr', params),
                fmtNumber: (value, digits) => formatNumber(value, 'fr', digits),
            }),
            useUnit: () => ({
                unit: ref(unit),
                unitLabel: ref(unitLabel(unit)),
                mmToDisplay: value => mmToDisplay(value, unit),
                fmtLengthMax: (value, digits) => fmtLengthMax(value, unit, digits, 'fr'),
                fmtLengthValue: (value, digits) => fmtLengthValue(value, unit, digits, 'fr'),
            }),
        },
    })
}

describe('PlacementDiagnostic', () => {
    it('only offers the additional angle for an editable, measured part and waits for a click', async () => {
        const onApplyRotation = vi.fn()
        const props = { canApplyRotation: true, onApplyRotation }
        for (const diagnostic of [{ kind: 'shape' }, { edge: -1 }, { alternative: null }]) {
            const view = await display(diagnostic, props)
            expect(view.byTestId('placement-apply-rotation')).toBeNull()
        }
        const view = await display({}, props)
        const button = view.byTestId('placement-apply-rotation')
        expect(view.textOf(button)).toContain('Autoriser aussi 90° pour cette fiche')
        expect(onApplyRotation).not.toHaveBeenCalled()
        await view.click(button)
        expect(onApplyRotation).toHaveBeenCalledOnce()
    })

    it('identifies the part and the missing width, offers a checked orientation and only emits navigation', async () => {
        const onReveal = vi.fn(), onSettings = vi.fn()
        const view = await display({}, { onReveal, onSettings })
        const text = view.text()
        for (const fragment of ['plaque.dxf', 'Pièce 2', 'X +14', 'Y +0', '114 × 54 mm', '90°', 'tôle 1 vide', 'pas été facturée']) {
            expect(text).toContain(fragment)
        }
        expect(text).not.toContain('opaque')
        expect(view.buttons()).toHaveLength(2)
        expect(onReveal).not.toHaveBeenCalled()
        await view.click(view.byTestId('placement-file'))
        expect(onReveal).toHaveBeenCalledOnce()
        expect(onSettings).not.toHaveBeenCalled()
        await view.click(view.byTestId('placement-settings'))
        expect(onSettings).toHaveBeenCalledOnce()
    })

    it('keeps an edge limit distinct from spacing and rounds it down', async () => {
        const view = await display({ width: 98, minWidth: 102, missingWidth: 2, alternative: null }, { edgeLimit: 0.98 })
        expect(view.text()).toContain('Distance au bord 2 mm')
        expect(view.text()).toContain('Jeu entre pièces 3 mm')
        expect(view.text()).toContain('distance au bord maximale estimée pour cette commande est de 0,9 mm')
        expect(view.byTestId('placement-rotation')).toBeNull()
    })

    it('rounds minimum dimensions up in inches and preserves independent edge and spacing', async () => {
        const view = await display({ edge: 0, margin: 0.02, width: 101.57, height: 25.36,
            minWidth: 101.61, minHeight: 25.4, missingWidth: 1.61, space: 2.54 }, {}, 'inch')
        expect(view.text()).toContain('4,0004 × 1 "')
        expect(view.text()).toContain('Distance au bord 0 "')
        expect(view.text()).toContain('Jeu entre pièces 0,1 "')
        expect(view.text()).not.toContain(' mm')
    })

    it.each(['shape', 'overhang'])('never implies a rectangular fit on %s', async which => {
        const view = await display(which === 'shape' ? { kind: 'shape' } : { edge: -1 })
        expect(view.byClass('placement__sheet')).toHaveLength(0)
        expect(view.byTestId('placement-rotation')).toBeNull()
        expect(view.text()).not.toContain('Minimum')
        if (which === 'shape') expect(view.text()).toContain('zones interdites')
    })

    it.each([['tight', 0, 'à la limite'], ['search', 12, 'nouvelle recherche']])(
        'distinguishes %s from proven oversize without suggesting less edge clearance',
        async (kind, slack, expected) => {
            const view = await display({ kind, block: true, edge: 0, alternative: null,
                width: 100 - slack, minWidth: 100 - slack, slackWidth: slack, missingWidth: 0 }, { demo: true })
            expect(view.text()).toContain(expected)
            expect(view.text()).toContain('Bloc entier')
            expect(view.text()).toContain('X ' + slack)
            expect(view.text()).not.toMatch(/facturée|[Rr]édui|Dimensions manquantes/)
        },
    )
})
