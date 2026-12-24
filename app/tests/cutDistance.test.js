import { describe, expect, it } from 'vitest'
import { readDxfEntities } from '../utils/dxfEntities'
import { cutProfile, profileDistance } from '../utils/cutDistance'

const line = (...pts) => ({ type: 'LINE', pts })
const circle = (x, y, r) => ({ type: 'CIRCLE', c: [x, y], r })
const arc = (x, y, r, a0, a1) => ({ type: 'ARC', c: [x, y], r, a0, a1 })
const parse = (body) =>
    [...readDxfEntities([0, 'SECTION', 2, 'ENTITIES', ...body, 0, 'ENDSEC', 0, 'EOF'].join('\r\n')).values()].flat()
const gap = (e, f, limit) => profileDistance(cutProfile([e]), cutProfile([f]), limit)

describe('Contours du fichier de coupe', () => {
    it('ne confond pas deux diagonales quasi colinéaires disjointes avec une intersection', () => {
        const a = line(0, 1, 0.2, 1.2)
        const b = line(1.3, 2.3, 3.1, 4.1)
        expect(gap(a, b).mm).toBeCloseTo(Math.hypot(1.1, 1.1), 12)
        expect(gap(b, a, 1.5)).toBeNull()
        expect(gap(a, line(0.1, 1.2, 0.2, 1.1)).mm).toBe(0)
    })

    it('mesure en mm le côté de fermeture et un trou sur un DXF en pouces', () => {
        const outer = parse([
            0,
            'LWPOLYLINE',
            5,
            'A',
            70,
            1,
            90,
            4,
            10,
            0,
            20,
            0,
            10,
            6,
            20,
            0,
            10,
            6,
            20,
            6,
            10,
            0,
            20,
            6,
            0,
            'CIRCLE',
            5,
            'B',
            10,
            3,
            20,
            3,
            40,
            2,
        ])
        const host = cutProfile(outer, 25.4)
        const inside = cutProfile(parse([0, 'ARC', 10, 3.5, 20, 3, 40, 1, 50, 340, 51, 10]), 25.4)
        const outside = cutProfile(parse([0, 'LINE', 10, -1, 20, 2, 11, -1, 21, 4]), 25.4)
        expect(host.bounds[2]).toBeCloseTo(152.4, 10)
        expect(profileDistance(host, outside).mm).toBeCloseTo(25.4, 10)
        const hit = profileDistance(host, inside)
        expect(hit.mm).toBeCloseTo(12.7, 10)
        expect(hit.a[0]).toBeCloseTo(127, 10)
        expect(hit.b[0]).toBeCloseTo(114.3, 10)
    })

    it('respecte une POLYLINE ouverte et sa fermeture déjà répétée', () => {
        const vertices = [0, 'VERTEX', 10, 0, 20, 0, 0, 'VERTEX', 10, 10, 20, 0, 0, 'VERTEX', 10, 10, 20, 10]
        const open = parse([0, 'POLYLINE', ...vertices, 0, 'SEQEND'])
        const closed = parse([0, 'POLYLINE', 70, 1, ...vertices, 0, 'VERTEX', 10, 0, 20, 0, 0, 'SEQEND'])
        const probe = circle(5, 5, 1)
        expect(gap(open[0], probe).mm).toBe(4)
        expect(gap(closed[0], probe, 0).mm).toBe(0)
    })

    it('borne les arcs au passage de 0°, aux extrêmes intérieurs et au-delà de 180°', () => {
        expect(cutProfile([arc(2, 1, 5, 270, 90)]).bounds).toEqual([2, -4, 7, 6])
        expect(cutProfile([arc(2, 1, 5, 90, 360)]).bounds).toEqual([-3, -4, 7, 6])
        expect(cutProfile([arc(0, 0, 5, 300, 330)]).bounds[0]).toBeCloseTo(2.5, 10)
        expect(cutProfile([arc(0, 0, 5, -30, 30)]).bounds[2]).toBe(5)
    })

    it('refuse la mesure entière si une seule entité est douteuse ou non prise en charge', () => {
        const good = circle(0, 0, 2)
        const bent = parse([0, 'LWPOLYLINE', 10, 0, 20, 0, 42, -1, 10, 4, 20, 0])
        const bad = parse([0, 'LINE', 10, 0, 20, 'x', 11, 5, 21, 0])
        for (const e of [
            ...bent,
            ...bad,
            null,
            arc(0, 0, 1, 4, 4),
            line(1, 1, 1, 1),
            circle(0, 0, -2),
            line(0, 0, Infinity, 4),
            { type: 'SPLINE' },
            { type: 'ELLIPSE' },
            { type: 'POINT' },
        ]) {
            expect(cutProfile([good, e])).toBeNull()
        }
        expect(cutProfile([])).toBeNull()
        expect(cutProfile([good], 0)).toBeNull()
    })
})

