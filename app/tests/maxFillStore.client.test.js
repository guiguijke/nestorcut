import { afterEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { API_ROUTES } from '../composables/apiRoutes'
import { processingType } from '../../constants/files.constants'

// Remplissage maximum dans le magasin des réglages : case et proportion par
// fiche, « proportion exacte », corps de la requête, contrôles, blocages et
// instantanés. Dessins de synthèse seulement.

let store

const done = (slug, extra = {}) => ({
    slug,
    name: `${slug}.dxf`,
    demoQuantity: 3,
    processingStatus: processingType.done,
    parts: [{ width: 50, height: 50 }],
    ...extra,
})
const A = done('f-a.dxf')
const B = done('f-b.dxf')
const C = done('f-c.dxf')

let listed = []
const setup = async ({ local = true, isDemo = false, files = [A, B, C], extra = () => {} } = {}) => {
    vi.resetModules()
    vi.doMock('~/composables/useUnit', () => ({ getUnitState: () => 'mm' }))
    vi.doMock('~/composables/localFilesStore', () => ({
        listLocalFiles: async () => listed, getLocalFile: async () => ({ slug: 'f-b.dxf' }), saveLocalFile: async () => {},
    }))
    extra()
    vi.stubGlobal('ref', ref)
    vi.stubGlobal('API_ROUTES', API_ROUTES)
    vi.stubGlobal('globalStore', { actions: { getProjects: vi.fn(async () => {}), setModalNestData: vi.fn() } })
    vi.stubGlobal('authStore', { actions: { setUser: vi.fn(async () => {}) } })
    vi.stubGlobal('tryUseNuxtApp', () => ({ runWithContext: (fn) => fn() }))
    vi.stubGlobal('navigateTo', vi.fn())
    vi.stubGlobal('$fetch', vi.fn(async () => ({ name: 'p', slug: 'p', local, isDemo, files })))
    store = (await import('~/composables/files')).filesStore
    await store.actions.getProject(API_ROUTES.PROJECT('p'))
    store.actions.setProjectFiles(files, API_ROUTES.PROJECT('p'))
}

afterEach(() => {
    listed = []
    vi.doUnmock('~/composables/useUnit')
    vi.doUnmock('~/composables/localFilesStore')
    vi.doUnmock('~/composables/localImport')
    vi.unstubAllGlobals()
})

const body = () => JSON.parse(store.getters.requestBody)
const fileOf = (slug) => body().files.find((f) => f.slug === slug)
const files = () => store.getters.projectFiles
const tick = (index, ratio) => {
    store.actions.toggleMaxFill(index, true)
    if (ratio !== undefined) store.actions.updateRatio(ratio, index)
}

describe('cocher et décocher', () => {
    it('cocher met la proportion à 1 ; la quantité reste gardée', async () => {
        await setup()
        store.actions.updateCount('4', 1)
        store.actions.toggleMaxFill(1, true)
        expect(files()[1].ratio).toBe(1)
        expect(files()[1].count).toBe(4)
        expect(files()[0].ratio ?? null).toBeNull()
    })

    it('conserve le rang pour le surplus et le retire en décochant la fiche', async () => {
        await setup()
        tick(0)
        tick(1, 2)
        store.actions.updateMaxFillPriority('2', 1)
        expect(fileOf('f-b.dxf')).toMatchObject({ ratio: 2, maxFillPriority: 2 })
        store.actions.updateParams({ maxFillExact: true })
        expect(fileOf('f-b.dxf')).not.toHaveProperty('maxFillPriority')
        store.actions.updateParams({ maxFillExact: false })
        expect(fileOf('f-b.dxf').maxFillPriority).toBe(2)
        store.actions.toggleMaxFill(1, false)
        expect(files()[1]).not.toHaveProperty('maxFillPriority')
    })

    it('décocher rend la quantité d\'avant, et la fiche repart avec elle', async () => {
        await setup()
        store.actions.updateCount('4', 1)
        tick(0)
        tick(1, 2)
        expect(fileOf('f-b.dxf')).toMatchObject({ count: 2, ratio: 2 })
        store.actions.toggleMaxFill(1, false)
        expect(files()[1].ratio ?? null).toBeNull()
        expect(files()[1].count).toBe(4)
        expect(fileOf('f-b.dxf')).toEqual({ slug: 'f-b.dxf', count: 4, rotation: expect.any(String) })
        expect('ratio' in fileOf('f-b.dxf')).toBe(false)
    })

    it('modifier la proportion ne touche pas la quantité', async () => {
        await setup()
        store.actions.updateCount('5', 2)
        tick(2, 9)
        expect(files()[2].count).toBe(5)
        expect(files()[2].ratio).toBe(9)
    })

    it('une proportion n\'est écrite que sur une fiche cochée', async () => {
        await setup()
        store.actions.updateRatio(3, 0)
        expect(files()[0].ratio ?? null).toBeNull()
    })
})

describe('requête', () => {
    it('cocher B (proportion 2) : { slug, count: 2, ratio: 2 } et params.maxFill = { exact: false }', async () => {
        await setup()
        store.actions.updateCount('1', 0)
        tick(2)
        tick(1, 2)
        expect(fileOf('f-b.dxf')).toMatchObject({ slug: 'f-b.dxf', count: 2, ratio: 2 })
        expect(fileOf('f-a.dxf')).toMatchObject({ slug: 'f-a.dxf', count: 1 })
        expect('ratio' in fileOf('f-a.dxf')).toBe(false)
        expect(body().params.maxFill).toEqual({ exact: false })
    })

    it('sans fiche cochée : aucune clé nouvelle, le corps d\'avant à l\'octet', async () => {
        await setup()
        const base = store.getters.requestBody
        expect(base).not.toContain('ratio')
        expect(base).not.toContain('maxFill')
        tick(0, 3)
        expect(store.getters.requestBody).not.toBe(base)
        store.actions.toggleMaxFill(0, false)
        expect(store.getters.requestBody).toBe(base)
        // Le drapeau seul ne change rien tant qu'aucune fiche n'est cochée.
        store.actions.updateParams({ maxFillExact: true })
        expect(store.getters.requestBody).not.toContain('maxFill')
    })

    it('« proportion exacte » ne part qu\'à partir de deux fiches cochées', async () => {
        await setup()
        store.actions.updateParams({ maxFillExact: true })
        tick(0, 1)
        expect(body().params.maxFill).toEqual({ exact: false })
        tick(1, 2)
        expect(body().params.maxFill).toEqual({ exact: true })
        store.actions.updateParams({ maxFillExact: false })
        expect(body().params.maxFill).toEqual({ exact: false })
    })

    it('le décompte des pièces compte la proportion d\'une fiche cochée', async () => {
        await setup()
        store.actions.updateCount('4', 0)
        store.actions.updateCount('7', 1)
        store.actions.updateCount('0', 2)
        expect(store.getters.filesCount).toBe(11)
        tick(0)
        tick(1, 2)
        expect(store.getters.filesCount).toBe(3)
        // L'en-tête dit les pièces fixes seulement (la fiche 2, quantité 0 ici).
        expect(store.getters.fixedPartsCount).toBe(0)
        store.actions.updateCount('5', 2)
        expect(store.getters.fixedPartsCount).toBe(5)
    })
})

describe('contrôles', () => {
    it.each([[''], [0], ['0'], [1000], ['abc'], [1.5], ['2.5'], [-3]])(
        'la proportion « %s » bloque la demande', async (bad) => {
            await setup()
            tick(0)
            tick(1, 2)
            expect(store.getters.nestRequestError).toBe('')
            store.actions.updateRatio(bad, 1)
            expect(store.getters.nestRequestError).toBe('file.ratioInvalid')
        })

    it.each([[1], [999], ['12']])('la proportion « %s » est valable', async (ok) => {
        await setup()
        tick(0)
        tick(1, ok)
        expect(store.getters.nestRequestError).toBe('')
        expect(fileOf('f-b.dxf').ratio).toBe(Number(ok))
    })

    it('une seule fiche cochee : sa proportion, masquee, ne bloque rien et ne part pas', async () => {
        await setup()
        tick(0, 5)
        tick(1, 2)
        store.actions.updateRatio('', 0)
        expect(store.getters.nestRequestError).toBe('file.ratioInvalid')
        store.actions.toggleMaxFill(1, false)
        expect(store.getters.nestRequestError).toBe('')
        expect(fileOf('f-a.dxf')).toMatchObject({ count: 1, ratio: 1 })
        store.actions.updateRatio(5, 0)
        expect(fileOf('f-a.dxf')).toMatchObject({ count: 1, ratio: 1 })
    })

    it('une fiche non cochée n\'est pas contrôlée', async () => {
        await setup()
        tick(1, 2)
        store.actions.updateRatio('', 1)
        store.actions.toggleMaxFill(1, false)
        expect(store.getters.nestRequestError).toBe('')
    })
})

describe('cases grisées', () => {
    it('projet « Cet appareil » : libre', async () => {
        await setup()
        expect(store.getters.maxFillBlock).toBeNull()
    })

    it('projet « Nos serveurs » : local_only, la case ne se coche pas', async () => {
        await setup({ local: false })
        expect(store.getters.maxFillBlock).toBe('local_only')
        store.actions.toggleMaxFill(0, true)
        expect(files()[0].ratio ?? null).toBeNull()
        expect(store.getters.requestBody).not.toContain('maxFill')
    })

    it('démo : demo', async () => {
        await setup({ local: false, isDemo: true })
        expect(store.getters.maxFillBlock).toBe('demo')
        store.actions.toggleMaxFill(0, true)
        expect(files()[0].ratio ?? null).toBeNull()
    })

    it('tôle illimitée : unlimited, la case ne se coche pas', async () => {
        await setup()
        store.actions.setSheetUnlimited(0, true)
        expect(store.getters.maxFillBlock).toBe('unlimited')
        store.actions.toggleMaxFill(0, true)
        expect(files()[0].ratio ?? null).toBeNull()
    })

    it('une fiche cochée grise la quantité illimitée, et décocher la libère', async () => {
        await setup()
        expect(store.getters.maxFillCount).toBe(0)
        tick(0, 1)
        expect(store.getters.maxFillCount).toBe(1)
        tick(2, 2)
        expect(store.getters.maxFillCount).toBe(2)
        store.actions.toggleMaxFill(0, false)
        store.actions.toggleMaxFill(2, false)
        expect(store.getters.maxFillCount).toBe(0)
    })

    it('une fiche déjà cochée peut toujours être décochée quand le projet se bloque', async () => {
        await setup()
        tick(0, 1)
        store.actions.updateParams({ sheets: [{ width: '1000', height: '2000', count: '1', unlimited: true }] })
        expect(store.getters.maxFillBlock).toBe('unlimited')
        store.actions.toggleMaxFill(0, false)
        expect(files()[0].ratio ?? null).toBeNull()
    })
})

describe('fichier de projet et éclatement', () => {
    it('projectFileSettings porte la proportion de chaque fiche, sans clé pour une fiche décochée', async () => {
        await setup()
        tick(1, 4)
        const out = store.actions.projectFileSettings()
        expect(out.files.find((f) => f.slug === 'f-b.dxf')).toMatchObject({ count: 3, ratio: 4 })
        expect('ratio' in out.files.find((f) => f.slug === 'f-a.dxf')).toBe(false)
    })

    it('« proportion exacte » voyage avec les réglages', async () => {
        await setup()
        store.actions.updateParams({ maxFillExact: true })
        expect(store.actions.projectFileSettings().params.maxFillExact).toBe(true)
    })

    it('une fiche éclatée transmet la case et la proportion à ses filles', async () => {
        const kid = (n) => done(`f-kid${n}.dxf`, { explodedFromSlug: 'f-b.dxf' })
        await setup({
            files: [A, B],
            extra: () => vi.doMock('~/composables/localImport', () => ({
                explodeLocalFiche: async () => {},
                localRecordToUiFile: (record) => record,
            })),
        })
        store.actions.updateCount('2', 1)
        tick(1, 5)
        // Après l'éclatement, le navigateur relit deux filles à la place de B.
        listed = [A, kid(1), kid(2)]
        await store.actions.explodeFiche(files()[1])
        const kids = files().filter((f) => f.explodedFromSlug === 'f-b.dxf')
        expect(kids).toHaveLength(2)
        expect(kids.map((k) => [k.count, k.ratio])).toEqual([[2, 5], [2, 5]])
        expect(files()[0].ratio ?? null).toBeNull()
    })
})
