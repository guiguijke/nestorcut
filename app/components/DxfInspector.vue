<template>
    <button type="button" class="inspect" data-testid="dxf-inspect" :disabled="busy" @click="open = true">
        {{ dxfInspectorTitle(locale) }}
    </button>
    <DialogWrapper v-model:is-modal-open="open" lock-scroll backdrop="dim">
        <LazyDxfDiagnosticDialog
            v-if="open"
            :project-files="projectFiles"
            :busy="busy"
            @close="open = false"
            @import="$emit('import', $event)"
        />
    </DialogWrapper>
</template>

<script setup>
import { ref } from 'vue'
import { dxfInspectorTitle } from '~/utils/dxfDiagnosticText'

defineProps({ projectFiles: { type: Array, default: () => [] }, busy: Boolean })
defineEmits(['import'])
const { locale } = useLocale()
const open = ref(false)
</script>

<style scoped>
.inspect {
    height: 36px;
    font-size: var(--fs-13);
    padding: 8px 12px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    background: var(--surface);
    color: var(--text);
    font-weight: 600;
    cursor: pointer;
}
.inspect:hover { border-color: currentColor; }
.inspect:disabled { opacity: .6; cursor: default; }
</style>
