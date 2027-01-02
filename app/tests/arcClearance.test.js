import { describe, expect, it } from 'vitest'
import { verifyArcClearance } from '../utils/arcClearance.js'
import { validateManualPlan } from '../utils/manualPacking.js'

const square = (x, y, side) => [[x, y], [x + side, y], [x + side, y + side], [x, y + side]]
// Disque Ø20, flèche < 0,01 mm et quatre points cardinaux échantillonnés.
const disk = (x, y) => Array.from({ length: 128 }, (_, i) => [
    x + 10 * Math.cos(i * Math.PI / 64), y + 10 * Math.sin(i * Math.PI / 64),
])
const block = gap => [
    { coordinates: square(0, 0, 20) },
    { coordinates: disk(30 + gap, 10) },
]
const pose = (x = 10, y = 10, angle = 0) => ({ item_id: 0, x, y, angle })

function check(bodies, transforms = [pose()], { space = 2, edge = 2, tol = 0.01, verify, loose = [] } = {}) {
    const parts = bodies.map((b, i) => ({ ...b, handles: [String(i)] }))
    const payload = {
        parts: [{ id: 0, file_slug: 'ref', count: transforms.length, blockParts: parts }],
        cutSources: { ref: { tol, parts } },
        requestedSpace: space, requestedEdge: edge,
    }
    if (loose.length) {
        const part = { handles: ['A'], coordinates: square(0, 0, 20) }
        payload.parts.push({ id: 1, file_slug: 'loose', count: loose.length, handles: part.handles })
        payload.cutSources.loose = { tol, parts: [part] }
        transforms = transforms.concat(loose.map(x => ({ ...pose(x), item_id: 1 })))
    }
    return verifyArcClearance(payload, {
        containers: [{ bin_width: 200, bin_height: 200, transforms }],
        report: { verify: { insideSheet: true, overlapFree: true, spacingOk: true, ...verify } },
    })
}

describe('contrôle des arcs au sein d’une pose rigide', () => {
    it.each([0.021, 1, 1.5, 2, 3])('accepte %s mm internes pour 2 mm entre poses', gap => {
        expect(check(block(gap))).toBe(true)
        expect(check(block(gap), [pose(60, 10, Math.PI / 2)])).toBe(true)
    })

    it.each([-1, 0, 0.020999])('garde le contrôle de recouvrement et la réserve à %s mm', gap => {
        expect(check(block(gap))).toBe(false)
        expect(check(block(gap), [pose()], { space: 0 })).toBe(false)
    })

    it('applique le jeu complet entre deux occurrences du même bloc', () => {
        // À x=10 le bloc finit à x=51. Le premier contour de la copie
        // est voisin du second contour de l’original.
        expect(check(block(1), [pose(), pose(53.020999)])).toBe(false)
        expect(check(block(1), [pose(), pose(53.021)])).toBe(true)
        expect(check(block(1), [pose(), pose(51.020999)], { space: 0 })).toBe(false)
        expect(check(block(1), [pose(), pose(51.021)], { space: 0 })).toBe(true)
        expect(check(block(1), [pose(), pose()])).toBe(false)
    })

    it('ne regroupe pas les pièces simples entre elles ou avec un bloc voisin', () => {
        expect(check(block(1), [pose()], { loose: [53] })).toBe(false)
        expect(check(block(1), [pose()], { loose: [60, 82] })).toBe(false)
        expect(check(block(1), [pose()], { loose: [53.021, 75.042] })).toBe(true)
    })

    it('garde la marge au bord pour chaque contour du bloc', () => {
        expect(check(block(1), [pose(2.020999)])).toBe(false)
        expect(check(block(1), [pose(2.021)])).toBe(true)
        expect(check(block(1), [pose(157.979001)], { edge: 1 })).toBe(false)
        expect(check(block(1), [pose(157.979)], { edge: 1 })).toBe(true)
    })

    it('mesure aussi la paroi du trou, sans confondre vide et matière', () => {
        const frame = { coordinates: square(0, 0, 50), holes: [square(10, 10, 30)] }
        const insert = x => ({ coordinates: disk(x, 25) })
        expect(check([frame, insert(20.021)])).toBe(true)
        expect(check([frame, insert(20.020999)])).toBe(false)
        expect(check([frame, insert(19)])).toBe(false)
    })

    it('ne passe pas outre un rapport invalide ou une précision source insuffisante', () => {
        expect(check(block(1), [pose()], { tol: 0.010001 })).toBe(false)
        for (const verify of [{ duplicatePoses: 1 }, { overlapFree: false }, { spacingOk: false }, { edgeOk: false }]) {
            expect(check(block(1), [pose()], { verify })).toBe(false)
        }
    })

    it('n’accorde aucune dérogation à un plan manuel même si les objets se déclarent groupés', () => {
        const items = [10, 31].map(x => ({ id: 'ref', key: String(x), angle: 0, x, y: 10, pose: 1, block: 1 }))
        const plan = {
            parts: { ref: { coords: square(0, 0, 20), angles: null } },
            sheets: [{ width: 100, height: 100, items }],
            space: 2, edge: 2, poseByItem: new Map(items.map(item => [item, 1])),
        }
        expect(validateManualPlan(plan)).toEqual({ ok: false, issues: [{ reason: 'spacing', keys: ['10', '31'] }] })
    })
})
