import { describe, it, expect, vi } from 'vitest'
import { validateManualPlan, optimizeManualPlan, editManualPlan } from '../utils/manualPacking.js'

const box = (w, h, x = 0, y = 0) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]
const square = { coords: box(10, 10), holes: [], angles: [0] }
const frame = { coords: box(20, 20), holes: [box(14, 14, 3, 3).reverse()], angles: null }
const item = (key, x, y, opts) => ({ key, id: 'square', x, y, angle: 0, locked: false, ...opts })
const plan = (items, opts) => ({
    edge: 0, space: 0, parts: { square, frame }, sheets: [{ width: 100, height: 100, items }], ...opts,
})
const locked = item('fixed', 0, 0, { locked: true })
const host = { ...locked, id: 'frame' }
const issues = p => validateManualPlan(p).issues.map(i => i.reason)

describe('Retouche entre tôles', () => {
    const sheet = (items, width = 24, height = 12) => ({ width, height, items })
    const pair = () => plan([], { edge: 1, space: 2, sheets: [
        sheet([item('a', 1, 1, { locked: true })]), sheet([item('b', 1, 1)]),
    ] })
    it('déplace un exemplaire sans changer les autres poses ni supprimer la tôle vide', () => {
        const p = pair(), before = structuredClone(p)
        const out = editManualPlan(p, { type: 'transfer', key: 'b', target: 0 })
        expect(out.sheets[0].items).toEqual([p.sheets[0].items[0], item('b', 13, 1)])
        expect(out.sheets[1].items).toEqual([])
        expect(p).toEqual(before)
        expect(issues(out)).toEqual([])
    })
    it('duplique un modèle verrouillé avec une clé neuve et une pose libre', () => {
        const p = pair()
        const out = editManualPlan(p, { type: 'add', key: 'a', target: 1, newKey: 'extra' })
        expect(out.sheets[1].items).toEqual([item('b', 1, 1), item('extra', 13, 1)])
        expect(out.sheets[0]).toEqual(p.sheets[0])
        expect(issues(out)).toEqual([])
    })
    it('refuse les clés incohérentes, la tôle inconnue et la manipulation d’un verrou', () => {
        const p = pair()
        for (const action of [
            { type: 'add', key: 'a', target: 1, newKey: 'b' },
            { type: 'add', key: 'a', target: 1 },
            { type: 'transfer', key: 'a', target: 1 },
            { type: 'snap', key: 'a', target: 0 },
            { type: 'transfer', key: 'b', target: -1 },
            { type: 'transfer', key: 'unknown', target: 1 },
            { type: 'transfer', key: 'b', target: 1 },
        ]) expect(editManualPlan(p, action)).toBeNull()
    })
    it('transfère avec un quart de tour autorisé vers une feuille étroite', () => {
        const p = pair()
        p.sheets[1] = sheet([], 12, 24)
        p.sheets[0].items = [item('b', 1, 1)]
        p.parts = { square: { coords: box(20, 10), angles: [0, 90] } }
        const action = { type: 'transfer', key: 'b', target: 1 }
        expect(editManualPlan(p, action).sheets[1].items[0].angle).toBe(Math.PI / 2)
        p.parts.square.angles = [0]
        expect(editManualPlan(p, action)).toBeNull()
    })
    it('aimante le centre libre au bord ou au jeu exact sans modifier l’autre axe', () => {
        const snap = { type: 'snap', key: 'b', target: 0 }
        const run = (x, y) => editManualPlan(plan([item('a', 20, 20), item('b', x, y)], { space: 2, edge: 3 }), snap)
        expect(run(34, 24).sheets[0].items[1]).toEqual(item('b', 32, 24))
        expect(run(52, 86).sheets[0].items[1]).toEqual(item('b', 52, 87))
        expect(run(29, 24).sheets[0].items[1]).toEqual(item('b', 32, 24))
    })
    it('aimante au jeu réel d’un côté oblique, y compris à jeu nul', () => {
        const slope = { coords: [[0, 0], [30, 0], [0, 30]], angles: [0] }
        for (const space of [0, 2]) {
            const p = plan([item('a', 20, 20, { id: 'slope' }), item('b', 37, 39)],
                { parts: { slope, square }, space })
            const out = editManualPlan(p, { type: 'snap', key: 'b', target: 0 })
            const b = out.sheets[0].items[1]
            expect(b.x + b.y).toBeCloseTo(70 + space * Math.SQRT2, 8)
            expect(issues(out)).toEqual([])
        }
    })
    it('vide aussi une tôle antérieure sans déplacer les verrous des autres tôles', () => {
        const p = pair()
        p.sheets.unshift(sheet([item('c', 1, 1), item('d', 13, 1)]))
        p.sheets[2].items[0].locked = true
        const out = optimizeManualPlan(p)
        expect(out.sheets.map(s => s.items.length)).toEqual([0, 2, 2])
        expect(out.sheets.slice(1).map(s => s.items[0])).toEqual(p.sheets.slice(1).map(s => s.items[0]))
        expect(out.sheets.flatMap(s => s.items.map(i => i.key)).sort()).toEqual(['a', 'b', 'c', 'd'])
        expect(issues(out)).toEqual([])
    })
    it('ne laisse pas un transfert partiel si tous les exemplaires ne tiennent pas', () => {
        const p = pair()
        p.sheets[1].items.push(item('c', 13, 1))
        expect(optimizeManualPlan(p)).toEqual(p)
    })
    it('répare une collision impossible à résoudre sans changer de tôle', () => {
        const p = pair()
        p.sheets[1].items.push(item('c', 13, 1), item('d', 13, 1))
        expect(issues(p)).toEqual(['overlap'])
        const out = optimizeManualPlan(p)
        expect(issues(out)).toEqual([])
        expect(out.sheets.map(s => s.items.length)).toEqual([2, 2])
        expect(out.sheets[0].items[0]).toEqual(p.sheets[0].items[0])
    })
    it('recompose 1 200 poses sur 120 des 150 tôles et conserve le dernier verrou', () => {
        const sheets = Array.from({ length: 150 }, (_, i) =>
            sheet(Array.from({ length: 8 }, (_, j) =>
                item(i + '-' + j, 10 * j, 0, { locked: i === 149 && j === 0 })), 100, 10))
        const p = plan([], { sheets })
        const out = optimizeManualPlan(p)
        const keys = rows => rows.flatMap(s => s.items.map(i => i.key)).sort()
        expect(keys(out.sheets)).toEqual(keys(sheets))
        expect(out.sheets.filter(s => s.items.length)).toHaveLength(120)
        expect(out.sheets[149].items[0]).toEqual(sheets[149].items[0])
        expect(issues(out)).toEqual([])
    })
    it('respecte l’autorisation des perçages sur la tôle cible et réserve la marge de courbe', () => {
        const p = plan([], { sheets: [sheet([host], 20, 20), sheet([item('b', 0, 0)])], space: 2 })
        const action = { type: 'transfer', key: 'b', target: 0 }
        expect(editManualPlan(p, action).sheets[0].items[1]).toEqual(item('b', 5, 5))
        expect(editManualPlan({ ...p, fillHoles: false }, action)).toBeNull()
        expect(editManualPlan({ ...p, margin: 0.1 }, action)).toBeNull()
    })
    it('retourne au navigateur une réponse atomique et conserve les messages historiques', async () => {
        const worker = { postMessage: vi.fn() }
        vi.stubGlobal('self', worker)
        try {
            await import('../workers/manual.worker.js')
            const p = pair()
            const request = extra => {
                worker.onmessage({ data: { id: 21, plan: p, ...extra } })
                return worker.postMessage.mock.lastCall[0]
            }
            const failed = request({ action: { type: 'transfer', key: 'a', target: 1 } })
            expect(failed).toMatchObject({ id: 21, ok: false })
            expect(failed).not.toHaveProperty('sheets')
            const success = request({ action: { type: 'transfer', key: 'b', target: 0 } })
            expect(success).toMatchObject({ id: 21, ok: true, issues: [] })
            expect(success.sheets.map(s => s.items.length)).toEqual([2, 0])
            expect(request({ optimize: true })).toEqual(success)
            expect(request({ optimize: false })).toEqual({ id: 21, ok: true, issues: [], sheets: null })
        } finally {
            vi.unstubAllGlobals()
        }
    })
})

