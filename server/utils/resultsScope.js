import { createHash } from 'node:crypto'
import { getCookie, getQuery } from 'h3'

// EventSource réutilise son URL avec les cookies courants. Cette précondition
// sert uniquement à refuser un flux après changement ou recréation de compte.
// Ni recherche de compte par cette valeur, ni stockage, ni journalisation.
function digest(...fields) {
    return createHash('sha256').update(JSON.stringify(fields)).digest('hex').slice(0, 32)
}

function scopeFor(nonce, userId, accountId) {
    const tag = digest('nestorcut:results-account:v2', nonce, userId, String(accountId))
    return nonce + '.' + tag
}

export function resultsScope(event, userId) {
    const accountId = event.context.auth?.resultsAccountId
    const cookie = event.node?.req?.headers?.cookie && getCookie(event, 'sessionId')
    if (!cookie && accountId == null) return
    // Une identité incomplète doit entraîner un refus côté flux.
    if (!userId || !cookie || accountId == null) return null
    const nonce = digest('nestorcut:results-nonce:v2', cookie)
    return scopeFor(nonce, userId, accountId)
}

export function resultsSessionChanged(event, userId) {
    const { scope } = getQuery(event)
    if (scope === undefined) return false // Client antérieur.
    const accountId = event.context.auth?.resultsAccountId
    if (!userId || accountId == null || typeof scope !== 'string' || !/^[a-f0-9]{32}\.[a-f0-9]{32}$/.test(scope)) return true
    // Le cookie peut avoir été renouvelé dans un autre onglet du même compte.
    // Garder le nonce présenté et vérifier le compte réellement authentifié.
    return scope !== scopeFor(scope.slice(0, 32), userId, accountId)
}

// Une réponse SSE finie ne crée ni boucle de lecture ni minuteur.
export function endResultsStream(event) {
    setHeader(event, 'Content-Type', 'text/event-stream')
    setHeader(event, 'Cache-Control', 'no-store')
    return 'data: {"type":"sessionChanged"}\n\n'
}
