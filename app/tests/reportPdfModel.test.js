import { describe, expect, it } from 'vitest'
import { buildReportPdfModel, fixedOrderDemand, reportPlacementCounts } from '~~/app/utils/reportPdfModel'
import { buildReportPdf } from '~~/app/utils/reportPdf'
import { parseSheetSvg } from '~~/app/utils/sheetSvgReport'
import { reportPdfState } from '~~/app/utils/reportExport'
import { LOCALES, translate } from '~~/app/utils/i18n/index'
import { fmtLength as lengthIn, fmtArea as areaIn } from '~~/app/utils/units'
import { checkPdfStructure, pageStreams } from './pdfTestHelpers'

// Dictionnaire de test : la clé elle-même, params en suffixe (le modèle ne traduit rien d'autre).
const t = (key, p) => (p ? `${key}${JSON.stringify(p)}` : key)
const tp = (base, n) => `${base}.${n === 1 ? 'one' : 'other'}:${n}`
const fmtLength = (mm) => `${Math.round(mm * 10) / 10} mm`
const fmtArea = (mm2) => `${Math.round(mm2)} mm2`
const fmtPercent = (p) => `${p} %`
const fmtNumber = (n) => String(n)
const nameOf = (slug) => `fichier-${slug}.dxf`

const sq = (x, y, w, h) => `M${x} ${y} ${x + w} ${y} ${x + w} ${y + h} ${x} ${y + h}Z`
const part = (d, tx, ty) => `<path d="${d}" transform="translate(${tx} ${ty}) scale(1 -1) rotate(0)" fill="#2563EB" fill-opacity="0.35" fill-rule="evenodd" stroke="#2563EB" stroke-width="2" />`
const svgOf = (w, h, parts) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}mm" height="${h}mm" viewBox="0 0 ${w} ${h}"><path d="M0 ${h} L${w} ${h} L${w} 0 L0 0 Z" fill="#FFFFFF" stroke="#3B82F6" />${parts.join('')}</svg>`

// Tôle 1 : trois pièces (a, a, b), la seconde avec un trou. Tôle 2 : une pièce (a).
const SVG1 = svgOf(1000, 500, [part(sq(0, 0, 100, 50), 10, 100), part(`${sq(0, 0, 100, 50)} ${sq(20, 10, 40, 20)}`, 300, 100), part(sq(0, 0, 60, 60), 600, 100)])
const SVG2 = svgOf(1000, 500, [part(sq(0, 0, 100, 50), 10, 100)])
const img = { width: 4, height: 2, rgb: new Uint8Array(24) }
const logo = { width: 4, height: 2, rgb: new Uint8Array(24), alpha: new Uint8Array(8).fill(255) }

const sheetRow = (index, partCount, extra = {}) => ({
    index, widthMm: 1000, heightMm: 500, partCount, partsAreaMm2: 12000, freeAreaMm2: 488000, densityPct: 2.4, offcut: null, ...extra,
})

function input(over = {}) {
    return {
        advanced: true,
        t, tp, fmtLength, fmtArea, fmtPercent, fmtNumber, nameOf,
        unit: 'mm',
        projectName: 'Support SECRET-PROJET',
        resultId: 'res-123',
        optionNumber: 2,
        dateText: '27 novembre 2026',
        requested: 4,
        placed: 4,
        report: { unplaced: 0, holesFilled: 1, offcut: { widthMm: 400, heightMm: 300, areaMm2: 120000, reusable: true } },
        sheets: [sheetRow(0, 3), sheetRow(1, 1)],
        totals: { sheetCount: 2, partsAreaMm2: 24000, freeAreaMm2: 976000, densityPct: 2.4 },
        materialFormats: '2 × 1000 × 500 mm',
        badges: [{ ok: true, label: 'Sans recouvrement' }, { ok: false, label: 'report.notVerified' }],
        unfit: false,
        edgeMm: 5,
        previews: [parseSheetSvg(SVG1), parseSheetSvg(SVG2)],
        images: [img, img],
        slugs: [['a', 'a', 'b'], ['a']],
        slugsMissing: 'old',
        requestedBySlug: { a: 3, b: 1 },
        nestorcutLogo: logo,
        branding: { logo, company: 'ACME-ENTREPRISE', line: 'LIGNE-SECRETE' },
        fields: { client: 'CLIENT-X', reference: 'REF-42', material: 'Acier 3 mm', comment: 'COMMENTAIRE-X' },
        ...over,
    }
}

