import { connectDB, getDxfResultBucket } from "~~/server/db/mongo";
import { createError } from "h3";
import archiver from "archiver";
import { getRouterParam } from "#imports"; // fallback, adjust if needed
import { trackEvent } from "~~/server/tracking/add"
import { createDecryptStream } from "~~/server/utils/crypto";
import { requireFileAccess } from "~~/server/utils/vault";
import logger from "~~/server/utils/logger";
import { downloadSheetCapForUser } from "~~/server/utils/entitlement";
import { filterDownloadableNames, isDemoJob, paidPlansDisabledFlag } from "~~/server/utils/sheetDownloadGate";

export default defineEventHandler(async (event) => {
    const userId = event.context?.auth?.userId;
    if (!userId) {
        throw createError({
            statusCode: 401,
            statusMessage: "Unauthorized",
        });
    }
    const nestSlug = getRouterParam(event, "nestslug");
    const db = await connectDB();
    const nestResult = await db.collection('nesting_jobs').findOne({ slug: nestSlug, ownerId: userId })
    if (!nestResult) {
        throw createError({
            statusCode: 404,
            statusMessage: "Nesting result not found",
        });
    }
    if (nestResult.errorCode === "cut_geometry_unverified") {
        throw createError({ statusCode: 409, statusMessage: "cut_geometry_unverified" });
    }

    // O2 (02/11) : un Free reçoit les seules tôles 1..cap (numéro lu dans le
    // nom, d4) ; démo (d3), flag K (d2) et payant (reprise Stripe comprise)
    // reçoivent tout. Un nom illisible est toujours gardé (D2).
    const allNames = Array.isArray(nestResult.dxf_files) ? nestResult.dxf_files : [];
    const cap = isDemoJob(nestResult)
        ? Infinity
        : await downloadSheetCapForUser(userId, { paidPlansDisabled: paidPlansDisabledFlag(event) });
    const names = filterDownloadableNames(allNames, cap);
    const partial = names.length < allNames.length;
    if (!names.length) {
        throw createError({ statusCode: 404, statusMessage: "Result files not found" });
    }

    await trackEvent(event, "download_nested_result_zip_file", {
        nestSlug: nestSlug,
    })

    const nestDxfBucket = await getDxfResultBucket();

    // D6 : les entrées suivent l'ordre de dxf_files (ordre des tôles), pas
    // celui de find.
    const revisions = await nestDxfBucket.find({ filename: { $in: names }, "metadata.ownerId": userId })
        .sort({ uploadDate: 1, _id: 1 }).toArray();
    const latestByName = new Map(revisions.map((file) => [file.filename, file]));
    const dxfFiles = [...new Set(names)].map((name) => latestByName.get(name));

    // Sources validées AVANT les en-têtes : un fichier manquant donne une
    // erreur HTTP propre, jamais un ZIP « valide » auquel il manque une tôle.
    if (dxfFiles.some((file) => !file)) {
        throw createError({
            statusCode: 404,
            statusMessage: "Result files not found",
        });
    }

    // Results may be encrypted — the vault must be unlocked to read them.
    const hasEncrypted = dxfFiles.some((file) => file.metadata?.enc);
    let dek = null;
    if (hasEncrypted) {
        ({ dek } = await requireFileAccess(userId));
    }

    setResponseHeaders(event, {
        "Content-Type": "application/zip",
        // D5 : un ZIP partiel le dit dans son nom.
        "Content-Disposition": partial
            ? `attachment; filename=nesting-${nestSlug}-sheets-1-${cap}.zip`
            : `attachment; filename=nesting-${nestSlug}.zip`,
        "Cache-Control": "private, no-store",
    });

    const archive = archiver("zip", { zlib: { level: 9 } });
    const res = event.res;
    // Une erreur de flux (archiver OU lecture GridFS / déchiffrement) ne doit
    // jamais finir en ZIP tronqué servi en 200. Avant le premier octet : 500
    // propre ; après : on détruit la connexion pour que le client voie un
    // échec réseau. Un throw dans un listener serait une exception non
    // rattrapée — on journalise.
    let failed = false;
    const abort = (err) => {
        if (failed) return;
        failed = true;
        logger.error(`Result zip ${nestSlug} failed: ${err?.message}`);
        archive.destroy();
        if (!res.headersSent) {
            res.removeHeader("Content-Disposition");
            res.statusCode = 500;
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify({ statusCode: 500, statusMessage: "Error creating zip archive" }));
        } else {
            res.destroy();
        }
    };
    archive.on("error", abort);
    res.on("close", () => archive.destroy());
    archive.pipe(res);

    for (const file of dxfFiles) {
        let stream = nestDxfBucket.openDownloadStream(file._id);
        stream.on("error", abort);
        if (file.metadata?.enc) {
            stream = stream.pipe(createDecryptStream(dek, file.filename, userId));
            stream.on("error", abort);
        }
        archive.append(stream, { name: file.filename });
    }
    try {
        await archive.finalize();
    } catch (err) {
        abort(err);
    }
    return res;
})
