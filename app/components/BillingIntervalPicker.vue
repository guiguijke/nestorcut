<template>
    <div class="billing-period" role="group" :aria-label="t('plans.billing.period')">
        <button v-for="interval in ['month', 'year']" :key="interval" type="button"
            :aria-pressed="modelValue === interval"
            :aria-label="interval === 'year' && savings ? t('plans.billing.year') + ', ' + t('plans.billing.saving', { percent: savings }) : undefined"
            @click="$emit('update:modelValue', interval)">
            {{ t(`plans.billing.${interval}`) }}
            <BillingSavingsBadge v-if="interval === 'year' && savings" :percent="savings" compact />
        </button>
    </div>
</template>

<script setup>
defineProps({ modelValue: { type: String, required: true }, savings: { type: String, default: null } })
defineEmits(['update:modelValue'])
const { t } = useLocale()
</script>

<style scoped>
.billing-period {
    display: flex;
    width: fit-content;
    max-width: 100%;
    margin: 0.75rem auto;
    border: 1px solid var(--border-primary, #bdc9dc);
    border-radius: 0.5rem;
    overflow: hidden;
}
button {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-wrap: wrap;
    gap: 0.35rem;
    background: transparent;
    border: 0;
    color: inherit;
    cursor: pointer;
    font: inherit;
    padding: 0.42rem 0.9rem;
}
button[aria-pressed="true"] { background: var(--accent-primary); color: white; }
button:focus-visible { outline: 2px solid currentColor; outline-offset: -3px; }
</style>