describe('Retouche manuelle — validité physique', () => {
    it('autorise un contact à jeu nul, détecte les doublons et les chevauchements fins', () => {
        expect(issues(plan([locked, item('b', 10, 0)]))).toEqual([])
        expect(issues(plan([locked, item('b', 10, 10)]))).toEqual([])
        expect(issues(plan([locked, item('b', 9.99999, 2)]))).toEqual(['overlap'])
        expect(validateManualPlan(plan([locked, item('b', 0, 0)]))).toEqual({
            ok: false, issues: [{ reason: 'overlap', keys: ['fixed', 'b'] }],
        })
    })

    it('détecte le croisement des arêtes au milieu et le recouvrement par inclusion', () => {
        const bar = { coords: box(40, 2), angles: [0, 90] }
        const cross = plan([item('a', 0, 19, { id: 'bar' }), item('b', 21, 0, { id: 'bar', angle: Math.PI / 2 })],
            { parts: { bar } })
        expect(issues(cross)).toEqual(['overlap'])
        expect(issues(plan([host, item('b', 5, 5)], { fillHoles: false }))).toEqual(['overlap'])
    })

    it('contrôle le jeu réel sur les côtés, en diagonale et dans un perçage', () => {
        const check = (a, x, y, space) => issues(plan([a, item('b', x, y)], { space }))
        expect(check(locked, 12, 0, 2)).toEqual([])
        expect(check(locked, 11.999, 0, 2)).toEqual(['spacing'])
        expect(check(locked, 13, 14, 5)).toEqual([])
        expect(check(locked, 13, 13.99, 5)).toEqual(['spacing'])
        expect(check(host, 5, 5, 2)).toEqual([])
        expect(check(host, 5.01, 5, 2)).toEqual(['spacing'])
        expect(check(host, 3, 5, 0)).toEqual([])
        expect(check(host, 2.99, 5, 0)).toEqual(['overlap'])
    })

    it('respecte les concavités et les anneaux ouverts dans les deux sens', () => {
        const elbow = { coords: [[0, 0], [0, 20], [5, 20], [5, 5], [20, 5], [20, 0]], angles: null }
        const check = x => issues(plan([{ ...locked, id: 'elbow' }, item('b', x, 5)], { parts: { square, elbow } }))
        expect(check(5)).toEqual([])
        expect(check(4.999)).toEqual(['overlap'])
    })

    it('applique la rotation en radians autour de l’origine source, puis la translation et la marge', () => {
        const a = { coords: box(10, 10, 2, 2), angles: [45] }
        const check = (x, angle) => issues(plan([item('a', x, 0, { angle })], { parts: { square: a }, edge: 2 }))
        expect(check(2 + Math.sqrt(50), Math.PI / 4)).toEqual([])
        expect(check(9, Math.PI / 4)).toEqual(['edge'])
        expect(check(10, -7 * Math.PI / 4)).toEqual([])
        expect(check(10, 0)).toEqual(['rotation'])
        expect(issues(plan([item('a', -1, 0)], { edge: -1 }))).toEqual([])
    })

    it('conserve le repère du dessin même avec une origine très éloignée', () => {
        const x = 1e9, y = 2e9
        const far = { ...square, coords: box(10, 10, x, y), angles: [90] }
        const other = item('b', y + 20, -x, { angle: Math.PI / 2, id: 'far' })
        const p = plan([locked, other], { parts: { square, far } })
        expect(issues(p)).toEqual([])
        other.x -= 0.001
        expect(issues(p)).toEqual(['overlap'])
    })

    it('valide cent cadres avec une pièce dans chaque trou et repère un jeu insuffisant', () => {
        const items = Array.from({ length: 100 }, (_, i) => {
            const x = (i % 10) * 22, y = Math.floor(i / 10) * 22
            return [item('host' + i, x, y, { id: 'frame' }), item('b' + i, x + 5, y + 5)]
        }).flat()
        const p = plan(items, { space: 2, sheets: [{ width: 220, height: 220, items }] })
        expect(issues(p)).toEqual([])
        items.at(-1).x -= 0.01
        expect(validateManualPlan(p).issues).toEqual([{ keys: ['host99', 'b99'], reason: 'spacing' }])
    })

    it('rejette une référence absente, des données incohérentes et les clés dupliquées', () => {
        for (const p of [
            plan([item('b', 0, 0, { id: 'absent' })]),
            plan([item('b', NaN, 0)]), plan([locked, locked]), plan([locked], { space: -1 }),
            plan([locked], { parts: { square: { coords: [[1, 2]], angles: null } } }),
            plan([locked], { parts: { square: { ...square, holes: [box(2, 2, 20, 20)] } } }),
        ]) {
            expect(issues(p)).toContain('invalid')
            expect(optimizeManualPlan(p)).toBe(p)
        }
    })
})

