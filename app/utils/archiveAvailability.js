import { processingType } from '~~/constants/files.constants'

// The server still checks ownership, source availability and original
// geometry at copy time. Never offer to copy a known incomplete order.
export function canCopyArchive(files) {
    return Array.isArray(files) && files.length > 0 && files.every(file =>
        file?.processingStatus === processingType.done && !file.expired && file.parts?.length > 0)
}
