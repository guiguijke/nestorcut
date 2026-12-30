import { unref, watch } from 'vue'

export function visibleOwner() {
    const id = typeof authStore !== 'undefined' && unref(authStore.getters?.user)?.id
    return id ? String(id) : null
}

// Une tentative ne redevient pas valide après un aller-retour du compte
// ou du projet. Changer de page seul permet encore de supprimer le projet
// incomplet du même propriétaire. Le serveur vérifie séparément le cookie.
export function beginRestoreContext(sourceCurrent = () => true) {
    const owner = visibleOwner()
    let ownerChanged = false
    let sourceChanged = !sourceCurrent()
    const stop = watch([visibleOwner, sourceCurrent], ([id, current]) => {
        if (id !== owner) ownerChanged = true
        if (!current) sourceChanged = true
    }, { flush: 'sync' })
    const sameOwner = () => !ownerChanged && owner === visibleOwner()
    return {
        owner, stop, sameOwner,
        isCurrent: () => sameOwner() && !sourceChanged && sourceCurrent(),
        request: owner ? { headers: { 'X-NestorCut-Expected-Owner': encodeURIComponent(owner) } } : {},
    }
}

// L'appelant qui a commencé la tentative conserve la surveillance jusqu'à
// la fin de ses effets (actualisation de la liste, éventuelle navigation).
export async function withRestoreContext({ restore, isCurrent }, action) {
    if (restore) return action(restore)
    const context = beginRestoreContext(isCurrent)
    try {
        return await action(context)
    } finally {
        context.stop()
    }
}
