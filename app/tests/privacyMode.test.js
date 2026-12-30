import { describe, expect, it } from 'vitest'
import { translate } from '../utils/i18n'
import {
    PRIVACY_CHIP_KEY,
    PRIVACY_STATUS_KEY,
    projectPrivacyMode,
} from '../utils/privacyMode'

describe('projectPrivacyMode', () => {
    it('demo gagne sur local et vault', () => {
        expect(projectPrivacyMode({ isDemo: true, local: true }, true)).toBe('demo')
        expect(projectPrivacyMode(null, true)).toBe('demo')
    })

    it('projet local = device même si le coffre du compte est actif', () => {
        expect(projectPrivacyMode({ local: true }, true)).toBe('device')
        expect(projectPrivacyMode({ local: true }, false)).toBe('device')
    })

    it('cloud = vault si le coffre est actif, sinon 24 h', () => {
        expect(projectPrivacyMode({ slug: 'p' }, false)).toBe('cloud')
        expect(projectPrivacyMode({ slug: 'p' }, true)).toBe('vault')
        expect(projectPrivacyMode({ local: false }, true)).toBe('vault')
    })
})

describe('i18n keys', () => {
    it.each([
        ['fr', /résultats séparément/i, /dessins et réglages uniquement/i,
            /sans les verrous de placement/i, /déconnexion efface les données locales/i],
        ['en', /results separately/i, /drawings and settings only/i,
            /without placement locks/i, /signing out clears local data/i],
        ['de', /Ergebnisse separat/i, /nur Zeichnungen und Einstellungen/i,
            /ohne Positionssperren/i, /beim Abmelden werden die lokalen Daten gelöscht/i],
        ['es', /resultados por separado/i, /solo dibujos y ajustes/i,
            /sin los bloqueos de posición/i, /al cerrar sesión se borran los datos locales/i],
        ['it', /risultati separatamente/i, /solo disegni e impostazioni/i,
            /senza i blocchi di posizione/i, /esci dall[’']account, i dati locali vengono cancellati/i],
        ['pt', /resultados separadamente/i, /apenas desenhos e configurações/i,
            /sem os bloqueios de posição/i, /ao sair da conta, os dados locais são apagados/i],
    ])('précise ce que la sauvegarde conserve et la déconnexion efface en %s', (locale, separate, contents, noLocks, signOut) => {
        const home = translate('privacy.browserOnly', locale)
        const project = translate(PRIVACY_STATUS_KEY.device, locale)
        expect(home).toContain('.nestorcut')
        expect(home).toMatch(contents)
        expect(home).toContain('DWG')
        expect(home).toContain('DXF')
        expect(home).toMatch(separate)
        expect(project).toContain(translate('projectFile.save', locale))
        expect(project).toMatch(separate)
        expect(project).toMatch(noLocks)
        expect(project).toMatch(signOut)
    })

    it('chaque mode visible a une pastille EN et FR', () => {
        expect(PRIVACY_CHIP_KEY.device).toBe('privacy.chip.device')
        expect(PRIVACY_CHIP_KEY.cloud).toBe('privacy.chip.cloud')
        expect(PRIVACY_CHIP_KEY.vault).toBe('privacy.chip.vault')
        expect(PRIVACY_STATUS_KEY.cloud).toBe('privacy.status.cloud')
        const keys = [
            ...Object.values(PRIVACY_CHIP_KEY),
            ...Object.values(PRIVACY_STATUS_KEY),
            'privacy.choice',
            'privacy.device.title',
            'privacy.cloud.title',
            'privacy.cloud.vaultOff',
            'privacy.cloud.vaultOn',
        ]
        for (const key of keys) {
            expect(translate(key, 'en')).not.toBe(key)
            expect(translate(key, 'fr')).not.toBe(key)
        }
    })
})
