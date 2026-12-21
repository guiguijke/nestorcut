import { createError } from 'h3'
import { computePolicy } from '~~/app/utils/computePolicy'

// Guard before parsing uploads, mutating files or charging quota. A legacy
// "local compute" project still needs a remote worker to prepare its geometry.
export function assertServerProcessingAllowed(event) {
    if (computePolicy(useRuntimeConfig(event).public).browserOnly) {
        throw createError({ statusCode: 409, statusMessage: 'browser_only' })
    }
}
