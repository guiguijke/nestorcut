import { describe, expect, it, vi } from 'vitest'
import { canTryDirectSeries, tryRepack } from '../composables/repackPlan'

const rect = (w, h) => [[0, 0], [w, 0], [w, h], [0, h], [0, 0]]
function order(width = 427, height = 344, counts = [300, 300]) {
    const coords = [[0, 0], [50, 0], [50, 25], [30, 25], [30, 54], [0, 54], [0, 0]]
    const parts = counts.map((count, id) => ({ id, count, file_slug: 'part' + id, coords, rotations: [180 * id] }))
    const cutSources = Object.fromEntries(parts.map(p => [p.file_slug, { parts: [{ coordinates: structuredClone(coords) }] }]))
    return {
        problem: 'bpp', parts, cutSources, requestedSpace: 2,
        instance: { bins: [{ stock: 18, shape: { data: { outer: rect(width, height) } } }] },
        engineConfig: { min_item_separation: 2, biases: ['left'], n_alternatives: 1, time_budget_sec: 300 },
    }
}

const trial = () => ({ directSeries: true, alternatives: [], placed: 0, result: { problem: 'bpp', alternatives: [] } })
function deliver(result) {
    const layouts = result.alternatives[0].solution.layouts
    const report = {
        unplaced: 0, insideSheet: true, overlapFree: true, spacingOk: true, edgeOk: true,
        verifyStatus: 'measured', cutClearance: { status: 'measured' },
    }
    return {
        result, placed: layouts.reduce((s, l) => s + l.placed_items.length, 0),
        alternatives: [{ strategy: result.alternatives[0].bias, layoutCount: layouts.length, dxfs: layouts.map(() => ({})), report }],
        liveLayout: { bins: layouts.length }, jobSheets: [layouts.map(() => ({}))],
    }
}

