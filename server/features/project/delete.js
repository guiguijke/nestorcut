// Imports RELATIFS (pas d'alias ~~/) : même discipline que
// server/features/purge/sweep.js — le code métier chargé hors du pipeline
// Nitro (tests, plugins au boot) ne résout pas les alias.
import { createError } from 'h3'
import { connectDB, getBucket } from '../../db/mongo'
import logger from '../../utils/logger'
import { logRef } from '../../utils/logRef'
import { resumeLocalRefunds } from '../../utils/localQuotaRefund'
import { resumeLocalReservations } from '../../utils/localQuotaReservation'

/**
 * Suppression d'un projet et de toutes ses données (cascade), déclenchée
 * par le propriétaire. Immédiate et irréversible.
 *
 * Garde-fous :
 * - 404 si le projet n'existe pas OU appartient à un autre utilisateur —
 *   l'existence d'un projet étranger n'est jamais révélée ;
 * - 403 si le projet est un démo (isDemo) — vitrine en lecture seule,
 *   jamais supprimable ;
 * - 409 `jobs_in_progress` si une réservation ou un calcul est encore actif,
 *   ou si une restitution reste à confirmer après reprise.
 *
 * Cascade (chaque volume compté et journalisé) :
 * 1. blobs résultats de tous les jobs (dxf_files + svg_files, canonical et
 *    alternatives) dans les buckets résultats du domaine ;
 * 2. blobs sources (nom = slug du fichier) dans le bucket d'upload du
 *    domaine ET dans validDxf (copie canonique mm) ;
 * 3. previews (svgFileSlug) dans userDxfFilesSvg ;
 * 4. docs fichiers, 5. docs jobs, 6. doc projet (EN DERNIER — un retry
 *    après échec partiel doit pouvoir rejouer la cascade).
 *
 * Les blobs vault (metadata.enc) sont supprimés comme les autres : le
 * crypto-shredding n'a pas besoin de la DEK. Un blob manquant ou un delete
 * GridFS en échec n'interrompt PAS la cascade (warn + on continue, miroir
 * du sweeper purge — le filet de sécurité 24 h attrape les reliquats), donc
 * la route est idempotente : un rappel sur un projet déjà supprimé = 404.
 *
 * Projet `local: true` (J-090) : aucun fichier côté serveur — les étapes
 * blobs/fichiers trouvent simplement des collections vides ; les résultats
 * locaux vivent dans IndexedDB et sont purgés par le frontend.
 *
 * @param {object} domain entrée DOMAINS (server/core/domains.js)
 * @param {string} userId propriétaire (déjà authentifié par la route)
 * @param {string} slug slug du projet
 * @returns {Promise<{files: number, jobs: number, blobs: number}>}
 */

const ACTIVE_JOB_STATUSES = ['pending', 'processing', 'awaiting_local', 'reserving_local']

// Buckets résultats (hors registry domains.js) : le bucket DXF est par
// domaine, le bucket SVG est partagé — miroir de features/purge/sweep.js.
const RESULT_DXF_BUCKET = { bin: 'nestDxf' }
const RESULT_SVG_BUCKET = 'nestSvg'
// Copie canonique mm et previews : partagées par les deux domaines.
const VALID_DXF_BUCKET = 'validDxf'
const PREVIEW_BUCKET = 'userDxfFilesSvg'

/** Tous les noms de blobs résultats d'un job (canonical + alternatives). */
function jobBlobNames(job) {
    const alts = Array.isArray(job.alternatives) ? job.alternatives : []
    return {
        dxfs: [...(job.dxf_files || []), ...alts.flatMap((a) => a?.dxf_files || [])],
        svgs: [...(job.svg_files || []), ...alts.flatMap((a) => a?.svg_files || [])],
    }
}

/**
 * Les blobs GridFS n'ont pas de projectSlug. On ne supprime que les
 * versions du propriétaire pour chaque nom issu de ses documents.
 * Un échec (blob déjà parti, erreur GridFS) est journalisé et n'interrompt
 * pas la cascade.
 */
