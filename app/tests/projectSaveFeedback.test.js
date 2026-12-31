import { afterEach, describe, expect, it } from 'vitest'
import { effectScope, ref } from 'vue'
import { useProjectSaveFeedback } from '../composables/useProjectSaveFeedback'

let scope
afterEach(() => scope.stop())

function setup() {
    scope = effectScope()
    const page = ref('a')
    const owner = ref('first')
    const project = ref('/project/a')
    const sheets = ref([{}, { shapeId: 'original', count: '1' }])
    const { projectFileError, beginSave } = scope.run(() => useProjectSaveFeedback({
        context: [page, () => owner.value, () => project.value],
        sheets: () => sheets.value,
        t: (key, vars) => vars ? key + '-' + vars.n : key,
    }))
    const attempt = beginSave()
    const settings = { params: { sheets: [{}, { shapeId: 'original' }] } }
    const fail = () => attempt.fail({ detail: 'sheet_shape_missing', sheetIndex: 1 }, settings)
    return { page, owner, project, sheets, projectFileError, attempt, beginSave, fail, settings }
}

describe('sauvegarde du projet et ligne de tôle manquante', () => {
    it('efface le numéro après retrait, même avant le prochain rendu', () => {
        const { fail, sheets, projectFileError } = setup()
        fail()
        expect(projectFileError.value).toBe('projectFile.error.missingSheet-2')
        sheets.value[1].count = '2'
        expect(projectFileError.value).toBe('projectFile.error.missingSheet-2')
        sheets.value.shift()
        expect(projectFileError.value).toBe('')
    })

    it.each(['remplacement', 'nouvel ordre', 'aller-retour'])('refus tardif après %s sans numéro de ligne', change => {
        const { fail, sheets, projectFileError } = setup()
        if (change === 'nouvel ordre') sheets.value.reverse()
        else sheets.value[1].shapeId = 'nouvelle'
        if (change === 'aller-retour') sheets.value[1].shapeId = 'original'
        fail()
        expect(projectFileError.value).toBe('projectFile.error.save')
    })

    it('compare la référence de la sauvegarde avec celle de la ligne affichée', () => {
        const { settings, fail, projectFileError } = setup()
        settings.params.sheets[1].shapeId = 'différente'
        fail()
        expect(projectFileError.value).toBe('projectFile.error.save')
    })

    it.each(['page', 'project', 'owner'])('ignore les anciens refus après bascule de %s', key => {
        const test = setup()
        test.fail()
        const previous = test[key].value
        test[key].value = 'b'
        expect(test.projectFileError.value).toBe('')
        test.fail()
        expect(test.projectFileError.value).toBe('')
        test[key].value = previous
        expect(test.attempt.isCurrent()).toBe(false)
        test.fail()
        expect(test.projectFileError.value).toBe('')
    })

    it('ignore un échec après une nouvelle tentative ou le démontage', () => {
        const { fail, beginSave, projectFileError } = setup()
        const next = beginSave()
        fail()
        expect(projectFileError.value).toBe('')
        next.fail(new Error('quota'))
        expect(projectFileError.value).toBe('projectFile.error.save')
        scope.stop()
        next.fail(new Error('quota'))
        expect(projectFileError.value).toBe('')
    })
})
