import { prepareOfflineReport, reportStorageChanged, selectReportAccount } from '~/composables/reportTemplate'

export default defineNuxtPlugin(() => {
    const { data: user } = useNuxtData('user')
    watch(() => user.value?.id, (id) => {
        selectReportAccount(id)
        if (id) prepareOfflineReport()
    }, { immediate: true })
    window.addEventListener('online', prepareOfflineReport)
    window.addEventListener('storage', reportStorageChanged)
})
