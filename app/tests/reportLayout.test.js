import { describe, expect, it } from 'vitest'
import { nbspDims, showSheetOffcutColumn, offcutFor, offcutLengths, fmtOffcut } from '../utils/reportLayout'

describe('dimensions estimées de la chute', () => {
    const measured = { widthMm: 49.977, heightMm: 100, areaMm2: 4997.7, reusable: false }
    const legacy = { width: 120.125, height: 254, area: 30511.75 }

    it('préfère le rapport, même pour la ferraille, sans reclasser les anciennes chutes', () => {
        expect(offcutFor({ offcut: legacy, report: { offcut: measured } })).toBe(measured)
        const old = offcutFor({ offcut: legacy })
        expect(old.reusable).toBeUndefined()
        expect(fmtOffcut(old, 'mm', 'fr').replaceAll('\u00a0', ' ')).toBe('≈ 120,125 × 254 mm')
        expect(offcutFor({ offcut: { ...legacy, area: 1 } })).toBeNull()
        expect(offcutFor({})).toBeNull()
    })

    it('conserve les décimales disponibles, avec le point pour les colonnes du CSV', () => {
        expect(offcutLengths(measured, 'mm')).toEqual(['49.977', '100'])
        expect(offcutLengths(measured, 'inch')).toEqual(['1.9676', '3.93701'])
        expect(offcutLengths(null, 'inch')).toEqual(['', ''])
        expect(fmtOffcut(measured, 'inch', 'fr').replaceAll('\u00a0', ' ')).toBe('≈ 1,9676 × 3,93701"')
    })
})

describe('mise en page du rapport', () => {
    it('les dimensions ne contiennent aucun espace sécable', () => {
        const s = nbspDims('796', '2000', 'mm')
        expect(s).toBe('796\u00a0×\u00a02000\u00a0mm')
        expect(/ /.test(s)).toBe(false)
    })

    it('en pouces le guillemet colle au chiffre', () => {
        expect(nbspDims('48', '96', '"')).toBe('48\u00a0×\u00a096"')
    })

    it('une seule tôle : la chute est dans le bloc de tête, pas dans le tableau', () => {
        const sheets = [{ offcut: { widthMm: 796, heightMm: 2000 } }]
        expect(showSheetOffcutColumn(sheets, { widthMm: 796, heightMm: 2000 })).toBe(false)
    })

    it('plusieurs tôles : une chute chacune, la colonne reste', () => {
        const sheets = [{ offcut: {} }, { offcut: {} }]
        expect(showSheetOffcutColumn(sheets, { widthMm: 1 })).toBe(true)
    })

    it('une seule tôle sans chute en tête : rien n\'est perdu, la colonne reste', () => {
        expect(showSheetOffcutColumn([{ offcut: { widthMm: 5 } }], null)).toBe(true)
        expect(showSheetOffcutColumn([{ offcut: null }], null)).toBe(false)
    })
})