describe('chutes dans le PDF final', () => {
    // Textes réellement imprimés, y compris les lignes du tableau et les
    // caractères WinAnsi échappés (×, accents et parenthèses).
    function printed(model) {
        const ops = pageStreams(buildReportPdf(model)).join('\n')
        return [...ops.matchAll(/ Td \((.*)\) Tj ET/g)]
            .map(([, text]) => text.replace(/\\([0-7]{3}|.)/g, (_, c) =>
                c.length === 3 ? String.fromCharCode(parseInt(c, 8)) : c))
            .join(' ')
    }

    it.each(LOCALES)('imprime le statut et les deux dimensions dans la carte et les dimensions de chaque tôle (%s)', locale => {
        const tr = (key, params) => translate(key, locale, params)
        const sizes = [
            [4476.767, 3990, '176.25067 × 157.08661"'],
            [1499.795, 2999.963, '59.04705 × 118.10878"'],
            [49.977, 100, '1.9676 × 3.93701"'],
        ]
        for (const unit of ['inch', 'mm']) for (const [widthMm, heightMm, inches] of sizes) {
            const reusable = Math.min(widthMm, heightMm) >= 100
            const offcut = { widthMm, heightMm, areaMm2: widthMm * heightMm, reusable }
            const other = { widthMm: 20, heightMm: 10, areaMm2: 200, reusable: false }
            const m = buildReportPdfModel(input({
                unit, locale, t: tr, report: { offcut },
                fmtLength: v => lengthIn(v, unit, locale),
                fmtArea: v => areaIn(v, unit, locale),
                sheets: [offcut, other].map((cut, i) => sheetRow(i, i ? 1 : 3, {
                    offcut: cut, widthMm: 5000, heightMm: 4000,
                })),
            }))
            const dims = value => '~ ' + (locale === 'en' ? value : value.replaceAll('.', ','))
            const expected = dims(unit === 'inch' ? inches : `${widthMm} × ${heightMm} mm`)
            const second = dims(unit === 'inch' ? '0.7874 × 0.3937"' : '20 × 10 mm')
            const kind = tr(reusable ? 'report.offcut.reusable' : 'report.offcut.scrap')
            for (const paper of ['a4', 'letter']) {
                const text = printed({ ...m, paper })
                expect(text).toContain(`${tr('reportPdf.fig.offcut')} (${kind}) ${expected}`)
                expect(text.split(expected)).toHaveLength(3) // carte et première ligne
                expect(text).toContain(second)
            }
        }
    })

    it('conserve les dimensions d’une ancienne chute sans en déduire le statut', () => {
        const m = buildReportPdfModel(input({
            report: {}, offcut: { widthMm: 140, heightMm: 130, areaMm2: 18200 },
        }))
        expect(m.figures).toContainEqual({ label: 'reportPdf.fig.offcut', value: '~ 140 × 130 mm' })
    })
})

describe('displayed layout quantities', () => {
    const first = { requested: 91, placed: 91 }

    it('can change from complete to partial or back when switching options', () => {
        expect(reportPlacementCounts(first, { unplaced: 2 })).toEqual({ requested: 91, placed: 89 })
        expect(reportPlacementCounts({ ...first, placed: 89 }, { unplaced: 0 })).toEqual(first)
        expect(reportPlacementCounts(first, null)).toEqual(first)
    })

    it('counts poses for mixed blocks and single parts, never individual block contours', () => {
        const report = {
            sheets: [sheetRow(0, 3, { physicalPartCount: 15 }), sheetRow(1, 2)],
            blocks: { placed: 3, pieces: 15 }, maxFill: { unplaced: 1 }, unplaced: 1,
        }
        expect(reportPlacementCounts(first, report)).toEqual({ requested: 6, placed: 5 })
        expect(reportPlacementCounts({ requested: 6, placed: 6 }, { ...report, maxFill: null }))
            .toEqual({ requested: 6, placed: 5 })
    })

    it('uses the maximum and fixed poses of an older option without per-sheet details', () => {
        const maxFill = { fiches: [{ posees: 76 }], fixes: [{ posees: 13 }], unplaced: 0 }
        expect(reportPlacementCounts(first, { maxFill })).toEqual({ requested: 89, placed: 89 })
    })
})

