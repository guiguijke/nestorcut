import { describe, expect, it } from 'vitest'
import { contourPairs } from '../composables/contourPairs'
import { bbox, ringDist, rotateRing } from '../composables/structureClient'

const stepA = [[0, 0], [6, 0], [6, 6], [10, 6], [10, 10], [0, 10]]
const stepB = [[0, 0], [10, 0], [10, 10], [4, 10], [4, 4.8], [0, 4.8]]
const taperA = [[0, 0], [6, 0], [12, 20], [0, 20]]
const taperB = [[0, 0], [14, 0], [14, 20], [6, 20]]
const part = (coords, rotations = [0]) => ({ coords, rotations })

function verify(pair, parts, gap) {
    const rings = pair.items.map(({ index, rotation, x, y }) => {
        expect(parts[index].rotations).toContain(rotation)
        const ring = rotateRing(parts[index].coords, rotation)
        const [left, bottom] = bbox(ring)
        return ring.map(([a, b]) => [x + a - left, y + b - bottom])
    })
    expect(new Set(pair.items.map(p => p.index)).size).toBe(2)
    const [x0, y0, x1, y1] = bbox(rings.flat())
    expect([x0, y0]).toEqual([0, 0])
    expect(x1).toBeCloseTo(pair.width, 9)
    expect(y1).toBeCloseTo(pair.height, 9)
    expect(ringDist(...rings)).toBeCloseTo(gap, 9)
}

describe('Emboîtement de profils complémentaires', () => {
    it('reconstruit les deux axes depuis des origines et des rotations différentes', () => {
        const shifted = stepA.map(([x, y]) => [x - 25, y + 2])
        const parts = [part([...shifted, shifted[0]], [0, 90]), part(rotateRing(stepB, -90), [90, 180])]
        const pairs = contourPairs(parts, 1)
        expect(pairs.map(p => [p.width, p.height])).toEqual([[17, 10], [10, 17]])
        for (const pair of pairs) verify(pair, parts, 1)
    })

    it('mesure le jeu perpendiculaire au biseau et non sa projection horizontale', () => {
        const parts = [part(taperB), part(taperA)]
        const pairs = contourPairs(parts, 2)
        expect(pairs).toHaveLength(1)
        expect(pairs[0].width).toBeCloseTo(20 + 2 * Math.hypot(1, 6 / 20), 9)
        verify(pairs[0], parts, 2)
    })

    it('distingue les exemplaires mais dédoublonne les demi-tours équivalents', () => {
        const a = part(taperA, [0, 180, 360])
        const parts = [a, a, part(taperB, [0, 180])]
        const pairs = contourPairs(parts, 1)
        expect(pairs.filter(p => p.items.some(i => i.index === 2))).toHaveLength(2)
        for (const pair of pairs) verify(pair, parts, 1)
    })

    it('rejette les angles interdits, les marches trop rapprochées et les jeux invalides', () => {
        expect(contourPairs([part(stepA), part(stepB, [45, 180])], 1)).toEqual([])
        expect(contourPairs([part(stepA), part(stepB)], 1.3)).toEqual([])
        expect(contourPairs([part(stepA), part(stepB)], -1)).toEqual([])
        expect(contourPairs([part(taperA)], 1)).toEqual([])
    })
})
