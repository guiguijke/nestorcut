import { createError } from 'h3'

// Une restauration peut traverser un changement de session dans un autre
// onglet. Cette condition facultative ne remplace jamais les droits de la route.
export function assertExpectedProjectOwner(event) {
    const expected = getRequestHeader(event, 'x-nestorcut-expected-owner')
    if (expected === undefined) return
    const userId = event.context?.auth?.userId
    if (!userId) throw createError({ statusCode: 401, message: 'Unauthorized' })
    if (expected !== encodeURIComponent(String(userId))) {
        throw createError({ statusCode: 409, statusMessage: 'project_account_changed' })
    }
}
