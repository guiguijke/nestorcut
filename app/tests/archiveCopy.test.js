import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToString } from 'vue/server-renderer'
import { copyArchive } from '../composables/archiveCopy'
import { scaleLocalFiche, resetLocalFicheScale } from '../composables/localImport'
import * as geometry from '../composables/geometryClient'
import { makeSheetRecord } from '../utils/sheetShape'
import { resolve } from 'node:path'
import { createSSRApp, getCurrentInstance, h, nextTick, reactive, ref } from 'vue'
import { mountSfc, passthrough } from './helpers/mountSfc'
import { API_ROUTES } from '../composables/apiRoutes'
import * as projectClient from '../composables/projectFileClient'
import * as availability from '../utils/archiveAvailability'
import { writeProjectFile } from '../utils/projectFile'

const state = vi.hoisted(() => ({
    saveLocalFile: vi.fn(), saveSheet: vi.fn(), listProjectSheets: vi.fn(),
    deleteProject: vi.fn(), purgeProjectFiles: vi.fn(), deleteProjectSheets: vi.fn(),
}))
vi.mock('../composables/localFilesStore', () => ({
    ...state, makeLocalFileSlug: name => 'new-' + name,
}))
vi.mock('../composables/localSheetsStore', () => state)
vi.mock('../composables/projects', () => state)

const bytes = (width = 45) => new TextEncoder().encode([
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'LWPOLYLINE', '5', '5E', '90', '4', '70', '1',
    '10', '0', '20', '0', '10', width, '20', '0',
    '10', width, '20', '30', '10', '0', '20', '30',
    '0', 'ENDSEC', '0', 'EOF', '',
].join('\r\n')).buffer
const ring = [[0, 0], [45, 0], [45, 30], [0, 30], [0, 0]]
const part = { width: 45, height: 30, coordinates: ring, handles: ['5E'], color: '#AABBCC', holes: [] }
const piece = { processingStatus: 'done', parts: [part], explodedFromSlug: 'parent', explodedFrom: 'all.dxf' }
let archive, args, fetch
beforeEach(() => {
    vi.resetAllMocks()
    state.listProjectSheets.mockResolvedValue([])
    archive = {
        slug: 'old', files: [
            { ...piece, slug: 'b', name: 'b.dxf', explodedIndex: 2 },
            { ...piece, slug: 'a', name: 'a.dxf', explodedIndex: 1, importScale: 3, importScaleApplied: true },
        ],
    }
    args = {
        slug: 'old', title: 'project', isCurrent: () => true,
        seedProjectSnapshot: vi.fn(), appVersion: '1',
        settings: {
            params: {
                sheets: [{ width: '48', height: '96', count: '2' }],
                space: '0.2', edgeDistance: '0.12', directions: ['left'], fillHoles: true,
            },
            paramsUnit: 'inch',
            files: [
                { slug: 'a', count: 0, rotation: null, ratio: 3, maxFillPriority: 4 },
                { slug: 'b', count: 5, rotation: '[90,180]' },
            ],
        },
    }
    fetch = vi.fn(async url => {
        if (url === '/api/project/old/archive') return archive
        if (url === '/api/project') return { slug: 'device' }
        if (url === '/api/files/project/dxf/a.orig') return bytes(15)
        if (url === '/api/files/project/dxf/a' || url === '/api/files/project/dxf/b') return bytes()
        throw new Error(url)
    })
    vi.stubGlobal('$fetch', fetch)
})
afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
})

