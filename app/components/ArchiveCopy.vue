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
import { usePanelFiles } from '~/utils/projectWorkspace'
const projectFilesStore = usePanelFiles(filesStore)
import { themeType } from '~~/constants/theme.constants'
import { sizeType } from '~~/constants/size.constants'
import { beginRestoreContext } from '~/composables/restoreContext'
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
    const restore = beginRestoreContext(() => active && props.slug === slug
        && projectFilesStore.getters.projectSlug === API_ROUTES.PROJECT(slug))
    busy.value = true
    failed.value = false
    try {
        if (!restore.owner || !restore.isCurrent()) return
        const settings = projectFilesStore.actions.projectFileSettings()
        const { copyArchive } = await import('~/composables/archiveCopy')
        if (!restore.isCurrent()) return
        const created = await copyArchive({
            slug, title, settings, appVersion, restore,
            seedProjectSnapshot: projectFilesStore.actions.seedProjectSnapshot,
        })
        if (!restore.isCurrent()) return
        // La copie est complète. Un incident de liste n'annule rien.
        try {
            if (await globalStore.actions.getProjects(restore) === false) return
        } catch { /* liste rafraîchie plus tard */ }
        if (restore.isCurrent()) await router.push({ path: '/project/' + created.slug })
    } catch (error) {
        if (!restore.isCurrent()) return
        failed.value = true
        if (error?.data?.statusMessage === 'vault_locked') vaultDialog.value = true
    } finally {
        restore.stop()
        if (active) busy.value = false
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
