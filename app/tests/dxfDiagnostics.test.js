import { readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { applyDxfEdit, dxfCopyName, dxfEditAccepted, dxfPartCounts, inspectDxf } from '../utils/dxfDiagnostics'
import { dxfInspectorTitle, dxfDiagnosticText } from '../utils/dxfDiagnosticText'

const bytes = s => new TextEncoder().encode(s)
const dxf = (body, units = 4) => bytes([
    '0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n' + units,
    '0\nENDSEC\n0\nSECTION\n2\nENTITIES', body, '0\nENDSEC\n0\nEOF\n',
].join('\n').replaceAll('\n', '\r\n'))
const rect = '0\nLWPOLYLINE\n5\nA\n8\nCUT\n90\n4\n70\n1\n10\n0\n20\n0\n10\n30\n20\n0\n10\n30\n20\n20\n10\n0\n20\n20'
const gap = rect.replace('90\n4\n70\n1', '90\n5\n70\n0') + '\n10\n0\n20\n0.06'
const hole = '0\nCIRCLE\n5\nB\n8\nCUT\n10\n8\n20\n10\n40\n2'
const mark = '0\nLINE\n5\nC\n8\nGRAVÉ\n10\n0\n20\n0\n11\n30\n21\n20'
const line = (x, y, u, v, layer = 'CUT') => ['0', 'LINE', 8, layer, 10, x, 20, y, 11, u, 21, v].join('\n')
const join = (...a) => a.join('\n')
const scan = (...a) => inspectDxf(dxf(join(...a)))

describe('DXF source, localisation et limites', () => {
    it('décrit le contrôle et les actions dans les six langues', () => {
        const locales = ['fr', 'en', 'de', 'es', 'it', 'pt']
        expect(new Set(locales.map(dxfDiagnosticText)).size).toBe(6)
        for (const locale of locales) {
            expect(dxfInspectorTitle(locale)).toContain('DXF')
            const text = dxfDiagnosticText(locale)
            expect(Object.keys(text)).toEqual(Object.keys(dxfDiagnosticText('fr')))
            expect(Object.values(text).every(Boolean)).toBe(true)
        }
    })
    it('chaîne des lignes sur un calque, mesure dans l’unité du moteur et isole les traits de gravure', () => {
        const input = join(line(0, 0, 1, 0), line(1, 1, 1, 0), line(1, 1, 0, 1), mark)
        const r = inspectDxf(dxf(input, 1))
        expect(r.layers).toBe(2)
        expect(r.counts).toEqual({ open: 2, duplicate: 0, cross: 0 })
        expect(r.issues[0]).toMatchObject({ at: [0, 0], end: [0, 25.4], gap: 25.4 })
        expect(r.issues[0].length).toBeCloseTo(76.2)
        expect(r.issues[1].layer).toBe('GRAVÉ')
        expect(r.issues.every(i => !i.edit)).toBe(true)
    })

    it('ferme une chaîne LINE + ARC sans signaler leurs deux raccords', () => {
        const arc = '0\nARC\n8\nCUT\n10\n0\n20\n0\n40\n20\n50\n0\n51\n180'
        expect(scan(arc, line(-20, 0, 20, 0)).issues).toEqual([])
        const hits = scan(arc, line(10, -20, 10, 20)).issues.filter(i => i.kind === 'cross')
        expect(hits).toHaveLength(1)
        expect(hits[0].at[1]).toBeCloseTo(Math.sqrt(300))
    })

    it('localise les auto-intersections, les T et les superpositions partielles', () => {
        const bow = rect.replace('10\n30\n20\n0\n10\n30\n20\n20', '10\n30\n20\n20\n10\n30\n20\n0')
        expect(scan(bow).issues).toMatchObject([{ kind: 'cross', at: [15, 10], id: 'A' }])
        expect(scan(rect, line(15, 0, 15, 1)).counts.cross).toBe(1)
        expect(scan(rect, line(3, 0, 4, 0)).counts.cross).toBe(1)
        const a = line(0, 0, 10, 0)
        const b = line(0, 0, 3, 0)
        for (const result of [scan(a, b), scan(b, a), scan(b, line(10, 0, 0, 0))]) {
            expect(result.issues.find(i => i.kind === 'cross')?.at).toEqual([1.5, 0])
        }
    })

    it('distingue un doublon inversé d’un trait sur un autre calque', () => {
        const r = scan(line(2, 0, 0, 1), line(0, 1, 2, 0), line(2, 0, 0, 1, 'MARK'))
        expect(r.counts).toEqual({ duplicate: 1, open: 2, cross: 0 })
        expect(r.issues[0].edit).toBeFalsy()
    })

    it('traite les arcs de polyligne signés et les intersections entre cercles', () => {
        const bulge = '0\nLWPOLYLINE\n8\nCUT\n90\n2\n70\n1\n10\n0\n20\n0\n42\n-1\n10\n10\n20\n0'
        const r = scan(bulge, line(5, 2, 5, 8))
        expect(r.curvedPolyline).toBe(true)
        expect(r.issues.some(i => i.edit)).toBe(false)
        expect(r.issues[0]).toMatchObject({ kind: 'cross', at: [5, 5] })
        expect(scan(hole, hole.replace('10\n8', '10\n9')).counts.cross).toBe(2)
    })

    it('lit POLYLINE / VERTEX sans corriger les géométries complexes', () => {
        const classic = '0\nPOLYLINE\n70\n0\n0\nVERTEX\n10\n1\n20\n1\n0\nVERTEX\n10\n2\n20\n1\n0\nSEQEND'
        expect(scan(classic).issues).toMatchObject([{ kind: 'open', gap: 1 }])
        const r = scan(gap, '0\nINSERT\n2\nBLOCK', '0\nLINE\n67\n1', '0\nCIRCLE\n210\n1')
        expect(r.skipped).toEqual(['INSERT', '67/410', 'CIRCLE'])
        expect(r.issues[0].edit).toBeFalsy()
    })

    it('bloque binaire, format incomplet, volume ou densité excessive', () => {
        expect(() => inspectDxf(bytes('AutoCAD Binary DXF\0'))).toThrow('format')
        expect(() => inspectDxf(bytes('0\nSECTION\n2\nENTITIES\n'))).toThrow('format')
        expect(() => inspectDxf(new Uint8Array(5 * 1024 * 1024 + 1))).toThrow('limit')
        expect(() => scan(...Array.from({ length: 720 }, (_, i) => line(0, i, 1, i)))).toThrow('limit')
        expect(() => scan(...Array(10001).fill(mark))).toThrow('limit')
    })
})

describe('copie corrigée contrôlée par le moteur de production', () => {
    let wasm
    beforeAll(async () => {
        const dir = path.resolve(__dirname, '../../public/geometry')
        wasm = await import(pathToFileURL(path.join(dir, 'nest_geometry.js')).href)
        wasm.initSync({ module: new WebAssembly.Module(readFileSync(path.join(dir, 'nest_geometry_bg.wasm'))) })
    })
    function evaluate(source) {
        const imported = JSON.parse(wasm.import_file_limited(source, 0.01, 10000, 20000))
        return { ...inspectDxf(source), parts: dxfPartCounts(imported.result) }
    }
    it('retire le doublon exact sans réécrire trou, calques, marquage ni fins de ligne', () => {
        const duplicate = rect.replace('5\nA', '5\nD')
        const source = dxf(join(rect, duplicate, hole, mark))
        const original = source.slice()
        const before = evaluate(source)
        const issue = before.issues[0]
        expect(issue.kind).toBe('duplicate')
        const copy = applyDxfEdit(source, issue.edit)
        expect(copy).toEqual(dxf(join(rect, hole, mark)))
        expect(source).toEqual(original)
        const after = evaluate(copy)
        expect(after.parts).toEqual({ parts: 1, holes: 1 })
        expect(dxfEditAccepted(before, after, issue)).toBe(true)
        expect(dxfEditAccepted(before, { ...after, parts: null }, issue)).toBe(false)
        expect(dxfEditAccepted({ ...before, parts: { holes: 2, parts: 1 } }, after, issue)).toBe(false)
    })
    it('referme une petite ouverture avec un seul octet modifié', () => {
        const source = dxf(join(gap, hole))
        const before = evaluate(source)
        const issue = before.issues[0]
        expect(issue).toMatchObject({ kind: 'open', gap: 0.06, layer: 'CUT' })
        const copy = applyDxfEdit(source, issue.edit)
        expect(copy).toEqual(dxf(join(gap.replace('70\n0', '70\n1'), hole)))
        const after = evaluate(copy)
        expect(after.issues).toHaveLength(0)
        expect(after.parts).toEqual({ parts: 1, holes: 1 })
        expect(dxfEditAccepted(before, after, issue)).toBe(true)
    })
    it('bloque les retouches ambiguës et les liens vers un handle', () => {
        const duplicate = rect.replace('5\nA', '5\nD')
        expect(scan(rect, duplicate + '\n1001\nCUSTOM').issues[0].edit).toBeFalsy()
        expect(scan(rect, duplicate, mark + '\n330\nD').issues[0].edit).toBeFalsy()
        expect(scan(gap.replace('0.06', '0.2')).issues[0].edit).toBeFalsy()
        expect(inspectDxf(dxf(gap, 0)).issues[0].edit).toBeFalsy()
        for (const layer of ['AMORCES', 'MARK', 'LEAD_IN', 'GRAVURE', 'ETCH']) {
            expect(scan(gap.replace('CUT', layer)).issues[0].edit).toBeFalsy()
        }
        expect(scan(gap, line(-1, 0.03, 1, 0.03)).issues.find(i => i.id === 'A').edit).toBeTruthy()
        const after = scan(gap.replace('70\n0', '70\n1'), line(-1, 0.03, 1, 0.03))
        expect(after.counts.cross).toBe(1)
        expect(dxfEditAccepted({ ...scan(gap), parts: { holes: 0, parts: 0 } },
            { ...after, parts: { holes: 0, parts: 1 } }, { kind: 'open' })).toBe(false)
    })
    it('évite une substitution SheetCam même si la casse diffère', () => {
        expect(dxfCopyName('plate.dxf', [{ name: 'plate-01.dxf' }, { sheetcamDrawingName: 'PLATE-02.DXF' }])).toBe('plate-03.dxf')
        expect(dxfCopyName(' plate.dxf', [{ name: 'plate-01.dxf', source: 'job' }])).toBe('plate-02.dxf')
        expect(dxfCopyName('plate.dxf', [{ name: '  plate-01.dxf  ', source: 'job' }])).toBe('plate-02.dxf')
    })
})
