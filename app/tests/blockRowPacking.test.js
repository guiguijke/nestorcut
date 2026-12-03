import { describe, expect, it } from 'vitest'
import { packBlockRows } from '../composables/blockRowPacking.js'
import { bbox, ringDist, rotateRing } from '../composables/structureClient.js'
import { centered, fanRing, moved } from './helpers/blockShapes.js'

const rotations = [0, 90, 180, 270]
const options = {
    width: 1000, height: 2000, spacing: 2.02, minimumBorder: 2,
    hostRing: moved(centered(100, 100), 326, -745), fillRing: moved(fanRing(), -146, 813),
    hostRotations: [90], fillRotations: rotations, hostRatio: 1, fillRatio: 5,
    fillsPerHost: 4, maxPieces: 10000, exact: false, bias: 'left',
}

function placed(ring, { rotation, translation: [x, y] }) {
    const world = moved(rotateRing(ring, rotation), x, y)
    return { world, box: bbox(world) }
}

describe('rectangular block rows', () => {
    it('places a partially occupied block grid along the requested axis without losing a lot', () => {
        const setup = { ...options, width: 412, height: 247, hostRing: centered(62, 35),
            hostRotations: [0], fillRatio: 4, maxPieces: 30, exact: true }
        const extents = {}
        for (const bias of ['left', 'bottom', 'balanced']) {
            const result = packBlockRows({ ...setup, bias })
            expect(result.hosts).toHaveLength(6)
            const boxes = result.hosts.map(t => placed(setup.hostRing, t).box)
            extents[bias] = [Math.max(...boxes.map(b => b[2])), Math.max(...boxes.map(b => b[3]))]
        }
        const { left, bottom, balanced } = extents
        expect(left[0]).toBeLessThan(balanced[0])
        expect(balanced[0]).toBeLessThan(bottom[0])
        expect(bottom[1]).toBeLessThan(balanced[1])
        expect(balanced[1]).toBeLessThan(left[1])
    })
    it('fills both strips with the original off-origin shapes at the specified clearance', () => {
        const { hosts, fillers, lotUpperBound, remnant } = packBlockRows(options)
        expect(hosts).toHaveLength(171)
        expect(lotUpperBound).toBe(171)
        expect(fillers.length).toBeGreaterThanOrEqual(184)
        expect(hosts.every(h => h.rotation === 90)).toBe(true)
        const pieces = [...hosts.map(t => placed(options.hostRing, t)), ...fillers.map(t => placed(options.fillRing, t))]
        let closest = Infinity
        let border = Infinity
        for (const [i, { world, box: [l, b, r, t] }] of pieces.entries()) {
            border = Math.min(border, l, b, options.width - r, options.height - t)
            for (let j = 0; j < i; j++) {
                const { box, world: other } = pieces[j]
                if (Math.max(box[0] - r, l - box[2], box[1] - t, b - box[3]) > options.spacing + 1) continue
                closest = Math.min(closest, ringDist(world, other))
            }
        }
        expect(border).toBeGreaterThanOrEqual(options.spacing)
        expect(closest).toBeGreaterThanOrEqual(options.spacing)
        const boxes = pieces.map(p => p.box)
        const expectedRemnant = Math.max(
            options.height * Math.min(...boxes.map(b => b[0])), options.width * Math.min(...boxes.map(b => b[1])),
            options.height * (options.width - Math.max(...boxes.map(b => b[2]))),
            options.width * (options.height - Math.max(...boxes.map(b => b[3]))),
        )
        expect(remnant).toBeCloseTo(expectedRemnant, 6)
        expect(packBlockRows({ ...options, exact: true }).fillers).toHaveLength(171)
    })

    it('can complete lots using extra hosts when there is no peripheral strip', () => {
        const r = packBlockRows({ ...options, width: 309, height: 105 })
        expect(r.hosts).toHaveLength(3)
        expect(r.fillers).toHaveLength(0)
    })

    it('counts internal pieces against the ceiling and observes the permitted rotations', () => {
        const result = packBlockRows({ ...options, maxPieces: 101, hostRatio: 2, fillRatio: 10, exact: true, fillRotations: [270] })
        expect(result.hosts).toHaveLength(16)
        expect(result.fillers).toHaveLength(16)
        expect(result.fillers.every(t => t.rotation === 270)).toBe(true)
    })

    it('leaves incompatible jobs and cancellation to the caller', () => {
        expect(packBlockRows({ ...options, hostRing: fanRing() })).toBeNull()
        expect(packBlockRows({ ...options, shouldStop: () => true })).toBeNull()
        expect(packBlockRows({ ...options, spacing: 1000 })).toBeNull()
    })
})
