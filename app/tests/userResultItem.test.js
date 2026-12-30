import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getCurrentInstance, nextTick, reactive, ref } from 'vue'
import { mountSfc, passthrough } from './helpers/mountSfc'
import { translate } from '../utils/i18n'

const file = name => fileURLToPath(new URL('../components/' + name + '.vue', import.meta.url))
const cancelled = {
    slug: 'j', projectSlug: 'p', status: 'failed', wasCancelled: true, isInProgress: false,
    information: 'Nesting cancelled by user.', projectLocal: true, localOnly: false,
}

async function card(overrides = {}, locale = 'fr', ctx = {}) {
    return mountSfc(file(ctx.feed ? 'UserResults' : 'UserResultItem'), {
        props: ctx.feed ? {} : { result: ctx.result || { ...cancelled, ...overrides } },
        globals: {
            globalStore: ctx.feed || { getters: { projectsList: [{ slug: 'p', name: 'Atelier' }], resultsList: ctx.list || [] } },
            authStore: { getters: ctx.account || { user: { id: 'owner' } } },
            useResultDialog: () => ref(false), useCapacityActionRequest: () => ref(null),
            useCheckoutReopenTarget: () => ref(null), EventSource: ctx.Stream,
            API_ROUTES: { RESULTS: () => '/results' }, hydrateLocalItems: async items => items,
            filesStore: ctx.store, useRoute: () => ctx.route || { params: {} },
            useLocale: () => {
                const { app } = getCurrentInstance().appContext
                ctx.close = () => app.unmount()
                return { t: (key, params) => translate(key, locale, params) }
            },
            useNuxtData: () => ({ data: {} }), useRuntimeConfig: () => ({ public: {} }),
            useCheckoutReturnState: () => '', useBuyCreditsOpener: () => null,
            useUserRefresh: () => ({}), useOriginChoice: () => ({}),
            useToast: () => ({}), useResultScrollToReport: () => ({}),
        },
        modules: {
            '~/utils/track': {}, '~/composables/files': { filesStore: ctx.store },
            '~/composables/localSolverRegistry': {
                localPhaseFor: (slug, project) => ctx.phases?.[project]?.[slug],
                cancelJob: ctx.cancelJob, hasBackgroundJobs: () => false, stopCancelledJobs: vi.fn(),
            },
        },
        components: {
            ...(ctx.feed ? {
                MainAside: passthrough, ResultModal: passthrough, UiEmptyState: passthrough,
                UserResultItem: file('UserResultItem'),
            } : {}),
            UiBadge: file('ui/UiBadge'), UiButton: file('ui/UiButton'), UiIcon: passthrough,
            MainButton: passthrough, MainLoader: passthrough, CoresSpinner: passthrough,
            SheetSvgPreview: passthrough, PrivacyChip: passthrough,
        },
    })
}

describe('téléchargement depuis la carte sans sélection', () => {
    it('désigne la première option locale et seulement une archive qui lui correspond', async () => {
        const dxfs = ['rec_alt0_part_1.dxf', 'rec_alt0_part_2.dxf']
        const item = { status: 'done', wasCancelled: false, information: null, isMultiSheet: true, dxfs,
            alternatives: [{ dxfs, layoutCount: 2 }, { dxfs: ['other_part_1.dxf'], layoutCount: 1 }] }
        for (const isLocal of [true, false]) {
            const view = await card({ ...item, isLocal })
            const attrs = view.byClass('controls__download')[0].props
            expect(attrs.title || '').toContain('Option 1')
            expect(attrs['aria-label']).toBe(attrs.title)
        }
        const other = await card({ ...item, dxfs: ['different_part_1.dxf'] })
        expect(other.byClass('controls__download')[0].props.title || '').not.toContain('Option 1')
    })
})

