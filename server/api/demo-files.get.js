import { computePolicy } from '~~/app/utils/computePolicy'
import { browserDemoFiles } from '~~/server/core/project/browserDemo'

// Only the packaged sample drawings. No user-supplied path, no upload,
// no processing queue. Keep these out of the SSR project response.
export default defineEventHandler(async (event) => {
    if (!event.context?.auth?.userId) throw createError({ statusCode: 401 })
    if (!computePolicy(useRuntimeConfig(event).public).browserOnly) {
        throw createError({ statusCode: 404 })
    }
    const storage = useStorage('assets:demo-seed')
    return Promise.all(browserDemoFiles.map(async ({ file, ...metadata }) => {
        const source = await storage.getItemRaw(file)
        if (!source?.length) throw createError({ statusCode: 503, statusMessage: 'Demo unavailable' })
        return { ...metadata, dxf: Buffer.from(source).toString('base64') }
    }))
})