describe('saved order in the advanced report', () => {
    const snapshot = (a, b) => ({ files: [
        { slug: 'a', mode: 'fixed', requested: a }, { slug: 'b', mode: 'fixed', requested: b },
    ] })
    it('keeps the original requests even after swapping two quantities without changing the total', () => {
        const table = saved => buildReportPdfModel(input({ requestedBySlug: fixedOrderDemand(saved, 4) })).partsTable
        const original = snapshot(3, 1)
        expect(table(snapshot(1, 3)).rows.map(r => r.requested)).toEqual(['1', '3'])
        expect(table(original).rows.map(r => r.requested)).toEqual(['3', '1'])
        expect(table(null).columns.some(c => c.key === 'requested')).toBe(false)
        expect(table(null).rows.map(r => r.placed)).toEqual(['3', '1'])
    })
    it('distinguishes a known zero from a missing or inconsistent request', () => {
        expect(fixedOrderDemand(snapshot(4, 0), 4)).toEqual({ a: 4, b: 0 })
        expect(fixedOrderDemand(snapshot(4, undefined), 4)).toBeNull()
        expect(fixedOrderDemand(snapshot(4, 1), 4)).toBeNull()
        const mixed = snapshot(4, 0)
        mixed.files[1].mode = 'max'
        expect(fixedOrderDemand(mixed, 4)).toBeNull()
    })
})

describe('buildReportPdfModel : contenu avancé', () => {
    const m = buildReportPdfModel(input())

    it('papier, méta, chiffre principal et pied de page', () => {
        expect(m.paper).toBe('a4')
        expect(buildReportPdfModel(input({ unit: 'inch' })).paper).toBe('letter')
        expect(m.meta.map((x) => x.value)).toContain('Support SECRET-PROJET')
        expect(m.meta.map((x) => x.value)).toContain('res-123')
        expect(m.headline.value).toBe('2 × 1000 × 500 mm')
        expect(m.footer.left).toBe('reportPdf.footer')
        expect(m.footer.pageLabel(2, 5)).toBe('reportPdf.page{"n":2,"total":5}')
    })

    it('chiffres clés : distance au bord, trous, coupe totale (4 pièces)', () => {
        const byLabel = Object.fromEntries(m.figures.map((f) => [f.label, f.value]))
        expect(byLabel['reportPdf.fig.placed']).toBe('4 / 4')
        expect(byLabel['reportPdf.fig.edge']).toBe('5 mm')
        expect(byLabel['reportPdf.fig.holes']).toBe('1')
        expect(byLabel['reportPdf.fig.offcut (report.offcut.reusable)']).toBe('~ 400 × 300 mm')
        // Périmètres : 3 x (300) + 1 pièce a (300) + trou (120) + b (240) ... voir calcul ci-dessous
        const perim = (w, h) => 2 * (w + h)
        const expected = perim(100, 50) * 3 + perim(40, 20) + perim(60, 60)
        expect(byLabel['reportPdf.fig.cutLength']).toBe(`${expected / 1000} m`) // mètres, 2 décimales
        expect(byLabel['reportPdf.fig.pierces']).toBe('5') // 4 contours + 1 trou
    })

    it('verdicts : « Non vérifié » donne null, jamais une coche', () => {
        expect(m.checks).toEqual([{ label: 'Sans recouvrement', ok: true }, { label: 'report.notVerified', ok: null }])
    })

    it('un résultat non découpable commence par une croix rouge', () => {
        const u = buildReportPdfModel(input({ unfit: true }))
        expect(u.checks[0]).toEqual({ label: 'report.unfit.title', ok: false })
    })

    it('tableau des tôles avec coupe et amorçages', () => {
        expect(m.sheetTable.columns.map((c) => c.key)).toEqual(expect.arrayContaining(['cut', 'pierces']))
        expect(m.sheetTable.rows[1].pierces).toBe('1')
    })

    it('plans : numéros alignés, légende, boîtes des pièces', () => {
        const s = m.sheets[0]
        expect(s.title).toBe('result.sheet{"n":1,"total":2}')
        expect(s.plan.widthMm).toBe(1000)
        expect(s.plan.labels.map((l) => l.text)).toEqual(['1', '1', '2'])
        expect(s.plan.labels[0].boxW).toBeCloseTo(100, 6)
        expect(s.plan.labels[0].boxH).toBeCloseTo(50, 6)
        expect(s.legend).toEqual([{ ref: 1, name: 'fichier-a.dxf', count: 2 }, { ref: 2, name: 'fichier-b.dxf', count: 1 }])
        expect(s.note).toBeNull()
        expect(m.sheets[1].plan.labels.map((l) => l.text)).toEqual(['1'])
    })

    it('page « Pièces » : repères, posées, tôles, demandées et non posées', () => {
        expect(m.partsTable.rows).toEqual([
            { ref: '1', name: 'fichier-a.dxf', placed: '3', requested: '3', missing: '0', sheets: '1, 2' },
            { ref: '2', name: 'fichier-b.dxf', placed: '1', requested: '1', missing: '0', sheets: '1' },
        ])
        const sans = buildReportPdfModel(input({ requestedBySlug: null }))
        expect(sans.partsTable.columns.map((c) => c.key)).toEqual(['ref', 'name', 'placed', 'sheets'])
    })

    it('marque et champs libres (non vides seulement)', () => {
        expect(m.branding).toEqual({ logo, company: 'ACME-ENTREPRISE', line: 'LIGNE-SECRETE' })
        expect(m.fields.map((f) => f.value)).toEqual(['CLIENT-X', 'REF-42', 'Acier 3 mm', 'COMMENTAIRE-X'])
        const partiel = buildReportPdfModel(input({ fields: { client: ' Dupont ', reference: '  ', material: '', comment: null } }))
        expect(partiel.fields).toEqual([{ label: 'reportPdf.field.client', value: 'Dupont' }])
    })

    it('le PDF avancé se fabrique et contient les numéros', () => {
        const bytes = buildReportPdf(m)
        checkPdfStructure(bytes)
        const streams = pageStreams(bytes).join('\n')
        expect(streams).toContain('(ACME-ENTREPRISE)')
        expect(streams).toContain('(fichier-a.dxf)')
    })
})

