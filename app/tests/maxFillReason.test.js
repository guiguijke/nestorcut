/**
 * Remplissage maximum : choix de la carte qui dit la raison de la case grisée, et
 * plafond de dépassement d'une fiche cochée dont la quantité gardée est 0.
 */
import { describe, expect, it } from 'vitest'
import { maxFillReasonSlug } from '../utils/maxFill'
import { maxOverhangMm } from '../utils/partSheetFit'

const card = (slug, over = {}) => ({ file: { slug, processingStatus: 'done', expired: false, ratio: null, ...over }, group: null })

describe('maxFillReasonSlug', () => {
    it('retient la première fiche prête', () => {
        expect(maxFillReasonSlug([card('a'), card('b')])).toBe('a')
    })
    it('saute une fiche expirée (pas de case sur elle)', () => {
        expect(maxFillReasonSlug([card('old', { expired: true }), card('n1'), card('n2')])).toBe('n1')
    })
    it('saute une carte groupée et une fiche cochée', () => {
        const grouped = { file: { slug: 'g', processingStatus: 'done', ratio: null }, group: [{}, {}] }
        expect(maxFillReasonSlug([grouped, card('t', { ratio: 2 }), card('n')])).toBe('n')
    })
    it('saute une fiche pas encore prête', () => {
        expect(maxFillReasonSlug([card('p', { processingStatus: 'processing' }), card('n')])).toBe('n')
    })
    it('rien en lecture seule ou sans fiche éligible', () => {
        expect(maxFillReasonSlug([card('a')], { canEdit: false })).toBeNull()
        expect(maxFillReasonSlug([card('a', { expired: true })])).toBeNull()
    })
})

describe('plafond de dépassement : fiche cochée à quantité 0', () => {
    const raise = (files) => files.map((f) => (f.ratio != null && !(Number(f.count) > 0) ? { ...f, count: 1 } : f))
    const files = [
        { name: 'A', parts: [{ width: 20, height: 20 }], count: 0, ratio: 1 },
        { name: 'B', parts: [{ width: 500, height: 300 }], count: 2, ratio: null },
    ]
    it('sans la quantité relevée, la petite fiche est ignorée (ancien comportement)', () => {
        expect(maxOverhangMm(files)).toBe(150)
    })
    it('avec la quantité relevée à 1, le plafond suit la petite fiche', () => {
        expect(maxOverhangMm(raise(files))).toBe(10)
    })
})
