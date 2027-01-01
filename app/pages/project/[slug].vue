<template>
    <section v-if="state !== 'ready'" class="project-access" role="status" :data-testid="blocked ? 'project-locked' : 'project-opening'">
        <p>{{ t(blocked ? (state === 'busy' ? 'projectTabs.busy' : 'projectTabs.unavailable') : 'projectTabs.opening') }}</p>
        <div v-if="blocked">
            <button type="button" class="retry" data-testid="project-retry" @click="open(slug)">{{ t('result.tryAgain') }}</button>
            <NuxtLink to="/home">{{ t('home.newNesting') }}</NuxtLink>
        </div>
    </section>
</template>

<script setup>
import { useWorkspace } from '~/utils/projectWorkspace'

definePageMeta({ layout: 'auth', middleware: 'auth' })
const { current, slug, open } = useWorkspace()
const { t } = useLocale()
const state = computed(() => current.value?.status.value)
const blocked = computed(() => state.value === 'busy' || state.value === 'unavailable')
</script>

<style scoped>
.project-access { background: var(--surface); padding: 24px; border: 1px solid var(--border-strong); border-radius: var(--radius-l); }
.project-access div { display: flex; flex-wrap: wrap; align-items: center; gap: 18px; margin-top: 16px; }
.retry { color: var(--on-accent); background: var(--accent); border: none; border-radius: var(--radius); padding: 10px 16px; cursor: pointer; }
</style>