describe('Proposition directe de grande série', () => {
    it.each([0.9499, 0.94999999, 0.9501])('respecte le seuil de rendement des emboîtements à jeu nul, densité %f', async density => {
        // 25 duos au maximum par tôle. La borne d'aire seule laisse
        // espérer moins de 40 tôles et ne suffit pas à autoriser le plan.
        const area = 30 * 54 + 20 * 26.9
        // La tôle moteur est légèrement arrondie vers le bas. À proximité
        // du seuil, seule la largeur réelle doit départager les candidats.
        const width = 50 * area / (274 * density)
        const payload = order(width - 0.0001, 274, [1000, 1000])
        payload.requestedEdge = payload.edgeShift = 7
        payload.sheetFrames = [{ width: width + 14, height: 288 }]
        payload.instance.bins[0].stock = 50
        payload.requestedSpace = 0
        payload.engineConfig.min_item_separation = null
        for (const p of payload.parts) {
            p.coords = [[0, 0], [50, 0], [50, 26.9], [30, 26.9], [30, 54], [0, 54], [0, 0]]
            payload.cutSources[p.file_slug].parts[0].coordinates = p.coords
        }
        const before = trial()
        const assemble = vi.fn(deliver)
        const after = await tryRepack(payload, before, assemble)
        if (density < 0.95) {
            expect(after).toBe(before)
            expect(assemble).not.toHaveBeenCalled()
        } else {
            expect(after.liveLayout.bins).toBe(40)
            expect(after.placed).toBe(2000)
        }
    })

    it('conserve la recherche sur 4 620 rectangles très denses si la borne est de 21 tôles', async () => {
        const payload = order(5254.4, 5254.4, [2310, 2310])
        payload.instance.bins[0].stock = 30
        payload.engineConfig.min_item_separation = payload.requestedSpace = 0.1
        for (const p of payload.parts) {
            p.coords = rect(250, 500.1)
            p.rotations = [0, 90]
            payload.cutSources[p.file_slug].parts[0].coordinates = p.coords
        }
        const before = trial()
        const assemble = vi.fn(deliver)
        const after = await tryRepack(payload, before, assemble)
        expect(after === before).toBe(true)
        expect(assemble).not.toHaveBeenCalled()
    })

    it('livre les rectangles si le nombre de tôles atteint la borne d’aire', async () => {
        const payload = order(102, 102, [100, 100])
        payload.requestedSpace = 0
        payload.engineConfig.min_item_separation = null
        for (const p of payload.parts) {
            p.coords = rect(20, 20)
            payload.cutSources[p.file_slug].parts[0].coordinates = p.coords
        }
        const after = await tryRepack(payload, trial(), deliver)
        expect(after.placed).toBe(200)
        expect(after.liveLayout.bins).toBe(8)
    })

    it('ne perd pas les aires quand les pièces sont loin de l’origine du dessin', async () => {
        const payload = order()
        for (const p of payload.parts) {
            p.coords = p.coords.map(([x, y]) => [x + 1e10, y - 1e10])
            payload.cutSources[p.file_slug].parts[0].coordinates = p.coords
        }
        const after = await tryRepack(payload, trial(), deliver)
        expect(after.placed).toBe(600)
        expect(after.liveLayout.bins).toBe(10)
    })

    it('livre une série dense sur stock large et conserve le dernier exemplaire', async () => {
        const payload = order(427, 344, [300, 299])
        payload.engineConfig.biases = ['bottom']
        expect(canTryDirectSeries(payload)).toBe(true)
        const after = await tryRepack(payload, trial(), deliver)
        expect(after.placed).toBe(599)
        expect(after.alternatives[0]).toMatchObject({ strategy: 'bottom', layoutCount: 10 })
        expect(after.result.directSeries).toBeUndefined()
    })

    it('laisse passer les commandes incompatibles vers la recherche générale', async () => {
        for (const change of [
            p => { p.problem = 'spp' },
            p => { p.parts[0].count = p.parts[1].count = 30 },
            p => { p.engineConfig.biases = ['left', 'bottom'] },
            p => { p.engineConfig.n_alternatives = 2 },
            p => { p.engineConfig.biases = [] },
            p => { p.parts[0].rotations = [45] },
            p => { p.parts[0].holes = [rect(2, 2)] },
            p => { p.parts[0].block = true },
            p => { p.instance.bins[0].stock = 1 },
            p => { p.instance.bins.push(p.instance.bins[0]) },
            p => { p.parts[1].id = 0 },
            p => { p.requestedEdge = -1 },
            p => { p.maxFill = {} },
            p => { p.stockPriority = {} },
            p => { p.polylineArcs = true },
            p => { p.shapedSheets = [{ id: 0 }] },
            p => { p.leadInReserve = [{}] },
        ]) {
            const payload = order()
            change(payload)
            const before = trial()
            expect(canTryDirectSeries(payload)).toBe(false)
            const assemble = vi.fn(deliver)
            expect(await tryRepack(payload, before, assemble)).toBe(before)
            expect(assemble).not.toHaveBeenCalled()
        }
    })

    it('refuse avant export les motifs trop lâches et les contours simplifiés', async () => {
        const simplified = order()
        simplified.cutSources.part0.parts[0].coordinates.splice(1, 0, [25, 0.02])
        const missing = order()
        delete missing.cutSources
        const reserve = order()
        reserve.engineConfig.min_item_separation += 0.2
        for (const payload of [order(492, 383), simplified, missing, reserve]) {
            const before = trial()
            const assemble = vi.fn(deliver)
            expect(await tryRepack(payload, before, assemble)).toBe(before)
            expect(assemble).not.toHaveBeenCalled()
        }
    })

    it('conserve la voie générale si la vérification des exports échoue', async () => {
        const before = trial()
        const assemble = vi.fn(result => {
            const next = deliver(result)
            next.alternatives[0].report.cutClearance.status = 'unavailable'
            return next
        })
        expect(await tryRepack(order(), before, assemble)).toBe(before)
        expect(assemble).toHaveBeenCalledOnce()
    })
})
