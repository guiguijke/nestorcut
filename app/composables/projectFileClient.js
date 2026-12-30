/**
 * Fichier de projet `.nestorcut` côté navigateur (note du coffre « Fichier de
 * projet nestorcut ») : enregistrer le projet « Cet appareil » ouvert, et
 * rouvrir un fichier en NOUVEAU projet « Cet appareil ». Le format, ses
 * empreintes et ses contrôles sont dans utils/projectFile.js.
 *
 * Le serveur ne voit que la création d'un projet neuf (`{ local: true }`,
 * avec le slug source pour une copie d'archive uniquement) et son éventuelle
 * suppression si l'ouverture échoue à mi-chemin : ni le nom du fichier, ni le
 * titre, ni le dessin, comme pour tout projet « Cet appareil ».
 *
 * Imports dynamiques relatifs, comme projects.js : IndexedDB et fflate ne se
 * chargent qu'au clic, jamais au rendu serveur.
 */
import { effectScope } from 'vue'
import { beginRestoreContext, withRestoreContext } from './restoreContext'
import { API_ROUTES } from './apiRoutes'

/** Clé i18n d'un refus à l'ouverture, selon le code de ProjectFileError (sinon échec générique). */
export function projectFileErrorKey(err) {
    switch (err?.code) {
        case 'not_project': return 'projectFile.error.notProject'
        case 'too_new': return 'projectFile.error.tooNew'
        case 'damaged': return 'projectFile.error.damaged'
        case 'invalid': return 'projectFile.error.invalid'
        case 'too_large': return 'projectFile.error.tooLarge'
        default: return 'projectFile.error.open'
    }
}

function download(bytes, filename) {
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }))
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/**
 * Construit le fichier du projet « Cet appareil » `slug` et le télécharge.
 *
 * @param {object} args
 * @param {string} args.slug         slug du projet (clé IndexedDB des fiches et tôles)
 * @param {string} args.title        titre affiché (nom du fichier proposé)
 * @param {string} args.unit         unité d'affichage
 * @param {string} args.appVersion
 * @param {{ params: object, paramsUnit: string, files: {slug: string, count: number, rotation: (string|null), ratio?: number}[] }} args.settings
 *        filesStore.actions.projectFileSettings()
 * @returns {Promise<{ filename: string, bytes: number } | null>} null si la session a changé.
 */
export async function saveProjectFile(args) {
    // Le clic précède tout import asynchrone. La surveillance doit survivre
    // au démontage du projet pour voir la déconnexion depuis le profil.
    const scope = effectScope(true)
    try {
        const { owner, isCurrent } = scope.run(() => beginRestoreContext(() => !authStore.getters.logoutPending))
        if (!owner || !isCurrent()) return null
        const { bytes, filename } = await buildProjectFile(args)
        if (!isCurrent()) return null
        download(bytes, filename)
        return { filename, bytes: bytes.byteLength }
    } finally {
        scope.stop()
    }
}

async function buildProjectFile({ slug, title, unit, appVersion, settings }) {
    const { getLocalFile } = await import('./localFilesStore')
    const { listProjectSheets } = await import('./localSheetsStore')
    const { writeProjectFile, readProjectFile, materializeProject, projectFileName, ProjectFileError } = await import('../utils/projectFile')
    const { makeSheetRecord } = await import('../utils/sheetShape')
    const pieces = []
    for (const file of settings.files) {
        const record = await getLocalFile(file.slug)
        // Une fiche affichée mais absente du navigateur (stockage vidé entre-temps) :
        // jamais un fichier qui manquerait des pièces sans le dire.
        if (!record || record.projectSlug !== slug) throw new ProjectFileError('invalid', 'piece_missing')
        pieces.push({ record, count: file.count, rotation: file.rotation, ratio: file.ratio, maxFillPriority: file.maxFillPriority })
    }
    const sheets = await listProjectSheets(slug)
    const bytes = await writeProjectFile({
        title,
        appVersion,
        savedAt: new Date().toISOString(),
        unit,
        params: settings.params,
        paramsUnit: settings.paramsUnit,
        pieces,
        sheets,
    })
    // Relu comme à l'ouverture avant d'être donné : jamais un fichier enregistré
    // sans erreur puis refusé le jour où on en a besoin (bornes, valeurs).
    let n = 0
    materializeProject(await readProjectFile(bytes), {
        projectSlug: '',
        newFileSlug: () => `f-check${++n}`,
        newSheetSlug: () => `sheet-check${++n}`,
        makeSheetRecord,
        snapshotVersion: 0,
    })
    return { bytes, filename: projectFileName(title) }
}

