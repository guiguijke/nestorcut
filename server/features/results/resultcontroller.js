import { connectDB } from "~~/server/db/mongo";

// Champs de nesting_jobs réellement lus par le mapping ci-dessous (donc par
// l'app via le flux SSE). Tout le reste du document (localPayload = instance
// complète en clair, params, files, charge, engineConfig, …) n'est
// plus rapatrié à chaque seconde et par onglet. Ajouter ici tout champ lu
// dans le mapping : server/tests/resultsList.test.js le verrouille.
// Détail chiffré d'un refus « distance au bord » : seuls maxEdgeMm / maxOverhangMm
// (nombres finis, mm) passent ; sinon null.
function edgeDetailOf(detail) {
    if (!detail || typeof detail !== 'object') return null
    const out = {}
    for (const key of ['maxEdgeMm', 'maxOverhangMm']) {
        const n = Number(detail[key])
        if (detail[key] != null && Number.isFinite(n)) out[key] = n
    }
    return Object.keys(out).length ? out : null
}

const RESULT_FIELDS = [
    'slug', 'projectSlug', 'status', 'error', 'layoutCount', 'localOnly', 'localConfig',
    'createdAt', 'purgedAt', 'placed', 'requested', 'discardedAlternatives',
    'information', 'errorCode', 'itemGeometry', 'edgeDetail', 'thinParts', 'thinCount', 'degraded', 'unfit', 'progress', 'liveLayout', 'itemMap', 'compute',
    'dxf_files', 'svg_files',
    'alternatives.alt_id', 'alternatives.seed', 'alternatives.density',
    'alternatives.usedSheetShare', 'alternatives.strategy', 'alternatives.offcut',
    'alternatives.layoutCount', 'alternatives.report',
    'alternatives.svg_files', 'alternatives.dxf_files',
]
const RESULT_PROJECTION = Object.fromEntries(RESULT_FIELDS.map((f) => [f, 1]))

// Les N jobs les plus récents. L'aside n'a pas de pagination : c'est un
// historique récent (le rapport et les téléchargements expirent à 24 h, D-PRV-10)
// — 200 couvre largement l'usage réel tout en bornant le coût du balayage 1 Hz.
// Limite réelle : un job en cours plus ancien que les 200 plus récents du
// compte (ou du projet) n'apparaît plus tant qu'ils existent — cas rare, un
// compte lance peu de jobs simultanés.
export const RESULTS_LIMIT = 200

// Pièces à traits fins envoyées à l'écran par job : la ligne du rapport en
// nomme trois (MAX_CARD_FRAGMENTS, importFindings.js), le reste est un compte.
export const THIN_PARTS_SENT = 3

/**
 * @param {string} userId 
 * @param {string} projectSlug 
 * @returns {Promise<{items: {slug: string, status: string, createdAt: Date, svgs: string[]}[]}>}
 */
