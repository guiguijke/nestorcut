<template>
    <p v-if="!canCopy" data-testid="archive-unavailable">{{ t('privacy.archiveUnavailable') }}</p>
    <div v-else class="archive-copy">
        <p>{{ t('privacy.copyArchiveInfo') }}</p>
        <MainButton
            :theme="themeType.secondary"
            :size="sizeType.s"
            :label="busy ? t('privacy.copyingArchive') : t('privacy.copyArchive')"
            :isDisable="busy"
            data-testid="archive-copy"
            @click="copy"
        />
        <p v-if="failed" role="alert" data-testid="archive-copy-error">{{ t('privacy.copyArchiveError') }}</p>
    </div>
</template>

<script setup>
import { themeType } from '~~/constants/theme.constants'
import { sizeType } from '~~/constants/size.constants'
import { canCopyArchive } from '~/utils/archiveAvailability'

const props = defineProps({
    slug: { type: String, required: true },
    title: { type: String, required: true },
    files: { type: Array, required: true },
})
const canCopy = computed(() => canCopyArchive(props.files))
const { t } = useLocale()
const router = useRouter()
const vaultDialog = useVaultUnlockDialog()
const appVersion = useRuntimeConfig().public.appVersion
const busy = ref(false)
const failed = ref(false)
let active = true
onBeforeUnmount(() => { active = false })

async function copy() {
    if (busy.value || !canCopy.value) return
    const { slug, title } = props
    const isCurrent = () => active && props.slug === slug && filesStore.getters.projectSlug === API_ROUTES.PROJECT(slug)
    if (!isCurrent()) return
    busy.value = true
    failed.value = false
    try {
        const settings = filesStore.actions.projectFileSettings()
        const { copyArchive } = await import('~/composables/archiveCopy')
        const created = await copyArchive({
            slug, title, settings, appVersion, isCurrent,
            seedProjectSnapshot: filesStore.actions.seedProjectSnapshot,
        })
        await globalStore.actions.getProjects()
        if (isCurrent()) await router.push({ path: '/project/' + created.slug })
    } catch (error) {
        failed.value = true
        if (active && error?.data?.statusMessage === 'vault_locked') vaultDialog.value = true
    } finally {
        busy.value = false
    }
}
</script>

<style scoped>
.archive-copy {
    display: grid;
    justify-items: start;
    gap: 0.6rem;
}
.archive-copy p {
    margin: 0;
}
</style>