/**
 * Ouvre un fichier `.nestorcut` en nouveau projet « Cet appareil ». Tout est
 * lu et contrôlé AVANT de créer le projet ; si l'écriture dans le navigateur
 * échoue ensuite, on nettoie le nouveau projet, dans la limite des droits
 * du compte encore connecté.
 *
 * @param {File|Blob} file
 * @param {{ seedProjectSnapshot: (path: string, snap: object) => void, copyFrom?: string, isCurrent?: () => boolean, restore?: object }} deps
 *        filesStore.actions.seedProjectSnapshot
 * @returns {Promise<{ slug: string }>}
 * @throws {ProjectFileError|Error}
 */
export async function openProjectFile(file, options) {
    return withRestoreContext(options, restore => restoreProjectFile(file, options, restore))
}

async function restoreProjectFile(file, { seedProjectSnapshot, copyFrom }, restore) {
    const { readProjectFile, materializeProject, PROJECT_FILE_LIMITS, ProjectFileError } = await import('../utils/projectFile')
    const { makeSheetRecord } = await import('../utils/sheetShape')
    const { newSheetSlug } = await import('../utils/sheetImportModel')
    const { SNAPSHOT_VERSION } = await import('../utils/projectSnapshot')
    const { makeLocalFileSlug } = await import('./localFilesStore')

    function checkCurrent() {
        if (!restore.isCurrent()) throw new ProjectFileError('invalid', 'project_changed')
    }
    checkCurrent()
    // La taille avant la lecture : un fichier énorme n'est jamais chargé en mémoire.
    if (Number(file.size) > PROJECT_FILE_LIMITS.fileBytes) throw new ProjectFileError('too_large', 'file')
    const bytes = await file.arrayBuffer()
    checkCurrent()
    const project = await readProjectFile(new Uint8Array(bytes))
    checkCurrent()
    // Contrôle complet (tôles reconstruites comprises) avant toute requête :
    // un fichier refusé ne crée rien, même pas un projet vide.
    const out = materializeProject(project, {
        projectSlug: '',
        newFileSlug: makeLocalFileSlug,
        newSheetSlug: () => newSheetSlug(Date.now(), Math.random()),
        makeSheetRecord,
        snapshotVersion: SNAPSHOT_VERSION,
    })

    // Jamais lu dans le fichier : seul le parcours de copie d'une archive
    // indique au serveur quel propriétaire revérifier.
    checkCurrent()
    const body = copyFrom ? { local: true, copyFrom } : { local: true }
    const data = await $fetch(API_ROUTES.PROJECT(), { method: 'POST', body, ...restore.request })
    if (!data?.slug || data.slug === copyFrom) throw new ProjectFileError('invalid', 'project_slug')
    let writing = false
    try {
        checkCurrent()
        const { saveLocalFile } = await import('./localFilesStore')
        const { saveSheet } = await import('./localSheetsStore')
        for (const record of out.sheetRecords) {
            checkCurrent()
            writing = true
            await saveSheet({ ...record, projectSlug: data.slug })
        }
        // A fresh tab has no session snapshot. Keep the imported settings on
        // each drawing so deleting one file never resets the remaining files.
        const { v, params, paramsUnit, countBySlug, rotationBySlug, ratioBySlug, priorityBySlug } = out.snapshot
        for (const record of out.fileRecords) {
            const archiveSelection = {
                count: countBySlug[record.slug], rotation: rotationBySlug[record.slug],
                ratio: ratioBySlug?.[record.slug], priority: priorityBySlug?.[record.slug],
            }
            checkCurrent()
            writing = true
            await saveLocalFile({
                ...record, projectSlug: data.slug, archiveSelection, archiveSettings: { v, params, paramsUnit },
            })
        }
        checkCurrent()
        seedProjectSnapshot(API_ROUTES.PROJECT(data.slug), out.snapshot)
    } catch (err) {
        // Les deux bases sont indépendantes. Les nettoyer même si le
        // serveur refuse le retour arrière ou si une purge échoue.
        if (writing) {
            try {
                const { purgeProjectFiles } = await import('./localFilesStore')
                await purgeProjectFiles(data.slug)
            } catch { /* stockage indisponible */ }
            try {
                const { deleteProjectSheets } = await import('./localSheetsStore')
                await deleteProjectSheets(data.slug)
            } catch { /* stockage indisponible */ }
        }
        // Seule la destination incomplète est concernée. Après une bascule
        // de compte, aucun DELETE, même si le premier compte revient.
        try {
            const { deleteProject } = await import('./projects')
            const target = { slug: data.slug, local: true }
            if (restore.owner && restore.sameOwner()) await deleteProject(target, { restore })
            else if (!restore.owner && restore.isCurrent()) await deleteProject(target)
        } catch {
            // Le projet peut rester dans la liste du propriétaire.
        }
        throw err
    }
    return { slug: data.slug }
}
