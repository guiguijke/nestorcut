// Commande réellement soumise, conservée avec les fichiers de coupe dans
// IndexedDB. Aucune lecture des fiches du projet pour reconstituer un ancien
// résultat : leurs quantités, voire les fiches elles-mêmes, ont pu changer.
import { getLocalRecord } from './localHydrate'
import { latestLocalResult } from './localResultsStore'
import { altDensityPctOf, reusableOffcutMm2 } from '../utils/resultQuality'

export function currentOrderOwner() {
    try {
        const id = authStore.getters.user?.id
        return id ? String(id) : null
    } catch { return null }
}

/** Un changement d'ordre des fichiers ou des tôles change les identifiants
 * du moteur. Une reprise exige le même ordre ET les mêmes révisions locales. */
export function orderCompatibilityKey({ files, params }) {
    const { maxFill, ...settings } = params
    return JSON.stringify([files.map(f => [f.slug, f.rotations]), settings])
}

function inScope(record, projectSlug, ownerId) {
    const s = record?.orderSnapshot
    return Boolean(ownerId && projectSlug && record?.slug && s?.version === 1
        && s.ownerId === ownerId && s.projectSlug === projectSlug && record.projectSlug === projectSlug
        && s.jobSlug === record.slug && Number.isFinite(record.createdAt)
        && Array.isArray(s.files) && s.files.length && record.alternatives?.length)
}

/** Dernier résultat disponible avant la finition. Ne jamais
 * utiliser une clé de projet seule : plusieurs comptes partagent ce poste. */
export async function previousOrderResult({ projectSlug, jobSlug, ownerId }) {
    if (!projectSlug || !jobSlug || !ownerId || ownerId !== currentOrderOwner()) return null
    const previous = await latestLocalResult(projectSlug, rec =>
        !rec.quotaPending && rec.slug !== jobSlug && inScope(rec, projectSlug, ownerId))
    return ownerId === currentOrderOwner() ? previous : null
}

function completedRecord(job) {
    const rec = job?.localRecord
    if (!job?.isLocal || !['done', 'completed'].includes(job.status)
        || job.slug !== rec?.slug || job.projectSlug !== rec?.projectSlug) return null
    return rec
}

export function latestOrderJob(jobs, projectSlug) {
    const owner = currentOrderOwner()
    let best = null
    for (const job of jobs || []) {
        const rec = completedRecord(job)
        if (!inScope(rec, projectSlug, owner)) continue
        if (!best || rec.createdAt > best.localRecord.createdAt) best = job
    }
    return best
}

function requestFiles({ files, params }) {
    if (!Array.isArray(files)) return []
    const exact = params?.maxFill?.exact === true
    return files.filter(f => f.ratio != null || Number(f.count) > 0).map(f => ({
        slug: f.slug,
        requested: f.ratio == null ? Number(f.count) : null,
        mode: f.ratio == null ? 'fixed' : exact ? 'exact' : 'max',
        ratio: f.ratio == null ? null : Number(f.ratio),
        priority: !exact && f.ratio != null && f.maxFillPriority != null ? Number(f.maxFillPriority) : null,
    }))
}

export function orderResultFields({ fetched, alternatives, projectSlug, jobSlug, ownerId, previous, fileNames }) {
    if (fetched?.mode !== 'client-built' || !projectSlug || !jobSlug || !ownerId
        || ownerId !== currentOrderOwner() || !alternatives?.length) return {}
    const files = requestFiles(fetched).map(f => ({ ...f, name: fileNames?.[f.slug] }))
    if (!files.length || files.some(f => !f.slug || !f.name)
        || new Set(files.map(f => f.slug)).size !== files.length) return {}
    return {
        orderSnapshot: {
            version: 1, ownerId, projectSlug, jobSlug, files,
            compatibilityKey: orderCompatibilityKey(fetched),
            // Un lien seulement. Aucune copie des artefacts du précédent
            // calcul et aucune chaîne de résultats au-delà de la rétention.
            previousSlug: inScope(previous, projectSlug, ownerId) && previous.slug !== jobSlug
                ? previous.slug : null,
        },
    }
}

