import { describe, expect, it, vi } from 'vitest'
import { nextTick, reactive, ref } from 'vue'
import { resolve } from 'node:path'
import { mountSfc, passthrough } from './helpers/mountSfc'
import { LOCALES } from '../utils/i18n'
import * as labels from '../utils/dxfLayerText'
import * as layers from '../utils/dxfLayers'

async function open(overrides = {}) {
    const request = reactive({
        name: 'Plan.dxf',
        layers: [
            { name: 'Plan', count: 2, role: 'cut', paths: ['M0 0 H10 V10 H0 Z'] },
            { name: 'Gravure', count: 1, role: 'mark', paths: ['M2 2 H8'] },
            { name: 'Cotes', count: 1, role: 'info', paths: [], supported: false, types: ['DIMENSION'] },
        ],
        viewBox: '-1 -1 12 12', busy: false, error: null, ...overrides,
    })
    const onApply = vi.fn(), onCancel = vi.fn(), onClassic = vi.fn()
    const view = await mountSfc(resolve(__dirname, '../components/DxfLayerDialog.vue'), {
        props: { request, onApply, onCancel, onClassic },
        globals: { useLocale: () => ({ locale: ref('fr') }) },
        modules: { '~/utils/dxfLayers': layers, '~/utils/dxfLayerText': labels },
        components: { DialogWrapper: passthrough },
    })
    const get = key => view.byTestId('dxf-layers-' + key)
    const role = async (n, value) => {
        get('role-' + n).props.onChange({ target: { value } })
        await nextTick()
    }
    const click = key => view.click(get(key))
    return { view, get, click, role, request, onApply, onCancel, onClassic }
}

describe('DXF layer review', () => {
    it('provides all labels in every locale', () => {
        expect(Object.keys(labels.layerLabels).sort()).toEqual([...LOCALES].sort())
        for (const locale of LOCALES) {
            const values = labels.dxfLayerText(locale)
            expect(Object.keys(values).sort()).toEqual(Object.keys(labels.layerLabels.en).sort())
            expect(Object.values(values).every(v => v.trim())).toBe(true)
        }
    })
    it('updates the drawing, counts and output names without changing the original selection', async () => {
        const { view, get, role, request, click, onApply } = await open()
        expect(get('preview').props.viewBox).toBe(request.viewBox)
        expect(view.textOf(get('legend'))).toContain('Marquage 1')
        expect(view.textOf(get('output-1'))).toContain('MARK_Gravure')
        expect(view.text()).toContain('DIMENSION')
        await role(1, 'info')
        expect(view.textOf(get('legend'))).toContain('Information 2')
        expect(view.textOf(get('output-1'))).toContain('Exclu du DXF')
        expect(request.layers[1].role).toBe('mark')
        expect(onApply).not.toHaveBeenCalled()
        await click('apply')
        expect(onApply).toHaveBeenCalledWith([
            { name: 'Plan', role: 'cut' },
            { name: 'Gravure', role: 'info' },
            { name: 'Cotes', role: 'info' },
        ])
    })
    it('keeps independent drafts when two editors review the same drawing', async () => {
        const a = await open()
        await a.role(1, 'info')
        const b = await open()
        expect(b.get('role-1').props.value).toBe('mark')
        await b.role(1, 'cut')
        await b.click('apply')
        expect(a.onApply).not.toHaveBeenCalled()
        expect(a.get('role-1').props.value).toBe('info')
        await a.click('apply')
        expect(a.onApply.mock.calls[0][0][1]).toEqual({ name: 'Gravure', role: 'info' })
        expect(b.onApply.mock.calls[0][0][1]).toEqual({ name: 'Gravure', role: 'cut' })
    })
    it('requires a cut, keeps the draft after refusal and allows the user to correct it', async () => {
        const { get, role, click, request, onApply, onCancel, view } = await open()
        await role(0, 'mark')
        expect(get('apply').props.disabled).toBe(true)
        await click('apply')
        expect(onApply).not.toHaveBeenCalled()
        await role(1, 'cut')
        await click('apply')
        request.busy = true
        await nextTick()
        await click('cancel')
        expect(onCancel).not.toHaveBeenCalled()
        request.busy = false
        request.error = 'overlap'
        await nextTick()
        expect(view.textOf(get('error'))).toContain('superposent')
        expect(get('role-0').props.value).toBe('mark')
        expect(get('apply').props.disabled).toBe(true)
        await role(0, 'info')
        expect(get('error')).toBeNull()
        await click('apply')
        expect(onApply).toHaveBeenCalledTimes(2)
        await click('cancel')
        expect(onCancel).toHaveBeenCalledOnce()
    })
    it('requires explicit consent before reverting to standard import', async () => {
        const { click, get, onClassic } = await open({ layers: [], error: 'unsupported' })
        expect(get('apply')).toBeNull()
        expect(onClassic).not.toHaveBeenCalled()
        await click('classic')
        expect(onClassic).toHaveBeenCalledOnce()
    })
})
