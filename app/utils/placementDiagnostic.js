import { EDGE_FIT_SLACK_MM } from './partSheetFit.js'

// Même tolérance que partFitsAnySheet. Une boîte à la cote exacte peut
// passer le précontrôle sans laisser de domaine de recherche au moteur.
const EPS = 1e-6
const room = fit => Math.min(fit.slackWidth, fit.slackHeight)
const deficit = fit => fit.missingWidth + fit.missingHeight

/** Points à projeter, uniquement après un refus. Le moteur peut rogner
 * un sommet à la simplification ou élargir le dessin pour une amorce.
 * La boîte doit donc contenir À LA FOIS le contour préparé et les
 * enveloppes des contours de coupe originaux dans le même repère. */
export function diagnosticPoints(item) {
    const source = item.blockParts?.flatMap(p => p.ringHull ?? p.coords) ?? item.ringHull
    return source?.length ? item.coords.concat(source) : item.coords
}

/** Après un refus seulement. Toutes les cotes sont
 * en mm dans le repère physique, pas dans la tôle décalée du moteur.
 * La seule vérification est celle d'une pièce sur une tôle vide.
 * Aucun contour, nom de fichier ou octet source n'entre dans le résultat. */
export function placementDiagnostic(item, target, sheets, { space, edge, margin }, rotatedBBoxSize) {
    if (!target?.slug || target.slug !== item?.file_slug || !Number.isInteger(target.part)
        || target.part < 0 || !Array.isArray(item.coords) || item.coords.length < 3
        || !Array.isArray(sheets) || ![space, edge, margin].every(Number.isFinite)
        || space < 0 || margin < 0) return null

    const stock = sheets.map((s, sheet) => ({ sheet, ...s })).filter(s => s.count > 0)
    if (!stock.length || stock.some(s => !Number.isFinite(s.width) || s.width <= 0
        || !Number.isFinite(s.height) || s.height <= 0)) return null

    const rotations = item.rotations?.length ? item.rotations.map(Number) : [0]
    if (!rotations.every(Number.isFinite)) return null
    const points = diagnosticPoints(item)
    // Maximiser le jeu sur l'axe le plus contraint. À égalité, minimiser
    // le déficit cumulé et conserver l'ordre de préférence de l'atelier.
    function bestFit(angles, pool) {
        let best = null
        for (const angle of angles) {
            const [width, height] = rotatedBBoxSize(points, angle)
            const minWidth = width + 2 * (edge + margin)
            const minHeight = height + 2 * (edge + margin)
            if (![width, height, minWidth, minHeight].every(v => Number.isFinite(v) && v > 0)) return null
            for (const { sheet, width: sheetWidth, height: sheetHeight } of pool) {
                const slackWidth = sheetWidth - minWidth
                const slackHeight = sheetHeight - minHeight
                const fit = {
                    sheet, sheetWidth, sheetHeight, angle, width, height, minWidth, minHeight,
                    slackWidth, slackHeight,
                    missingWidth: slackWidth < -EPS ? -slackWidth : 0,
                    missingHeight: slackHeight < -EPS ? -slackHeight : 0,
                }
                if (!best || room(fit) > room(best) + EPS
                    || (Math.abs(room(fit) - room(best)) <= EPS && deficit(fit) < deficit(best))) best = fit
            }
        }
        return best
    }

    // Pour un stock mixte, seules les tôles rectangulaires permettent de
    // vérifier une rotation. Ne pas perdre cette option à cause d'une chute.
    const rectangles = stock.filter(s => !s.shaped)
    const rect = bestFit(rotations, rectangles)
    let alternative = null
    if (rect && edge >= 0) {
        // À 180° près, une boîte rectangulaire a les mêmes dimensions.
        const extra = [90, 0, 45, 135].filter(a => !rotations.some(r => (r - a) % 180 === 0))
        const candidate = bestFit(extra, rectangles)
        if (candidate && room(candidate) > 2 * EDGE_FIT_SLACK_MM + EPS
            && room(candidate) > room(rect) + EPS) alternative = candidate
    }
    const best = alternative || (rect && !deficit(rect)) || rectangles.length === stock.length
        ? rect : bestFit(rotations, stock)
    if (!best) return null
    const kind = sheets[best.sheet].shaped ? 'shape' : deficit(best) > 0 ? 'too_large'
        : room(best) <= 2 * EDGE_FIT_SLACK_MM + EPS ? 'tight' : 'search'
    return {
        kind, slug: target.slug, part: target.part, block: Boolean(item.block),
        space, edge, margin, ...best, alternative,
    }
}
