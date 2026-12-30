import { fileURLToPath } from 'node:url'
import { DxfViewer } from 'dxf-viewer'
import { getCurrentInstance, nextTick, onMounted } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import { mountSfc, passthrough } from './helpers/mountSfc'

const file = fileURLToPath(new URL('../components/DxfViewerComponent.vue', import.meta.url))
const background = DxfViewer.DefaultOptions.clearColor
const initial = background.getHex()
let close
afterEach(() => {
    close?.()
    close = null
    vi.restoreAllMocks()
    expect(background.getHex()).toBe(initial)
})

// Vue monte le composant et exécute ses hooks. Seuls le rendu WebGL et
// le chargement du fichier sont simulés, la couleur est celle du module réel.
async function mount({ props, pending, load, initError, sized = true } = {}) {
    const importedThree = vi.fn()
    const construct = vi.fn()
    const Destroy = vi.fn()
    const Load = vi.fn(load)
    class Viewer {
        static DefaultOptions = DxfViewer.DefaultOptions
        constructor(el, options) {
            construct(el, options)
            if (initError) throw initError
        }
        Load = Load
        Destroy = Destroy
    }
    let startup, ready
    const view = await mountSfc(file, {
        props: { dxfUrl: 'blob:example', ...props },
        globals: {
            process: { client: true },
            useLocale: () => {
                const { app } = getCurrentInstance().appContext
                close = () => { close = null; app.unmount() }
                return { t: key => key }
            },
            onMounted: callback => onMounted(() => {
                startup = callback().catch(error => error)
            }),
            ResizeObserver: class {
                constructor(callback) { ready = callback }
                observe(el) {
                    el.clientWidth = el.clientHeight = 120
                    if (sized) queueMicrotask(ready)
                }
                disconnect() {}
            },
        },
        modules: {
            '~~/constants/size.constants': { defaultSizeType: 'm', sizeType: { s: 's' } },
            'dxf-viewer': pending || { DxfViewer: Viewer },
            get three() {
                importedThree()
                return { Color: background.constructor }
            },
        },
        components: { MainLoader: passthrough },
    })
    return { view, startup, ready, construct, Load, Destroy, Viewer, importedThree }
}

it.each([
    [undefined, 0xE9E9E7],
    [{ clearColor: 0 }, 0],
    [{ clearColor: '#123456' }, 0x123456],
    [{ clearColor: null }, 0xFFFFFF],
])('utilise une couleur indépendante sans deuxième import pour %j', async (options, expected) => {
    const { view, startup, construct, Load, Destroy, importedThree } = await mount({ props: { options } })
    expect(await startup).toBeUndefined()
    expect(view.byClass('error-overlay')).toHaveLength(0)
    expect(construct).toHaveBeenCalledOnce()
    const [, actual] = construct.mock.calls[0]
    if (!options) expect(actual).toMatchObject({ autoResize: true, colorCorrection: true })
    expect(actual.clearColor).not.toBe(background)
    expect(actual.clearColor.getHex()).toBe(expected)
    expect(background.getHex()).toBe(initial)
    expect(Load).toHaveBeenCalledExactlyOnceWith({ url: 'blob:example' })
    expect(importedThree).not.toHaveBeenCalled()
    close()
    expect(Destroy).toHaveBeenCalledOnce()
})

it('ne crée pas de moteur si la fenêtre se ferme pendant l’import', async () => {
    const deferred = Promise.withResolvers()
    const { startup, construct, Load, Viewer } = await mount({ pending: deferred.promise })
    close()
    deferred.resolve({ DxfViewer: Viewer })
    expect(await startup).toBeUndefined()
    expect(construct).not.toHaveBeenCalled()
    expect(Load).not.toHaveBeenCalled()
})

it.each(['import', 'constructor'])('affiche l’échec de %s sans exposer de détail technique', async stage => {
    const deferred = Promise.withResolvers()
    const failure = new Error('module unavailable')
    const { view, startup, Load } = await mount(stage === 'import'
        ? { pending: deferred.promise } : { initError: failure })
    if (stage === 'import') deferred.reject(failure)
    expect(await startup).toBeUndefined()
    await nextTick()
    expect(view.text()).toBe('result.dxfView error.generic')
    expect(Load).not.toHaveBeenCalled()
})

it('retire l’attente et affiche l’erreur de lecture du DXF', async () => {
    const deferred = Promise.withResolvers()
    const { view, startup } = await mount({ load: () => deferred.promise })
    expect(view.byClass('loading-overlay')).toHaveLength(1)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    deferred.reject(new Error('Invalid DXF'))
    await startup
    await nextTick()
    expect(view.byClass('loading-overlay')).toHaveLength(0)
    expect(view.text()).toBe('result.dxfView Invalid DXF')
})

it('ne charge pas le fichier après fermeture pendant la mesure', async () => {
    const { startup, ready, Load, Destroy } = await mount({ sized: false })
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    close()
    ready()
    expect(await startup).toBeUndefined()
    expect(Load).not.toHaveBeenCalled()
    expect(Destroy).toHaveBeenCalledOnce()
    expect(log).not.toHaveBeenCalled()
})

it('ignore une erreur de chargement reçue après la fermeture', async () => {
    const deferred = Promise.withResolvers()
    const { startup, Destroy } = await mount({ load: () => deferred.promise })
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    close()
    deferred.reject(new Error('Interrupted'))
    expect(await startup).toBeUndefined()
    expect(Destroy).toHaveBeenCalledOnce()
    expect(log).not.toHaveBeenCalled()
})

it('laisse la visionneuse appliquer ses propres options si la couleur est absente', async () => {
    const { startup, construct, Load } = await mount({ props: { dxfUrl: null, options: { autoResize: false } } })
    expect(await startup).toBeUndefined()
    expect(construct.mock.calls[0][1]).toEqual({ autoResize: false })
    expect(Load).not.toHaveBeenCalled()
})