describe('SÉCURITÉ COMMERCIALE : le modèle de base ne contient rien d\'avancé', () => {
    for (const advanced of [false, undefined, null, 0, '', 'true', 'enabled', 1]) {
        it(`advanced = ${JSON.stringify(advanced)} (valeurs passées : logo, champs, numéros, coupe)`, () => {
            const m = buildReportPdfModel(input({ advanced }))
            expect(m.advanced).toBe(false)
            expect(m.branding).toBeNull()
            expect(m.fields).toEqual([])
            expect(m.partsTable).toBeNull()
            for (const s of m.sheets) {
                expect(s.plan.labels).toEqual([])
                expect(s.legend).toBeUndefined()
                expect(s.legendTitle).toBeUndefined()
                expect(s.figures).toBeUndefined()
            }
            const keys = m.sheetTable.columns.map((c) => c.key)
            expect(keys).not.toContain('cut')
            expect(keys).not.toContain('pierces')
            expect(m.figures.map((f) => f.label)).not.toContain('reportPdf.fig.cutLength')
            expect(m.figures.map((f) => f.label)).not.toContain('reportPdf.fig.pierces')
            // Aucune trace des valeurs avancées nulle part dans le modèle.
            const dump = JSON.stringify(m)
            for (const secret of ['ACME-ENTREPRISE', 'LIGNE-SECRETE', 'CLIENT-X', 'REF-42', 'COMMENTAIRE-X', 'fichier-a.dxf', 'reportPdf.legend', 'reportPdf.partsTitle']) {
                expect(dump).not.toContain(secret)
            }
        })
    }

    it('le PDF de base ne contient ni nom d\'entreprise, ni champs, ni nom de fichier', () => {
        const bytes = buildReportPdf(buildReportPdfModel(input({ advanced: false })))
        const streams = pageStreams(bytes).join('\n')
        for (const secret of ['ACME-ENTREPRISE', 'LIGNE-SECRETE', 'CLIENT-X', 'COMMENTAIRE-X', 'fichier-a.dxf']) expect(streams).not.toContain(secret)
    })

    it('le verrou : seul l\'état \'enabled\' relu donne l\'avancé', () => {
        const advancedOf = (level, paidOff) => reportPdfState(level, paidOff).advanced === 'enabled'
        expect(advancedOf('free', false)).toBe(false)
        expect(advancedOf('free', true)).toBe(false)
        expect(advancedOf(null, false)).toBe(false)
        expect(advancedOf('standard', false)).toBe(true)
        expect(advancedOf('privacy', false)).toBe(true)
        expect(reportPdfState('free', false).base).toBe('enabled')
        expect(reportPdfState('free', true)).toEqual({ base: 'enabled', advanced: 'disabled' })
    })
})