export async function getResults(userId, projectSlug) {
    const db = await connectDB();
    // Index : nesting_jobs { ownerId: 1, createdAt: -1 } (scripts/mongo-indexes.*).
    const queueList = await db
        .collection("nesting_jobs")
        .find(
            // Une réservation n'est pas encore un résultat. Exclure avant la limite.
            { ownerId: userId, status: { $ne: 'reserving_local' }, ...(projectSlug && { projectSlug }) },
            { projection: RESULT_PROJECTION, sort: { createdAt: -1 }, limit: RESULTS_LIMIT },
        )
        .toArray();

    const respnoseItems = queueList.map((queueItem) => {
        let status = queueItem.status
        if (queueItem.error || queueItem.status == 'error' || queueItem.status == 'cancelled') {
            status = 'failed'
        }
        let isMultiSheet = queueItem.layoutCount > 1
        let downloadUrl = ''
        let zipDownloadUrl = ''
        if (queueItem.status == 'done') {
            // Local-compute (Phase 2) and legacy jobs may be 'done' without
            // exported files — the light local result shape has no
            // dxf_files/svg_files by design. Guard before indexing: a missing
            // array used to 500 the whole results stream.
            const hasFiles = Array.isArray(queueItem.dxf_files) && queueItem.dxf_files.length > 0
            zipDownloadUrl = hasFiles ? `/api/files/result/zip/${queueItem.slug}` : null
            downloadUrl = !hasFiles ? null : isMultiSheet ? zipDownloadUrl : `/api/files/result/dxf/${queueItem.dxf_files[0]}`
        } else {
            downloadUrl = null
            zipDownloadUrl = null
        }
        return {
            slug: queueItem.slug,
            // Additive: page live/running pickers filter by this so a stale
            // SSE list from project A cannot drive project B's atelier.
            projectSlug: queueItem.projectSlug ?? null,
            status: status,
            // AA2 (vérif L1 2026-09-05) : l'annulation est mapée « failed »
            // ci-dessus — ce drapeau permet à la page projet de réarmer le
            // bouton Nest (resetLastParams) quand le job de SON projet
            // passe annulé, même depuis un autre appareil.
            wasCancelled: queueItem.status === 'cancelled',
            isMultiSheet: isMultiSheet,
            // C05 (lot 3) : job calculé dans le NAVIGATEUR d'un autre
            // appareil — la géométrie n'existe nulle part ailleurs ; l'UI
            // affiche « calculé sur un autre appareil » au lieu d'un
            // téléchargement vide.
            localOnly: Boolean(queueItem.localOnly),
            // Job d'un projet « cet appareil » (`localConfig` n'existe que là) : en
            // échec, `localOnly` n'est pas posé et « réessayez en mode serveur »
            // serait impossible à suivre.
            projectLocal: Boolean(queueItem.localConfig),
            createdAt: queueItem.createdAt,
            // Purge 24 h (D-PRV-10) : posé quand les blobs résultats ont été
            // supprimés — l'UI masque les téléchargements (le rapport reste).
            purgedAt: queueItem.purgedAt ?? null,
            placed: queueItem.placed || 0,
            requested: queueItem.requested || 0,
            // AB2 (L2-bis) : diagnostics des options écartées au filet
            // final — badge replié côté UI, jamais une erreur produit.
            discardedCount: Array.isArray(queueItem.discardedAlternatives)
                ? queueItem.discardedAlternatives.length
                : 0,
            // Specific failure reason written by the worker (e.g. which part
            // does not fit the sheet); null for legacy jobs.
            information: queueItem.information ?? null,
            // Catégorie d'échec d'un calcul navigateur (liste fermée, local-fail) :
            // le bandeau rejoue le message du direct après un rechargement.
            errorCode: queueItem.errorCode ?? null,
            // Pièce nommée par un refus du moteur ({ slug, part } 0-based, posé par
            // local-fail et par le worker) : le bandeau retrouve le nom du fichier
            // et le rang après un rechargement. Null sur les jobs sans refus nommé.
            itemGeometry: queueItem.itemGeometry ?? null,
            // Refus « distance au bord » du worker (job « Nos serveurs ») : les
            // chiffres de la phrase, deux nombres en mm et rien d'autre.
            edgeDetail: edgeDetailOf(queueItem.edgeDetail),
            // Constat « pièces à traits fins » (local-quota ou worker) : liste
            // bornée {item, slug, part, name?} et vrai nombre de pièces nommées.
            // Le rapport ne nomme que trois pièces puis « et N autres » : on
            // n'envoie que ce qu'il affiche (ce flux part à chaque changement).
            thinParts: Array.isArray(queueItem.thinParts)
                ? queueItem.thinParts.slice(0, THIN_PARTS_SENT)
                : null,
            thinCount: Array.isArray(queueItem.thinParts)
                ? Math.max(queueItem.thinParts.length, Math.trunc(Number(queueItem.thinCount)) || 0)
                : null,
            // Livraison dégradée d'un calcul navigateur (code de liste fermée,
            // posé par local-quota) : la carte le dit, après rechargement aussi.
            degraded: queueItem.degraded ?? null,
            // Plan 2026-09-05 §1.2b/§1.2c + Z3 (vérif 2026-09-05) : verdict
            // structuré {reason: 'capacity'|'strip'|'partial', leviers} —
            // alimente le bandeau du modal (unfit) et les leviers d'une
            // solution partielle. Null sur les jobs antérieurs.
            unfit: queueItem.unfit ?? null,
            downloadUrl: downloadUrl,
            zipDownloadUrl: zipDownloadUrl,
            isInProgress: queueItem.status === 'processing' || queueItem.status === 'pending' || queueItem.status === 'awaiting_local',
            // Live progress written by the worker ({stage, label, done, total}),
            // null once the job finishes (field is unset on completion).
            progress: queueItem.progress ?? null,
            // Live layout snapshot streamed by the engine (visualizer):
            // {stage, worker, feasible, sheets, isSpp, items, ...}, unset on completion.
            liveLayout: queueItem.liveLayout ?? null,
            // Engine item id -> {slug, part} map for the visualizer.
            itemMap: queueItem.itemMap ?? null,
            // Effective compute profile while the job runs ({vcores, workers,
            // directions}), written by the worker, unset on completion.
            compute: queueItem.compute ?? null,
            svgs: (queueItem.svg_files || []).map((file) => "/api/files/result/svg/" + file),
            dxfs: (queueItem.dxf_files || []).map((file) => "/api/files/result/dxf/" + file),
            // Alternative layouts (best first); empty for jobs run before
            // the feature existed — dxfs/svgs above stay the canonical ones.
            alternatives: (queueItem.alternatives || []).map((alt) => ({
                altId: alt.alt_id,
                seed: alt.seed != null ? alt.seed.toString() : null,
                density: alt.density,
                // Share of sheet actually consumed (used bbox / sheet area,
                // lower = better): rewards compaction, which the solver
                // density cannot see. Null on legacy jobs.
                usedSheetShare: alt.usedSheetShare ?? null,
                // Layout philosophy of this option (compact / max offcut /
                // balanced) — each alternative is genuinely different.
                strategy: alt.strategy ?? null,
                // Largest clean rectangular offcut ({width, height, area}).
                offcut: alt.offcut ?? null,
                layoutCount: alt.layoutCount,
                // Nesting report (measured verification + engine stats).
                report: alt.report ?? null,
                svgs: (alt.svg_files || []).map((file) => "/api/files/result/svg/" + file),
                dxfs: (alt.dxf_files || []).map((file) => "/api/files/result/dxf/" + file),
            })),
        }
    })

    return {
        items: respnoseItems.filter((item) => item),
    };
}