describe('Copie locale explicite', () => {
    it('préserve les DXF, la géométrie, les groupes, le rang, les zéros et les réglages sans donner le dessin au serveur', async () => {
        await expect(copyArchive(args)).resolves.toEqual({ slug: 'device' })
        expect(fetch.mock.calls.filter(([, options]) => options.body)).toEqual([
            ['/api/project', { method: 'POST', body: { local: true, copyFrom: 'old' } }],
        ])
        const [a, b] = state.saveLocalFile.mock.calls.map(([record]) => record)
        expect(a).toMatchObject({
            projectSlug: 'device', name: 'a.dxf', parts: [part], importScaleApplied: true, importScale: 3,
            explodedFrom: 'all.dxf', explodedIndex: 1,
        })
        expect(new Uint8Array(a.dxfBytes)).toEqual(new Uint8Array(bytes()))
        expect(new Uint8Array(a.origDxfBytes)).toEqual(new Uint8Array(bytes(15)))
        expect(a.previewSvg).toContain('data:image/svg+xml')
        expect(a.explodedFromSlug).not.toBe('parent')
        expect(b.explodedFromSlug).toBe(a.explodedFromSlug)
        expect(a.archiveSettings).toMatchObject({ params: args.settings.params, paramsUnit: 'inch' })
        expect(b.archiveSettings).toEqual(a.archiveSettings)
        expect(a.archiveSelection).toEqual({ count: 0, rotation: null, ratio: 3, priority: 4 })
        expect(b.archiveSelection).toMatchObject({ count: 5, rotation: '[90,180]' })
        expect(args.seedProjectSnapshot).toHaveBeenCalledWith('/api/project/device', expect.objectContaining({
            params: args.settings.params, paramsUnit: 'inch',
            countBySlug: { [a.slug]: 0, [b.slug]: 5 },
            ratioBySlug: { [a.slug]: 3 }, priorityBySlug: { [a.slug]: 4 },
            rotationBySlug: { [a.slug]: null, [b.slug]: '[90,180]' },
        }))
    })
    it('copie une fille à échelle héritée puis restaure son DXF après une nouvelle échelle', async () => {
        archive.files[1].inheritedScale = true
        await copyArchive(args)
        const [child] = state.saveLocalFile.mock.calls[0]
        expect(fetch.mock.calls.some(([url]) => url.endsWith('.orig'))).toBe(false)
        expect(child).toMatchObject({ importScale: 3, importScaleApplied: true, parts: [part] })
        expect(child.origDxfBytes).toBeUndefined()
        expect(new Uint8Array(child.dxfBytes)).toEqual(new Uint8Array(bytes()))
        vi.spyOn(geometry, 'geoCanonicalDxfScaled').mockResolvedValue(new Uint8Array(bytes(90)))
        vi.spyOn(geometry, 'geoImportFile').mockResolvedValue({ parts: [part] })
        state.saveLocalFile.mockImplementation(async record => record)
        const scaled = await scaleLocalFiche(child, { scale: 2 })
        expect(scaled.importScale).toBe(6)
        expect(new Uint8Array(scaled.origDxfBytes)).toEqual(new Uint8Array(child.dxfBytes))
        const reset = await resetLocalFicheScale(scaled)
        expect(new Uint8Array(reset.dxfBytes)).toEqual(new Uint8Array(child.dxfBytes))
    })
    it('duplique la forme de tôle et réaffecte la référence', async () => {
        args.settings.params.sheets[0].shapeId = 'shape'
        state.listProjectSheets.mockResolvedValue([makeSheetRecord({
            id: 'shape', projectSlug: 'old', name: 'Stock', outlineIndex: 0, forbidden: [],
            contours: [{ ring, depth: 0, parent: null, areaMm2: 1350, bbox: [0, 0, 45, 30] }],
        })])
        await copyArchive(args)
        const [shape] = state.saveSheet.mock.calls[0]
        expect(shape.slug).not.toBe('shape')
        expect(shape.projectSlug).toBe('device')
        expect(args.seedProjectSnapshot.mock.calls[0][1].params.sheets[0].shapeId).toBe(shape.slug)
    })
    it.each([
        ['démo', () => { archive.isDemo = true }],
        ['purgé', () => { archive.files[0].expired = true }],
        ['absent', () => { archive.files.pop() }],
        ['autre projet', () => { archive.slug = 'other' }],
        ['incomplet', () => { archive.files[0].processingStatus = 'in-progress' }],
        ['poignée introuvable', () => { archive.files[0].parts = [{ ...part, handles: ['BB'] }] }],
        ['forme perdue', () => { args.settings.params.sheets[0].shapeId = 'missing' }],
        ['échelle non restaurable', () => { archive.files[0].importScaleApplied = true }],
        ['fiche ordinaire sans original', () => {
            Object.assign(archive.files[0], { explodedFromSlug: null, importScaleApplied: true, inheritedScale: true })
        }],
        ['navigation', () => { args.isCurrent = vi.fn().mockReturnValueOnce(true).mockReturnValue(false) }],
    ])('refuse sans créer ni écrire (%s)', async (_label, change) => {
        change()
        await expect(copyArchive(args)).rejects.toThrow()
        expect(fetch.mock.calls.some(([, options]) => options.body)).toBe(false)
        expect(state.saveLocalFile).not.toHaveBeenCalled()
        expect(state.deleteProject).not.toHaveBeenCalled()
    })
    it('en cas de quota IndexedDB, ne retire que la nouvelle copie', async () => {
        state.saveLocalFile.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('quota'))
        await expect(copyArchive(args)).rejects.toThrow('quota')
        expect(state.deleteProject.mock.calls).toEqual([[{ slug: 'device', local: true }]])
        expect(state.purgeProjectFiles.mock.calls).toEqual([['device']])
        expect(args.seedProjectSnapshot).not.toHaveBeenCalled()
    })
})

