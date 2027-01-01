import { readFileSync } from 'node:fs'
import { computed, ref, unref } from 'vue'
import { describe, expect, it } from 'vitest'
import { capacityReport, stockFirstEstimate, REFERENCE_PACKING } from '../composables/capacityClient'
import { computeSpacingMargin } from '../composables/localPayloadBuilder'
import { openingDemand, preflightParts, sheetFigure } from '../utils/preflightModel'
import { DICTS, LOCALES, pluralSelect, translate } from '../utils/i18n'
import { fmtPreflightArea } from '../utils/units'
import { PRIVACY_CHIP_KEY } from '../utils/privacyMode'
import { effectiveSheets } from '../utils/sheetStock'

// Exécuter les computed de la page avec le vrai modèle de capacité, sans
// démarrer Nuxt ni reproduire le filtrage des fiches dans le test.
const page = readFileSync(new URL('../components/ProjectEditor.vue', import.meta.url), 'utf8')
const block = page.match(/const preflightReport = computed\([\s\S]*?(?=const isNewParams = computed\()/)[0]
const piece = (count, width = 80, height = 40) => ({ count, parts: [{ width, height }] })
const stock = [{ width: 1500, height: 3000, count: 1 }]

function render(files, { lang = 'fr', unit = 'mm', space = 0, sheets = stock, imported = false, state = 'ready' } = {}) {
    const t = (key, params) => translate(key, lang, params)
    const scope = {
        computed, unref, capacityReport, stockFirstEstimate, REFERENCE_PACKING, computeSpacingMargin,
        openingDemand, preflightParts, sheetFigure, fmtPreflightArea, t,
        tp: (base, n, params = {}) => t(`${base}.${pluralSelect(lang, n)}`, { n, ...params }),
        PRIVACY_CHIP_KEY, privacyMode: ref('device'), computedSheets: ref(effectiveSheets(sheets)),
        projectFiles: ref(files), preflightSheets: ref({ imported, state, sheets }),
        params: ref({ space }), edgeRequestedMm: ref(null), displayToMm: Number,
        unit: ref(unit), locale: ref(lang),
        filesCount: ref(files.reduce((n, f) => n + (f.ratio ?? f.count), 0)),
        filesGetters: {
            maxFillCount: files.filter(f => f.ratio != null).length,
            fixedPartsCount: files.reduce((n, f) => n + (f.ratio == null ? f.count : 0), 0),
        },
    }
    const read = new Function(...Object.keys(scope), block + '\nreturn { banner: preflightLine.value, hint: ctaHint.value }')
    return read(...Object.values(scope))
}
const banner = (files, opts) => render(files, opts).banner

describe('Indication sous le bouton de calcul', () => {
    it('ne reprend pas le chiffre de secours quand le rapport est absent', () => {
        expect(render([piece(1)], { sheets: [] }).hint).toBe('')
        expect(render([piece(1)], { imported: true, state: 'pending' }).hint).toBe('')
    })

    it('conserve le nombre estimé, le pluriel et le mode de calcul', () => {
        expect(render([piece(1)]).hint).toBe('≈ 1 tôle · Cet appareil')
        expect(render([piece(2, 1000, 2000)], { lang: 'en' }).hint).toBe('≈ 2 sheets · This device')
    })

    it('annonce les tôles déclarées en remplissage maximum, avec ou sans pièces fixes', () => {
        const max = { ...piece(1), ratio: 7 }
        const sheets = [{ ...stock[0], count: 2 }, { width: 1000, height: 2000, count: 3 }]
        const hint = "Remplissage des 5 tôles déclarées, compter jusqu'à une minute"
        expect(render([max], { sheets }).hint).toBe(hint)
        expect(render([piece(2), max], { sheets }).hint).toBe(hint)
        expect(render([max], { sheets: [] }).hint).toBe('')
    })
})

describe('Bandeau avant calcul', () => {
    const labels = {
        fr: ['emprise estimée avec jeu', 'remplissage supposé', 'quantités fixes'],
        en: ['estimated footprint with spacing', 'assumed sheet utilization', 'fixed quantities'],
        de: ['geschätzter flächenbedarf mit abstand', 'angenommene auslastung', 'feste stückzahlen'],
        it: ['ingombro stimato con spaziatura', 'riempimento ipotizzato', 'quantità fisse'],
        es: ['superficie estimada con separación', 'aprovechamiento de referencia', 'cantidades fijas'],
        pt: ['área estimada com espaçamento', 'aproveitamento adotado', 'quantidades fixas'],
    }

    it.each(LOCALES)('distingue l’emprise avec jeu du taux de remplissage supposé (%s)', lang => {
        const [area, rate] = labels[lang]
        const text = banner([piece(1, 1498, 2486)], { lang, space: 2 }).toLowerCase()
        expect(text).toContain(area)
        expect(text).toContain(fmtPreflightArea(3732000, 'mm', lang))
        expect(text).toContain(translate('project.preflightSheets.one', lang, { n: 1 }).toLowerCase())
        expect(text).toContain(rate)
        expect(text).toContain('85\u00a0%')
        expect(text).not.toContain('max')
        expect(DICTS[lang]).not.toHaveProperty(['project.preflight'])
    })

    it.each(LOCALES)('limite l’emprise aux quantités fixes, sans additionner les proportions (%s)', lang => {
        const text = banner([piece(2), { ...piece(100), ratio: 7 }], { lang }).toLowerCase()
        expect(text).toContain(translate('unit.part.other', lang, { n: 2 }).toLowerCase())
        expect(text).toContain(translate('project.maxFillCards.one', lang, { n: 1 }).toLowerCase())
        expect(text).toContain(labels[lang][2])
        expect(text).toContain(fmtPreflightArea(6400, 'mm', lang))
        expect(text).not.toMatch(/≈|%/)
    })

    it('ne donne ni aire ni référence de remplissage sans demande fixe', () => {
        expect(banner([{ ...piece(1), ratio: 9 }])).toBe('1 fiche en remplissage maximum · 1 fichier')
        expect(banner([])).toBe('')
    })

    it('ne confond pas le repli de sheetFigure avec une estimation disponible', () => {
        expect(banner([piece(1)], { sheets: [] })).toBe('1 pièce · 1 fichier')
        expect(banner([piece(1)], { imported: true, state: 'pending' })).toBe('1 pièce · 1 fichier')
    })

    it('respecte les pouces et compte une seule fois les fiches du même fichier SheetCam', () => {
        const card = { ...piece(1), sheetcamJobName: 'exemple.job' }
        const text = banner([card, card], { lang: 'en', unit: 'inch' })
        expect(text).toContain('2 parts · 1 deposited file')
        expect(text).toContain('9.92\u00a0in²')
        expect(text).not.toContain('m²')
    })
})