async function deleteBlobsByName(bucketName, names, userId, counters) {
    if (!names.size) return
    const bucket = await getBucket(bucketName)
    for (const filename of names) {
        if (typeof filename !== 'string' || !filename) continue
        let docs
        try {
            docs = await bucket.find({ filename, 'metadata.ownerId': userId }).toArray()
        } catch (err) {
            logger.warn(`project delete: list ${bucketName}/${filename} failed: ${err?.message || err}`)
            continue
        }
        for (const doc of docs) {
            try {
                await bucket.delete(doc._id)
                counters.blobs++
            } catch (err) {
                logger.warn(`project delete: blob ${bucketName}/${filename} skip: ${err?.message || err}`)
            }
        }
    }
}

export async function deleteProjectCascade(domain, userId, slug) {
    const resultDxfBucket = RESULT_DXF_BUCKET[domain.id]
    if (!resultDxfBucket) {
        throw new Error(`deleteProjectCascade: unknown domain '${domain.id}'`)
    }

    const db = await connectDB()

    // 404 pour inexistant ET pour projet étranger — jamais révéler
    // l'existence. La démo partagée (ownerId technique) tombe donc en 404
    // pour tout utilisateur ; un doc isDemo possédé tombe en 403 ci-dessous.
    const project = await db.collection(domain.projectsCollection).findOne({ slug, ownerId: userId })
    if (!project) {
        throw createError({ statusCode: 404, statusMessage: `${domain.projectLabel} not found` })
    }
    if (project.isDemo) {
        throw createError({ statusCode: 403, statusMessage: 'Demo project cannot be deleted' })
    }

    const scope = { [domain.projectSlugField]: slug, ownerId: userId }
    const jobCollection = db.collection(domain.jobsCollection)
    // Une réservation orpheline ou un job terminal peut porter la seule preuve
    // d'un crédit dû. Après les reprises bornées, tester les états ensemble :
    // un calcul actif peut devenir remboursable pendant la vérification.
    const pending = { 'charge.refundPending': true }
    if (await jobCollection.findOne({ ...scope, ...pending })) {
        await resumeLocalReservations(db, userId)
        await resumeLocalRefunds(db, userId)
    }
    const blocked = () => createError({ statusCode: 409, statusMessage: 'jobs_in_progress' })
    if (await jobCollection.findOne({
        ...scope,
        $or: [{ status: { $in: ACTIVE_JOB_STATUSES } }, pending],
    })) throw blocked()

    const counters = { files: 0, jobs: 0, blobs: 0 }

    // 1. Blobs résultats de tous les jobs du projet.
    const jobs = await jobCollection.find(scope).toArray()
    const resultDxfNames = new Set()
    const resultSvgNames = new Set()
    for (const job of jobs) {
        const { dxfs, svgs } = jobBlobNames(job)
        for (const n of dxfs) resultDxfNames.add(n)
        for (const n of svgs) resultSvgNames.add(n)
    }
    await deleteBlobsByName(resultDxfBucket, resultDxfNames, userId, counters)
    await deleteBlobsByName(RESULT_SVG_BUCKET, resultSvgNames, userId, counters)

    // 2 + 3. Sources (upload + copie canonique mm) et previews.
    const files = await db
        .collection(domain.filesCollection)
        .find(scope)
        .toArray()
    for (const file of files) {
        await deleteBlobsByName(domain.dxfBucket, new Set([file.slug]), userId, counters)
        await deleteBlobsByName(VALID_DXF_BUCKET, new Set([file.slug]), userId, counters)
        if (file.svgFileSlug) {
            await deleteBlobsByName(PREVIEW_BUCKET, new Set([file.svgFileSlug]), userId, counters)
        }
    }

    // 4-6. Documents : fichiers, jobs, puis le projet EN DERNIER (tout
    // l'amont le référence ; un retry rejoue une cascade déjà vide).
    const filesResult = await db
        .collection(domain.filesCollection)
        .deleteMany(scope)
    // La cascade n'est pas transactionnelle. Même un job apparu pendant
    // l'effacement des blobs garde sa preuve et son projet pour la reprise.
    const jobsResult = await jobCollection.deleteMany({
        ...scope,
        'charge.refundPending': { $ne: true },
        $and: ACTIVE_JOB_STATUSES.map(status => ({ status: { $ne: status } })),
    })
    if (await jobCollection.findOne(scope)) throw blocked()
    await db.collection(domain.projectsCollection).deleteOne({ slug, ownerId: userId })
    counters.files = filesResult.deletedCount
    counters.jobs = jobsResult.deletedCount

    logger.info(`Project deleted: ${domain.id}/${slug} (user ${logRef(userId)})`, { ...counters })
    return counters
}