const pick = vm => vm.byTestId('project-file-input').props.onChange
const clickCopy = vm => vm.byTestId('archive-copy').props.onClick

describe('Restauration — changement de propriétaire ou de projet', () => {
    let account, files, push, refresh, vault, close, submit, store
    function switchAccount() { account.user = { id: 'B' } }
    beforeEach(() => {
        account = reactive({ user: { id: 'A' } })
        vi.stubGlobal('authStore', { getters: account })
        files = { getters: reactive({ projectSlug: '/api/project/old' }), actions: {
            setPendingLocalFiles: vi.fn(), projectFileSettings: () => args.settings, seedProjectSnapshot: args.seedProjectSnapshot,
        } }
        push = vi.fn()
        refresh = vi.fn(async () => {})
        vi.stubGlobal('API_ROUTES', API_ROUTES)
        store = { getters: reactive({ projectsList: [] }), actions: { getProjects: refresh, setProjects: vi.fn() } }
        vault = ref(false)
        args.isCurrent = () => account.user.id === 'A' && files.getters.projectSlug === '/api/project/old'
    })
    afterEach(() => {
        close?.()
        close = null
        delete state.overlayLocalProjectTitles
    })

    async function mount(source, extra = {}) {
        const Button = { render() { return h('button') } }
        return mountSfc(resolve(__dirname, '../' + source + '.vue'), {
            props: source === 'components/ArchiveCopy' ? { slug: 'old', title: 'project', files: archive.files } : {},
            globals: {
                useLocale: () => {
                    const { app } = getCurrentInstance().appContext
                    close = () => { close = null; app.unmount() }
                    return { t: k => k, tp: k => k }
                },
                API_ROUTES, useRouter: () => ({ push }), useVaultUnlockDialog: () => vault,
                useRuntimeConfig: () => ({ public: { browserOnly: true, appVersion: '1' } }),
                globalStore: store, useRoute: () => ({ name: 'home', params: {} }),
                authStore, filesStore: files, definePageMeta: vi.fn(), useBuyCreditsOpener: vi.fn(),
                useApiFetch: () => fetch, trackEvent: vi.fn(),
            },
            modules: {
                '~~/constants/theme.constants': { themeType: {} }, '~~/constants/size.constants': { sizeType: {} },
                '~/utils/archiveAvailability': availability, '~/composables/archiveCopy': { copyArchive },
                '~/utils/planLoginIntent': { takeLoginOffer: () => null }, '~/utils/homeFresh': { demoToPromote: () => null },
                '~/utils/computePolicy': { computePolicy: () => ({ browserOnly: true, localImport: true }) },
                '~~/shared/constants/upload.constants': { MAX_UPLOAD_FILES: 20 },
                '~/composables/projectFileClient': projectClient,
                ...extra,
            },
            components: {
                MainButton: Button, PrivacyModePicker: passthrough, VerifyEmailBanner: passthrough, NewsletterCard: passthrough, MainTitle: passthrough,
                UserStats: passthrough, NuxtLink: passthrough, NewsletterPrompt: passthrough,
                DxfUpload: { setup(_, { attrs }) { submit = attrs.onFiles; return () => null } },
                MainAside: passthrough, UiEmptyState: passthrough, DialogWrapper: passthrough,
                UiField: passthrough, UserProjectItem: passthrough,
            },
        })
    }

    async function sampleFile(onRead = () => {}) {
        const b = await writeProjectFile({
            paramsUnit: 'mm', unit: 'mm', params: { sheets: [{ width: '100', height: '100', count: '1' }] },
            pieces: [{ record: { name: 'rect.dxf', parts: [part], dxfBytes: bytes() }, count: 2, rotation: null }],
            sheets: [],
        })
        return { target: { files: [{ name: 'test.nestorcut', size: b.byteLength,
            arrayBuffer: async () => { onRead(); return b } }] } }
    }

    it('témoin positif sur le véritable formulaire et le lecteur de sauvegarde', async () => {
        const vm = await mount('pages/home')
        await pick(vm)(await sampleFile())
        expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/project', {
            method: 'POST', body: { local: true }, headers: { 'X-NestorCut-Expected-Owner': 'A' },
        })
        expect(state.saveLocalFile).toHaveBeenCalledOnce()
        expect(args.seedProjectSnapshot).toHaveBeenCalledOnce()
        expect(refresh).toHaveBeenCalledOnce()
        expect(push).toHaveBeenCalledExactlyOnceWith({ path: '/project/device' })
    })

    it.each(['account', 'unmount'])('accueil sans POST si obsolète à la lecture (%s)', async mode => {
        const vm = await mount('pages/home')
        await pick(vm)(await sampleFile(mode === 'account' ? switchAccount : close))
        expect(fetch).not.toHaveBeenCalled()
        expect(state.saveLocalFile).not.toHaveBeenCalled()
        expect(args.seedProjectSnapshot).not.toHaveBeenCalled()
        expect(push).not.toHaveBeenCalled()
    })

    it('accueil sans navigation tardive après changement de compte pendant la liste', async () => {
        refresh.mockImplementationOnce(async () => { switchAccount() })
        const vm = await mount('pages/home')
        await pick(vm)(await sampleFile())
        expect(refresh).toHaveBeenCalledOnce()
        expect(push).not.toHaveBeenCalled()
    })

    it('témoin positif sur la vraie fenêtre de copie et les trois DXF simulés', async () => {
        const vm = await mount('components/ArchiveCopy')
        await clickCopy(vm)()
        expect(state.saveLocalFile).toHaveBeenCalledTimes(2)
        expect(push).toHaveBeenCalledExactlyOnceWith({ path: '/project/device' })
    })

    it('copie sans appel à .orig si le projet change pendant la première lecture', async () => {
        const current = fetch.getMockImplementation()
        fetch.mockImplementation(async url => {
            if (url.endsWith('dxf/a')) files.getters.projectSlug = '/api/project/next'
            return current(url)
        })
        await expect(copyArchive(args)).rejects.toThrow()
        expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/project/old/archive', '/api/files/project/dxf/a'])
        expect(state.saveLocalFile).not.toHaveBeenCalled()
    })

    it('fenêtre de copie, autre compte pendant la récupération des métadonnées', async () => {
        const vm = await mount('components/ArchiveCopy')
        fetch.mockImplementationOnce(async () => { switchAccount(); return archive })
        await clickCopy(vm)()
        expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/project/old/archive'])
        expect(state.saveLocalFile).not.toHaveBeenCalled()
        expect(refresh).not.toHaveBeenCalled()
        expect(push).not.toHaveBeenCalled()
    })

    it('aucune ouverture du coffre si le projet a été remplacé', async () => {
        const vm = await mount('components/ArchiveCopy')
        fetch.mockImplementationOnce(async () => {
            files.getters.projectSlug = '/api/project/next'
            throw { data: { statusMessage: 'vault_locked' } }
        })
        await clickCopy(vm)()
        expect(vault.value).toBe(false)
        expect(vm.byTestId('archive-copy-error')).toBeNull()
    })

    it.each(['account', 'project'])('arrêt après la création sans écriture locale (%s)', async mode => {
        const current = fetch.getMockImplementation()
        fetch.mockImplementation(async url => {
            if (url === '/api/project') {
                if (mode === 'account') switchAccount()
                else files.getters.projectSlug = '/api/project/next'
            }
            return current(url)
        })
        await expect(copyArchive(args)).rejects.toThrow()
        expect(state.saveLocalFile).not.toHaveBeenCalled()
        expect(args.seedProjectSnapshot).not.toHaveBeenCalled()
        if (mode === 'account') expect(state.deleteProject).not.toHaveBeenCalled()
    })

    it('aucune deuxième écriture, aucun instantané après la bascule pendant le premier DXF', async () => {
        state.saveLocalFile.mockImplementationOnce(async () => { switchAccount() })
        await expect(copyArchive(args)).rejects.toThrow()
        expect(state.saveLocalFile).toHaveBeenCalledOnce()
        expect(args.seedProjectSnapshot).not.toHaveBeenCalled()
        expect(state.deleteProject).not.toHaveBeenCalled()
        expect(state.purgeProjectFiles).toHaveBeenCalledExactlyOnceWith('device')
    })

    it('pas de DELETE avec un autre propriétaire après une erreur locale', async () => {
        state.saveLocalFile.mockImplementationOnce(async () => { switchAccount(); throw new Error('quota') })
        await expect(copyArchive(args)).rejects.toThrow()
        expect(state.deleteProject).not.toHaveBeenCalled()
        expect(state.purgeProjectFiles).toHaveBeenCalledExactlyOnceWith('device')
        expect(state.deleteProjectSheets).toHaveBeenCalledExactlyOnceWith('device')
    })

    it('accepte une mise à jour neutre du profil du même compte', async () => {
        const vm = await mount('pages/home')
        await pick(vm)(await sampleFile(() => { account.user = { id: 'A', name: 'actualisé' } }))
        expect(state.saveLocalFile).toHaveBeenCalledOnce()
        expect(args.seedProjectSnapshot).toHaveBeenCalledOnce()
        expect(refresh).toHaveBeenCalledOnce()
        expect(push).toHaveBeenCalledOnce()
    })
    it('accueil sans POST si aucun compte visible', async () => {
        account.user = {}
        const vm = await mount('pages/home')
        await pick(vm)(await sampleFile())
        expect(fetch).not.toHaveBeenCalled()
        expect(push).not.toHaveBeenCalled()
    })
    it('accueil après A → B → A, la tentative de A avant bascule reste obsolète', async () => {
        const vm = await mount('pages/home')
        await pick(vm)(await sampleFile(() => { switchAccount(); account.user = { id: 'A' } }))
        expect(fetch).not.toHaveBeenCalled()
        expect(push).not.toHaveBeenCalled()
    })
    it('copie sans appel à getProjects si démontée pendant la promesse de copie', async () => {
        const fake = vi.fn(async () => { close(); return { slug: 'device' } })
        const vm = await mount('components/ArchiveCopy', { '~/composables/archiveCopy': { copyArchive: fake } })
        await clickCopy(vm)()
        expect(fake).toHaveBeenCalledOnce()
        expect(refresh).not.toHaveBeenCalled()
        expect(push).not.toHaveBeenCalled()
    })
    it('aucun fichier écrit si le compte change pendant la première tôle', async () => {
        args.settings.params.sheets[0].shapeId = 'shape'
        state.listProjectSheets.mockResolvedValue([makeSheetRecord({
            id: 'shape', projectSlug: 'old', name: 'Stock', outlineIndex: 0, forbidden: [],
            contours: [{ ring, depth: 0, parent: null, areaMm2: 1350, bbox: [0, 0, 45, 30] }],
        })])
        state.saveSheet.mockImplementationOnce(async () => { switchAccount() })
        await expect(copyArchive(args)).rejects.toThrow()
        expect(state.saveSheet).toHaveBeenCalledOnce()
        expect(state.saveLocalFile).not.toHaveBeenCalled()
        expect(args.seedProjectSnapshot).not.toHaveBeenCalled()
        expect(state.deleteProject).not.toHaveBeenCalled()
        expect(state.deleteProjectSheets).toHaveBeenCalledExactlyOnceWith('device')
    })
    it('aucun instantané semé si le compte change au dernier fichier', async () => {
        state.saveLocalFile.mockResolvedValueOnce({}).mockImplementationOnce(async () => { switchAccount() })
        await expect(copyArchive(args)).rejects.toThrow()
        expect(state.saveLocalFile).toHaveBeenCalledTimes(2)
        expect(args.seedProjectSnapshot).not.toHaveBeenCalled()
        expect(state.deleteProject).not.toHaveBeenCalled()
        expect(state.purgeProjectFiles).toHaveBeenCalledExactlyOnceWith('device')
    })
    it('la liste de A ne remplace jamais celle de B après une réponse tardive', async () => {
        vi.stubGlobal('API_ROUTES', API_ROUTES)
        const { globalStore } = await import('../composables/index')
        state.overlayLocalProjectTitles = async rows => rows
        const next = [{ slug: 'next-account' }]
        fetch.mockImplementationOnce(async () => {
            switchAccount()
            globalStore.actions.setProjects(next)
            return { projects: [{ slug: 'old-account' }] }
        })
        await globalStore.actions.getProjects()
        expect(globalStore.getters.projectsList).toEqual(next)
    })

    it('ne revient jamais sur une copie achevée, même après démontage', async () => {
        const vm = await mount('components/ArchiveCopy')
        args.seedProjectSnapshot.mockImplementationOnce(() => { close() })
        await clickCopy(vm)()
        expect(args.seedProjectSnapshot).toHaveBeenCalledOnce()
        expect(state.deleteProject).not.toHaveBeenCalled()
        expect(state.purgeProjectFiles).not.toHaveBeenCalled()
        expect(state.deleteProjectSheets).not.toHaveBeenCalled()
        expect(refresh).not.toHaveBeenCalled()
        expect(push).not.toHaveBeenCalled()
    })

    it('abandonne une copie même si le projet d’origine revient dans le même tour', async () => {
        const vm = await mount('components/ArchiveCopy')
        fetch.mockImplementationOnce(async () => {
            files.getters.projectSlug = '/api/project/next'
            files.getters.projectSlug = '/api/project/old'
            return archive
        })
        await clickCopy(vm)()
        expect(fetch).toHaveBeenCalledOnce()
        expect(args.seedProjectSnapshot).not.toHaveBeenCalled()
        expect(push).not.toHaveBeenCalled()
    })

    it('un aller-retour du compte avant la compensation interdit le DELETE', async () => {
        state.saveLocalFile.mockImplementationOnce(async () => {
            switchAccount()
            account.user = { id: 'A' }
            throw new Error('quota')
        })
        await expect(copyArchive(args)).rejects.toThrow('quota')
        expect(state.deleteProject).not.toHaveBeenCalled()
        expect(state.purgeProjectFiles).toHaveBeenCalledExactlyOnceWith('device')
    })

    it('envoie le propriétaire encodé uniquement aux routes de restauration, y compris au DELETE du projet incomplet', async () => {
        account.user = { id: 'A / é' }
        vi.stubGlobal('API_ROUTES', API_ROUTES)
        const { deleteProject } = await vi.importActual('../composables/projects')
        state.deleteProject.mockImplementationOnce(deleteProject)
        const normal = fetch.getMockImplementation()
        fetch.mockImplementation(async url => url === '/api/project/device' ? { ok: true } : normal(url))
        state.saveLocalFile.mockImplementationOnce(async () => { files.getters.projectSlug = '/api/project/next' })
        const vm = await mount('components/ArchiveCopy')
        await clickCopy(vm)()
        const headers = { 'X-NestorCut-Expected-Owner': 'A%20%2F%20%C3%A9' }
        expect(fetch.mock.calls.map(([url, opts]) => [url, opts.headers])).toEqual([
            ['/api/project/old/archive', headers], ['/api/files/project/dxf/a', undefined],
            ['/api/files/project/dxf/a.orig', undefined], ['/api/files/project/dxf/b', undefined],
            ['/api/project', headers], ['/api/project/device', headers],
        ])
        expect(fetch.mock.calls.at(-2)[1]).toEqual({ method: 'POST', body: { local: true, copyFrom: 'old' }, headers })
        expect(fetch.mock.calls.at(-1)[1]).toEqual({ method: 'DELETE', headers })
        expect(state.purgeProjectFiles).toHaveBeenCalledExactlyOnceWith('device')
        expect(state.deleteProjectSheets).toHaveBeenCalledExactlyOnceWith('device')
        expect(args.seedProjectSnapshot).not.toHaveBeenCalled()
        expect(push).not.toHaveBeenCalled()
    })

    it('nettoie les tôles même si la purge des fichiers échoue', async () => {
        state.saveLocalFile.mockRejectedValueOnce(new Error('quota'))
        state.purgeProjectFiles.mockRejectedValueOnce(new Error('base indisponible'))
        await expect(copyArchive(args)).rejects.toThrow('quota')
        expect(state.deleteProject).toHaveBeenCalledOnce()
        expect(state.deleteProjectSheets).toHaveBeenCalledExactlyOnceWith('device')
    })

    it.each(['account', 'unmount', '401', '403', '409', 'ok'])('actualisation de la liste à la fin de la restauration (%s)', async mode => {
        vi.stubGlobal('API_ROUTES', API_ROUTES)
        const { globalStore } = await import('../composables/index')
        const before = [{ slug: 'before' }]
        const after = [{ slug: 'device' }]
        globalStore.actions.setProjects(before)
        state.overlayLocalProjectTitles = async rows => {
            if (mode === 'account') switchAccount()
            if (mode === 'unmount') close()
            return rows
        }
        refresh.mockImplementationOnce(globalStore.actions.getProjects)
        const normal = fetch.getMockImplementation()
        fetch.mockImplementation(async url => {
            if (url !== '/api/project/me') return normal(url)
            if (/^4/.test(mode)) throw { status: Number(mode) }
            return { projects: after }
        })
        const vm = await mount('pages/home')
        await pick(vm)(await sampleFile())
        expect(fetch.mock.calls.at(-1)).toEqual(['/api/project/me', expect.objectContaining({
            headers: { 'X-NestorCut-Expected-Owner': 'A' },
        })])
        if (mode === 'account') {
            expect(globalStore.getters.projectsList).toBeNull()
            account.user = { id: 'A' }
        }
        expect(globalStore.getters.projectsList).toEqual(mode === 'ok' ? after : before)
        expect(push).toHaveBeenCalledTimes(mode === 'ok' ? 1 : 0)
        expect(args.seedProjectSnapshot).toHaveBeenCalledOnce()
        expect(state.deleteProject).not.toHaveBeenCalled()
        expect(state.purgeProjectFiles).not.toHaveBeenCalled()
    })

    it('ouvre le coffre pour une archive toujours active', async () => {
        const vm = await mount('components/ArchiveCopy')
        fetch.mockRejectedValueOnce({ data: { statusMessage: 'vault_locked' } })
        await clickCopy(vm)()
        expect(vault.value).toBe(true)
        expect(push).not.toHaveBeenCalled()
        expect(args.seedProjectSnapshot).not.toHaveBeenCalled()
    })

    it('un DELETE en cours ne retire rien de la nouvelle liste après déconnexion', async () => {
        vi.stubGlobal('API_ROUTES', API_ROUTES)
        const { globalStore } = await import('../composables/index')
        const { deleteProject } = await vi.importActual('../composables/projects')
        const next = [{ slug: 'device' }, { slug: 'new' }]
        state.deleteProject.mockImplementationOnce(deleteProject)
        state.saveLocalFile.mockRejectedValueOnce(new Error('quota'))
        const normal = fetch.getMockImplementation()
        fetch.mockImplementation(async url => {
            if (url !== '/api/project/device') return normal(url)
            switchAccount()
            globalStore.actions.setProjects(next)
            return { ok: true }
        })
        await expect(copyArchive(args)).rejects.toThrow('quota')
        expect(fetch.mock.calls.at(-1)[0]).toBe('/api/project/device')
        expect(globalStore.getters.projectsList).toEqual(next)
        expect(state.purgeProjectFiles).toHaveBeenCalledExactlyOnceWith('device')
        expect(state.deleteProjectSheets).toHaveBeenCalledExactlyOnceWith('device')
    })

    it('ne démarre pas de DELETE si le compte change en nettoyant un import incomplet', async () => {
        state.saveLocalFile.mockRejectedValueOnce(new Error('quota'))
        state.purgeProjectFiles.mockImplementationOnce(async () => { switchAccount() })
        await expect(copyArchive(args)).rejects.toThrow('quota')
        expect(state.purgeProjectFiles).toHaveBeenCalledExactlyOnceWith('device')
        expect(state.deleteProjectSheets).toHaveBeenCalledExactlyOnceWith('device')
        expect(state.deleteProject).not.toHaveBeenCalled()
        expect(args.seedProjectSnapshot).not.toHaveBeenCalled()
    })

    function drop(name, onRead = () => {}) {
        const input = name.endsWith('.job') ? 'Config=SheetCam\r\n[Misc]\r\nFileVersion=1003\r\n' : '0\r\nEOF\r\n'
        return [{ name, arrayBuffer: async () => { onRead(); return new TextEncoder().encode(input).buffer } }]
    }

    it.each(['piece.dxf', 'piece.job'])('dépôt ordinaire %s, une seule création sans fichier', async name => {
        await mount('pages/home')
        const batch = drop(name)
        await submit(batch)
        expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/project', {
            method: 'POST', body: { local: true }, headers: { 'X-NestorCut-Expected-Owner': 'A' },
        })
        expect(files.actions.setPendingLocalFiles).toHaveBeenCalledExactlyOnceWith(batch, 'device', 'A', false)
        expect(refresh).toHaveBeenCalledOnce()
        expect(push).toHaveBeenCalledExactlyOnceWith({ path: '/project/device' })
    })

    it.each(['read', 'post', 'list', 'unmount', 'list-refused'])('aucun fichier en attente après invalidation (%s)', async mode => {
        await mount('pages/home')
        if (mode === 'post') fetch.mockImplementationOnce(async () => { switchAccount(); return { slug: 'device' } })
        if (mode === 'list') refresh.mockImplementationOnce(async () => { switchAccount() })
        if (mode === 'list-refused') refresh.mockResolvedValueOnce(false)
        await submit(drop('piece.job', () => {
            if (mode === 'read') { switchAccount(); account.user = { id: 'A' } }
            if (mode === 'unmount') close()
        }))
        expect(fetch).toHaveBeenCalledTimes(['read', 'unmount'].includes(mode) ? 0 : 1)
        if (mode === 'post') expect(refresh).not.toHaveBeenCalled()
        expect(files.actions.setPendingLocalFiles).not.toHaveBeenCalled()
        expect(push).not.toHaveBeenCalled()
    })

    it('un refus de création reste traduit, le corps déjà consommé ne se relit pas', async () => {
        const vm = await mount('pages/home')
        const json = vi.fn(async () => ({ message: 'project_account_changed' }))
        fetch.mockRejectedValueOnce({ status: 409, data: { statusMessage: 'project_account_changed' }, response: { json } })
        await submit(drop('piece.dxf'))
        await nextTick()
        expect(json).not.toHaveBeenCalled()
        expect(vm.text()).toContain('home.error.unexpected')
        expect(vm.text()).not.toContain('project_account_changed')
        expect(files.actions.setPendingLocalFiles).not.toHaveBeenCalled()
        expect(refresh).not.toHaveBeenCalled()
        expect(push).not.toHaveBeenCalled()
    })

    it('après annulation de navigation la file créée ne peut plus être consommée', async () => {
        const discard = vi.fn()
        files.actions.setPendingLocalFiles.mockReturnValueOnce(discard)
        push.mockResolvedValueOnce({ type: 4 })
        await mount('pages/home')
        await submit(drop('piece.dxf'))
        expect(discard).toHaveBeenCalledOnce()
    })

    it.each(['pages/home', 'components/UserProjects'])('lecture de départ de %s, réponse d’un autre compte ignorée', async source => {
        store.getters.projectsList = null
        state.overlayLocalProjectTitles = async rows => rows
        fetch.mockImplementationOnce(async () => { switchAccount(); return { projects: [{ slug: 'old' }] } })
        await mount(source, { '~/composables/projects': {
            canDeleteProject: () => true, overlayLocalProjectTitles: state.overlayLocalProjectTitles,
        } })
        expect(store.actions.setProjects).not.toHaveBeenCalled()
        expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/project/me', expect.objectContaining({
            headers: { 'X-NestorCut-Expected-Owner': 'A' },
        }))
    })

    it('la liste initiale non authentifiée conserve la démo, sans en-tête de compte', async () => {
        account.user = {}
        store.getters.projectsList = null
        const rows = [{ slug: 'demo', isDemo: true }]
        fetch.mockResolvedValueOnce({ projects: rows })
        state.overlayLocalProjectTitles = async list => list
        const vm = await mount('pages/home', { '~/utils/homeFresh': { demoToPromote: list => list[0] } })
        expect(fetch).toHaveBeenCalledOnce()
        expect(fetch.mock.calls[0][1]?.headers).toBeUndefined()
        expect(store.actions.setProjects).toHaveBeenCalledExactlyOnceWith(rows, null)
        expect(vm.byTestId('home-demo')).toBeTruthy()
    })

    it('partage la seule lecture initiale du tableau et du volet dans la même app', async () => {
        const { useInitialProjects } = await import('../composables/index')
        store.getters.projectsList = null
        fetch.mockResolvedValue({ projects: [{ slug: 'demo', isDemo: true }] })
        expect(useInitialProjects).toBeTypeOf('function')
        const app = () => createSSRApp({
            async setup() {
                const [a, b] = await Promise.all([
                    useInitialProjects(store, fetch), useInitialProjects(store, fetch),
                ])
                return () => h('p', [a.value.length, b.value.length].join('+'))
            },
        })
        expect(await renderToString(app())).toContain('1+1')
        expect(fetch).toHaveBeenCalledOnce()
        expect(await renderToString(app())).toContain('1+1')
        expect(fetch).toHaveBeenCalledTimes(2)
    })

    it('actualisation hors copie, pas de réponse antérieure à la plus récente ni de cache croisé', async () => {
        vi.stubGlobal('API_ROUTES', API_ROUTES)
        const { globalStore } = await import('../composables/index')
        state.overlayLocalProjectTitles = async rows => rows
        let release
        fetch.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
        const first = globalStore.actions.getProjects()
        fetch.mockResolvedValueOnce({ projects: [{ slug: 'fresh' }] })
        await globalStore.actions.getProjects()
        release({ projects: [{ slug: 'stale' }] })
        await first
        expect(globalStore.getters.projectsList).toEqual([{ slug: 'fresh' }])
        expect(fetch.mock.calls[0][1]?.headers).toEqual({ 'X-NestorCut-Expected-Owner': 'A' })
        switchAccount()
        expect(globalStore.getters.projectsList).toBeNull()
    })

    it('la lecture initiale des titres ne supplante pas une actualisation déjà commencée', async () => {
        const { globalStore } = await import('../composables/index')
        store.getters.projectsList = null
        store.actions.setProjects.mockImplementation(globalStore.actions.setProjects)
        let finishTitles, finishRefresh
        state.overlayLocalProjectTitles = vi.fn()
            .mockImplementationOnce(() => new Promise(resolve => { finishTitles = resolve }))
            .mockImplementationOnce(async rows => rows)
        fetch.mockResolvedValueOnce({ projects: [] })
        await mount('pages/home')
        expect(finishTitles).toBeTypeOf('function')
        fetch.mockImplementationOnce(() => new Promise(resolve => { finishRefresh = resolve }))
        const loading = globalStore.actions.getProjects()
        finishTitles([])
        await nextTick()
        expect(store.actions.setProjects).not.toHaveBeenCalled()
        finishRefresh({ projects: [{ slug: 'new' }] })
        await loading
        expect(globalStore.getters.projectsList).toEqual([{ slug: 'new' }])
    })

    it('refuse la publication explicite au nom d’un autre propriétaire', async () => {
        const { globalStore } = await import('../composables/index')
        globalStore.actions.setProjects([{ slug: 'mine' }], 'A')
        globalStore.actions.setProjects([{ slug: 'other' }], 'B')
        expect(globalStore.getters.projectsList).toEqual([{ slug: 'mine' }])
    })
})
