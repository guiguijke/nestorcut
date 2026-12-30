// Relecture A L2 (20/09) — les LONGUEURS suivent la langue, comme les
// aires depuis L1. Le point décimal « 1040.4 mm » était un défaut produit
// EN PRODUCTION FRANÇAISE, sorti de la capture italienne du paquet A
// (badge « Distanza ≥ 5.87 mm » avec un point, là où la carte écrivait
// « 1,24 m² » avec une virgule). Verrou exigé par la relecture :
// fmtLength(1040.4, 'mm', 'it'|'fr') ⇒ « 1040,4 mm », 'en' ⇒ « 1040.4 mm ».
import { describe, expect, it } from 'vitest'
import { fmtArea, fmtLength, fmtLengthValue, fmtPreflightArea, SQMM_PER_SQIN } from '../utils/units'

describe('fmtLength suit la locale (relecture A L2)', () => {
    it('la virgule décimale suit la langue de l\'application', () => {
        expect(fmtLength(1040.4, 'mm', 'it')).toBe('1040,4 mm')
        expect(fmtLength(1040.4, 'mm', 'fr')).toBe('1040,4 mm')
        expect(fmtLength(1040.4, 'mm', 'pt')).toBe('1040,4 mm')
        expect(fmtLength(1040.4, 'mm', 'en')).toBe('1040.4 mm')
    })

    it('l\'espacement du badge : 5,87 en FR/IT, 5.87 en EN', () => {
        expect(fmtLengthValue(5.87, 'mm', 2, 'it')).toBe('5,87')
        expect(fmtLengthValue(5.87, 'mm', 2, 'fr')).toBe('5,87')
        expect(fmtLengthValue(5.87, 'mm', 2, 'en')).toBe('5.87')
    })

    it('sans locale (chemins machine — export CSV), le point reste', () => {
        expect(fmtLengthValue(1040.4, 'mm')).toBe('1040.4')
        expect(fmtLengthValue(5.87, 'mm', 2)).toBe('5.87')
        // L\'unité ne se perd pas sans locale : 25,4 mm = 1" exactement
        // (le CSV en pouces exportait des mm après le premier correctif).
        expect(fmtLengthValue(25.4, 'inch', 3)).toBe('1')
        expect(fmtLengthValue(1000, 'inch', 3)).toBe('39.37')
    })

    it('zéros de queue trimmés, entiers entiers, pouces localisés', () => {
        expect(fmtLengthValue(1000.0, 'mm', undefined, 'fr')).toBe('1000')
        // 48,5 mm = 1,909" — la valeur d'entrée est TOUJOURS en mm.
        expect(fmtLengthValue(48.5, 'inch', undefined, 'en')).toBe('1.909')
        expect(fmtLengthValue(48.9, 'inch', undefined, 'fr')).toBe('1,925')
    })
})

describe('surface estimée avant calcul', () => {
    it('affiche la pièce de 80 × 40 mm en mm² et la démo en m²', () => {
        expect(fmtPreflightArea(80 * 40, 'mm', 'fr')).toMatch(/^3\s200 mm²$/)
        expect(fmtPreflightArea(82 * 42, 'mm', 'en')).toBe('3,444 mm²')
        expect(fmtPreflightArea(3732000, 'mm', 'fr')).toBe('3,73 m²')
    })

    it('préserve les petites surfaces positives dans la langue et l’unité du projet', () => {
        expect(fmtPreflightArea(0.125, 'mm', 'fr')).toBe('0,125 mm²')
        expect(fmtPreflightArea(0.00001, 'mm', 'de')).toBe('< 0,001 mm²')
        expect(fmtPreflightArea(3200, 'inch', 'en')).toBe('4.96 in²')
        expect(fmtPreflightArea(SQMM_PER_SQIN / 4, 'inch', 'fr')).toBe('0,25 in²')
        expect(fmtPreflightArea(SQMM_PER_SQIN * 200, 'inch', 'en'))
            .toBe(fmtArea(SQMM_PER_SQIN * 200, 'inch', 'en'))
    })

    it('bascule au format usuel à 100 mm² ou à 144 in²', () => {
        expect(fmtPreflightArea(99.94, 'mm', 'fr')).toBe('99,9 mm²')
        expect(fmtPreflightArea(100, 'mm', 'fr')).toBe('100 mm²')
        expect(fmtPreflightArea(SQMM_PER_SQIN * 143.99, 'inch', 'en')).toBe('144 in²')
        expect(fmtPreflightArea(SQMM_PER_SQIN * 144, 'inch', 'en')).toBe('144 in² (1 ft²)')
    })

    it('omet une aire absente, invalide ou non positive', () => {
        for (const value of [undefined, null, NaN, Infinity, -1, 0]) {
            expect(fmtPreflightArea(value, 'mm', 'fr')).toBe('')
        }
    })
})

describe('fmtArea : une seule unité sur une même ligne', () => {
    it('sans échelle, chaque valeur choisit son unité (comportement historique)', () => {
        expect(fmtArea(221598, 'mm', 'en')).toBe('221,598 mm²')
        expect(fmtArea(1780000, 'mm', 'en')).toBe('1.78 m²')
    })

    it('avec l\'échelle des tôles, pièces et libre sont dans la même unité', () => {
        expect(fmtArea(221598, 'mm', 'en', 2000000)).toBe('0.22 m²')
        expect(fmtArea(1778402, 'mm', 'en', 2000000)).toBe('1.78 m²')
        expect(fmtArea(0, 'mm', 'en', 2000000)).toBe('0 m²')
    })

    it('une petite aire à côté d\'une grande ne s\'écrit pas 0 m²', () => {
        expect(fmtArea(1500, 'mm', 'en', 2000000)).toBe('0.0015 m²')
    })

    it('entre 1e4 et 1e5 mm² : quatre décimales, rien n’est arrondi à moitié', () => {
        expect(fmtArea(14000, 'mm', 'en', 2000000)).toBe('0.014 m²')
        expect(fmtArea(9000, 'mm', 'en', 2000000)).toBe('0.009 m²')
    })

    it('une échelle sous le seuil garde les mm²', () => {
        expect(fmtArea(221598, 'mm', 'en', 500000)).toBe('221,598 mm²')
    })
})