describe('Réoptimisation autour des pièces verrouillées', () => {
    it('réserve la marge des courbes au bord et entre deux disques de diamètre 40 mm', () => {
        const margin = 0.12221885
        const coords = Array.from({ length: 32 }, (_, i) =>
            [20 + 20 * Math.cos(i * Math.PI / 16), 20 + 20 * Math.sin(i * Math.PI / 16)])
        const items = [item('a', 15, 30), item('b', 95, 83)]
        const p = plan(items, {
            space: 2, edge: 2, margin, parts: { square: { coords, angles: [0] } },
            sheets: [{ width: 180, height: 140, items }],
        })
        const result = optimizeManualPlan(p)
        const [a, b] = result.sheets[0].items
        expect(a.x).toBeCloseTo(2 + margin, 8)
        expect(a.y).toBeCloseTo(2 + margin, 8)
        expect(b.x).toBeCloseTo(a.x, 8)
        expect(b.y - a.y - 40).toBeCloseTo(2 + margin, 8)
        expect(issues(result)).toEqual([])
    })

    it('préserve deux verrous au jeu demandé et impose la marge aux nouvelles poses face à eux', () => {
        const margin = 0.12221885
        const items = [item('a', 2, 2, { locked: true }), item('b', 14, 2, { locked: true }), item('c', 72, 2)]
        const p = plan(items, { space: 2, edge: 2, margin, sheets: [{ width: 90, height: 15, items }] })
        expect(issues(p)).toEqual([])
        const result = optimizeManualPlan(p)
        const placed = result.sheets[0].items
        expect(placed.slice(0, 2)).toEqual(items.slice(0, 2))
        expect(placed[2].x).toBeCloseTo(26 + margin, 8)
        expect(placed[2].y).toBeCloseTo(2 + margin, 8)
        expect(issues(result)).toEqual([])
    })

    it('libère une bande de 90 mm, sans muter le plan ni changer les références ou leur ordre', () => {
        const p = plan([item('a', 40, 40, { color: 'red' }), locked, item('b', 80, 80)], { space: 2 })
        const before = structuredClone(p)
        const result = optimizeManualPlan(p)
        expect(result).toEqual(optimizeManualPlan(p))
        expect(p).toEqual(before)
        expect(result.sheets[0].items).toEqual([item('a', 12, 0, { color: 'red' }), locked, item('b', 24, 0)])
        expect(validateManualPlan(result).ok).toBe(true)
        expect(optimizeManualPlan(result)).toBe(result)
    })

    it('répare une collision avec une pièce fixe en exploitant son trou, si autorisé', () => {
        const p = plan([host, item('b', 0, 0)], { space: 2 })
        expect(optimizeManualPlan(p).sheets[0].items).toEqual([host, item('b', 5, 5)])
        const solid = optimizeManualPlan({ ...p, fillHoles: false })
        expect(solid.sheets[0].items).toEqual([host, item('b', 22, 0)])
        expect(validateManualPlan(solid).ok).toBe(true)
    })

    it('choisit une orientation admise sur chaque tôle et conserve le plan si aucune ne convient', () => {
        const bar = { coords: box(18, 8), angles: [0, 90] }
        const sheet = key => ({ width: 10, height: 20, items: [item(key, 0, 0)] })
        const p = plan([], { parts: { square: bar }, edge: 1, sheets: [sheet('a'), sheet('b')] })
        const result = optimizeManualPlan(p)
        for (const s of result.sheets) {
            expect(s.items[0].angle).toBe(Math.PI / 2)
            expect(s.items[0].x).toBeCloseTo(9)
            expect(s.items[0].y).toBeCloseTo(1)
        }
        expect(validateManualPlan(result).ok).toBe(true)
        const blocked = { ...p, parts: { square: { ...bar, angles: [0] } } }
        expect(optimizeManualPlan(blocked)).toBe(blocked)
    })

    it('ne dégrade pas une grille de 700 pièces et détecte aussi un conflit en fin de lot', () => {
        const items = Array.from({ length: 700 }, (_, i) => item(String(i), (i % 35) * 10, Math.floor(i / 35) * 10))
        const p = plan(items, { sheets: [{ width: 350, height: 200, items }] })
        expect(validateManualPlan(p).ok).toBe(true)
        expect(optimizeManualPlan(p)).toBe(p)
        items.at(-1).x -= 1
        expect(issues(p)).toEqual(['overlap'])
    })

    it('resserre une série de 700 pièces sans déplacer la première et sans perdre le jeu', () => {
        const items = Array.from({ length: 700 }, (_, i) =>
            item(String(i), (i % 35) * 12, Math.floor(i / 35) * 12, { locked: i === 0 }))
        const parts = { square: { ...square, angles: [0, 90, 180, 270] } }
        const p = plan(items, { parts, space: 1, sheets: [{ width: 420, height: 240, items }] })
        const result = optimizeManualPlan(p)
        const placed = result.sheets[0].items
        expect(placed[0]).toEqual(items[0])
        expect(placed.map(p => p.key)).toEqual(items.map(p => p.key))
        expect(Math.max(...placed.map(p => p.y))).toBeLessThan(228)
        expect(issues(result)).toEqual([])
    })
})
