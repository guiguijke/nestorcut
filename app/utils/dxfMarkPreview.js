import { readDxfEntities } from './dxfEntities'

// Only use geometry from the verified DXF, in its final pose. No DXF text,
// layer names or handles enter the SVG. The report counts translated paths
// as parts, so the transformation belongs on the enclosing group.
function trace(e, dot) {
    if (e.type === 'LINE') return 'M' + e.pts.join(' ')
    if (e.type === 'POINT') {
        const [x, y] = e.c
        return `M${x - dot} ${y}h${2 * dot}M${x} ${y - dot}v${2 * dot}`
    }
    if (e.verts) return 'M' + e.verts.map(([x, y]) => x + ' ' + y).join(' ') + (e.closed ? 'Z' : '')
    const [x, y] = e.c, r = e.r
    if (e.type === 'CIRCLE' || Math.abs(e.a1 - e.a0) === 360) {
        return `M${x + r} ${y}A${r} ${r} 0 0 1 ${x - r} ${y}A${r} ${r} 0 0 1 ${x + r} ${y}`
    }
    const at = a => (x + r * Math.cos(a * Math.PI / 180)) + ' ' + (y + r * Math.sin(a * Math.PI / 180))
    const large = ((e.a1 - e.a0) % 360 + 360) % 360 > 180 ? 1 : 0
    return `M${at(e.a0)}A${r} ${r} 0 ${large} 1 ${at(e.a1)}`
}

export function previewSheetMarks(svg, dxf, outputUnit) {
    if (!dxf.markCount || !svg) return svg
    const unit = outputUnit === 'inch' ? 25.4 : 1
    const [width, height] = dxf.box
    const stroke = Math.min(width, height) * 0.003
    const entities = readDxfEntities(dxf.content)
    const paths = [...entities.values()].slice(-dxf.markCount).map(([e]) => trace(e, stroke * 2 / unit))
    const overlay = `<g transform="translate(0 ${height}) scale(${unit} ${-unit})" fill="none" stroke="#984400" stroke-width="${stroke / unit}" stroke-linecap="round"><path d="${paths.join('')}"/></g>`
    return svg.replace('</svg>', overlay + '</svg>')
}
