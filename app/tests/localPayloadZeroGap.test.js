import { describe, expect, it } from 'vitest'
import { buildLocalPayload, ringAreaAbs, simplifyRing } from '../composables/localPayloadBuilder'

// La pointe dépasse de 1 / √986 mm la corde entre ses deux voisins.
const contour = [[2, 15], [17, 0], [31, 33], [25, 34], [0, 38]]
const closed = [...contour, contour[0]]
const sheet = { width: 300, height: 200, count: 1 }
const file = (coordinates, holes = []) => ({
    slug: 'part', count: 1, rotations: [0],
    parts: [{ coordinates, holes, handles: ['A'], color: '#123456' }],
})

async function build(files, space = 0, sources) {
    const params = { sheets: [sheet], space, fillHoles: false, directions: ['left'] }
    return (await buildLocalPayload({ files, params, sources })).payload
}

describe('Contours du moteur à jeu nul', () => {
    it.each([['ouvert', contour], ['fermé', closed]])('conserve la pointe de l’anneau %s', async (_, ring) => {
        expect(ringAreaAbs(simplifyRing(ring))).toBe(ringAreaAbs(ring) - 0.5)
        const payload = await build([file(ring)])
        expect(payload.instance.items[0].shape.data).toEqual(closed)
        expect(payload.parts[0].coords).toEqual(closed)
        expect(payload.engineConfig.min_item_separation).toBeNull()
        expect(payload.engineConfig.poly_simpl_tolerance).toBe(0.001)
        expect(payload.parts[0].coords[0]).not.toBe(ring[0])
    })

    it('préserve aussi la paroi des trous et les petites concavités', async () => {
        const outer = [[-5, -5], [40, -5], [40, 45], [12, 44.99], [-5, 45], [-5, -5]]
        const payload = await build([file(outer, [contour])])
        expect(payload.parts[0].holes).toEqual([closed])
        expect(payload.parts[0].coords).toEqual(outer)
    })

    it('réduit les longs alignements sans effacer les sommets décalés', async () => {
        const line = Array.from({ length: 5001 }, (_, x) => [x / 100, 0])
        const outline = [...line, [50, 20], [20, 20.0001], [0, 20]]
        const payload = await build([file(outline)])
        expect(payload.parts[0].coords).toEqual([[0, 0], [50, 0], [50, 20], [20, 20.0001], [0, 20], [0, 0]])
    })

    it('écarte les doublons et les alignements entiers, garde une diagonale indécidable en double précision', async () => {
        const d = 2 ** -27
        const p = [1, 1 - d]
        const b = [2 + d, 2 - d]
        expect(b[0] * p[1] - b[1] * p[0]).toBe(0) // en calcul exact, -d²
        const outline = [[0, 0], p, [...p], b, [4, 4], [2, 5], [0, 6]]
        const payload = await build([file(outline)])
        expect(payload.parts[0].coords).toEqual([[0, 0], p, b, [4, 4], [0, 6], [0, 0]])
    })

    it('transmet la paroi intacte à l’ouverture du canal et à sa vérification', async () => {
        const outer = [[-5, -5], [40, -5], [40, 45], [-5, 45], [-5, -5]]
        const params = { sheets: [sheet], space: 0, fillHoles: true, directions: ['left'] }
        let received
        const { payload } = await buildLocalPayload({ files: [file(outer, [contour])], params }, {
            openHoles(coords, holes) {
                received = holes
                return { ring: coords, channels_opened: 0 }
            },
        })
        expect(received).toEqual([closed])
        expect(payload.engineConfig.raw_holes['0']).toEqual([closed])
    })

    it('ignore la protection d’un fichier écarté et garde la marge d’un fichier actif', async () => {
        const ignored = { ...file(closed), slug: 'unused', polylineArcs: true, count: 0 }
        const zero = await build([file(closed), ignored], 0, {})
        expect(zero.parts[0].coords).toEqual(closed)
        expect(zero.engineConfig.min_item_separation).toBeNull()
        const protectedFile = { ...file(closed), polylineArcs: true }
        const arc = await build([protectedFile], 0, {})
        expect(arc.parts[0].coords).toEqual(simplifyRing(closed))
        expect(arc.engineConfig.min_item_separation).toBeGreaterThan(0)
    })

    it('conserve la simplification et la marge au jeu positif', async () => {
        const payload = await build([file(closed)], 2)
        expect(payload.parts[0].coords).toEqual(simplifyRing(closed))
        expect(payload.engineConfig.min_item_separation).toBeCloseTo(2 + 2 / Math.sqrt(986) + 0.02, 10)
    })
})
