/**
 * J-082 : hydratation des jobs locaux — l'UI (cartes, modal, vue live) lit
 * le job SERVEUR pour la liste/statut, et les artefacts depuis IndexedDB
 * pour les jobs `localOnly` (géométrie jamais servie par le serveur, J-077).
 * Les URLs servies sont des data:/blob: URLs construites depuis le record —
 * aucune requête géométrie sortante.
 */
import { confirmLocalResult, discardUnconfirmedResult, listLocalResults, readLocalResults } from './localResultsStore'
import { isLocalComputeEnabled } from './localCompute'
import { verifyStoredCircles } from '../utils/circleVerification.js'
import { unsafeStoredCut } from '../utils/storedCutSafety.js'

/** Cache par session : slug → record. Les artefacts sont lourds, ne relire
 * que les clés manquantes à la publication depuis un autre onglet. */
let recordsBySlug = null
let loadPromise = null
let lastRead = 0

export async function loadLocalRecords(force = false) {
    if (recordsBySlug && !force) return recordsBySlug
    if (loadPromise) return loadPromise
    // Pendant un rechargement, ne plus servir les anciennes copies.
    recordsBySlug = null
    return readRecords(true)
}

function readRecords(canRetry) {
    const id = ++lastRead
    const owner = viewerId()
    const pending = listLocalResults()
        .catch(() => null) // Une panne ne prouve pas que le store est vide.
        .then((records) => {
            // Une sauvegarde a pu invalider cette lecture pendant la transaction.
            // Une lecture plus récente prime, même si elle a déjà échoué.
            if (pending !== loadPromise) {
                if (loadPromise || recordsBySlug) return loadPromise || recordsBySlug
                if (canRetry && records != null && id === lastRead && owner === viewerId()) return readRecords(false)
                return {}
            }
            loadPromise = null
            if (records == null) return {}
            const map = {}
            for (const r of records) {
                if (r?.slug) map[r.slug] = r
            }
            recordsBySlug = map
            return map
        })
    loadPromise = pending
    return pending
}

/** Force un rechargement au prochain appel (nouveau solve terminé). */
export function invalidateLocalRecords() {
    loadPromise = null
    recordsBySlug = null
}

export function getLocalRecord(slug) {
    return recordsBySlug?.[slug] || null
}

/** SVG texte → data URI (aperçus <img> sans blob à révoquer). */
export function svgToDataUri(svg) {
    return `data:image/svg+xml,${encodeURIComponent(svg).replace(/'/g, '%27').replace(/"/g, '%22')}`
}

/** Handles DXF uniques (hex). ezdxf réassigne à chaque copie ; notre writer
 * historique répétait le handle source — dxf-viewer indexe par handle et
 * peut lever sur un gros job (100+ copies).
 * H1 (2026-09-14) : parcours PAR PAIRES — un DXF est une suite alternée
 * stricte (indice pair = code de groupe, impair = valeur, la même
 * convention que le DxfArrayScanner de dxf-viewer). Seule une ligne de
 * CODE « 5 » désigne un handle : ligne à ligne, une VALEUR « 5 » (couleur
 * 62, degré 71, drapeau 70…) faisait réécrire la ligne SUIVANTE — le
 * « 0 » de l'ENDTAB de la table LAYER devenait « 1 » et l'analyseur de
 * dxf-viewer bouclait à l'infini sur le fil principal (page figée). */
export function uniquifyDxfHandles(dxf) {
    if (typeof dxf !== 'string' || !dxf) return dxf
    const lines = dxf.split(/\r\n|\r|\n/)
    let n = 1
    for (let i = 0; i + 1 < lines.length; i += 2) {
        if (lines[i].trim() === '5') {
            lines[i + 1] = (n++).toString(16).toUpperCase()
        }
    }
    return lines.join('\n')
}

/** Contenu DXF → blob: URL (DxfViewerComponent fetch l'URL). Les URLs sont
 * créées paresseusement et mises en cache — R-8 (audit 2026-08-31 §R-7) :
 * le cache était NON BORNÉ et indexé par le TEXTE DXF complet (clé de
 * plusieurs Mo retenue pour toute la session, blob jamais révoqué). Cap
 * LRU : l'entrée la moins récemment utilisée est révoquée — une URL
 * réutilisée ensuite est recréée proprement (nouvelle entrée, nouveau
 * blob), le seul effet visible est un re-fetch du viewer. */
const BLOB_URL_MAX = 24
const blobUrls = new Map()
export function dxfToBlobUrl(content) {
    const text = uniquifyDxfHandles(typeof content === 'string' ? content : String(content || ''))
    if (blobUrls.has(text)) {
        // Réutilisation = plus récent (ordre LRU par insertion).
        const url = blobUrls.get(text)
        blobUrls.delete(text)
        blobUrls.set(text, url)
        return url
    }
    const url = URL.createObjectURL(new Blob([text], { type: 'application/dxf' }))
    blobUrls.set(text, url)
    while (blobUrls.size > BLOB_URL_MAX) {
        const [evictText, evictUrl] = blobUrls.entries().next().value
        blobUrls.delete(evictText)
        try {
            URL.revokeObjectURL(evictUrl)
        } catch {
            // déjà révoquée — sans conséquence
        }
    }
    return url
}

