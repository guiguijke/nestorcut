import { fmtLengthValue } from './units.js'
import { storedCentre } from './partPositions.js'
import { meetsCutLimit } from './cutLimit.js'

// Le verdict porte sur les millimètres bruts. La valeur destinée à la lecture
// est une mesure arrondie, jamais une promesse « au moins ».
export function clearanceBadges(report, { t, unit, locale, unitLabel, appliedMm }) {
    const c = report.cutClearance
    const decimals = unit === 'inch' ? 5 : 3
    const length = (mm, d = decimals) => fmtLengthValue(mm, unit, d, locale) + ' ' + unitLabel
    const verified = report.verifyStatus === 'measured' && report.insideSheet === true
        && report.overlapFree === true && !report.duplicatePoses && report.zoneClear !== false
        && report.shapeVerified !== false
    const check = (key, value, target, flag) => {
        const measured = c.status === 'measured' && Number.isFinite(value)
        const under = measured && Number.isFinite(target) && !meetsCutLimit(value, target)
        const ok = under || flag === false ? false
            : measured && verified && flag === true && Number.isFinite(target) ? true : null
        let text = measured ? length(value) : t('report.cut.unknown')
        // Une mesure en défaut peut s'arrondir à la consigne au millième.
        if (under && text === length(target)) text = '< ' + length(target, decimals + 3)
        const parts = [t('report.cut.' + key) + ' ' + text]
        if (Number.isFinite(target)) parts.push(t('report.cut.requested', { value: length(target, decimals + 3) }))
        if (key === 'edge' && Number.isFinite(appliedMm)) parts.push(t('report.edgeApplied', {
            v: fmtLengthValue(appliedMm, unit, decimals, locale), unit: unitLabel,
        }))
        return { ok, label: parts.join(' · ') }
    }
    const badges = [
        c.status === 'measured' && c.gapMm === null
            ? { ok: null, label: t('report.cut.single') }
            : check('gap', c.gapMm, c.requestedMm, report.spacingOk),
        check('edge', c.edgeMm, c.requestedEdgeMm, report.edgeOk),
    ]
    // L'ancienne borne peut inclure le bord, une zone ou la marge de courbe.
    // Elle ne décide pas du statut du fichier.
    if (Number.isFinite(c.calculatedMm)) badges.push({
        ok: null, label: t('report.cut.bound', { value: length(c.calculatedMm) }),
    })
    return badges
}

// Les repères graphiques restent dans le cadre de la tôle. Seules les
// coordonnées à lire suivent le zéro choisi pour le DXF et le CSV.
export function clearanceLocation(c, dxf, { t, origin, unit, locale, unitLabel }) {
    const p = c?.pair
    if (c?.status !== 'measured' || !Number.isFinite(c.gapMm) || !p || !dxf
        || ![p.sheet, p.first, p.second].every(i => Number.isSafeInteger(i) && i > 0) || p.first === p.second
        || ![p.a, p.b].every(v => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite))) return null
    const shift = origin === 'center' ? storedCentre(dxf.center, dxf.box) : [0, 0]
    if (!shift) return null
    const point = v => v.map((n, i) => fmtLengthValue(n - shift[i], unit, unit === 'inch' ? 5 : 3, locale))
    return {
        sheet: p.sheet,
        points: [p.a, p.b],
        label: t('report.cut.pair', { sheet: p.sheet, a: p.first, b: p.second }),
        coordinates: [p.a, p.b].map((v, i) => {
            const [x, y] = point(v)
            return '#' + (i ? p.second : p.first) + ' · X ' + x + ' · Y ' + y + ' ' + unitLabel
        }),
    }
}
