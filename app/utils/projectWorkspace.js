import { computed, inject, ref, shallowRef } from 'vue'

export const workspaceKey = Symbol('project workspace')
export const panelKey = Symbol('project panel')
export const useWorkspace = () => inject(workspaceKey, null)
export const usePanel = () => inject(panelKey, null)

// Consumers inside an editor always keep their own store, even across awaits.
// The single results sidebar follows the visible project instead.
export function usePanelFiles(fallback) {
    const panel = usePanel()
    const workspace = useWorkspace()
    if (panel) return panel.files
    if (!workspace) return fallback
    function visibleFiles() {
        const tab = workspace.current.value
        return tab?.status.value === 'ready' ? tab.files : fallback
    }
    return {
        get getters() { return visibleFiles().getters },
        get actions() { return visibleFiles().actions },
    }
}

// Register the operation before even its first dynamic import. Sign-out
// detaches the panel immediately but keeps the grant until all writes end.
export function withPanelWrite(tab, action) {
    if (!tab) return action()
    if (tab.status.value !== 'ready') return
    let finish
    const barrier = new Promise(resolve => { finish = resolve })
    tab.writes.add(barrier)
    tab.writing.value++
    return (async () => {
        try { return await action() }
        finally {
            tab.writes.delete(barrier)
            tab.writing.value--
            finish()
        }
    })()
}

// One outstanding lock request per slug. The browser owns the actual lock.
// A late grant cannot open a panel after sign-out, dismissal or disposal.
export function createWorkspace({ acquire, createFiles, owner, slug, hasJob }) {
    const tabs = shallowRef([])
    const current = computed(() => tabs.value.find(tab => tab.slug === slug.value && tab.owner === owner.value))
    let serial = 0

    function remove(tab) {
        if (!tabs.value.includes(tab)) return
        tabs.value = tabs.value.filter(item => item !== tab)
        tab.status.value = 'closed'
        const pending = tab.files?.dispose()
        if (pending || tab.writes.size) {
            return Promise.allSettled([pending, ...tab.writes]).then(() => tab.lock?.release())
        }
        return tab.lock?.release()
    }

    async function open(id) {
        const account = owner.value
        if (!id || !account) return
        const found = tabs.value.find(tab => tab.slug === id && tab.owner === account)
        if (found && !['busy', 'unavailable'].includes(found.status.value)) return found
        const tab = found ?? {
            key: ++serial, slug: id, owner: account, status: ref('opening'),
            title: ref(''), rows: shallowRef([]), result: shallowRef({}), file: shallowRef({}),
            startEdit: ref(false), dialog: ref(false), fileDialog: ref(false), fullscreen: ref(false), report: ref(false),
            loaded: ref(false), writes: new Set(), writing: ref(0),
            submitting: ref(false), openDialogs: ref(0), scroll: 0,
        }
        tab.status.value = 'opening'
        if (!found) {
            tab.active = computed(() => current.value === tab)
            tab.running = computed(() => tab.status.value === 'ready'
                && (tab.submitting.value || tab.writing.value > 0 || tab.files.getters.fileBusy || hasJob(id)))
            tab.showResult = result => { tab.result.value = { ...result } }
            tabs.value = [...tabs.value, tab]
        }
        let settled
        tab.opened = new Promise(resolve => { settled = resolve })
        const valid = () => owner.value === account && tabs.value.includes(tab)
        try {
            const lock = await acquire(account, id)
            if (!valid()) return lock?.release()
            if (!lock) {
                tab.status.value = 'busy'
                return tab
            }
            tab.lock = lock
            tab.files = createFiles({ isActive: () => tab.active.value })
            tab.status.value = 'ready'
        } catch {
            tab.lock?.release()
            if (valid()) tab.status.value = 'unavailable'
        } finally {
            settled()
        }
        return tab
    }

    function reset() {
        for (const tab of tabs.value) remove(tab)
    }
    return { tabs, current, slug, open, remove, reset }
}