describe('carte de résultat après annulation', () => {
    it.each([
        ['fr', 'Annulé'], ['en', 'Canceled'], ['de', 'Abgebrochen'],
        ['es', 'Cancelado'], ['it', 'Annullato'], ['pt', 'Cancelado'],
    ])('affiche le projet et un seul badge neutre en %s', async (locale, label) => {
        const view = await card({}, locale)
        expect(view.text()).toBe('Atelier ' + label)
        expect(view.byClass('ui-badge--neutral')).toHaveLength(1)
        expect(view.byTestId('result-area')).toBeNull()
        expect(view.byTestId('result-report-btn')).toBeNull()
    })

    it('ne conseille pas d’ajouter des tôles si le nom du projet manque', async () => {
        const view = await card({ projectSlug: 'other', information: 'Nesting cancelled by user before it started.' })
        expect(view.text()).toBe('Annulé')
    })

    it('reconnaît aussi le signal du serveur sans texte supplémentaire', async () => {
        expect((await card({ information: null })).text()).toBe('Atelier Annulé')
    })

    it.each([
        { wasCancelled: false }, { information: 'awaiting_local_expired' },
        { information: 'local_interrupted' }, { errorCode: 'item_geometry' }, { purgedAt: 12 },
        { unfit: { reason: 'capacity' } }, { isLocal: true, alternatives: [{ unsafeCut: true }] },
    ])('préserve le diagnostic et sa fiche en cas de défaut %j', async patch => {
        const view = await card(patch)
        expect(view.text()).toContain('Échec')
        expect(view.byClass('ui-badge--danger')).toHaveLength(1)
        expect(view.byTestId('result-area')).not.toBeNull()
        if (patch.information === 'awaiting_local_expired') {
            expect(view.text()).toContain(translate('results.orphanExpired', 'fr'))
        }
        if (patch.isLocal) expect(view.byTestId('unsafe-cut')).not.toBeNull()
    })

    it('ne prend pas la demande d’annulation pour sa confirmation', async () => {
        const view = await card({ status: 'awaiting_local', isInProgress: true })
        expect(view.text()).toContain('Annuler')
        expect(view.byClass('ui-badge')).toHaveLength(0)
    })
})