// local-quota publie ensemble le statut et le marqueur localOnly. projectLocal
// décrit seulement le projet, y compris pendant le calcul ou après un refus.
function published(item) {
    return item?.localOnly === true && (item.status === 'done' || item.status === 'completed')
        && !item.wasCancelled && !item.purgedAt && Boolean(item.slug)
}

function rejected(item) {
    return item?.localOnly === false && !item.isInProgress && Boolean(item.slug && item.projectSlug)
        && ['failed', 'error', 'cancelled'].includes(item.status)
}

function viewerId() {
    const id = typeof authStore !== 'undefined' && authStore.getters.user?.id
    return id ? String(id) : null
}

function scopedRecord(item, record = getLocalRecord(item.slug)) {
    if (!record || record.slug !== item.slug || (record.projectSlug ?? null) !== (item.projectSlug ?? null)) return null
    // Le flux est filtré par compte côté serveur. Les anciens enregistrements
    // locaux n'ont pas d'instantané. Quand il existe, vérifier les trois clés.
    const owner = viewerId()
    if (!owner || (item.ownerId != null && item.ownerId !== owner)
        || (record.ownerId != null && record.ownerId !== owner)) return null
    const snapshot = record.orderSnapshot
    if (snapshot && (snapshot.ownerId !== owner || snapshot.jobSlug !== item.slug
        || snapshot.projectSlug !== item.projectSlug)) return null
    return record
}

/**
 * Fusionne un item de la liste SSE avec son record IndexedDB quand il existe
 * (job `localOnly`). Renvoie l'item inchangé sinon. Forme produite = celle
 * de resultcontroller.js, avec en plus `isLocal` et le record.
 */
export function hydrateLocalItem(item, record = null) {
    if (!item) return item
    // Une copie explicite vient du rapport déjà ouvert et vérifié.
    const rec = record ?? (published(item) ? scopedRecord(item) : null)
    // Hydratable seulement si le record porte de vraies alternatives — un
    // vieux record v1 (sans artefacts) laisse le job serveur faire foi.
    if (!rec || !Array.isArray(rec.alternatives) || !rec.alternatives.length) return item
    const alternatives = rec.alternatives.map((alt) => unsafeStoredCut(alt) ? {
        // Keep the option selectable so the user sees the warning, but
        // neither issue a blob URL nor display an obsolete green report.
        altId: alt.altId ?? 0, strategy: alt.strategy ?? null, unsafeCut: true,
        layoutCount: alt.layoutCount ?? 0, report: null, dxfs: [], svgs: [], jobs: [], hasPositions: false,
    } : ({
        altId: alt.altId ?? 0,
        seed: alt.seed != null ? String(alt.seed) : null,
        density: alt.density ?? null,
        usedSheetShare: alt.usedSheetShare ?? null,
        strategy: alt.strategy ?? null,
        offcut: alt.offcut ?? null,
        layoutCount: alt.layoutCount ?? 0,
        report: verifyStoredCircles(alt),
        svgs: (alt.svgs || []).filter((s) => typeof s === 'string').map(svgToDataUri),
        dxfs: (alt.dxfs || []).filter((d) => d?.content).map((d) => dxfToBlobUrl(d.content)),
        // Lot J4 — les `.job` SheetCam. Cette liste est une LISTE BLANCHE :
        // un champ absent d'ici est invisible pour l'UI, même s'il est dans
        // le record. C'est ce qui rendait le bouton « Télécharger le .job »
        // introuvable alors que les fichiers étaient bien produits et
        // persistés (défaut trouvé par le harnais navigateur).
        // Seuls les NOMS voyagent : les octets restent dans `localRecord`,
        // que `downloadLocalJob` lit directement — inutile de les recopier.
        jobs: (alt.jobs || []).filter((j) => j?.bytes).map((j) => ({ fileName: j.fileName })),
        ...(alt.sheetcamJobError ? { sheetcamJobError: alt.sheetcamJobError } : {}),
        // Lot positions : l'écran sait SEULEMENT qu'elles existent (un
        // booléen) ; les lignes se lisent dans `localRecord` au clic. Absent
        // d'un record d'avant : pas de bouton « Positions (CSV) ».
        hasPositions: Array.isArray(alt.positions) && alt.positions.length > 0,
    }))
    return {
        ...item,
        isLocal: true,
        localRecord: rec,
        // AC6 (L2-ter) : compteur des options écartées (miroir du champ
        // serveur) pour le badge replié du modal.
        discardedCount: Array.isArray(rec.discardedAlternatives)
            ? rec.discardedAlternatives.length
            : 0,
        svgs: alternatives[0]?.svgs || [],
        alternatives,
        isMultiSheet: (alternatives[0]?.layoutCount ?? 0) > 1,
        // Lot J4 : ce résultat vient-il d'un `.job` SheetCam ? Le bouton
        // « Télécharger le .job » n'existe que dans ce cas — un projet
        // ordinaire ne voit rien de plus qu'avant (champ ADDITIF, absent des
        // anciens records, donc `false` à la relecture).
        hasJobs: Boolean(alternatives[0]?.jobs?.length),
        ...(rec.sheetcamJobError ? { sheetcamJobError: rec.sheetcamJobError } : {}),
        // Lot J4-bis : les constats de reserve d'amorce, pour la fiche. La
        // liste ci-dessus est une LISTE BLANCHE — un champ absent d'ici est
        // invisible pour l'UI meme s'il est dans le record (c'est ce qui
        // avait rendu le bouton `.job` introuvable).
        leadInReserve: Array.isArray(rec.leadInReserve) ? rec.leadInReserve : [],
        // Marqueur : les boutons de téléchargement passent par localDownloads
        // (contenus persistés, zéro réseau), jamais par une URL serveur.
        downloadUrl: `local:${item.slug}`,
        zipDownloadUrl: (alternatives[0]?.layoutCount ?? 0) > 1 ? `local:${item.slug}` : null,
    }
}

