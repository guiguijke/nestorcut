<template>
    <span class="billing-savings-badge">{{ compact ? '−' + percent : t('plans.billing.saving', { percent }) }}</span>
</template>

<script setup>
defineProps({ percent: { type: String, required: true }, compact: Boolean })
const { t } = useLocale()
</script>

<style scoped>
.billing-savings-badge {
    display: inline-block;
    background: #e4f5ea;
    color: #15583b;
    border-radius: 999px;
    padding: 0.1em 0.65em;
    font-size: var(--fs-13);
    font-weight: 700;
    line-height: 1.4;
}
</style>
