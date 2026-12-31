import { onScopeDispose, ref, watch } from 'vue'

// Le numéro de ligne n'est valable que pour les références du clic.
// Un aller-retour entre deux projets ne réactive pas une ancienne tentative.
export function useProjectSaveFeedback({ context, sheets, t }) {
    const projectFileError = ref('')
    let attempt = 0
    let revision = 0
    function invalidate() {
        attempt++
        projectFileError.value = ''
    }
    watch(context, invalidate, { flush: 'sync' })
    onScopeDispose(invalidate)
    watch(() => JSON.stringify((sheets() ?? []).map(sheet => sheet?.shapeId ?? null)), () => {
        revision++
        projectFileError.value = ''
    }, { flush: 'sync' })

    function beginSave() {
        invalidate()
        const token = attempt
        const atClick = revision
        const isCurrent = () => token === attempt
        function fail(error, settings) {
            if (!isCurrent()) return
            const index = error?.sheetIndex
            const expected = settings?.params?.sheets?.[index]?.shapeId
            const sameSheet = error?.detail === 'sheet_shape_missing' && atClick === revision
                && Number.isInteger(index) && index >= 0 && expected && sheets()?.[index]?.shapeId === expected
            projectFileError.value = sameSheet
                ? t('projectFile.error.missingSheet', { n: index + 1 })
                : t('projectFile.error.save')
        }
        return { isCurrent, fail }
    }
    return { projectFileError, beginSave }
}
