import { describe, expect, it } from 'vitest'
import { clearanceBadges, clearanceLocation } from '../utils/cutClearanceView'
import { translate } from '../utils/i18n'

const view = { locale: 'fr', unit: 'mm', unitLabel: 'mm', t: (key, vars) => translate(key, 'fr', vars) }
const pair = { sheet: 2, first: 12, second: 6, a: [18, 30], b: [20.058821, 30] }
const cut = {
    status: 'measured', requestedMm: 2, requestedEdgeMm: 1, calculatedMm: 1.999,
    gapMm: 2.058821, edgeMm: 1.9999, pair,
}
const report = {
    verifyStatus: 'measured', insideSheet: true, overlapFree: true, spacingOk: true, edgeOk: true,
    cutClearance: cut,
}
const checks = (changes, settings = view) => clearanceBadges({
    ...report, cutClearance: { ...cut, ...changes },
}, settings)

describe('lecture des contrôles du fichier', () => {
    it('sépare le jeu, le bord, les deux consignes et la borne arrondie', () => {
        expect(checks({})).toEqual([
            { ok: true, label: 'Jeu entre pièces du DXF 2,059 mm · consigne 2 mm' },
            { ok: true, label: 'Distance au bord du DXF 2 mm · consigne 1 mm' },
            { ok: null, label: 'Borne de calcul ≈ 1,999 mm' },
        ])
    })
    it.each([[1.999999, false], [2, true], [2.000001, true]])('compare avant arrondi à %s mm', (mm, valid) => {
        const [gap, edge] = checks({ gapMm: mm, edgeMm: mm, requestedEdgeMm: 2 })
        for (const badge of [gap, edge]) {
            expect(badge.ok).toBe(valid)
            if (!valid) expect(badge.label).toContain('< 2 mm')
        }
    })
    it('conserve le signe du dépassement et détecte un dépassement supplémentaire', () => {
        expect(checks({ requestedEdgeMm: -2, edgeMm: -2 })[1].ok).toBe(true)
        expect(checks({ requestedEdgeMm: -2, edgeMm: -2.000001 })[1].ok).toBe(false)
    })
    it('affiche les pouces à cinq décimales sans modifier le statut', () => {
        const inch = { ...view, unit: 'inch', unitLabel: '"' }
        expect(checks({}, inch)[0].label).toContain('0,08106 "')
        expect(checks({ gapMm: 1.999999 }, inch)[0].ok).toBe(false)
    })
    it('ne déduit aucune conformité quand une information manque', () => {
        const uncertain = checks({ status: 'unavailable' })
        expect(uncertain.every(b => b.ok === null)).toBe(true)
        expect(uncertain[0].label).toContain('mesure indisponible')
        expect(checks({ gapMm: null, pair: null })[0]).toEqual({ ok: null, label: 'Aucune paire sur une même tôle' })
        expect(clearanceBadges({ ...report, verifyStatus: 'skipped' }, view).some(b => b.ok)).toBe(false)
        expect(clearanceBadges({ ...report, spacingOk: false }, view)[0].ok).toBe(false)
    })
    it('suit l’origine du DXF de la bonne tôle, sans déplacer le repère graphique', () => {
        const dxf = { box: [40, 60], center: [20.001, 30] }
        const location = clearanceLocation(cut, dxf, { ...view, origin: 'center' })
        expect(location.label).toBe('Tôle 2 · pièces 12 et 6')
        expect(location.points).toEqual([pair.a, pair.b])
        expect(location.coordinates).toEqual(['#12 · X -2,001 · Y 0 mm', '#6 · X 0,058 · Y 0 mm'])
        expect(clearanceLocation(cut, dxf, view).coordinates[0]).toContain('X 18 · Y 30 mm')
        expect(clearanceLocation({ ...cut, status: 'unavailable' }, dxf, view)).toBeNull()
        expect(clearanceLocation({ ...cut, pair: { ...pair, b: null } }, dxf, view)).toBeNull()
    })
})
