<template>
    <DialogWrapper v-model:isModalOpen="isOpen" trackingTag="vault_unlock">
        <div class="vault-unlock">
            <MainTitle :label="t('vault.unlockTitle')" class="vault-unlock__title" />
            <p class="vault-unlock__text">
                {{ t('vault.unlockText') }}
            </p>

            <label
                class="vault-unlock__drop"
                @dragover.prevent
                @drop.prevent="onDrop"
            >
                <input
                    type="file"
                    accept=".json,application/json"
                    class="vault-unlock__input"
                    @change="onPick"
                />
                {{ keyName || t('vault.drop') }}
            </label>

            <label class="vault-unlock__remember">
                <input type="checkbox" v-model="remember" />
                <span>
                    {{ t('vault.remember') }}
                    <small>{{ t('vault.rememberHint') }}</small>
                </span>
            </label>

            <p v-if="error" class="vault-unlock__error">{{ error }}</p>

            <MainButton
                :theme="themeType.primary"
                :label="t('vault.unlockBtn')"
                :isDisable="!keyBytes || loading"
                trackingTag="vault_unlock_submit"
                @click="unlock"
                class="vault-unlock__btn"
            />
        </div>
    </DialogWrapper>
</template>

<script setup>
import { themeType } from '~~/constants/theme.constants'
import {
    getRememberedKey,
    keyToBase64,
    parseKeyFile,
    rememberKeyInBrowser,
} from '~/utils/vault'
import { trackEvent } from '~/utils/track'

const { t } = useLocale()
const { show: showToast } = useToast()

const isOpen = useVaultUnlockDialog()
const unlockRevision = useVaultUnlockRevision()

const keyBytes = ref(null)
const keyName = ref('')
const remember = ref(false)
const error = ref('')
const loading = ref(false)

async function onFile(file) {
    error.value = ''
    try {
        keyBytes.value = await parseKeyFile(file)
        keyName.value = file.name
    } catch (err) {
        keyBytes.value = null
        keyName.value = ''
        error.value = err.message
    }
}

const onPick = (e) => e.target.files?.[0] && onFile(e.target.files[0])
const onDrop = (e) => e.dataTransfer.files?.[0] && onFile(e.dataTransfer.files[0])

async function unlockWithKey(base64Key, { silent = false } = {}) {
    if (loading.value) return
    error.value = ''
    loading.value = true
    try {
        const receipt = await $fetch('/api/security/vault/unlock', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ key: base64Key }),
        })
        if (receipt?.ok !== true) {
            error.value = t('vault.unlockFailed')
            return
        }
        // Le coffre est ouvert, même si IndexedDB ne répond jamais.
        if (remember.value) {
            void rememberKeyInBrowser(base64Key).catch(() => {
                showToast(t('vault.rememberFailed'), 'alert')
            })
        }
        trackEvent('vault_unlocked', { silent })
        isOpen.value = false
        unlockRevision.value++
        await authStore.actions.setUser()
    } catch (err) {
        const message = err?.data?.statusMessage || ''
        if (message === 'wrong_key') {
            error.value = t('vault.wrongKey')
        } else if (message === 'vault_busy') {
            // Rotation ou retrait en cours dans un autre onglet.
            error.value = t('vault.error.busy')
        } else if (message) {
            error.value = message
                .replace(/_/g, ' ')
                .replace(/^\w/, (c) => c.toUpperCase())
        } else {
            error.value = t('vault.unlockFailed')
        }
    } finally {
        loading.value = false
    }
}

async function unlock() {
    if (!keyBytes.value) return
    await unlockWithKey(keyToBase64(keyBytes.value))
}

// Silent unlock when the key was remembered in this browser.
onMounted(async () => {
    const remembered = await getRememberedKey()
    if (remembered) {
        await unlockWithKey(remembered, { silent: true })
    }
})
</script>

<style lang="scss" scoped>
.vault-unlock {
    display: flex;
    flex-direction: column;
    padding: 8px;

    &__title {
        text-align: center;
    }
    &__text {
        margin-top: 12px;
        color: var(--label-secondary);
        font-size: var(--fs-14);
        text-align: center;
    }
    &__drop {
        margin-top: 20px;
        padding: 24px 16px;
        border: 2px dashed var(--separator-primary);
        border-radius: var(--radius-l);
        text-align: center;
        font-size: var(--fs-14);
        color: var(--label-secondary);
        cursor: pointer;
        transition: border-color 0.3s;

        @media (hover:hover) {
            &:hover {
                border-color: var(--accent-primary);
            }
        }
    }
    &__input {
        display: none;
    }
    &__remember {
        margin-top: 16px;
        display: flex;
        align-items: flex-start;
        gap: 8px;
        font-size: var(--fs-14);
        color: var(--label-secondary);
        cursor: pointer;

        small {
            display: block;
            color: var(--label-tertiary);
        }
    }
    &__error {
        margin-top: 12px;
        color: var(--error-text, var(--danger));
        font-size: var(--fs-14);
        text-align: center;
    }
    &__btn {
        margin-top: 20px;
        width: 100%;
    }
}
</style>
