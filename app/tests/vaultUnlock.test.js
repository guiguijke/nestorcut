import { fileURLToPath } from 'node:url'
import { h, nextTick, ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountSfc, passthrough } from './helpers/mountSfc'
import { translate } from '../utils/i18n'
import { rememberKeyInBrowser } from '../utils/vault'

const file = fileURLToPath(new URL('../components/VaultUnlock.vue', import.meta.url))
afterEach(() => vi.unstubAllGlobals())

async function setup({ remember = true, remembered = null } = {}) {
    const open = ref(true)
    const revision = ref(3)
    const fetch = vi.fn().mockResolvedValue({ ok: true })
    const store = vi.fn().mockResolvedValue(undefined)
    const refresh = vi.fn()
    const show = vi.fn()
    const track = vi.fn()
    const view = await mountSfc(file, {
        globals: {
            useLocale: () => ({ t: key => key }),
            useVaultUnlockDialog: () => open,
            useVaultUnlockRevision: () => revision,
            authStore: { actions: { setUser: refresh } },
            useToast: () => ({ show }),
            $fetch: fetch,
        },
        components: {
            DialogWrapper: passthrough,
            MainTitle: { render: () => null },
            MainButton: { render() { return h('button', this.$attrs) } },
        },
        modules: {
            '~~/constants/theme.constants': { themeType: { primary: 'primary' } },
            '~/utils/track': { trackEvent: track },
            '~/utils/vault': {
                getRememberedKey: async () => remembered,
                parseKeyFile: async () => 'synthetic',
                keyToBase64: () => 'synthetic',
                rememberKeyInBrowser: store,
            },
        },
    })
    if (!remembered) {
        const [pick] = view.byClass('vault-unlock__input')
        await pick.props.onChange({ target: { files: [{ name: 'fixture.json' }] } })
        const [label] = view.byClass('vault-unlock__remember')
        label.children.find(n => n.tag === 'input').props['onUpdate:modelValue'](remember)
        await nextTick()
    }
    return { open, revision, fetch, store, show, track, refresh, view, click: () => view.click(view.buttons()[0]) }
}

describe('VaultUnlock', () => {
    it.each(['saved', 'rejected'])('publie le succès sans attendre IndexedDB puis traite son retour tardif (%s)', async outcome => {
        const ui = await setup()
        const storage = Promise.withResolvers()
        ui.store.mockReturnValue(storage.promise)
        const click = ui.click()
        try {
            // L'API a répondu. IndexedDB reste en suspens pendant ce contrôle.
            await new Promise(resolve => setTimeout(resolve, 0))
            expect(ui.open.value).toBe(false)
            expect(ui.revision.value).toBe(4)
            expect(ui.refresh).toHaveBeenCalledOnce()
            expect(ui.store).toHaveBeenCalledOnce()
            expect(ui.view.buttons()[0].props.isDisable).toBe(false)
            expect(ui.show).not.toHaveBeenCalled()
        } finally {
            if (outcome === 'saved') storage.resolve()
            else storage.reject(new DOMException('storage full', 'QuotaExceededError'))
            await click
        }
        await nextTick()
        expect(ui.open.value).toBe(false)
        expect(ui.revision.value).toBe(4)
        for (const fn of [ui.fetch, ui.store, ui.track, ui.refresh]) expect(fn).toHaveBeenCalledOnce()
        if (outcome === 'saved') expect(ui.show).not.toHaveBeenCalled()
        else expect(ui.show).toHaveBeenCalledExactlyOnceWith('vault.rememberFailed', 'alert')
    })

    it('saturation de la mémorisation facultative après acceptation du coffre', async () => {
        const ui = await setup()
        ui.store.mockRejectedValue(new DOMException('storage full', 'QuotaExceededError'))
        await ui.click()
        expect(ui.open.value).toBe(false)
        expect(ui.revision.value).toBe(4)
        expect(ui.fetch).toHaveBeenCalledOnce()
        expect(ui.store).toHaveBeenCalledOnce()
        expect(ui.refresh).toHaveBeenCalledOnce()
        expect(ui.track).toHaveBeenCalledExactlyOnceWith('vault_unlocked', { silent: false })
        expect(ui.show).toHaveBeenCalledExactlyOnceWith('vault.rememberFailed', 'alert')
        expect(ui.view.text()).not.toContain('vault.unlockFailed')
    })

    it.each([false, true])('une seule validation et une seule révision même si double clic, mémorisation %s', async remember => {
        const ui = await setup({ remember })
        await Promise.all([ui.click(), ui.click()])
        expect(ui.open.value).toBe(false)
        expect(ui.revision.value).toBe(4)
        expect(ui.fetch).toHaveBeenCalledOnce()
        expect(ui.store).toHaveBeenCalledTimes(remember ? 1 : 0)
        expect(ui.show).not.toHaveBeenCalled()
    })

    it.each([
        ['wrong_key', 'vault.wrongKey'],
        ['vault_busy', 'vault.error.busy'],
        ['unconfirmed', 'vault.unlockFailed'],
    ])('refus %s sans mémorisation, révision ou nouvelle tentative', async (reason, label) => {
        const ui = await setup()
        if (reason === 'unconfirmed') ui.fetch.mockResolvedValue({ ok: false })
        else ui.fetch.mockRejectedValue({ data: { statusMessage: reason } })
        await ui.click()
        expect(ui.view.text()).toContain(label)
        expect(ui.open.value).toBe(true)
        expect(ui.revision.value).toBe(3)
        expect(ui.fetch).toHaveBeenCalledOnce()
        for (const fn of [ui.store, ui.show, ui.refresh, ui.track]) expect(fn).not.toHaveBeenCalled()
    })

    it('une clé déjà mémorisée conserve le déverrouillage silencieux', async () => {
        const ui = await setup({ remembered: 'synthetic' })
        expect(ui.open.value).toBe(false)
        expect(ui.revision.value).toBe(4)
        expect(ui.fetch).toHaveBeenCalledOnce()
        expect(ui.track).toHaveBeenCalledExactlyOnceWith('vault_unlocked', { silent: true })
        expect(ui.store).not.toHaveBeenCalled()
        expect(ui.show).not.toHaveBeenCalled()
    })
})

it('une transaction interrompue sans événement error rejette la mémorisation', async () => {
    const tx = { objectStore: () => ({ put: () => queueMicrotask(() => tx.onabort?.()) }) }
    const request = { result: { transaction: () => tx } }
    vi.stubGlobal('indexedDB', { open() {
        queueMicrotask(() => request.onsuccess())
        return request
    } })
    const result = rememberKeyInBrowser('synthetic').then(() => 'saved', () => 'failed')
    const nextTask = new Promise(resolve => setTimeout(() => resolve('pending'), 0))
    expect(await Promise.race([result, nextTask])).toBe('failed')
})

it.each([
    ['fr', /clé.*pas.*navigateur/i], ['en', /key.*not.*browser/i],
    ['es', /clave.*no.*navegador/i], ['de', /Schlüssel.*nicht.*gespeichert/i],
    ['it', /chiave.*non.*browser/i], ['pt', /chave.*não.*navegador/i],
])('avertissement localisé après ouverture en %s', (locale, words) => {
    const warning = translate('vault.rememberFailed', locale)
    expect(warning).toContain(translate('vault.unlocked', locale))
    expect(warning).toMatch(words)
})