describe('annulation depuis la carte', () => {
    let c
    afterEach(() => {
        c?.close?.()
        vi.restoreAllMocks()
    })

    const press = button => Promise.all([button.props.onClick].flat().map(fn => fn({ stopPropagation() {} })))

    it('conserve le bouton de A désactivé quand le flux insère B en tête pendant le POST', async () => {
        const a = Promise.withResolvers()
        const b = Promise.withResolvers()
        const getters = reactive({ resultsList: [], resultsLoaded: true })
        let source
        c = {
            feed: { getters, actions: { setResults: rows => { getters.resultsList = rows } } },
            Stream: class { constructor() { source = this } close() {} },
            route: { path: '/home', params: {} },
            store: { getters: {}, actions: { resetLastParams: vi.fn() } },
            cancelJob: vi.fn(slug => slug === 'a' ? a.promise : b.promise),
        }
        const view = await card({}, 'fr', c)
        const buttons = () => view.byClass('result__cancel')
        const deliver = async (...slugs) => {
            const items = slugs.map(slug => ({ slug, projectSlug: 'p', status: 'awaiting_local', isInProgress: true }))
            source.onmessage({ data: JSON.stringify({ type: 'update', data: { items } }) })
            await new Promise(resolve => setTimeout(resolve, 0))
        }
        await deliver('a')
        const first = press(buttons()[0])
        await nextTick()
        expect(buttons()[0].props.disabled).toBe(true)
        await deliver('b', 'a')
        expect(buttons().map(button => button.props.disabled)).toEqual([false, true])
        const duplicate = press(buttons()[1])
        const second = press(buttons()[0])
        a.resolve(true)
        await Promise.all([first, duplicate])
        expect(buttons()[0].props.disabled).toBe(true)
        b.resolve(false)
        await second
        expect(buttons().map(button => button.props.disabled)).toEqual([false, true])
        expect(c.cancelJob.mock.calls).toEqual([['a'], ['b']])
        expect(c.store.actions.resetLastParams).not.toHaveBeenCalled()
    })

    async function open() {
        const result = reactive({ slug: 'a', projectSlug: 'p', status: 'awaiting_local', isInProgress: true })
        const request = Promise.withResolvers()
        const reset = vi.fn()
        c = {
            result, request, reset, list: reactive([result]), phases: reactive({ p: { a: 'finalizing' } }),
            route: reactive({ params: { slug: 'p' } }), account: reactive({ user: { id: 'owner' } }),
            store: { getters: reactive({ projectSlug: '/api/project/p', localSubmission: null }), actions: { resetLastParams: reset } },
            cancelJob: vi.fn(() => request.promise),
        }
        const view = await card({}, 'fr', c)
        const button = () => view.byClass('result__cancel')[0]
        const click = () => press(button())
        return { view, button, click }
    }

    it('écarte Annuler après confirmation locale sans annoncer la fin du flux', async () => {
        const { view, button } = await open()
        expect(button()).toBeTruthy()
        c.phases.p.a = 'done'
        await nextTick()
        expect(button()).toBeUndefined()
        expect(view.byClass('ui-badge')).toHaveLength(0)
        expect(view.byTestId('result-report-btn')).toBeNull()
    })

    it.each([null, 'a', 'b'])('applique AA2 à la seule commande du projet (marqueur %s)', async slug => {
        const { click, button } = await open()
        if (slug) c.store.getters.localSubmission = { slug }
        const action = click()
        await nextTick()
        expect(button().props.disabled).toBe(true)
        const duplicate = click()
        c.request.resolve(true)
        await duplicate
        await action
        expect(c.cancelJob.mock.calls).toEqual([['a']])
        expect(c.reset).toHaveBeenCalledTimes(slug === 'b' ? 0 : 1)
    })

    it('annule aussi à l’accueil sans réarmer le dernier projet visité', async () => {
        const { click } = await open()
        c.route.params.slug = undefined
        const action = click()
        c.request.resolve(true)
        await action
        expect(c.cancelJob.mock.calls).toEqual([['a']])
        expect(c.reset).not.toHaveBeenCalled()
    })

    it.each(['projet', 'compte', 'commande', 'autre carte', 'démontage', 'annulé', 'terminé', 'registre', 'flux'])(
        'ignore la réponse tardive de la carte (%s)', async mode => {
            const { click } = await open()
            const action = click()
            if (mode === 'autre carte') c.result.slug = 'b'
            await nextTick()
            if (mode === 'projet') {
                c.route.params.slug = 'q'
                c.route.params.slug = 'p'
            } else if (mode === 'compte') {
                c.account.user = null
                c.account.user = { id: 'owner' }
            } else if (mode === 'commande') {
                c.list.unshift({ ...c.result, slug: 'b' })
            } else if (mode === 'démontage') {
                c.close()
                c.close = null
            } else if (mode === 'annulé') Object.assign(c.result, cancelled)
            else if (mode === 'terminé') c.result.status = 'done'
            else if (mode === 'registre') c.phases.p.a = 'done'
            else if (mode === 'flux') c.list[0] = { ...c.result, status: 'failed', wasCancelled: true }
            c.request.resolve(true)
            await action
            expect(c.cancelJob.mock.calls).toEqual([['a']])
            expect(c.reset).not.toHaveBeenCalled()
        },
    )

    it.each(['rejet', 'sans reçu'])('permet de réessayer sans réarmer Nest (%s)', async mode => {
        const { click, button } = await open()
        vi.spyOn(console, 'warn').mockImplementation(() => {})
        const action = click()
        if (mode === 'rejet') c.request.reject(new Error('offline'))
        else c.request.resolve(false)
        await action
        await nextTick()
        expect(c.reset).not.toHaveBeenCalled()
        expect(button().props.disabled).toBe(false)
    })
})
