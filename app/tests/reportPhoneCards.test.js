import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { mountSfc, passthrough } from './helpers/mountSfc'
import { LOCALES, formatPercent, translate } from '../utils/i18n'
import { fmtLengthValue } from '../utils/units'

const css = readFileSync(
    fileURLToPath(new URL('../components/ResultReport.vue', import.meta.url)),
    'utf8',
).replace(/\r\n/g, '\n')

// Le volet de rapport du bureau (fenêtre ≥ 768 px, deux colonnes : 1/3 de la
// largeur, soit ≈ 450 à 530 px à 1440–1680) passe sous le seuil de 560 px du
// conteneur : seule la fenêtre dit « téléphone ».
describe('tableau des tôles : mini-cartes réservées au téléphone', () => {
    it('la requête de conteneur de 560 px est dans une requête de fenêtre sous 768 px', () => {
        const at = css.indexOf('@container (max-width: 560px)')
        expect(at).toBeGreaterThan(-1)
        const media = css.lastIndexOf('@media', at)
        expect(media).toBeGreaterThan(-1)
        expect(css.slice(media, at)).toMatch(/^@media \(max-width: 767px\) \{\s*$/)
        // Aucune autre accolade ouverte entre les deux : elle l'enveloppe.
        const between = css.slice(media, at)
        expect((between.match(/\{/g) || []).length).toBe(1)
        expect((between.match(/\}/g) || []).length).toBe(0)
    })

    it('une seule requête de conteneur de 560 px, sans règle de cartes hors téléphone', () => {
        expect(css.match(/@container \(max-width: 560px\)/g)).toHaveLength(1)
    })
})

describe('chute par tôle dans un volet étroit', () => {
    it('réserve toute la largeur de la ligne à la chute sur ordinateur portable', () => {
        const compact = css.match(/@media \(min-width: 768px\)\s*\{\s*@container \(max-width: 36rem\)([\s\S]*?)@media/)?.[1]
        expect(compact).toMatch(/\.report__cell-offcut\s*\{[^}]*grid-column: 1 \/ -1;[^}]*flex-wrap: wrap;/)
        expect(compact).toMatch(/\.report__offcut-label\s*\{\s*display: inline;/)
    })

    it.each(LOCALES)('conserve le libellé, les dimensions, le statut et les exports (%s)', async (locale) => {
        const t = (key, params) => translate(key, locale, params)
        const reportSheets = [
            { widthMm: 1000, heightMm: 2000, reusable: true },
            { widthMm: 49.977, heightMm: 100, areaMm2: 4997.7, reusable: false },
            null,
        ].map((offcut, index) => ({ index, offcut, widthMm: 1500, heightMm: 3000, partCount: index + 1 }))
        const title = '↑ X− · ' + t('result.densityFull') + ' '
        const percent = formatPercent(75.4, locale)
        const d = {
            headlineTitle: title + percent, locale, unit: 'mm', activeReportOffcut: reportSheets[1].offcut,
            t, unitLabel: 'mm', fmtLengthValue: (v, d) => fmtLengthValue(v, 'mm', d, locale),
            fmtArea: String, fmtAreaStacked: v => ({ main: String(v) }),
            activeReport: {}, reportSheets, allPlaced: true, isLocal: true, resultModalData: { isMultiSheet: true },
        }
        const view = await mountSfc(fileURLToPath(new URL('../components/ResultReport.vue', import.meta.url)), {
            props: { d },
            components: {
                UiBadge: passthrough, MainButton: passthrough, HelpDot: passthrough,
                NewBadge: passthrough, CapacityPanel: passthrough, UiSegmented: passthrough,
            },
        })
        // textOf normalise les espaces. Lire le texte brut pour vérifier que
        // la valeur et le signe restent liés sans bloquer le reste du titre.
        const headline = view.byTestId('result-headline').children[0].text
        expect(headline).toBe(title + percent.replace(' %', '\u00a0%'))
        const label = t('report.sheet.offcut')
        const dims = '≈ ' + (locale === 'en' ? '49.977' : '49,977') + ' × 100 mm'
        const head = view.textOf(view.byTestId('report-offcut'))
        expect(head).toContain(dims)
        expect(head).toContain(t('report.offcut.scrap'))
        expect(head).not.toContain(t('report.offcut.reusable'))
        expect(head).not.toContain(t('report.offcut.atLeast'))
        expect(view.byClass('report__cell-offcut').map(view.textOf)).toEqual([
            label + ' ≈ 1000 × 2000 mm ' + t('report.offcut.reusable'),
            label + ' ' + dims + ' ' + t('report.offcut.scrap'),
            label + ' —',
        ])
        expect(view.byClass('report__sheet-sub')).toHaveLength(3)
        expect(view.byTestId('report-pdf')).toBeTruthy()
    })
})
