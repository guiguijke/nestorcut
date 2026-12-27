import { readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { analyzeLayers, filterCanonicalMarks, layerOutputNames, splitLayers } from '../utils/dxfLayers'
import { readDxfEntities } from '../utils/dxfEntities'

const bytes = s => new TextEncoder().encode(s)
const decode = b => new TextDecoder().decode(b)

it('suggère de retirer le cadre au retour d’une tôle classée sans réserver son nom ailleurs', () => {
    const frame = '0\nCIRCLE\n5\nF1\n8\nBIN_BOUNDARY\n10\n2\n20\n2\n40\n10'
    expect(analyzeLayers(dxf(frame)).layers[0].role).toBe('cut')
    expect(analyzeLayers(dxf(frame, rect.replace('Pièce', 'CUT_Profil'))).layers[0].role).toBe('info')
})
const dxf = (...rows) => bytes([
    '0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n1\n0\nENDSEC\n0\nSECTION\n2\nENTITIES',
    ...rows, '0\nENDSEC\n0\nEOF\n',
].join('\n').replaceAll('\n', '\r\n'))
const rect = '0\nLWPOLYLINE\n5\nA\n8\nPièce\n90\n4\n70\n1\n10\n0\n20\n0\n10\n5\n20\n0\n10\n5\n20\n3\n10\n0\n20\n3'
const mark = '0\nLINE\n5\nB\n8\nGravure\n10\n1\n20\n1\n11\n3\n21\n1'
const note = '0\nTEXT\n5\nD\n8\nCotes\n10\n0\n20\n-1\n1\nABC'
const circle = '0\nCIRCLE\n5\nC\n8\nMARQUAGE\n10\n4\n20\n2\n40\n0.25'
const arc = '0\nARC\n5\nE\n8\nPliage\n10\n2\n20\n2\n40\n0.2\n50\n270\n51\n90'
const point = '0\nPOINT\n5\nF\n8\nUnknown\n10\n1\n20\n1'
const classic = [
    '0\nPOLYLINE\n5\n11\n8\nSCRIBING\n66\n1\n70\n0',
    '0\nVERTEX\n5\n12\n8\n0\n10\n1\n20\n1.5\n42\n-0.1',
    '0\nVERTEX\n5\n13\n8\n0\n10\n2\n20\n1.5',
    '0\nSEQEND\n5\n14\n8\n0',
].join('\n')
const roles = source => analyzeLayers(source).layers
const split = source => splitLayers(source, roles(source))

describe('rôles des calques DXF', () => {
    it('décrit la géométrie réellement présente, arc SVG inversé et objet non traçable compris', () => {
        const input = dxf(rect, mark, note, circle, arc, classic, point)
        const { layers, viewBox } = analyzeLayers(input)
        expect(layers.map(l => l.role)).toEqual(['cut', 'mark', 'info', 'mark', 'mark', 'mark', 'cut'])
        expect(layers.every(l => l.count === 1)).toBe(true)
        expect(layers[1].paths).toEqual(['M1 -1L3 -1'])
        expect(layers[2]).toMatchObject({ supported: false, types: ['TEXT'], paths: [] })
        expect(layers[3].paths[0].match(/A/g)).toHaveLength(2)
        expect(layers[4].paths[0]).toContain('A0.2 0.2 0 0 0')
        expect(layers[5].paths[0]).toContain(' 0 0 1 ')
        expect(layers[6].paths[0]).toContain('v')
        expect(viewBox.split(' ').map(Number)).toEqual([-0.2, -3.2, 5.4, 3.4])
    })
    it('suggère les rôles selon les termes entiers, sans reclasser un préfixe confirmé', () => {
        const names = ['Laser-ETCH', 'Marquage_3', 'Gravur', 'Grabado', 'Marcatura', 'Marcação',
            'NO CUT', 'DEFPOINTS', 'Construction', 'DIMENSIONS', 'COTAS', 'Bemaßung', 'MARK_INFO',
            'CUT_GRAVURE', 'Marketing', 'CUT', '0', 'Inconnu']
        const input = dxf(...names.map(name => mark.replace('Gravure', name)))
        expect(roles(input).map(l => l.role)).toEqual([
            'mark', 'mark', 'mark', 'mark', 'mark', 'mark',
            'info', 'info', 'info', 'info', 'info', 'info', 'mark',
            'cut', 'cut', 'cut', 'cut', 'cut',
        ])
    })
    it('conserve les unités, les décimales et les fins de ligne, sans modifier le fichier déposé', () => {
        const source = dxf(rect, mark, note, classic)
        const original = source.slice()
        const result = split(source)
        expect(result.cut).toEqual(dxf(rect.replace('Pièce', 'CUT_Piece')))
        expect(result.marks).toEqual(dxf(mark.replace('Gravure', 'MARK_Gravure'), classic.replace('SCRIBING', 'MARK_SCRIBING')))
        expect(result.layers.map(l => l.output)).toEqual(['CUT_Piece', 'MARK_Gravure', null, 'MARK_SCRIBING'])
        expect(source).toEqual(original)
    })
    it('applique les décisions par nom même si le tableau a changé d’ordre', () => {
        const input = dxf(mark, rect, note)
        const choices = roles(input).reverse()
        choices.at(-1).role = 'info'
        const result = splitLayers(input, choices)
        expect(result.marks).toBeNull()
        expect(result.cut).toEqual(dxf(rect.replace('Pièce', 'CUT_Piece')))
        expect(result.layers.map(l => l.output)).toEqual(layerOutputNames(choices))
        expect(() => splitLayers(input, choices.slice(1))).toThrow('unsupported')
        expect(() => splitLayers(input, choices.map(l => ({ ...l, role: 'info' })))).toThrow('noCut')
    })
    it('évite les collisions à la translittération, à la casse et au tronquage', () => {
        const names = ['Été', 'ete', 'été', 'A'.repeat(90), 'A'.repeat(91), '__proto__', 'ë:é/é']
        const outputs = layerOutputNames(names.map(name => ({ name, role: 'cut' })))
        expect(new Set(outputs.map(s => s.toUpperCase())).size).toBe(names.length)
        expect(outputs.every(s => /^CUT_[a-z0-9_-]{1,59}$/i.test(s))).toBe(true)
    })
    it('écarte les blocs non résolus et les entités illisibles, sauf exclusion explicite', () => {
        const input = dxf(rect, '0\nINSERT\n8\nPlan\n2\nPart')
        const choices = roles(input)
        expect(choices[1].supported).toBe(false)
        expect(() => splitLayers(input, choices)).toThrow('unsupported')
        choices[1].role = 'info'
        expect(splitLayers(input, choices).cut).toEqual(split(dxf(rect)).cut)
        expect(() => split(dxf(rect, mark.replace('20\n1', '20\n?')))).toThrow('unsupported')
        expect(analyzeLayers(bytes('not a DXF'))).toBeNull()
        expect(analyzeLayers(bytes('DWG\u0000'))).toBeNull()
    })
    it('conserve le nom ANSI et borne les entrées sans dessin affichable', () => {
        const source = dxf(mark.replace('Gravure', 'Grav~'))
        source[source.indexOf(126)] = 233
        expect(roles(source)[0]).toMatchObject({ name: 'Gravé', role: 'mark' })
        expect(analyzeLayers(dxf(note)).viewBox).toBe('0 0 1 1')
        expect(() => analyzeLayers(dxf(...Array.from({ length: 513 }, (_, i) =>
            mark.replace('Gravure', 'Layer_' + i))))).toThrow('limit')
    })
    it('détecte les superpositions même partielles et inversées, mais admet les arcs complémentaires', () => {
        const reversed = mark.replace('10\n1\n20\n1\n11\n3\n21\n1', '10\n4\n20\n0\n11\n2\n21\n0')
        expect(() => split(dxf(rect, reversed))).toThrow('overlap')
        expect(() => split(dxf(rect, rect.replace('Pièce', 'MARK')))).toThrow('overlap')
        expect(() => split(dxf(rect, circle, circle))).toThrow('overlap')
        expect(() => split(dxf(rect, arc, arc))).toThrow('overlap')
        expect(() => split(dxf(rect, arc, arc.replace('50\n270\n51\n90', '50\n90\n51\n270')))).not.toThrow()
        expect(() => split(dxf(rect, reversed.replace('Gravure', 'Info')))).not.toThrow()
    })
})

describe('copie de travail DXF en millimètres', () => {
    let wasm
    beforeAll(async () => {
        const dir = path.resolve(__dirname, '../../public/geometry')
        wasm = await import(pathToFileURL(path.join(dir, 'nest_geometry.js')).href)
        wasm.initSync({ module: new WebAssembly.Module(readFileSync(path.join(dir, 'nest_geometry_bg.wasm'))) })
    })
    it('rend explicite le calque 0 d’une pièce, même sans groupe 8 en entrée', () => {
        const input = dxf(rect.replace('8\nPièce\n', ''), point.replace('Unknown', 'mark'))
        const { cut, marks } = split(input)
        const entities = source => [...readDxfEntities(wasm.canonical_dxf(source, 0.01)).values()]
        expect(entities(cut)[0][0]).toMatchObject({ type: 'LWPOLYLINE', layer: 'CUT_0' })
        expect(entities(marks)[0][0]).toMatchObject({ type: 'POINT', layer: 'MARK_mark' })
    })
    it('seule la coupe devient une pièce. Les marques suivent les mêmes unités et gardent leurs calques', () => {
        const { cut, marks } = split(dxf(rect, circle, mark, note, arc, classic))
        const imp = JSON.parse(wasm.import_file_limited(cut, 0.01, 10000, 20000)).result
        expect(imp.parts).toHaveLength(1)
        expect(imp.parts[0].holes).toEqual([])
        const source = wasm.canonical_dxf(marks, 0.01)
        const entries = [...readDxfEntities(source).values()].map(([e]) => e)
        expect(entries.map(e => e.layer)).toEqual(['MARK_MARQUAGE', 'MARK_Gravure', 'MARK_Pliage', 'MARK_SCRIBING'])
        expect(entries[0].c).toEqual([101.6, 50.8])
        const selected = filterCanonicalMarks(source, [entries[3].handle])
        expect(decode(selected)).toContain('SEQEND')
        expect([...readDxfEntities(selected).keys()]).toEqual([entries[3].handle])
        expect(filterCanonicalMarks(source, [])).toBeNull()
        expect(() => filterCanonicalMarks(source, ['missing'])).toThrow('unsupported')
        expect(() => filterCanonicalMarks(source, [entries[1].handle, entries[1].handle])).toThrow('unsupported')
    })
})