describe('Distance analytique entre les tracés', () => {
    it('distingue les trois côtés du seuil sans arrondir un défaut', () => {
        const e = line(-3, 0, 3, 0)
        const at = (x) => circle(0, 1 + x, 1)
        expect(gap(e, at(1.999999), 2).mm).toBeCloseTo(1.999999, 10)
        expect(gap(e, at(2), 2)).toEqual({ mm: 2, a: [0, 0], b: [0, 2] })
        expect(gap(e, at(2.000001), 2)).toBeNull()
        expect(gap(at(2.000001), e)).toEqual({
            mm: expect.closeTo(2.000001, 10),
            a: [0, expect.closeTo(2.000001, 10)],
            b: [0, 0],
        })
    })

    it('localise les intersections, tangences et contacts même avec une limite nulle', () => {
        const e = line(-5, 0, 5, 0)
        for (const [a, b] of [
            [e, line(1, -3, 2, 4)],
            [e, line(3, 0, 6, 0)],
            [e, line(5, 0, 6, 1)],
            [e, circle(2, 2, 2)],
            [e, arc(0, 0, 2, 170, 190)],
            [circle(0, 0, 5), circle(4, 0, 1)],
            [circle(0, 0, 5), circle(6, 0, 1)],
            [arc(0, 0, 5, 40, 60), arc(6, 0, 5, 120, 140)],
            [arc(0, 0, 5, 0, 90), arc(0, 0, 5, 37, 130)],
        ]) {
            const hit = gap(a, b, 0)
            expect(hit?.mm).toBe(0)
            expect(hit.a).toEqual(hit.b)
        }
    })

    it('ne rejette pas une égalité quand les boîtes sont arrondies en sens opposés', () => {
        const a = circle(70.228, 0, 9.3)
        const b = circle(90.828, 0, 9.3)
        const hit = gap(a, b)
        expect(gap(a, b, hit.mm)).toEqual(hit)
        expect(gap(a, b, hit.mm - 1e-12)).toBeNull()
    })

    it('écarte les intersections hors du secteur angulaire et hors du segment', () => {
        expect(gap(arc(0, 0, 2, 30, 150), line(-5, 0, 5, 0)).mm).toBeCloseTo(1, 10)
        expect(gap(circle(0, 0, 5), line(1, 0, 3, 0)).mm).toBe(2)
        expect(gap(arc(0, 0, 5, 300, 330), circle(-5, 0, 2)).mm).toBeCloseTo(Math.sqrt(75) - 2, 10)
        expect(gap(arc(0, 0, 5, 90, 270), arc(6, 0, 5, -90, 90)).mm).toBe(6)
    })

    it('trouve une normale commune en oblique, dans une cavité ou entre arcs concentriques', () => {
        expect(gap(line(-5, 5, 5, -5), arc(5, 5, 2, 200, 320)).mm).toBeCloseTo(Math.sqrt(50) - 2, 10)
        expect(gap(arc(0, 0, 2, 20, 80), arc(6, 8, 3, 200, 300)).mm).toBeCloseTo(5, 10)
        expect(gap(circle(0, 0, 10), circle(3, 4, 2)).mm).toBeCloseTo(3, 10)
        expect(gap(arc(0, 0, 5, 27, 55), arc(0, 0, 9, 41, 90)).mm).toBeCloseTo(4, 10)
        expect(gap(arc(0, 0, 5, 87, 91), arc(0, 0, 9, 88, 92), 4).mm).toBe(4)
        expect(gap(arc(0, 0, 5, 0, 90), arc(0, 0, 5, 180, 270)).mm).toBeCloseTo(Math.sqrt(50), 10)
    })

    it('retrouve deux arêtes limitantes parmi des centaines, y compris au seuil exact', () => {
        const profile = (y) => cutProfile(Array.from({ length: 256 }, (_, i) => line(i, y(i), i + 1, y(i))))
        const a = profile((i) => (i === 215 ? 19 : 0))
        const b = profile((i) => (i === 216 ? 20 : 100))
        expect(profileDistance(a, b, 1)).toEqual({ mm: 1, a: [216, 19], b: [216, 20] })
        expect(profileDistance(a, b, 0.99999)).toBeNull()
    })
})