describe('buildReportPdfModel : cas dégradés', () => {
    it('numéros absents : une note, ni labels ni légende, ni page « Pièces »', () => {
        const old = buildReportPdfModel(input({ slugs: null, slugsMissing: 'old' }))
        expect(old.sheets[0].plan.labels).toEqual([])
        expect(old.sheets[0].note).toBe('reportPdf.note.noNumbersOld')
        expect(old.partsTable).toBeNull()
        const srv = buildReportPdfModel(input({ slugs: null, slugsMissing: 'server' }))
        expect(srv.sheets[0].note).toBe('reportPdf.note.noNumbersServer')
        // La coupe, elle, reste disponible (elle vient des aperçus).
        expect(srv.figures.map((f) => f.label)).toContain('reportPdf.fig.cutLength')
    })

    it('liste d\'identifiants non alignée : pas de numéros pour cette tôle, et pas de page « Pièces »', () => {
        const m = buildReportPdfModel(input({ slugs: [['a', 'a'], ['a']] }))
        expect(m.sheets[0].plan.labels).toEqual([])
        expect(m.sheets[0].note).toBe('reportPdf.note.noNumbersSheet')
        expect(m.sheets[1].plan.labels).toHaveLength(1)
        expect(m.partsTable).toBeNull()
    })

    it('un aperçu illisible : le total de coupe dit « au moins », jamais un faux total complet', () => {
        const m = buildReportPdfModel(input({ previews: [parseSheetSvg(SVG1), null], images: [img, null] }))
        const cut = m.figures.find((f) => f.label === 'reportPdf.fig.cutLength')
        expect(cut.value.startsWith('report.offcut.atLeast ')).toBe(true)
        expect(m.sheetTable.rows[1].cut).toBe('—')
        expect(m.sheets[1].plan).toBeNull()
        expect(m.sheets[1].note).toBe('reportPdf.note.noPlan')
        expect(m.notes).toContain('reportPdf.note.partialPlans')
        const none = buildReportPdfModel(input({ previews: [null, null], images: [null, null] }))
        expect(none.figures.map((f) => f.label)).not.toContain('reportPdf.fig.cutLength')
        expect(none.notes).toContain('reportPdf.note.noPlans')
    })

    it('tôle importée : note, pas de chute', () => {
        const m = buildReportPdfModel(input({ sheets: [sheetRow(0, 3, { shaped: true }), sheetRow(1, 1, { shaped: true })] }))
        expect(m.notes).toContain('reportPdf.note.shaped')
        expect(m.figures.map((f) => f.label).some((l) => l.startsWith('reportPdf.fig.offcut'))).toBe(false)
    })

    it('pièces non posées et distance au bord inconnue', () => {
        const m = buildReportPdfModel(input({ placed: 3, edgeMm: null, report: { unplaced: 1 } }))
        const labels = m.figures.map((f) => f.label)
        expect(labels).toContain('reportPdf.fig.unplaced')
        expect(labels).not.toContain('reportPdf.fig.edge')
    })

    it('sans rapport : un seul contrôle « non vérifié », modèle vide qui se fabrique', () => {
        const m = buildReportPdfModel(input({ report: null, sheets: [], totals: null, previews: [], images: [], slugs: [], advanced: false }))
        expect(m.checks).toEqual([{ label: 'report.notVerified', ok: null }])
        expect(m.notes).toContain('reportPdf.note.noPlans')
        checkPdfStructure(buildReportPdf(m))
    })
})

