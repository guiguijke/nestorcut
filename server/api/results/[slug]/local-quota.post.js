import { defineEventHandler } from 'h3'
import { computePolicy } from '~~/app/utils/computePolicy'
import { connectDB } from '~~/server/db/mongo'

// Raisons de livraison dégradée émises par localPool (bestWalkDelivery).
const DEGRADED_CODES = new Set(['merge_failed', 'merge_unavailable'])

/**
 * PR5 (Mode Local productisé) : le navigateur rapporte la FIN d'un nesting
 * local RÉUSSI en ne transmettant que de la COMPTABILITÉ (scalaires) —
 * AUCUNE géométrie ne quitte le navigateur (décision centrale J-077).
 * Les résultats complets (alternatives, placements, artefacts) restent en
 * IndexedDB côté client pour re-lecture/téléchargement hors serveur.
 *
 * Le quota a été consommé à l'enqueue (assertCanNest) ; un succès ne
 * rembourse rien (échec ≠ quota : le refund passe par local-fail).
 *
 * Corps accepté : { placed?, layoutCount?, density? } — tous numériques,
 * bornés ; tout le reste est ignoré. Owner-only, flag-gaté, status
 * awaiting_local uniquement (mêmes règles que local-result).
 */
export default defineEventHandler(async (event) => {
    const userId = event.context?.auth?.userId
    if (!userId) {
        throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })
    }
    const config = useRuntimeConfig(event)
    if (!computePolicy(config.public).compute) {
        throw createError({ statusCode: 404, statusMessage: 'Not found' })
    }

    const slug = getRouterParam(event, 'slug')
    const db = await connectDB()
    const job = await db.collection('nesting_jobs').findOne({
        slug, ownerId: userId, status: { $ne: 'reserving_local' },
    })
    if (!job || job.ownerId !== userId) {
        throw createError({ statusCode: 404, statusMessage: 'Job not found' })
    }
    if (job.status !== 'awaiting_local') {
        throw createError({ statusCode: 409, statusMessage: 'Job is not awaiting local compute' })
    }

    const body = await readBody(event)
    const num = (v, lo, hi) => {
        const n = Number(v)
        return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : null
    }
    const placed = num(body?.placed, 0, 10_000_000)
    // Lot E1 : nombre d'ITEMS demandés (quantité × pièces), connu du seul
    // navigateur pour un projet « cet appareil ». Scalaire borné, jamais de
    // géométrie — même catégorie que `placed`.
    const requested = num(body?.requested, 0, 10_000_000)
    // Lot E2 : constat « pièces plus fines que l'espacement » (le gonflement
    // d'import a pris le repli). Liste BORNÉE de scalaires — slug opaque et
    // rang de pièce, aucune géométrie, même champ que le chemin serveur.
    const thinParts = Array.isArray(body?.thinParts)
        ? body.thinParts
            .slice(0, 50)
            .map((e) => ({
                item: num(e?.item, 0, 10_000_000) ?? 0,
                slug: e?.slug ? String(e.slug).slice(0, 128) : null,
                part: num(e?.part, 0, 100_000) ?? 0,
            }))
            .filter((e) => e.slug)
        : []
    // Vrai nombre de pièces nommées (la liste ci-dessus est bornée à 50) :
    // scalaire borné, jamais inférieur à la liste.
    const thinCount = Math.max(thinParts.length, num(body?.thinCount, 0, 10_000_000) ?? 0)
    // Livraison dégradée (la fusion a échoué, meilleur walk livré sans
    // finition) : code CONNU seulement, jamais de texte libre.
    const degraded = DEGRADED_CODES.has(body?.degraded) ? body.degraded : null
    const layoutCount = num(body?.layoutCount, 0, 10_000)
    const density = num(body?.density, 0, 1)
    // Z3 (vérif 2026-09-05) : leviers d'une solution partielle locale —
    // scalaires bornés uniquement, mêmes règles que local-fail.
    const rawUnfit = body?.unfit
    const unfit = (rawUnfit && typeof rawUnfit === 'object')
        ? {
            reason: String(rawUnfit.reason || 'partial').slice(0, 24),
            ...(num(rawUnfit.unplaced, 0, 10_000_000) != null
                ? { unplaced: num(rawUnfit.unplaced, 0, 10_000_000) } : {}),
            ...(num(rawUnfit.ratio, 0, 100) != null ? { ratio: num(rawUnfit.ratio, 0, 100) } : {}),
            ...(num(rawUnfit.sheetsNeeded, 0, 10_000) != null
                ? { sheetsNeeded: num(rawUnfit.sheetsNeeded, 0, 10_000) } : {}),
            ...(num(rawUnfit.maxPartsAtSpacing, 0, 10_000_000) != null
                ? { maxPartsAtSpacing: num(rawUnfit.maxPartsAtSpacing, 0, 10_000_000) } : {}),
            ...(num(rawUnfit.maxSpacingForFitMm, 0, 10_000) != null
                ? { maxSpacingForFitMm: num(rawUnfit.maxSpacingForFitMm, 0, 10_000) } : {}),
            ...(rawUnfit.maxSpacingZeroFits === true ? { maxSpacingZeroFits: true } : {}),
        }
        : null

    // Écriture CONDITIONNELLE (même règle que local-result / local-fail) : entre
    // la lecture ci-dessus et ici, une annulation, un local-fail ou le balai
    // des jobs périmés peut avoir clos ET remboursé le job — sans le filtre de
    // statut, ce `done` écrasait l'état final et l'utilisateur gardait le
    // résultat ET le remboursement.
    const res = await db.collection('nesting_jobs').updateOne(
        { _id: job._id, slug, ownerId: userId, status: 'awaiting_local' },
        {
            $set: {
                status: 'done',
                // Comptabilité seule — la géométrie reste dans le navigateur.
                placed: placed ?? job.requested ?? 0,
                ...(requested != null ? { requested } : {}),
                ...(thinParts.length ? { thinParts, thinCount } : {}),
                ...(degraded ? { degraded } : {}),
                layoutCount: layoutCount ?? 0,
                density: density ?? null,
                localOnly: true,
                ...(unfit ? { unfit } : {}),
                finishedAt: new Date(),
                update_ts: new Date(),
            },
            $unset: { localSessionRef: '', progress: '', compute: '', localPayload: '', liveLayout: '' },
        },
    )
    if (res.matchedCount !== 1) {
        throw createError({ statusCode: 409, statusMessage: 'Job is not awaiting local compute' })
    }
    return { ok: true }
})
