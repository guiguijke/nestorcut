import { beforeEach, describe, expect, it, vi } from 'vitest'
import { assembleBrowserArtifactsOffThread } from '../composables/finalizeClient'
import { assembleBrowserArtifacts } from '../composables/finalizeLocal'

vi.mock('../composables/finalizeLocal', () => ({ assembleBrowserArtifacts: vi.fn() }))

describe('Réessai des recherches complètes après le contrôle du fichier de coupe', () => {
    const args = { result: { alternatives: [{ seed: '10' }] }, payload: { requestedSpace: 2 } }
    const fallbacks = [{ seed: '20' }, { seed: '30' }]
    const options = { fallbacks, requested: 14 }
    const refused = { cutExportError: 'cut_geometry_unverified', alternatives: [] }
    const valid = { placed: 14, alternatives: [{ dxfs: [{ content: 'verified' }] }] }

    beforeEach(() => assembleBrowserArtifacts.mockReset())

    it('ne transmet aucune pose de secours au premier passage réussi', async () => {
        assembleBrowserArtifacts.mockResolvedValueOnce(valid)
        expect(await assembleBrowserArtifactsOffThread(args, options)).toBe(valid)
        expect(assembleBrowserArtifacts).toHaveBeenCalledExactlyOnceWith(args)
    })

    it('garde le même jeu, ignore le plan partiel et reprend le premier export complet', async () => {
        assembleBrowserArtifacts.mockResolvedValueOnce(refused)
            .mockResolvedValueOnce({ ...valid, placed: 13 })
            .mockResolvedValueOnce(valid)
        expect(await assembleBrowserArtifactsOffThread(args, options)).toBe(valid)
        expect(assembleBrowserArtifacts.mock.calls.map(([a]) =>
            [a.payload.requestedSpace, a.result.alternatives[0].seed])).toEqual([[2, '10'], [2, '20'], [2, '30']])
    })

    it('conserve le refus initial quand aucun DXF ne respecte la consigne', async () => {
        assembleBrowserArtifacts.mockResolvedValueOnce(refused)
            .mockResolvedValue({ allAlternativesInvalid: true })
        expect(await assembleBrowserArtifactsOffThread(args, options)).toBe(refused)
        expect(assembleBrowserArtifacts).toHaveBeenCalledTimes(3)
    })

    it('préfère un autre plan complet à une fusion partielle encore exportable', async () => {
        assembleBrowserArtifacts.mockResolvedValueOnce({ ...valid, placed: 12 }).mockResolvedValueOnce(valid)
        expect(await assembleBrowserArtifactsOffThread(args, options)).toBe(valid)
        expect(assembleBrowserArtifacts).toHaveBeenCalledTimes(2)
    })

    it('arrête les réessais si une annulation arrive pendant la vérification', async () => {
        let cancelled = false
        assembleBrowserArtifacts.mockResolvedValueOnce(refused).mockImplementationOnce(async () => {
            cancelled = true
            return valid
        })
        const out = await assembleBrowserArtifactsOffThread(args, { ...options, isCancelled: () => cancelled })
        expect(out).toEqual({ cancelled: true })
        expect(assembleBrowserArtifacts).toHaveBeenCalledTimes(2)
    })

    it('écarte aussi le premier succès si le calcul est annulé pendant la finalisation', async () => {
        let cancelled = false
        assembleBrowserArtifacts.mockImplementationOnce(async () => {
            cancelled = true
            return valid
        })
        expect(await assembleBrowserArtifactsOffThread(args, { isCancelled: () => cancelled }))
            .toEqual({ cancelled: true })
        expect(assembleBrowserArtifacts).toHaveBeenCalledOnce()
    })
})
