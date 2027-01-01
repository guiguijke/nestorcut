<template>
    <slot />
</template>
<script setup>
import { panelKey } from '~/utils/projectWorkspace'
const props = defineProps({ tab: { type: Object, required: true } })
provide(panelKey, props.tab)
</script>
