import { expect, it, vi } from 'vitest'
import { connectDB } from '~~/server/db/mongo'

vi.mock('~~/server/db/mongo', () => ({ connectDB: vi.fn(), getBucket: vi.fn() }))
vi.mock('~~/server/utils/vault', () => ({ uploadToBucket: vi.fn() }))
vi.mock('~~/server/utils/logger', () => ({ default: { warn: vi.fn() } }))

it('skips demo imports before any database or asset access until browser-only is disabled', async () => {
    const flags = { browserOnly: 'true' }
    const getItem = vi.fn(async () => null)
    vi.stubGlobal('defineNitroPlugin', plugin => plugin)
    vi.stubGlobal('useRuntimeConfig', () => ({ public: flags }))
    vi.stubGlobal('useStorage', () => ({ getItem }))
    try {
        const { default: seed } = await import('~~/server/plugins/4_demoProjectSeed.js')
        await seed()
        expect(connectDB).not.toHaveBeenCalled()
        expect(getItem).not.toHaveBeenCalled()
        flags.browserOnly = 'false'
        await seed()
        expect(connectDB).toHaveBeenCalledOnce()
        expect(getItem).toHaveBeenCalledWith('manifest.json')
    } finally {
        vi.unstubAllGlobals()
    }
})
