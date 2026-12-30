import { defineEventHandler } from 'h3'
import { computePolicy } from '~~/app/utils/computePolicy'
import { connectDB } from '~~/server/db/mongo'

/**
 * Phase 2 (flag-gated QA): the exact engine payload (problem + instance +
 * engineConfig) the Python worker PREPARED for a local (browser) job. The
 * client fetches it once, runs the WASM engine on it, then POSTs the result
 * back to local-result. Only geometry the account could already see (owner,
 * or shared demo) — nothing more.
 *
 * J-090 : pour un projet « 100 % privé » (job.localConfig présent), le
 * payload moteur est ASSEMBLÉ PAR LE NAVIGATEUR (géométrie en IndexedDB) —
 * cette route ne sert alors QUE des métadonnées : params du job (tôles,
 * espacement, options), identifiants opaques + comptes/rotations, et le
 * profil compute imposé serveur. Aucune géométrie ni nom de fichier.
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
    const job = await db.collection('nesting_jobs').findOne(
        { slug, ownerId: userId, status: { $ne: 'reserving_local' } },
        { projection: { _id: 1, ownerId: 1, projectSlug: 1, status: 1, localPayload: 1, localConfig: 1, files: 1, params: 1 } }
    )
    // Owner-only, demo included (same rule as local-result/local-fail).
    if (!job || job.ownerId !== userId) {
        throw createError({ statusCode: 404, statusMessage: 'Job not found' })
    }
    if (job.status !== 'awaiting_local') {
        throw createError({ statusCode: 409, statusMessage: 'Job is not awaiting local compute' })
    }
    // Le navigateur traite un 409 comme une commande déjà close. Sans
    // données de calcul, il doit signaler l'échec via local-fail avant
    // toute prise pour permettre la restitution du quota.
    if (!job.localConfig && !job.localPayload) {
        throw createError({ statusCode: 422, statusMessage: 'local_payload_missing' })
    }
    // N'envoyer le travail que si la prise a précédé l'expiration ou
    // l'annulation. Le slug seul ne désigne pas un document unique.
    const claimed = await db.collection('nesting_jobs').updateOne(
        { _id: job._id, slug, ownerId: userId, status: 'awaiting_local' },
        { $set: { takenAt: new Date() } },
    )
    if (claimed.matchedCount !== 1) {
        throw createError({ statusCode: 409, statusMessage: 'Job is not awaiting local compute' })
    }

    // J-090 — voie 100 % client : métadonnées + profil imposé, zéro géométrie.
    if (job.localConfig) {
        const p = job.params || {}
        return {
            mode: 'client-built',
            files: (job.files || []).map((f) => ({
                slug: f.slug,
                count: f.count || 0,
                rotations: f.rotations || null,
                // Remplissage maximum : proportion de la fiche cochée, clé
                // présente seulement si le job la porte.
                ...(Number.isInteger(f.ratio) ? { ratio: f.ratio } : {}),
                ...(f.ratio != null && Number.isInteger(f.maxFillPriority) ? { maxFillPriority: f.maxFillPriority } : {}),
            })),
            params: {
                // Liste blanche : dimensions, stock, quantité illimitée et, pour
                // une tôle importée, son identifiant opaque (chaîne courte).
                // Jamais un nom, jamais une forme, même si un document plus ancien
                // en portait.
                sheets: Array.isArray(p.sheets)
                    ? p.sheets.map((s) => ({
                        width: s?.width,
                        height: s?.height,
                        count: s?.count,
                        ...(typeof s?.shapeId === 'string' && s.shapeId.length <= 64
                            ? { shapeId: s.shapeId }
                            : {}),
                        // Clé présente seulement si le job la porte.
                        ...(s?.unlimited === true ? { unlimited: true } : {}),
                    }))
                    : null,
                width: p.width ?? null,
                height: p.height ?? null,
                sheetCount: p.sheetCount ?? null,
                space: p.space ?? 0,
                // Distance au bord (mm) : clé présente seulement si le job la porte.
                ...(typeof p.edgeDistance === 'number' && Number.isFinite(p.edgeDistance)
                    ? { edgeDistance: p.edgeDistance }
                    : {}),
                fillHoles: p.fillHoles !== false,
                addOutShape: Boolean(p.addOutShape),
                outputUnit: p.outputUnit || 'mm',
                directions: p.directions || ['left'],
                alternativesCount: p.alternativesCount || (Array.isArray(p.directions) ? p.directions.length : 1),
                // Remplissage maximum : clé présente seulement si le job la porte.
                ...(typeof p.maxFill?.exact === 'boolean' ? { maxFill: { exact: p.maxFill.exact } } : {}),
            },
            localConfig: job.localConfig,
        }
    }

    const payload = job.localPayload
    // Seed Mongo = BSON Int64: serialize toString(), otherwise the JSON
    // shows {low, high, unsigned} (AGENTS.md #16).
    return {
        ...payload,
        engineConfig: {
            ...payload.engineConfig,
            prng_seed: String(payload.engineConfig?.prng_seed ?? '0'),
        },
    }
})
