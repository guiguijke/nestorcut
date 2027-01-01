import { createProjectFilesStore } from './files'
import { visibleOwner } from './restoreContext'
import { hasActiveJob } from './localSolverRegistry'
import { acquireProjectLock } from '~/utils/projectLock'
import { createWorkspace, workspaceKey } from '~/utils/projectWorkspace'

export function useProjectWorkspace() {
    const route = useRoute()
    const router = useRouter()
    const owner = computed(visibleOwner)
    const slug = computed(() => route.params.slug || null)
    const { t } = useLocale()
    const ws = createWorkspace({ acquire: acquireProjectLock, createFiles: createProjectFilesStore,
        owner, slug, hasJob: hasActiveJob })
    const { current, tabs, open, remove, reset } = ws
    const ready = computed(() => tabs.value.filter(tab => tab.status.value === 'ready'))
    const path = id => id ? '/project/' + encodeURIComponent(id) : '/home'

    async function close(tab) {
        if (tab.running.value) return
        if (tab.openDialogs.value && !window.confirm(t('projectTabs.confirm'))) return
        if (tab.active.value) {
            const index = tabs.value.indexOf(tab)
            const next = tabs.value[index + 1] || tabs.value[index - 1]
            await router.replace(path(next?.slug))
            if (router.currentRoute.value.params.slug === tab.slug || tab.running.value) return
        }
        await remove(tab)
    }

    // One results stream for the visible project. Keep the last complete list
    // of each hidden editor while its solver runs in the shared registry.
    function results(id, rows) {
        if (!id) return
        const tab = tabs.value.find(item => item.slug === id)
        if (tab) {
            tab.rows.value = rows.filter(row => row.projectSlug === id)
            tab.loaded.value = true
        }
    }
    async function editResult(result, option) {
        const id = result?.projectSlug
        if (!id) return
        const account = owner.value
        if (await router.push(path(id))) return
        if (account !== owner.value || router.currentRoute.value.params.slug !== id) return
        const tab = await open(id)
        if (tab?.status.value === 'opening') await tab.opened
        await nextTick()
        if (!tab || current.value !== tab || tab.dialog.value || tab.status.value !== 'ready') return
        tab.showResult({ ...result, comparisonOption: option })
        tab.startEdit.value = true
        tab.dialog.value = true
    }
    Object.assign(ws, { ready, close, results, path, editResult })
    provide(workspaceKey, ws)
    if (import.meta.client) {
        const unsubscribe = router.beforeEach(() => {
            if (current.value) current.value.scroll = window.scrollY
        })
        watch(owner, reset, { flush: 'sync' })
        onMounted(() => {
            watch([owner, slug], ([account, id]) => {
                if (account && id) open(id)
            }, { immediate: true })
        })
        // A restored document must never resume editing on a stale grant.
        const hide = event => { if (event.persisted) reset() }
        const restore = event => { if (event.persisted) window.location.reload() }
        window.addEventListener('pagehide', hide)
        window.addEventListener('pageshow', restore)
        onBeforeUnmount(() => {
            unsubscribe()
            window.removeEventListener('pagehide', hide)
            window.removeEventListener('pageshow', restore)
            reset()
        })
    }
    return ws
}
