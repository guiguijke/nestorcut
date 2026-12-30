import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { createSSRApp, getCurrentInstance, nextTick, toRefs } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { mountSfc } from './helpers/mountSfc.js'

const picker = fileURLToPath(new URL('../components/DxfUpload.vue', import.meta.url))
const button = fileURLToPath(new URL('../components/MainButton.vue', import.meta.url))
const drawing = { name: 'part.DXF', size: 12 }

async function mountPicker({ compact = false, ...hooks } = {}) {
    const props = { compact, onFiles: vi.fn(), onRejected: vi.fn(), onOversize: vi.fn() }
    let instance
    const view = await mountSfc(picker, {
        props,
        globals: {
            ...hooks,
            toRefs,
            useRuntimeConfig: () => ({ public: { browserOnly: true } }),
            useLocale: () => {
                instance = getCurrentInstance()
                return { t: key => key }
            },
        },
        components: { MainButton: button },
        modules: { '~/utils/track': { trackEvent: vi.fn() } },
    })
    const input = view.byClass('upload__input')[0]
    const drop = files => view.byClass('upload')[0].props.onDrop({ preventDefault() {}, dataTransfer: { files } })
    return { props, view, input, drop, instance }
}

describe('DxfUpload — disponibilité du sélecteur', () => {
    it.each([false, true])('bloque le champ dans le HTML serveur, puis l’active au montage (compact %s)', async compact => {
        const { instance, view, input, props } = await mountPicker({ compact })
        // Reprendre les deux vrais composants compilés par mountSfc pour un rendu serveur distinct.
        const app = createSSRApp(instance.type, props)
        app.component('MainButton', instance.appContext.components.MainButton)
        const html = await renderToString(app)
        expect(html.match(/<input\b[^>]*>/)?.[0]).toMatch(/\sdisabled(?:\s|=|>)/)
        expect(html).toContain('aria-disabled="true"')
        expect(html).toContain('aria-busy="true"')
        expect(input.props.disabled).toBe(false)
        expect(input.props.accept).toBe('.dxf,.svg')
        expect(view.byClass('upload__btn')[0].props['aria-disabled']).not.toBeTruthy()
        expect(view.byClass('upload__label')[0].props['aria-busy']).not.toBeTruthy()
    })

    it('ne rejoue aucun fichier antérieur au montage et autorise deux choix successifs du même dessin', async () => {
        let activate
        const { props, input, drop } = await mountPicker({ onMounted: callback => { activate = callback } })
        const target = { files: [drawing], value: drawing.name }
        expect(input.props.disabled).toBe(true)
        input.props.onChange({ target })
        drop([drawing])
        activate()
        await nextTick()
        expect(input.props.disabled).toBe(false)
        expect(props.onFiles).not.toHaveBeenCalled()
        for (let n = 1; n <= 2; n++) {
            target.value = drawing.name
            input.props.onChange({ target })
            expect(target.value).toBe('')
            expect(props.onFiles).toHaveBeenCalledTimes(n)
            expect(props.onFiles).toHaveBeenLastCalledWith([drawing])
        }
    })

    it('conserve le filtrage des dépôts après montage, dont le refus du lot avec DWG', async () => {
        const { props, drop } = await mountPicker()
        const dwg = { name: 'unsupported.dwg', size: 1 }
        drop([drawing, dwg])
        expect(props.onRejected).toHaveBeenCalledWith([dwg])
        expect(props.onFiles).not.toHaveBeenCalled()
        const large = { name: 'large.dxf', size: Number.MAX_SAFE_INTEGER }
        const unknown = { name: 'file.txt', size: 1 }
        drop([drawing, unknown, large])
        expect(props.onFiles).toHaveBeenCalledTimes(1)
        expect(props.onFiles).toHaveBeenCalledWith([drawing])
        expect(props.onRejected).toHaveBeenLastCalledWith([unknown])
        expect(props.onOversize).toHaveBeenCalledWith([large])
    })
})
