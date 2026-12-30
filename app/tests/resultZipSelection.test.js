import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { h, nextTick, ref, shallowRef } from 'vue'
import { mountSfc, passthrough } from './helpers/mountSfc'
import { hydrateLocalItem } from '../composables/localHydrate'
import { translate } from '../utils/i18n'

const modal = fileURLToPath(new URL('../components/ResultModal.vue', import.meta.url))
const report = fileURLToPath(new URL('../components/ResultReport.vue', import.meta.url))
const MainButton = {
    props: ['label', 'trackingTag', 'isDisable', 'href'], emits: ['click'],
    setup: (p, { emit }) => () => h('button', {
        'data-testid': p.trackingTag, href: p.href, disabled: p.isDisable, onClick: () => emit('click'),
    }, p.label),
}
const option = (layoutCount, altId) => ({
    layoutCount, altId, svgs: [],
    dxfs: Array.from({ length: layoutCount }, (_, i) => ({
        fileName: 'rec_alt' + altId + '_part_' + (i + 1) + '.dxf', content: '0\nEOF\n',
    })),
})

async function openResult(counts, { free = false, winner, archive = false, copy = false, missing = false } = {}) {
    const record = {
        slug: 'rec', projectSlug: 'p', requested: 4, placed: 4, alternatives: counts.map(option),
        orderSnapshot: { ownerId: 'owner', jobSlug: 'rec', projectSlug: 'p', files: [] },
    }
    if (copy) {
        record.manual = { options: [[], [{}]] }
        record.copies = { 1: { alt: option(2, 1), sheets: [{ items: [{}, {}] }, { items: [{}, {}] }] } }
    }
    const original = { slug: 'rec', projectSlug: 'p', status: 'done', comparisonOption: winner }
    const data = archive ? {
        ...original, zipDownloadUrl: '/api/files/result/zip/rec', isMultiSheet: counts[0] !== 1,
        dxfs: ['top_part_1.dxf', 'top_part_2.dxf'],
        alternatives: record.alternatives.map(a => ({ ...a, dxfs: a.dxfs.map(d => '/api/files/result/dxf/' + d.fileName) })),
    } : hydrateLocalItem(original, record)
    if (missing) data.alternatives[1].dxfs = []
    const dialog = ref(false)
    const zip = vi.fn(), dxf = vi.fn()
    const fetch = vi.fn(), delivered = vi.fn(), toast = vi.fn()
    const owner = ref('owner')
    const view = await mountSfc(modal, {
        globals: {
            fetch, document: { createElement: () => ({ click() { delivered(this.download) } }) },
            globalStore: { getters: { resultModalData: data, resultsList: [], projectsList: [] } },
            useNuxtData: () => ({ data: ref(free ? {} : { subscriptionStatus: 'active' }) }),
            useUnit: () => ({ unit: ref('mm'), unitLabel: ref('mm'), fmtArea: String, fmtLength: String,
                fmtLengthMax: String, fmtLengthValue: String, displayToMm: Number }),
            useLocale: () => ({ locale: ref('fr'), t: (key, p) => translate(key, 'fr', p),
                tp: String, fmtPercent: String, fmtNumber: String }),
            useUserRefresh: () => ({}), useRuntimeConfig: () => ({ public: {} }), useRoute: () => ({ params: {} }),
            useResultDialog: () => dialog, useFullScreen: () => ref(false), useResultScrollToReport: () => ref(false),
            useOriginChoice: () => ({ origin: ref('corner') }), useToast: () => ({ show: toast }),
            useCheckoutReturnState: () => ref('idle'), useBuyCreditsOpener: () => vi.fn(),
            localStorage: { getItem: () => null }, shallowRef, downloadLocalZip: zip, downloadLocalDxf: dxf,
        },
        modules: {
            '~/composables/files': { filesStore: { getters: {} } },
            '~/composables/orderComparison': { currentOrderOwner: () => owner.value, compareOrders: () => null },
            '~/composables/useLocalMode': { useLocalMode: () => ({}) }, '~/utils/track': { trackEvent: vi.fn() },
        },
        components: {
            MainButton, ResultReport: report, DialogWrapper: passthrough, ResultViewer: passthrough,
            HelpDot: passthrough, UiBadge: passthrough, NewBadge: passthrough, CapacityPanel: passthrough,
            UiSegmented: passthrough, OrderComparison: passthrough, LazyManualEditor: passthrough,
            ResultAlternatives: { emits: ['select'], setup: (_, { emit }) => () =>
                h('button', { 'data-testid': 'next', onClick: () => emit('select', 1) }) },
        },
    })
    dialog.value = true
    await nextTick()
    return { ...view, zip, dxf, fetch, delivered, toast, owner, change: () => view.click(view.byTestId('next')),
        download: () => view.click(view.byTestId('result_download_all')) }
}

