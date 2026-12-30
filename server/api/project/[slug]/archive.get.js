import { DOMAINS } from '~~/server/core/domains'
import { getProjectFiles } from '~~/server/core/project/service'
import { computePolicy } from '~~/app/utils/computePolicy'
import { connectDB, getValidUserDxfBucket } from '~~/server/db/mongo'
import { assertExpectedProjectOwner } from '~~/server/utils/projectOwner'

// La copie explicite reprend les contours du projet et les poignées de son
// DXF canonique, sans demander un nouvel import au worker.
export default defineEventHandler(async (event) => {
    assertExpectedProjectOwner(event)
    const userId = event.context?.auth?.userId
    if (!userId) throw createError({ statusCode: 401, message: 'Unauthorized' })
    if (!computePolicy(useRuntimeConfig(event).public).browserOnly) {
        throw createError({ statusCode: 404, message: 'Not found' })
    }
    setHeader(event, 'Cache-Control', 'private, no-store')
    const project = await getProjectFiles(DOMAINS.bin, userId, getRouterParam(event, 'slug'), { archiveCopy: true })
    const children = project.files.filter(file => file.explodedFromSlug && file.importScaleApplied
        && file.importScale > 0 && Number.isInteger(file.explodedIndex) && file.explodedIndex > 0)
    if (!children.length) return project

    // Un éclatement APRÈS mise à l'échelle crée les filles directement aux
    // dimensions finales, sans .orig individuel. L'établir à partir du
    // parent publié, sans interpréter une erreur de téléchargement comme
    // une preuve. Un .orig propre à la fille prime toujours.
    const db = await connectDB()
    const parents = await db.collection(DOMAINS.bin.filesCollection).find({
        ownerId: userId, projectSlug: project.slug, importScaleApplied: true,
        slug: { $in: children.map(file => file.explodedFromSlug) },
    }).project({ slug: 1, explodedInto: 1, importScale: 1 }).toArray()
    const bySlug = new Map(parents.map(parent => [parent.slug, parent]))
    const bucket = await getValidUserDxfBucket()
    const originals = await bucket.find({
        'metadata.ownerId': userId, filename: { $in: children.map(file => file.slug + '.orig') },
    }).project({ filename: 1 }).toArray()
    const saved = new Set(originals.map(doc => doc.filename))
    for (const file of children) {
        const parent = bySlug.get(file.explodedFromSlug)
        if (parent?.explodedInto?.[file.explodedIndex - 1] === file.slug
            && parent.importScale === file.importScale && !saved.has(file.slug + '.orig')) {
            file.inheritedScale = true
        }
    }
    return project
})