export function quantityChanged(job, requestBody) {
    if (!latestOrderJob([job], job?.projectSlug)) return false
    let body
    try { body = typeof requestBody === 'string' ? JSON.parse(requestBody) : requestBody } catch { return false }
    if (!Array.isArray(body?.files)) return false
    const before = job.localRecord.orderSnapshot.files
    const after = new Map(requestFiles(body).map(f => [f.slug, f]))
    return before.length !== after.size || before.some(f => {
        const current = after.get(f.slug)
        return !current || f.requested !== current.requested || f.mode !== current.mode
            || f.ratio !== current.ratio || f.priority !== current.priority
    })
}

// Les formes d'un bloc rigide partagent le même numéro de pose sur une
// tôle. Comme sur le PDF, on compte une seule copie par pose, même si les
// composants ont plusieurs contours. Pas d'estimation depuis les quantités.
export function countsByFile(alt, files) {
    const counts = new Map(files.map(f => [f.slug, 0]))
    if (!alt?.layoutCount || alt.svgSlugs?.length !== alt.layoutCount) return null
    for (let i = 0; i < alt.layoutCount; i++) {
        const slugs = alt.svgSlugs[i]
        const poses = alt.svgPoses?.[i]
        if (!Array.isArray(slugs) || !Array.isArray(poses) || slugs.length !== poses.length) return null
        for (let k = 0; k < slugs.length; k++) {
            const slug = slugs[k]
            if (!counts.has(slug)) return null
            if (!Number.isInteger(poses[k])) return null
            if (k > 0 && poses[k] === poses[k - 1]) {
                if (slug !== slugs[k - 1]) return null
                continue
            }
            counts.set(slug, counts.get(slug) + 1)
        }
    }
    return counts
}

function summary(record, index) {
    const alt = record.alternatives[index]
    const files = record.orderSnapshot.files
    const counts = countsByFile(alt, files)
    if (!counts) return null
    const maxFill = alt.report?.maxFill
    const lots = maxFill?.lots ?? null
    const ticked = new Map(maxFill?.fiches?.map(f => [f.slug, f]))
    const rows = new Map()
    let requested = 0, placed = 0, extra = 0, missingFixed = 0
    for (const f of files) {
        const count = counts.get(f.slug)
        const mf = ticked.get(f.slug)
        if (f.mode !== 'fixed' && (mf?.posees !== count || !Number.isInteger(mf.enPlus))) return null
        const surplus = mf?.enPlus ?? 0
        rows.set(f.slug, { ...f, placed: count, extra: surplus })
        requested += f.requested ?? 0
        if (f.mode === 'fixed') missingFixed += Math.max(0, f.requested - count)
        placed += count
        extra += surplus
    }
    // Un surplus d'une autre référence ne compense jamais une pièce manquante.
    const unplaced = Math.max(missingFixed, Number(alt.report?.unplaced) || 0, Number(maxFill?.unplaced) || 0)
    const sheets = alt.layoutCount
    const perSheet = alt.report?.sheets
    const supplyKnown = perSheet?.length === sheets && perSheet.every(s => ['stock', 'new'].includes(s?.supply))
    const newSheets = supplyKnown ? perSheet.filter(s => s.supply === 'new').length : null
    const offcutMm2 = reusableOffcutMm2(alt)
    return { rows, totals: { requested, placed, unplaced, extra, lots, sheets, newSheets, offcutMm2, densityPct: altDensityPctOf(alt) } }
}

/** L'option choisie du nouveau résultat face à la première livrée de
 * l'ancien. La clé est l'identité de la fiche, jamais son nom ni son rang. */
export function compareOrders(job, activeAlt = 0) {
    const owner = currentOrderOwner()
    const current = completedRecord(job)
    if (!inScope(current, job?.projectSlug, owner)) return null
    const slug = current.orderSnapshot.previousSlug
    const previous = slug && getLocalRecord(slug)
    if (!inScope(previous, current.projectSlug, owner) || previous.slug !== slug || current.slug === slug) return null
    const before = summary(previous, 0)
    const after = summary(current, activeAlt)
    if (!before || !after) return null
    const keys = new Set([...after.rows.keys(), ...before.rows.keys()])
    return {
        previousSlug: slug, previousCreatedAt: previous.createdAt,
        previousAltId: 0, previousAltCount: previous.alternatives.length,
        before: before.totals, after: after.totals,
        rows: Array.from(keys, key => ({
            key, name: after.rows.get(key)?.name ?? before.rows.get(key).name,
            before: before.rows.get(key) ?? null, after: after.rows.get(key) ?? null,
        })),
    }
}
