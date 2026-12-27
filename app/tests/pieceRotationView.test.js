import { describe, expect, it, vi } from 'vitest'
import { resolve } from 'node:path'
import { nextTick, reactive, ref } from 'vue'
import { mountSfc, passthrough } from './helpers/mountSfc'
import { translate } from '../utils/i18n'
import * as rotations from '../utils/rotationChoice'
import * as quantityHint from '../utils/quantityHint'
import * as maxFill from '../utils/maxFill'
import * as computePolicy from '../utils/computePolicy'
import * as importFindings from '../composables/importFindings'
import * as dxfLayerText from '../utils/dxfLayerText'
import * as dxfLayerReview from '../composables/dxfLayerReview'
import * as upload from '../../shared/constants/upload.constants'

const component = name => resolve(__dirname, '../components/' + name + '.vue')
const useLocale = () => ({ locale: ref('fr'), t: (key, params) => translate(key, 'fr', params), fmtNumber: String })
const modules = { '~/utils/rotationChoice': rotations }
const button = (view, key) => view.byTestId('piece-rotation-' + key)
const click = (view, key) => view.click(button(view, key))
async function type(view, key, value) {
    button(view, key).props.onInput({ target: { value } })
    await nextTick()
}

async function editor(rotation = null) {
    const onApply = vi.fn(), onCancel = vi.fn()
    const view = await mountSfc(component('PieceRotationEditor'), {
        props: { file: { name: 'part.dxf', rotation }, rotationCount: 4, onApply, onCancel },
        globals: { useLocale }, modules,
    })
    return { view, onApply, onCancel }
}

describe('piece rotation draft', () => {
    it.each([
        [2, '[0,180]'], [4, '[0,90,180,270]'], [8, '[0,45,90,135,180,225,270,315]'],
    ])('keeps the explicit %i-angle rule even if it matches the project', async (preset, json) => {
        const { view, onApply } = await editor()
        expect(button(view, 'inherit').props['aria-pressed']).toBe(true)
        await click(view, preset)
        expect(onApply).not.toHaveBeenCalled()
        await click(view, 'apply')
        expect(onApply).toHaveBeenCalledWith(json)
        const restored = await editor(json)
        expect(button(restored.view, preset).props['aria-pressed']).toBe(true)
        await click(restored.view, 'inherit')
        await click(restored.view, 'apply')
        expect(restored.onApply).toHaveBeenCalledWith(null)
    })

    it('requires exactly one integer in fixed mode, including 0 and 359', async () => {
        const { view, onApply } = await editor('[0]')
        expect(button(view, 'angle').props.value).toBe('0')
        for (const invalid of ['', '-1', '360', '1.2', '0 90']) {
            await type(view, 'angle', invalid)
            expect(button(view, 'apply').props.disabled).toBe(true)
            await click(view, 'apply')
        }
        expect(onApply).not.toHaveBeenCalled()
        await type(view, 'angle', '359')
        await click(view, 'apply')
        expect(onApply).toHaveBeenCalledWith('[359]')
    })

    it('edits a custom list atomically and never replaces an invalid list with project angles', async () => {
        const { view, onApply } = await editor('[30,210]')
        expect(button(view, 'angles').props.value).toBe('30, 210')
        await type(view, 'angles', '30, 360')
        expect(button(view, 'angles').props['aria-invalid']).toBe(true)
        await click(view, 'apply')
        expect(onApply).not.toHaveBeenCalled()
        await type(view, 'angles', '5°; 180 5')
        expect(view.textOf(button(view, 'preview'))).toBe('5° · 180°')
        await click(view, 'apply')
        expect(onApply).toHaveBeenCalledWith('[5,180]')
        const invalid = await editor('[400]')
        expect(button(invalid.view, 'apply').props.disabled).toBe(true)
        await click(invalid.view, 'cancel')
        expect(invalid.onCancel).toHaveBeenCalledOnce()
        expect(invalid.onApply).not.toHaveBeenCalled()
    })
})

