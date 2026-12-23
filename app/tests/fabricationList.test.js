import { describe, expect, it } from 'vitest'
import { resolve } from 'node:path'
import { mountSfc, passthrough } from './helpers/mountSfc'
import {
    applyFabricationChanges, fabricationTemplate, parseFabricationCsv, previewFabricationList, readFabricationCsv,
} from '../utils/fabricationList'
import { fabricationListMessages } from '../utils/fabricationListMessages'

const piece = (slug, name, extra = {}) => ({ slug, name, count: 2, processingStatus: 'done', ...extra })
const files = [
    piece('a', 'Plaque.dxf', { rotation: '[90]' }),
    piece('b', 'Équerre.SVG'),
    piece('c', 'Coin.dxf', { ratio: 1 }),
    piece('d', 'Test.dxf', { expired: true }),
    piece('e', 'Autre.dxf', { processingStatus: 'in-progress' }),
]
const preview = text => previewFabricationList(parseFabricationCsv('Référence;Quantité\n' + text), files)

describe('CSV production lists', () => {
    it('decodes Excel directives, escaped quotes, CRLF and physical line numbers', () => {
        const csv = parseFabricationCsv('\uFEFFsep=;\r\n"Nom fichier";"Qté";Note\r\n"A;""B""";001;"a\r\nb"\r\n\r\nC;2;\r\n')
        expect(csv).toMatchObject({ reference: 0, quantity: 1, id: -1 })
        expect(csv.rows).toEqual([{ line: 3, cells: ['A;"B"', '001', 'a\nb'] }, { line: 6, cells: ['C', '2', ''] }])
    })

    it.each([',', '\t', ';'])('detects %j outside quotes', sep => {
        const text = ['"Notes,;X"', 'Qty', 'File'].join(sep) + '\n' + ['ok', '0', 'Plaque'].join(sep)
        expect(previewFabricationList(parseFabricationCsv(text), files).changes).toEqual([{ slug: 'a', from: 2, to: 0 }])
    })

    it('accepts Windows and UTF-16 Excel exports, rejects other formats and oversized inputs before reading', async () => {
        const file = (encoding) => new Blob([Buffer.from(
            (encoding === 'utf16le' ? '\uFEFF' : '') + 'Référence;Qté\nÉquerre;10', encoding
        )])
        for (const encoding of ['latin1', 'utf16le', 'utf8']) {
            const csv = await readFabricationCsv(Object.assign(file(encoding), { name: 'LIST.CSV' }))
            expect(previewFabricationList(csv, files).changes).toEqual([{ slug: 'b', from: 2, to: 10 }])
        }
        await expect(readFabricationCsv({ name: 'x.xlsx' })).rejects.toMatchObject({ code: 'format' })
        await expect(readFabricationCsv({ name: 'x.csv', size: 2 ** 22 })).rejects.toMatchObject({ code: 'limit' })
    })

    it.each([
        ['"A;1', 'syntax'], ['"A"junk;2', 'syntax'], ['A";2', 'syntax'],
        ['A;2;3', 'width'], ['A', 'width'], ['A;\0', 'format'],
        ['A;1\n'.repeat(5001), 'limit'], ['', 'empty'],
    ])('rejects malformed or oversized CSV %#', (text, code) => {
        expect(() => preview(text)).toThrow(code)
    })

    it('requires explicit column mapping when column names are ambiguous', () => {
        const csv = parseFabricationCsv('SKU,qty,quantity\nPlaque,3,7')
        expect(previewFabricationList(csv, files)).toBeNull()
        expect(previewFabricationList(csv, files, 1, 1)).toBeNull()
        expect(previewFabricationList(csv, files, 0, 2).changes[0].to).toBe(7)
    })

    it('rejects missing, duplicate, unavailable and maximum-fill rows without applying valid ones', () => {
        const report = preview('Plaque;1\nplaque.DXF;2\nCoin;3\nTest;1\nAutre;2\n;3\nMissing;9\nÉquerre;7')
        expect(report.rows.map(row => row.errors)).toEqual([
            ['duplicate'], ['duplicate'], ['maximum'], ['unavailable'], ['unavailable'], ['missing'], ['unknown'], [],
        ])
        expect(report.changes).toEqual([])
    })

    it.each(['', '-1', '+2', '2.5', '4,0', '1e2', '=9', '1000'])('rejects unsafe quantity %j', raw => {
        expect(preview('Plaque;' + raw).rows[0].errors).toEqual(['invalid'])
    })

    it('resolves filename collisions only with an unambiguous exact filename or a verified template ID', () => {
        const collisions = [piece('1', 'part.dxf'), piece('2', 'part.svg'), piece('3', 'part.svg')]
        const report = previewFabricationList(parseFabricationCsv('Ref,qty\npart,1\npart.svg,2\npart.dxf,3'), collisions)
        expect(report.rows.map(row => row.errors)).toEqual([['ambiguous'], ['ambiguous'], []])
        const csv = fabricationTemplate(collisions)
        const apply = text => previewFabricationList(parseFabricationCsv(text), collisions)
        expect(apply(csv).errors).toEqual([])
        expect(apply(csv.replace('NC-1', 'NC-2')).errors[0].errors).toContain('mismatch')
        expect(apply(csv.replace('NC-1', '')).errors[0].errors).toContain('mismatch')
        expect(apply(csv.replace(';2;"NC-3"', ';4;"NC-3"')).changes).toEqual([{ slug: '3', from: 2, to: 4 }])
    })

    it('escapes spreadsheet formula prefixes, preserves quotes and includes only editable files', () => {
        const entries = [...files, piece('x', '=SUM("a";"b").dxf')]
        const csv = fabricationTemplate(entries)
        expect(csv).toContain('"\u0027=SUM(""a"";""b"").dxf"')
        const report = previewFabricationList(parseFabricationCsv(csv), entries)
        expect(report.errors).toEqual([])
        expect(report.rows).toHaveLength(3)
    })

    it('builds a single immutable update and rejects stale or invalid batches', () => {
        const { changes } = preview('plaque;999\nE\u0301querre;000')
        const updated = applyFabricationChanges(files, changes)
        expect(updated[0]).toEqual({ ...files[0], count: 999 })
        expect(updated[1].count).toBe(0)
        expect(updated[2]).toBe(files[2])
        expect(files[0].count).toBe(2)
        const change = changes[1]
        for (const override of [{ from: 9 }, { to: 1000 }, { slug: 'a' }, { slug: 'c' }, { slug: '?' }]) {
            expect(applyFabricationChanges(files, [changes[0], { ...change, ...override }])).toBeNull()
        }
        expect(applyFabricationChanges(updated, changes)).toBeNull()
    })

    it('does not count zero-quantity SheetCam sections on a grouped project card', async () => {
        const changes = preview('Plaque;0\nÉquerre;4').changes
        const items = applyFabricationChanges(files.slice(0, 2), changes).map(file => ({ file }))
        const view = await mountSfc(resolve(__dirname, '../components/FileGroup.vue'), {
            props: { items, drawingName: 'sections' },
            globals: { useLocale: () => ({ t: key => key }) },
            modules: {
                '~~/constants/size.constants': { sizeType: {} },
                '~~/constants/theme.constants': { themeType: {} },
            },
            components: { SvgDisplay: passthrough, MainButton: passthrough, NewBadge: passthrough, PieceRotationButton: passthrough },
        })
        expect(view.textOf(view.byClass('fgroup__count')[0])).toBe('×4')
    })

    it('ships the same labels in all six languages', () => {
        expect(Object.keys(fabricationListMessages).sort()).toEqual(['de', 'en', 'es', 'fr', 'it', 'pt'])
        for (const messages of Object.values(fabricationListMessages)) {
            expect(Object.keys(messages)).toEqual(Object.keys(fabricationListMessages.fr))
            expect(Object.values(messages).every(text => text.length)).toBe(true)
        }
    })
})
