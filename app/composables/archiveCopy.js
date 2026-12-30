import { withRestoreContext } from './restoreContext'
import { API_ROUTES } from './apiRoutes'
import { openProjectFile } from './projectFileClient'
import { listProjectSheets } from './localSheetsStore'
import { previewSvgWithLeads } from './localImport'
import { readDxfEntities } from '../utils/dxfEntities'
import { PROJECT_FILE_LIMITS, ProjectFileError, writeProjectFile } from '../utils/projectFile'
import { isValidRatio } from '../utils/maxFill'

function requireArchive(condition) {
    if (!condition) throw new ProjectFileError('invalid', 'archive')
}

// Reprendre les DXF déjà préparés, y compris ceux issus d'un SVG ou DWG.
// Les réimporter renuméroterait les poignées utilisées à l'export.
async function fetchDrawing(slug, budget) {
    const bytes = await $fetch('/api/files/project/dxf/' + encodeURIComponent(slug), {
        responseType: 'arrayBuffer', cache: 'no-store', retry: 0,
    })
    requireArchive(bytes instanceof ArrayBuffer && bytes.byteLength > 0)
    budget.remaining -= bytes.byteLength
    requireArchive(budget.remaining >= 0)
    const end = new TextDecoder().decode(bytes.slice(-128))
    requireArchive(/(?:^|[\r\n])\s*0\s+[Ee][Oo][Ff]\s*$/.test(end))
    return bytes
}

async function archivedRecord(file, budget, addedAt, isCurrent) {
    const { slug, name, parts, findings, explodedFromSlug, explodedFrom, explodedIndex } = file
    requireArchive(slug && slug !== '.' && slug !== '..' && parts?.length && !file.expired && file.processingStatus === 'done')
    const dxfBytes = await fetchDrawing(slug, budget)
    requireArchive(isCurrent())
    const index = readDxfEntities(dxfBytes)
    for (const part of parts) {
        requireArchive(part.handles?.length && part.handles.every(handle => {
            const entities = index?.get(String(handle))
            return entities?.length === 1 && !entities[0].bad
        }))
    }
    const record = {
        slug, name, parts, findings, addedAt, dxfBytes,
        previewSvg: previewSvgWithLeads({ parts }),
        ...(explodedFromSlug ? { explodedFromSlug, explodedFrom, explodedIndex } : {}),
    }
    if (file.importScaleApplied) {
        record.importScaleApplied = true
        record.importScale = file.importScale
        // Comme explodeLocalFiche, une fille déjà à l'échelle à sa
        // création conserve ses octets courants pour sa première retouche.
        if (!explodedFromSlug || file.inheritedScale !== true) {
            record.origDxfBytes = await fetchDrawing(slug + '.orig', budget)
            requireArchive(isCurrent() && readDxfEntities(record.origDxfBytes)?.size > 0)
        }
    }
    return record
}

/**
 * Copier uniquement les fiches du propriétaire et les réglages de cet
 * onglet. L'aller-retour .nestorcut en mémoire contrôle tout avant le
 * premier POST, fabrique de nouveaux identifiants et réutilise le retour
 * arrière normal en cas d'échec IndexedDB. Aucun résultat n'est recopié.
 */
export async function copyArchive(options) {
    requireArchive(options.restore || typeof options.isCurrent === 'function')
    return withRestoreContext(options, restore => restoreArchive(options, restore))
}

async function restoreArchive({ slug, title, settings, appVersion, seedProjectSnapshot }, restore) {
    const { isCurrent } = restore
    requireArchive(slug && slug !== '.' && slug !== '..' && isCurrent())
    const archive = await $fetch(API_ROUTES.PROJECT(encodeURIComponent(slug)) + '/archive', {
        cache: 'no-store', retry: 0, ...restore.request,
    })
    requireArchive(isCurrent() && archive.slug === slug && !archive.local && !archive.isDemo)
    const files = new Map(archive.files.map(file => [file.slug, file]))
    requireArchive(files.size && files.size <= PROJECT_FILE_LIMITS.pieces
        && files.size === settings.files.length && files.size === archive.files.length)
    const sheets = await listProjectSheets(slug)
    requireArchive(isCurrent())
    // writeProjectFile sait rabattre une forme manquante sur ses dimensions.
    // Ici l'absence de la forme ou des zones interdites interdit toute copie.
    for (const sheet of settings.params.sheets) {
        if (sheet.shapeId != null) requireArchive(sheets.some(record => record.slug === sheet.shapeId))
    }
    const budget = { remaining: PROJECT_FILE_LIMITS.fileBytes }
    const pieces = []
    const start = Date.now()
    for (const selection of settings.files) {
        const file = files.get(selection.slug)
        requireArchive(file && isCurrent())
        requireArchive(selection.ratio == null || isValidRatio(selection.ratio))
        requireArchive(selection.maxFillPriority == null || isValidRatio(selection.maxFillPriority))
        files.delete(selection.slug)
        const record = await archivedRecord(file, budget, new Date(start + pieces.length).toISOString(), isCurrent)
        requireArchive(isCurrent())
        pieces.push({ ...selection, record })
    }
    const bytes = await writeProjectFile({
        title, appVersion, savedAt: new Date().toISOString(),
        unit: settings.paramsUnit, params: settings.params, paramsUnit: settings.paramsUnit,
        pieces, sheets,
    })
    requireArchive(isCurrent())
    return openProjectFile(new Blob([bytes]), { copyFrom: slug, restore, seedProjectSnapshot })
}