async function cards(files, options = {}) {
    const props = reactive({ projectFiles: files, rotationCount: 4, ...options })
    const updateRotation = vi.fn((rotation, index) => { props.projectFiles[index].rotation = rotation })
    const view = await mountSfc(component('ProjectFiles'), {
        props,
        globals: {
            useLocale, useRuntimeConfig: () => ({ public: {} }), useFileDialog: () => ref(false),
            globalStore: { actions: {} }, filesStore: { actions: { updateRotation }, getters: { maxFillBlock: null } },
        },
        modules: {
            ...modules, './FileError.vue': { default: passthrough },
            '~~/constants/files.constants': { processingType: { done: 'done' } },
            '~~/constants/icon.constants': { iconType: {} }, '~~/constants/size.constants': { sizeType: {} },
            '~~/constants/theme.constants': { themeType: {} }, '~/utils/computePolicy': computePolicy,
            '~/utils/quantityHint': quantityHint, '~/utils/maxFill': maxFill,
            '~/utils/dxfLayerText': dxfLayerText, '~/composables/dxfLayerReview': dxfLayerReview,
            '~~/shared/constants/upload.constants': upload,
            '~/composables/importFindings': importFindings, '~/utils/track': { trackEvent: vi.fn() },
        },
        components: {
            FileGroup: component('FileGroup'), FileDone: component('FileDone'),
            PieceRotationButton: component('PieceRotationButton'), PieceRotationEditor: component('PieceRotationEditor'),
            DialogWrapper: passthrough, MainButton: passthrough, FileModal: passthrough, NewBadge: passthrough,
            FileParts: passthrough, DxfUpload: passthrough, UiEmptyState: passthrough, SvgDisplay: passthrough,
            DxfInspector: passthrough, FabricationList: passthrough,
            FileInProgress: passthrough, AdvancedImportPreview: passthrough,
        },
    })
    return { view, props, updateRotation }
}

const part = (slug, params = {}) => ({ slug, name: slug + '.dxf', processingStatus: 'done', count: 1, ...params })
describe('project cards', () => {
    it('reviews a DXF only on editable local projects and names the exported layers', async () => {
        const onAddFiles = vi.fn()
        const file = { name: 'PART.DXF', size: 32 }
        const { view, props } = await cards([part('a', { dxfLayers: [
            { name: 'Gravure', role: 'mark', output: 'MARK_Gravure' },
            { name: 'Cotes', role: 'info', output: null },
        ] })], { local: true, onAddFiles })
        const summary = view.textOf(view.byTestId('dxf-layers-summary'))
        expect(summary).toContain('MARK_Gravure')
        expect(summary).toContain('Exclu du DXF')
        const input = view.byTestId('dxf-layers-file')
        input.props.onChange({ target: { files: [{ ...file, size: upload.MAX_UPLOAD_FILE_BYTES + 1 }] } })
        expect(onAddFiles).not.toHaveBeenCalled()
        input.props.onChange({ target: { files: [file] } })
        expect(onAddFiles).toHaveBeenCalledWith([file])
        props.readonly = true
        await nextTick()
        expect(view.byTestId('dxf-layers-open')).toBeNull()
        props.readonly = false
        props.local = false
        await nextTick()
        expect(view.byTestId('dxf-layers-open')).toBeNull()
    })

    it('updates only the selected block, follows global changes on inherited cards, and ignores expired files', async () => {
        const { view, props, updateRotation } = await cards([part('a'), part('b', { block: true, ratio: 1 }), part('c', { expired: true })])
        const chips = () => view.byClass('rotation')
        expect(chips()).toHaveLength(2)
        expect(chips()[1].props['aria-label']).toContain('b.dxf')
        await view.click(chips()[1])
        expect(view.text()).toContain('Le bloc tourne')
        await click(view, 'fixed')
        await click(view, 'apply')
        expect(updateRotation.mock.calls).toEqual([['[0]', 1]])
        props.rotationCount = 8
        await nextTick()
        expect(view.textOf(chips()[0])).toContain('Projet · 8')
        expect(view.textOf(chips()[1])).toContain('Fixe · 0°')
    })

    it('keeps grouped sections independent and resolves the index again after removal', async () => {
        const job = { sheetcamJobName: 'batch.job', sheetcamDrawingName: 'panel' }
        const { view, props, updateRotation } = await cards([part('unrelated'), part('a', job), part('b', job)])
        await view.click(view.byClass('rotation')[2])
        props.projectFiles.shift()
        await nextTick()
        await click(view, 2)
        await click(view, 'apply')
        expect(updateRotation.mock.calls).toEqual([['[0,180]', 1]])
        expect(props.projectFiles[0].rotation).toBeUndefined()
        expect(props.projectFiles[1].rotation).toBe('[0,180]')
    })

    it('allows rotation in the demo and drops an open draft when the project becomes an archive', async () => {
        const { view, props, updateRotation } = await cards([part('a')], { readonly: true })
        await view.click(view.byTestId('piece-rotation'))
        await click(view, 2)
        props.rotationCount = null
        await nextTick()
        expect(view.byTestId('piece-rotation')).toBeNull()
        expect(button(view, 'editor')).toBeNull()
        expect(updateRotation).not.toHaveBeenCalled()
    })
})
