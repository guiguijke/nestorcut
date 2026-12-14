import { describe, expect, it } from 'vitest'
import { packDisks } from '../composables/diskRelaxation.js'

function checkPacking(centres, { radii, radius, gap }) {
    expect(centres).toHaveLength(radii.length)
    for (const [i, a] of centres.entries()) {
        expect(Math.hypot(a.x, a.y) + radii[i]).toBeLessThanOrEqual(radius)
        for (let j = 0; j < i; j++) {
            const b = centres[j]
            expect(Math.hypot(a.x - b.x, a.y - b.y) - radii[i] - radii[j]).toBeGreaterThanOrEqual(gap)
        }
    }
}

describe('placement de disques par relaxation', () => {
    it.each([[3, 1.61], [4, 1.61], [3, 1.65], [4, 1.65]])(
        'conserve toutes les quantités avec %i petits disques et un jeu de %f mm',
        async (count, gap) => {
            const large = Array(12).fill(19), small = Array(count).fill(11.5), medium = [13.5, 13.5]
            const input = { radii: [...large, ...small, ...medium], radius: 86.98, gap }
            const reordered = { ...input, radii: [...large, ...medium, ...small] }
            const first = await packDisks(input)
            const second = await packDisks(reordered)
            checkPacking(first, input)
            checkPacking(second, reordered)
            expect(second).toEqual([...first.slice(0, large.length), ...first.slice(-medium.length),
                ...first.slice(large.length, -medium.length)])
        },
    )

    it('accepte les tailles mélangées et le jeu nul sans modifier les entrées', async () => {
        const input = { radii: Object.freeze([1, 4, 2, 1.5, 3]), radius: 9, gap: 0 }
        checkPacking(await packDisks(input), input)
    })

    it('écarte un arrangement impossible même si la somme des aires convient', async () => {
        expect(await packDisks({ radii: [5, 5, 5], radius: 10, gap: 0 })).toBeNull()
    })

    it('interrompt la relaxation sans livrer une solution partielle', async () => {
        let checks = 0
        const input = { radii: [5, 5, 5], radius: 10, gap: 0, shouldStop: () => ++checks === 3 }
        expect(await packDisks(input)).toBeNull()
        expect(checks).toBe(3)
    })

    it('refuse les dimensions invalides et les demandes hors budget', async () => {
        for (const radii of [[], Array(2), [NaN], [0], [-1], [11], Array(33).fill(1)]) {
            expect(await packDisks({ radii, radius: 10, gap: 1 })).toBeNull()
        }
        expect(await packDisks({ radii: [1], radius: Infinity, gap: 0 })).toBeNull()
        expect(await packDisks({ radii: [1], radius: 10, gap: -1 })).toBeNull()
    })
})
