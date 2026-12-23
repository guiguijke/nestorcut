import { describe, expect, it } from 'vitest'
import {
    buildRotationAngles,
    effectiveRotationCount,
    initialOtherMode,
    parsePieceAngles,
    pickRotationSegment,
    readPieceRotation,
    rotationSegment,
} from '../utils/rotationChoice'

describe('angles autorisés pour une fiche', () => {
    it('déduplique sans ajouter le zéro ni réordonner les angles', () => {
        expect(parsePieceAngles(' 90 °, 45° ; 359  90\n5 ')).toEqual([90, 45, 359, 5])
        expect(parsePieceAngles('0')).toEqual([0])
        expect(readPieceRotation('[90,90]')).toEqual([90])
        expect(buildRotationAngles(1)).toEqual([0])
        expect(buildRotationAngles(2)).toEqual([0, 180])
        expect(buildRotationAngles(4)).toEqual([0, 90, 180, 270])
        expect(buildRotationAngles(8)).toEqual([0, 45, 90, 135, 180, 225, 270, 315])
    })

    it('accepte les 360 angles et rejette une liste partiellement invalide', () => {
        const all = Array.from({ length: 360 }, (_, i) => i)
        expect(parsePieceAngles(all.map(i => i + '°').join(', '))).toEqual(all)
        expect(readPieceRotation(JSON.stringify(all))).toEqual(all)
        for (const raw of [null, '', '   ', '-1', '360', '1.5', '90x', '10,,20', '90;', '0 90 invalid', '1e2']) {
            expect(parsePieceAngles(raw)).toBeNull()
        }
        for (const raw of [null, '', '[]', '{}', 'true', '["0"]', '[null]', '[90,1.5]', '[360]', '[-1]', JSON.stringify([...all, 0])]) {
            expect(readPieceRotation(raw)).toBeNull()
        }
    })
})

describe('rotationChoice : « Autre » collant', () => {
    it('taper 1 puis 12 dans « Autre » garde le champ ouvert', () => {
        // L'utilisateur est dans « Autre » (mode collant) : 1 est un préréglage mais le champ reste.
        expect(rotationSegment('1', true)).toBe('other')
        expect(rotationSegment('12', true)).toBe('other')
        // Sans état collant (ancien comportement), « 1 » ferme le champ.
        expect(rotationSegment('1', false)).toBe(1)
    })

    it('champ vidé ou 0 pendant la frappe : reste dans « Autre », valeur effective 4', () => {
        expect(rotationSegment('', true)).toBe('other')
        expect(rotationSegment('0', true)).toBe('other')
        expect(effectiveRotationCount('')).toBe(4)
        expect(effectiveRotationCount('0')).toBe(4)
    })

    it('un préréglage tapé dans le champ (4) garde le champ ouvert', () => {
        expect(rotationSegment('4', true)).toBe('other')
    })

    it('chargement : « Autre » seulement si la valeur enregistrée n\'est pas un préréglage', () => {
        expect(initialOtherMode(4)).toBe(false)
        expect(initialOtherMode('8')).toBe(false)
        expect(initialOtherMode(12)).toBe(true)
        expect(rotationSegment(12, initialOtherMode(12))).toBe('other')
        expect(rotationSegment(2, initialOtherMode(2))).toBe(2)
    })

    it('bornes 1..360 comme le serveur', () => {
        expect(effectiveRotationCount('12')).toBe(12)
        expect(effectiveRotationCount('-5')).toBe(1)
        expect(effectiveRotationCount('999')).toBe(360)
        expect(effectiveRotationCount('12.7')).toBe(12)
    })

    it('clic sur un segment : préréglage ferme « Autre », « Autre » ouvre sans écraser', () => {
        expect(pickRotationSegment(8, '12', true)).toEqual({ otherMode: false, count: 8 })
        expect(pickRotationSegment('other', 4, false)).toEqual({ otherMode: true, count: 3 })
        expect(pickRotationSegment('other', 12, false)).toEqual({ otherMode: true, count: undefined })
        expect(pickRotationSegment('other', '1', true)).toEqual({ otherMode: true, count: undefined })
    })
})
