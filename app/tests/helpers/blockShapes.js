/**
 * Formes de synthèse des tests des blocs (remplissage maximum, trous remplis
 * par blocs). Carré 100 x 100 centré sur l'origine à trou rond, éventail de
 * 90 degrés. Aucun dessin de client.
 */
export const circle = (cx, cy, r, n = 64) => {
    const pts = []
    for (let i = 0; i < n; i++) {
        const a = (2 * Math.PI * i) / n
        pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)])
    }
    pts.push([...pts[0]])
    return pts
}

export const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]
export const centered = (w, h) => rect(-w / 2, -h / 2, w / 2, h / 2)

/** Éventail : secteur de 90 degrés, rayon 28, sommet en (0 ; 2,8284). */
export const fanRing = (r = 28, n = 16) => {
    const apex = [0, 2.8284]
    const pts = [apex]
    for (let i = 0; i <= n; i++) {
        const a = Math.PI / 4 + (Math.PI / 2) * (i / n)
        pts.push([apex[0] + r * Math.cos(a), apex[1] + r * Math.sin(a)])
    }
    pts.push([...apex])
    return pts
}

/** Anneau déplacé de (dx ; dy) : le même dessin dans un autre repère. */
export const moved = (ring, dx, dy) => ring.map(([x, y]) => [x + dx, y + dy])
/** L'éventail de `fanRing`, sommet en (x ; y). */
export const fanApexAt = (x, y, r = 28) => moved(fanRing(r), x, y - 2.8284)

export const file = (slug, count, coordinates, extra = {}, holes = []) => ({
    slug, name: `${slug}.dxf`, count, rotations: [0, 90, 180, 270], parts: [{ coordinates, holes, handles: ['1'] }], ...extra,
})

/** Pièce à trou : carré 100 x 100 centré, trou rond de rayon `r`. */
export const holedSquare = (slug, count, extra = {}, r = 35) => file(slug, count, centered(100, 100), extra, [circle(0, 0, r)])
export const fan = (slug, count, extra = {}) => file(slug, count, fanRing(), extra)
export const square = (slug, count, side, extra = {}) => file(slug, count, centered(side, side), extra)

export const openHoles = async (coords) => ({ ring: coords })
export const S1000 = [{ width: 1000, height: 2000, count: 1 }]