const response = name => new Response(new Uint8Array([80, 75]), {
    headers: { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename=' + name },
})

describe('téléchargement du rapport selon l’option affichée', () => {
    it('suit l’option gagnante du comparateur et distingue sa copie', async () => {
        const view = await openResult([3, 4], { winner: 1, copy: true })
        const button = () => view.byTestId('result_download_all')
        expect(view.textOf(button())).toContain('Option 2')
        await view.click(button())
        await view.click(view.byTestId('manual-toggle'))
        await view.click(button())
        expect(view.zip.mock.calls.map(([r, , opts]) => [r.slug, r.alternatives[1].layoutCount, opts.altId, opts.maxSheet]))
            .toEqual([['rec-option-2', 4, 1, Infinity], ['rec_edit-option-2', 2, 1, Infinity]])
    })

    it('passe d’une à plusieurs tôles et applique le plafond Free à l’option affichée', async () => {
        const view = await openResult([1, 4], { free: true })
        expect(view.byTestId('result_download')).toBeTruthy()
        await view.change()
        const all = view.byTestId('result_download_all')
        expect(all).toBeTruthy()
        expect(view.textOf(all)).toContain('Option 2')
        expect(view.textOf(all)).toContain('Tôles 1–2')
        await view.click(all)
        expect(view.zip.mock.calls[0][2]).toMatchObject({ altId: 1, maxSheet: 2 })
        expect(view.dxf).not.toHaveBeenCalled()
    })

    it('passe de deux tôles à une seule et télécharge son DXF', async () => {
        const view = await openResult([2, 1])
        await view.change()
        expect(view.byTestId('result_download_all')).toBeNull()
        await view.click(view.byTestId('result_download'))
        expect(view.dxf.mock.calls[0].slice(1, 3)).toEqual([1, 0])
        expect(view.zip).not.toHaveBeenCalled()
    })

    it('adresse chaque archive par son rang, avec ou sans changement de nombre de tôles', async () => {
        const view = await openResult([3, 3], { archive: true })
        expect(view.byTestId('result_download_all').props.href).toBeFalsy()
        view.fetch.mockResolvedValueOnce(response('nesting-rec-option-1.zip'))
            .mockResolvedValueOnce(response('nesting-rec-option-2.zip'))
        await view.download()
        await view.change()
        await view.download()
        expect(view.fetch.mock.calls.map(([url]) => url)).toEqual([
            '/api/files/result/zip/rec?option=1', '/api/files/result/zip/rec?option=2',
        ])
        expect(view.delivered.mock.calls.flat()).toEqual(['nesting-rec-option-1.zip', 'nesting-rec-option-2.zip'])
        const single = await openResult([3, 1], { archive: true, winner: 1 })
        expect(single.byTestId('result_download').props.href).toBe('/api/files/result/dxf/rec_alt1_part_1.dxf')
        const multi = await openResult([1, 4], { archive: true, winner: 1, free: true })
        multi.fetch.mockResolvedValueOnce(response('nesting-rec-option-2-sheets-1-2.zip'))
        await multi.download()
        expect(multi.delivered).toHaveBeenCalledWith('nesting-rec-option-2-sheets-1-2.zip')
    })

    it('refuse le ZIP par défaut d’un ancien serveur, une autre option et une réponse incomplète', async () => {
        const view = await openResult([3, 4], { archive: true, winner: 1 })
        for (const bad of [response('nesting-rec.zip'), response('nesting-rec-sheets-1-2.zip'),
            response('nesting-rec-option-1.zip'), response('nesting-other-option-2.zip'),
            new Response(null, { status: 404 }), new Response('sans preuve')]) {
            view.fetch.mockResolvedValueOnce(bad)
            await view.download()
        }
        expect(view.toast).toHaveBeenCalledTimes(6)
        expect(view.delivered).not.toHaveBeenCalled()
    })

    it('écarte une réponse tardive après changement de compte, même si la lecture ignore le signal', async () => {
        const view = await openResult([2, 2], { archive: true })
        const pending = Promise.withResolvers()
        view.fetch.mockReturnValueOnce(pending.promise)
        await view.download()
        view.owner.value = 'other'
        await nextTick()
        expect(view.fetch.mock.calls[0][1].signal.aborted).toBe(true)
        pending.resolve(response('nesting-rec-option-1.zip'))
        await new Promise(done => setTimeout(done, 0))
        expect(view.delivered).not.toHaveBeenCalled()
        expect(view.toast).not.toHaveBeenCalled()
    })

    it('garde le lien historique sans options et ne livre rien si l’option demandée manque', async () => {
        const flat = await openResult([], { archive: true })
        expect(flat.byTestId('result_download_all').props.href).toBe('/api/files/result/zip/rec')
        const absent = await openResult([2, 1], { winner: 1, archive: true, missing: true })
        const invalid = await openResult([2], { winner: 1 })
        for (const view of [absent, invalid]) {
            expect(view.byTestId('result_download_all')).toBeNull()
            expect(view.byTestId('result_download')).toBeNull()
        }
    })
})
