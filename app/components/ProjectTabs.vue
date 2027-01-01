<template>
    <nav v-if="tabs.length" class="tabs" :class="{ 'tabs--overlay': current?.openDialogs.value }" data-testid="project-tabs" :aria-label="t('projectTabs.label')">
        <div class="tabs__inner">
            <div ref="strip" class="tabs__strip">
                <div v-for="tab in tabs" :key="tab.key" class="tabs__item" :class="{ 'is-current': tab === current }">
                    <NuxtLink :to="path(tab.slug)" class="tabs__link" :title="name(tab)"
                              :data-testid="'project-tab-' + tab.slug">
                        <span v-if="tab.running.value" class="tabs__busy" role="img" :aria-label="t('projectTabs.running')" />
                        <svg v-else-if="tab.status.value === 'busy'" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true">
                            <rect x="3" y="7" width="10" height="8" rx="1.5"/><path d="M5 7V5a3 3 0 1 1 6 0v2"/>
                        </svg>
                        <span class="tabs__name">{{ name(tab) }}</span>
                    </NuxtLink>
                    <button type="button" class="tabs__close" :disabled="tab.running.value"
                            :aria-label="t('projectTabs.close', { name: name(tab) })"
                            :title="tab.running.value ? t('projectTabs.running') : t('common.close')"
                            :data-testid="'project-close-' + tab.slug" @click="close(tab)">
                        <svg width="14" height="14" viewBox="0 0 14 14" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M3 3l8 8m0-8-8 8"/></svg>
                    </button>
                </div>
            </div>
            <NuxtLink to="/home" data-testid="project-new-tab" class="tabs__add" :title="t('home.newNesting')" :aria-label="t('home.newNesting')">
                <svg width="18" height="18" viewBox="0 0 18 18" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M2 9h14M9 2v14"/></svg>
            </NuxtLink>
        </div>
    </nav>
</template>

<script setup>
import { useWorkspace } from '~/utils/projectWorkspace'
const { tabs, current, close, path } = useWorkspace()
const { t } = useLocale()
const strip = ref()
function name(tab) {
    const item = globalStore.getters.projectsList?.find(row => row.slug === tab.slug)
    return item?.isDemo ? t('demo.projectName') : tab.title.value || item?.name || tab.slug
}
watch([current, () => current.value?.title.value], () => {
    const root = strip.value
    const active = root?.querySelector('.is-current')
    if (!active) return
    const delta = active.offsetLeft - root.scrollLeft
    if (delta < 0) root.scrollLeft += delta
    else if (delta + active.offsetWidth > root.clientWidth) root.scrollLeft += delta + active.offsetWidth - root.clientWidth
}, { flush: 'post' })
</script>

<style scoped>
.tabs { position: sticky; top: 0; z-index: 6; background: var(--surface); border-bottom: 1px solid var(--border-strong); }
.tabs--overlay { position: fixed; left: 0; right: 0; }
.tabs__inner, .tabs__strip, .tabs__item, .tabs__link, .tabs__add, .tabs__close { display: flex; align-items: center; }
.tabs__inner { max-width: 1760px; margin: auto; padding: 0 10px; height: 46px; gap: 6px; }
.tabs__strip { position: relative; min-width: 0; overflow-x: auto; scrollbar-width: thin; gap: 4px; }
.tabs__item { flex: none; max-width: min(260px, 62vw); color: var(--text-2); border-radius: 6px; }
.tabs__item:hover, .tabs__add:hover { background: var(--background-primary); }
.tabs__item.is-current { color: var(--accent); background: var(--info-bg); box-shadow: inset 0 -2px var(--accent); }
.tabs__link { flex: 1; min-width: 0; color: inherit; gap: 8px; padding: 0 6px 0 12px; height: 36px; text-decoration: none; font-size: var(--fs-14); font-weight: 600; }
.tabs__name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tabs__busy { flex: none; width: 9px; height: 9px; border-radius: 50%; background: var(--accent); }
.tabs__add, .tabs__close { background: transparent; color: inherit; flex: none; justify-content: center; width: 32px; height: 34px; border: 0; border-radius: 6px; cursor: pointer; }
.tabs__close:hover:not(:disabled) { background: var(--border-strong); }
.tabs__close:disabled { opacity: .35; cursor: wait; }
.tabs__add { color: var(--accent); }
.tabs :focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
@media print { .tabs { display: none; } }
</style>
