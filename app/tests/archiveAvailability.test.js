import { expect, it } from 'vitest'
import { canCopyArchive } from '../utils/archiveAvailability'

const ready = { processingStatus: 'done', parts: [{ width: 10, height: 20 }] }

it('offers a local copy only for a complete order', () => {
    expect(canCopyArchive([ready, ready])).toBe(true)
    expect(canCopyArchive([])).toBe(false)
    for (const change of [{ expired: true }, { processingStatus: 'error' },
        { processingStatus: 'in-progress' }, { parts: [] }, { parts: null }]) {
        expect(canCopyArchive([ready, { ...ready, ...change }])).toBe(false)
    }
})
