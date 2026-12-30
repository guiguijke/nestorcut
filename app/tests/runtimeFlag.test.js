import { describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { useLocalMode } from '../composables/useLocalMode'
import { flagOn } from '../utils/runtimeFlag'
import { computePolicy } from '../utils/computePolicy'

vi.mock('../composables/useLocale', () => ({ useLocale: () => ({ t: key => key }) }))

it('overrides stale server preferences without contacting the server or suggesting a fallback', async () => {
    const fetch = vi.fn()
    const saved = ref({ mode: 'server', canToggle: true, loaded: true })
    vi.stubGlobal('useRuntimeConfig', () => ({ public: { browserOnly: 'true' } }))
    vi.stubGlobal('useState', (key, init) => key === 'localmode-old' ? saved : ref(init()))
    vi.stubGlobal('ref', ref)
    vi.stubGlobal('onBeforeUnmount', vi.fn())
    vi.stubGlobal('$fetch', fetch)
    try {
        const mode = useLocalMode('old')
        await mode.load('server')
        mode.setMode('server')
        expect(saved.value).toMatchObject({ mode: 'local', canToggle: false })
        expect(mode.mapError('crash')).toBe('localMode.crashLocal')
        expect(mode.mapError('local_storage_failed')).toBe('localMode.storageFailed')
        expect(mode.mapError('publication_unconfirmed')).toBe('localMode.publicationUnconfirmed')
        expect(fetch).not.toHaveBeenCalled()
    } finally {
        vi.unstubAllGlobals()
    }
})

it('only explicit browser-only flags override the two legacy switches', () => {
    for (const browserOnly of [true, 'true']) {
        expect(computePolicy({ browserOnly })).toEqual({ browserOnly: true, compute: true, localImport: true })
    }
    for (const browserOnly of [undefined, false, 'false']) {
        expect(computePolicy({ browserOnly, localImportEnabled: 'true' })).toEqual({ browserOnly: false, compute: false, localImport: false })
        expect(computePolicy({ browserOnly, localComputeEnabled: 'true' })).toEqual({ browserOnly: false, compute: true, localImport: false })
    }
})

// AGENTS #29 : un override runtime NUXT_PUBLIC_* arrive en chaîne.
describe('flagOn', () => {
    it('true booléen et chaîne "true" = vrai', () => {
        expect(flagOn(true)).toBe(true)
        expect(flagOn('true')).toBe(true)
    })

    it('tout le reste = faux (dont la chaîne "false", qui est truthy)', () => {
        expect(flagOn(false)).toBe(false)
        expect(flagOn('false')).toBe(false)
        expect(flagOn(undefined)).toBe(false)
        expect(flagOn(null)).toBe(false)
        expect(flagOn(1)).toBe(false)
        expect(flagOn('1')).toBe(false)
        expect(flagOn('TRUE')).toBe(false)
    })
})
