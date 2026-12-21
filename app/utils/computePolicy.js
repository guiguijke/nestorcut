import { flagOn } from './runtimeFlag.js'

// The server reads its own runtime config. Never trust a browser preference
// or computeLocation from the request to authorize a worker job.
export function computePolicy(config) {
    const browserOnly = flagOn(config.browserOnly)
    const compute = browserOnly || flagOn(config.localComputeEnabled)
    const localImport = browserOnly || (compute && flagOn(config.localImportEnabled))
    return { browserOnly, compute, localImport }
}