// Le POST comme le flux SSE peuvent déclencher la rétention. Respecter les
// invalidations intervenues pendant l'écriture et ne pas réinstaller une
// ancienne version du plan ou d'une copie.
export async function confirmPublishedResult(record) {
    const removed = await confirmLocalResult(record)
    if (removed?.length && loadPromise) invalidateLocalRecords()
    for (const old of removed || []) {
        const cached = getLocalRecord(old.slug)
        if (cached && cached.projectSlug === record.projectSlug && cached.createdAt === old.createdAt) {
            delete recordsBySlug[old.slug]
        }
    }
    if (getLocalRecord(record.slug) === record) {
        if (removed === null) delete recordsBySlug[record.slug]
        else recordsBySlug[record.slug] = { ...record, quotaPending: false }
    }
}

async function loadMissingResults(items, records, owner) {
    const missing = new Map()
    for (const item of items) {
        if ((!published(item) && !rejected(item)) || records[item.slug]
            || (item.ownerId != null && item.ownerId !== owner)) continue
        missing.set(item.slug, item)
    }
    if (!missing.size) return
    const id = lastRead
    const slugs = [...missing.keys()]
    const found = await readLocalResults(slugs).catch(() => null)
    if (owner !== viewerId()) return
    if (records !== recordsBySlug) {
        // Même reprise bornée qu'après un balayage invalidé. Respecter aussi
        // l'échec éventuel d'une lecture plus récente.
        if (loadPromise) return loadPromise
        if (!recordsBySlug && found && id === lastRead) return readRecords(false)
        return
    }
    // Ni une absence ni une panne ne ferment la prochaine tentative.
    found?.forEach((record, i) => {
        const slug = slugs[i]
        if (!records[slug] && scopedRecord(missing.get(slug), record)) records[slug] = record
    })
}

/** L'écriture IndexedDB précède la confirmation du serveur. Aucun aperçu
 * ni lien de téléchargement ne doit devancer cette confirmation. */
export async function hydrateLocalItems(items) {
    if (!Array.isArray(items) || !items.length) return items
    if (!isLocalComputeEnabled() || !items.some(i => published(i) || rejected(i))) return items
    const owner = viewerId()
    // Un autre onglet peut avoir livré le plan depuis le début du balayage.
    // Une lecture lancée pour ce message inclut déjà ses résultats.
    const reuse = recordsBySlug || loadPromise
    const records = await loadLocalRecords()
    if (reuse && records === recordsBySlug && owner && owner === viewerId()) {
        await loadMissingResults(items, records, owner)
    }
    if (owner !== viewerId()) return []
    return items.map(item => {
        if (rejected(item)) {
            const record = scopedRecord(item)
            if (record?.quotaPending && record.ownerId === owner && !record.copies) {
                discardUnconfirmedResult(record).then(removed => {
                    if (removed && getLocalRecord(record.slug) === record) delete recordsBySlug[record.slug]
                }).catch(() => {})
            }
            return item
        }
        if (!published(item)) return item
        const hydrated = hydrateLocalItem(item)
        if (hydrated === item) return { ...item, localElsewhere: true }
        const record = hydrated.localRecord
        if (record?.quotaPending) {
            // Le flux de la session confirme la livraison même si la
            // réponse du POST est perdue. Ne pas retarder l'ouverture du plan.
            confirmPublishedResult(record).catch(() => {})
        }
        return hydrated
    })
}
