import { describe, expect, it } from 'vitest'
import { repackSheets, REPACK_MAX_PARTS } from '../composables/sheetRepack'

function box(width, height, turn = false) {
    return { width, height, turn }
}

function checkLayout(sheets, parts, width, height, gap) {
    const indices = sheets.flat().map(part => part.index).sort((a, b) => a - b)
    expect(indices).toEqual(parts.map((_, i) => i))
    for (const sheet of sheets) {
        expect(sheet.length).toBeGreaterThan(0)
        const placed = []
        for (const { index, x, y, turned } of sheet) {
            const p = parts[index]
            if (turned) expect(p.turn).toBe(true)
            const right = x + (turned ? p.height : p.width)
            const top = y + (turned ? p.width : p.height)
            expect(x >= 0 && right <= width && y >= 0 && top <= height).toBe(true)
            for (const q of placed) {
                expect(q.right + gap <= x || right + gap <= q.x ||
                    q.top + gap <= y || top + gap <= q.y).toBe(true)
            }
            placed.push({ x, y, right, top })
        }
    }
}

describe('Redistribution des enveloppes entre tôles', () => {
    // Une colonne de deux pièces et trois pièces pleine hauteur. Seule
    // la quatrième peut pivoter pour compléter la seconde tôle.
    const order = [box(68, 60), box(53, 60), box(30, 28), box(60, 45, true), box(30, 30)]

    it('autorise un exemplaire isolé sans réutiliser son partenaire dans deux paires', () => {
        const parts = [box(5, 10), box(5, 10), box(5, 10)]
        const pairs = [0, 2].map(index => ({
            width: 8, height: 10,
            items: [{ index, rotation: 0, x: 0, y: 0 }, { index: 1, rotation: 180, x: 3, y: 0 }],
        }))
        expect(repackSheets(parts, 14, 10, 1, 1)).toBeNull()
        const [sheet] = repackSheets(parts, 14, 10, 1, 1, 'left', pairs)
        expect(sheet.map(p => p.index).sort()).toEqual([0, 1, 2])
        expect(sheet.find(p => p.index === 1).rotation).toBe(180)
        expect(sheet.map(p => p.x).sort((a, b) => a - b)).toEqual([0, 6, 9])
        expect(repackSheets(parts, 13, 10, 1, 1, 'left', pairs)).toBeNull()
    })

    it('départage les mêmes pièces par largeur ou hauteur selon la direction', () => {
        const parts = [box(20, 20), box(20, 20)]
        expect(repackSheets(parts, 100, 100, 2, 1, 'left')[0][1]).toMatchObject({ x: 0, y: 22 })
        expect(repackSheets(parts, 100, 100, 2, 1, 'bottom')[0][1]).toMatchObject({ x: 22, y: 0 })
    })

    it('recompose deux tôles exactes même si les pièces arrivent en ordre dispersé', () => {
        for (const parts of [order, [...order].reverse()]) {
            const original = structuredClone(parts)
            const sheets = repackSheets(parts, 100, 60, 2, 2)
            expect(sheets).toHaveLength(2)
            checkLayout(sheets, original, 100, 60, 2)
            expect(sheets.flat().filter(p => p.turned)).toHaveLength(1)
            expect(parts).toEqual(original)
        }
    })

    it('renonce si la rotation nécessaire est interdite ou si le jeu augmente', () => {
        const locked = order.map(p => ({ ...p, turn: false }))
        expect(repackSheets(locked, 100, 60, 2, 2)).toBeNull()
        expect(repackSheets(order, 100, 60, 2.01, 2)).toBeNull()
        expect(repackSheets(order, 100, 60, 2, 1)).toBeNull()
    })

    it('accepte les côtés inégaux quand les alignements seuls ne suffisent pas', () => {
        const parts = [box(40, 18), box(30, 35)]
        const sheets = repackSheets(parts, 72, 40, 2, 1)
        expect(sheets).toHaveLength(1)
        checkLayout(sheets, parts, 72, 40, 2)
    })

    it('distingue tous les exemplaires jusqu’à la limite du masque', () => {
        const parts = Array(REPACK_MAX_PARTS).fill(box(10, 10))
        const sheets = repackSheets(parts, 10, 10, 0, parts.length)
        expect(sheets).toHaveLength(parts.length)
        checkLayout(sheets, parts, 10, 10, 0)
        expect(repackSheets([...parts, parts[0]], 10, 10, 0, parts.length + 1)).toBeNull()
    })

    it('ne rend jamais un résultat partiel lorsqu’une pièce ne rentre pas', () => {
        expect(repackSheets([box(1, 1), box(71, 3, true)], 70, 50, 1, 2)).toBeNull()
        expect(repackSheets([box(NaN, 1)], 20, 20, 0, 1)).toBeNull()
        expect(repackSheets(order, 100, 60, -1, 2)).toBeNull()
        expect(repackSheets([], 100, 60, 1, 2)).toBeNull()
    })
})
