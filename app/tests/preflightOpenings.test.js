import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { localRecordToUiFile } from '../composables/localImport'
import { computeSpacingMargin } from '../composables/localPayloadBuilder'
import { capacityReport, stockFirstEstimate } from '../composables/capacityClient'
import { openingDemand, preflightParts, sheetFigure } from '../utils/preflightModel'

const rect = (w, h, x = 0, y = 0) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]
const circle = radius => Array.from({ length: 129 }, (_, i) =>
    [60 + radius * Math.cos(i * Math.PI / 64), 60 + radius * Math.sin(i * Math.PI / 64)])
const part = (width, height, holes = []) => ({ width, height, coordinates: rect(width, height), holes })
const file = (piece, count = 1) => ({ ...localRecordToUiFile({ parts: [piece] }), count })
const frame = () => file(part(120, 120, [rect(100, 100, 10, 10)]), 10)
const opts = { fillHoles: true, space: 2, rotationCount: 4 }

describe('Estimation des ouvertures utilisables avant calcul', () => {
    it('décompte uniquement la demande réelle et laisse les quantités du calcul intactes', () => {
        const files = [frame(), file(part(95, 95), 2)]
        const stock = [{ width: 120, height: 120, count: 1 }]
        const initial = capacityReport(preflightParts(files, false), stock, 2)
        const estimate = openingDemand(files, opts)
        expect(capacityReport(estimate, stock, 2).totalInflatedMm2)
            .toBe(capacityReport(preflightParts([frame()], false), stock, 2).totalInflatedMm2)
        expect(files.map(f => f.count)).toEqual([10, 2])
        expect(capacityReport(preflightParts(files, false), stock, 2)).toEqual(initial)
        expect(initial.refused).toBe(true)
        expect(sheetFigure({ imported: false, report: { openingEstimate: true, sheetsNeeded: 1 } }))
            .toEqual({ show: true, n: 1, panelSheets: null })
    })

    it('ignore les perçages trop petits, les ouvertures non reconnues et les cadres seuls', () => {
        const holes = [circle(4), [[15, 15], [95, 15], [15, 95], [15, 15]]]
        expect(openingDemand([file(part(120, 120, holes)), file(part(15, 80))], opts)).toBeNull()
        expect(openingDemand([frame(), frame()], opts)).toBeNull()
        expect(openingDemand([frame(), file(part(95, 95), 0)], opts)).toBeNull()
        expect(openingDemand([frame(), file(part(97, 90))], opts)).toBeNull()
        expect(openingDemand([file(part(120, 120, [circle(50)])), file(part(80, 80))], opts)).toBeNull()
    })

    it('respecte les orientations relatives et le jeu sur les deux bords', () => {
        const host = { ...file(part(120, 120, [rect(100, 50, 10, 10)])), rotation: '[90]' }
        const insert = { ...file(part(96, 46)), rotation: '[0]' }
        expect(openingDemand([host, insert], opts)).toBeNull()
        insert.rotation = '[90]'
        expect(openingDemand([host, insert], opts)).not.toBeNull()
        expect(openingDemand([host, insert], { ...opts, space: 2.1 })).toBeNull()
    })

    it('ne consomme qu’une grande pièce par ouverture, même avec plusieurs références compatibles', () => {
        const files = [frame(), file(part(88, 88), 4), file(part(87, 87), 8)]
        const estimate = openingDemand(files, opts)
        expect(estimate.map(p => p.count)).toEqual([10, 2])
    })

    it('conserve les autres estimations et n’utilise jamais un élément isolé d’un bloc', () => {
        const pair = [frame(), file(part(50, 40))]
        for (const settings of [{}, { ...opts, fillHoles: false }, { ...opts, imported: true }, { ...opts, maxFill: true }]) {
            expect(openingDemand(pair, settings)).toBeNull()
        }
        const block = { ...localRecordToUiFile({ parts: [part(60, 30), part(80, 20)] }), count: 1 }
        expect(openingDemand([frame(), block], opts)).toBeNull()
    })

    it('sert le stock fini avant les tôles illimitées', () => {
        const files = [frame(), file(part(95, 95), 10)]
        const sheets = [{ width: 300, height: 300, count: 1 }, { width: 500, height: 500, count: 100, unlimited: true }]
        const parts = openingDemand(files, opts)
        const estimate = stockFirstEstimate(capacityReport(parts, sheets, 2), parts, sheets, 2)
        expect(estimate.sheetsNeeded).toBe(2)
    })

    it('retrouve une tôle sur les fichiers de démonstration importés par la géométrie du navigateur', async () => {
        const geometry = await import('../../public/geometry/nest_geometry.js')
        geometry.initSync({ module: readFileSync(new URL('../../public/geometry/nest_geometry_bg.wasm', import.meta.url)) })
        const read = name => readFileSync(new URL('../../server/seed/demo/' + name, import.meta.url))
        const files = JSON.parse(read('manifest.json')).map(({ file: name, quantity }) => {
            const { parts } = JSON.parse(geometry.import_file(read(name), 0.01))
            return { ...localRecordToUiFile({ parts }), count: quantity }
        })
        const sheets = [{ width: 1500, height: 3000, count: 1 }]
        expect(files.reduce((n, f) => n + f.count, 0)).toBe(304)
        expect(capacityReport(preflightParts(files, false), sheets, 2).sheetsNeeded).toBe(2)
        const space = opts.space + computeSpacingMargin(files, opts.space)
        const report = capacityReport(openingDemand(files, { ...opts, space }), sheets, space)
        expect(report.sheetsNeeded).toBe(1)
        expect(report.ratio).toBeGreaterThan(0.79)
    })
})