describe('buildReportPdfModel : remplissage maximum', () => {
    // Comptes du calcul : A est cochée (3 posées), B est fixe (1). Les fiches du projet ont
    // changé depuis (quantités 99), le PDF suit report.maxFill.
    const maxFill = {
        exact: false,
        lots: 3,
        fiches: [{ slug: 'a', proportion: 1, posees: 3, enPlus: 0 }],
        fixes: [{ slug: 'b', demandees: 1, posees: 1, manquantes: 0 }],
        unplaced: 0,
    }
    const report = { unplaced: 0, maxFill }

    it('le tableau des pièces lit report.maxFill, pas les quantités actuelles des fiches', () => {
        const m = buildReportPdfModel(input({ report, requestedBySlug: { a: 99, b: 99 }, requested: 4, placed: 4 }))
        expect(m.partsTable.rows).toEqual([
            { ref: '1', name: 'fichier-a.dxf', placed: '3', requested: '3', missing: '0', sheets: '1, 2' },
            { ref: '2', name: 'fichier-b.dxf', placed: '1', requested: '1', missing: '0', sheets: '1' },
        ])
    })

    it('sans fiche actuelle (carte supprimée) la colonne « demandé » reste, lue du calcul', () => {
        const m = buildReportPdfModel(input({ report, requestedBySlug: null }))
        expect(m.partsTable.columns.map((c) => c.key)).toEqual(['ref', 'name', 'placed', 'requested', 'missing', 'sheets'])
    })

    it('une ligne « Remplissage maximum » avec la phrase de l\'écran, en remarque', () => {
        const m = buildReportPdfModel(input({ report, maxFillLines: [{ kind: 'lots', text: '3 lots : 3 A' }, { kind: 'fixed', text: 'Quantités fixes : 1 B, toutes placées' }] }))
        expect(m.notes).toEqual(expect.arrayContaining(['report.text.maxFill{"text":"3 lots : 3 A"}', 'Quantités fixes : 1 B, toutes placées']))
    })

    it("« posées / demandées » suit l'option montrée, pas les scalaires de l'option 1", () => {
        const opt2 = { ...maxFill, lots: 2, fiches: [{ slug: 'a', proportion: 1, posees: 2, enPlus: 0 }] }
        const m = buildReportPdfModel(input({ sheets: [], report: { unplaced: 0, maxFill: opt2 }, requested: 194, placed: 194 }))
        expect(m.figures.find((f) => f.label.includes('fig.physical')).value).toBe('3')
        expect(m.figures.some((f) => f.label.includes('fig.placed'))).toBe(false)
        expect(m.figures.some((f) => f.label.includes('fig.unplaced'))).toBe(false)
    })

    it('sans remplissage maximum : rien de plus, le tableau lit les fiches comme avant', () => {
        const m = buildReportPdfModel(input())
        expect(m.notes.some((n) => n.includes('maxFill'))).toBe(false)
        expect(m.partsTable.rows[0]).toMatchObject({ requested: '3' })
    })
})


describe('physical pieces in the selected option', () => {
    const figure = (inp) => buildReportPdfModel(input(inp)).figures.find((f) => f.label === 'reportPdf.fig.physical').value

    it('counts repeated blocks, loose parts and surplus across all sheets', () => {
        expect(figure({ sheets: [sheetRow(0, 3, { physicalPartCount: 9 }), sheetRow(1, 5, { physicalPartCount: 7 })],
            slugs: null, previews: [], placed: 7, requested: 500, report: { maxFill: { lots: 3, fiches: [{ posees: 8 }] } } })).toBe('16')
    })

    it('uses the historical placed block breakdown without previews or slug lists', () => {
        expect(figure({ sheets: [sheetRow(0, 2), sheetRow(1, 1)], slugs: null, previews: [], placed: 1, requested: 99,
            report: { blocks: { placed: 2, pieces: 10 } } })).toBe('11')
    })

    it('names missing placements in mixed block jobs, where one missing block can contain several parts', () => {
        const { figures } = buildReportPdfModel(input({ requested: 5, sheets: [sheetRow(0, 4)], previews: [], slugs: null,
            report: { unplaced: 1, blocks: { placed: 1, pieces: 2 } } }))
        expect(figures).toContainEqual({ label: 'reportPdf.fig.physical', value: '5' })
        expect(figures).toContainEqual({ label: 'reportPdf.fig.poses', value: '4 / 5' })
        expect(figures).toContainEqual({ label: 'reportPdf.fig.missingPlacements', value: '1' })
    })

    it('counts the old SVG pieces when the job has no physical count and uses placed as a last resort', () => {
        expect(figure({ sheets: [sheetRow(0, 1)], slugs: [['a', 'a', 'a']], previews: [], requested: 99, placed: 1 })).toBe('3')
        expect(figure({ sheets: [], slugs: null, previews: [], requested: 99, placed: 2 })).toBe('2')
    })
})
