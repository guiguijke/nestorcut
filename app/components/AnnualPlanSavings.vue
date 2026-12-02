<template>
    <p v-if="comparison" class="annual-savings">
        <span>{{ t('plans.billing.twelveMonths') }} <s>{{ comparison.total }}</s></span>
        <BillingSavingsBadge :percent="comparison.percent" />
    </p>
</template>

<script setup>
import { annualPlanSavings } from '~/utils/planBenefits'

const props = defineProps({ plan: { type: Object, default: null } })
const { t, locale } = useLocale()
const comparison = computed(() => annualPlanSavings(props.plan, locale.value))
</script>

<style scoped>
.annual-savings {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 0.25rem 0.65rem;
    margin: 0.4rem 0;
    color: var(--label-secondary);
    font-size: var(--fs-14);
}
</style>
