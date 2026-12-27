import { MAX_UPLOAD_FILE_BYTES, MAX_UPLOAD_FILES } from '../../shared/constants/upload.constants.js'
import logger from '../utils/logger'

// Node borne déjà le flux à Content-Length lorsque cet en-tête est présent.
// Sans longueur, la lecture doit s'arrêter au même seuil, y compris pour
// les requêtes relayées en plusieurs blocs par un proxy.
const MB = 1024 * 1024
const JSON_LIMIT = 1 * MB
const UPLOAD_LIMIT = MAX_UPLOAD_FILE_BYTES * MAX_UPLOAD_FILES + 1 * MB
const LOCAL_RESULT_LIMIT = 64 * MB

const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

const seenChunkedPrefixes = new Set()
// Lu à chaque requête (et non au chargement) pour que les tests puissent basculer.
const rejectChunked = () => process.env.BODY_LIMIT_REJECT_CHUNKED === 'true'

export function isUploadRoute(pathname) {
    return pathname === '/api/project' || /^\/api\/project\/[^/]+\/addfiles$/.test(pathname)
}

export function bodyLimitFor(pathname, contentType = '') {
    if (pathname === '/api/user/report-template') return 2 * MB
    // La création d'un projet local transporte uniquement du JSON.
    if (isUploadRoute(pathname) && (!contentType || /^multipart\/form-data(?:\s*;|$)/i.test(contentType))) {
        return UPLOAD_LIMIT
    }
    if (/^\/api\/results\/[^/]+\/local-result$/.test(pathname)) return LOCAL_RESULT_LIMIT
    return JSON_LIMIT
}

function tooLarge() {
    return createError({ statusCode: 413, statusMessage: 'Payload Too Large' })
}

async function readLimited(req, limit) {
    const chunks = []
    let size = 0
    // Ne pas fermer le socket avant que Nitro puisse renvoyer le 413.
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length
        if (size > limit) {
            req.resume() // jeter la suite sans l'accumuler
            throw tooLarge()
        }
        chunks.push(chunk)
    }
    return Buffer.concat(chunks, size)
}

function limitStream(req, limit) {
    // H3 1.x consulte req.rawBody dans readRawBody, y compris pour le
    // JSON et le multipart. Lecture à la demande seulement, après les
    // contrôles d'accès de la route. Le webhook reçoit ses octets intacts.
    let pending
    Object.defineProperty(req, 'rawBody', {
        configurable: true,
        get() {
            return pending ??= readLimited(req, limit)
        },
    })
}

export default defineEventHandler((event) => {
    const req = event.node.req
    if (!BODY_METHODS.has(String(req.method || '').toUpperCase())) return

    const pathname = String(event.path || req.url || '').split('?')[0].replace(/\/+$/, '')
    const limit = bodyLimitFor(pathname, req.headers?.['content-type'])
    const raw = req.headers?.['content-length']
    if (raw !== undefined) {
        const length = Number(raw)
        if (!Number.isSafeInteger(length) || length < 0) {
            throw createError({ statusCode: 400, statusMessage: 'Invalid Content-Length' })
        }
        if (length > limit) throw tooLarge()
        return
    }

    if (!req.headers?.['transfer-encoding']) return
    if (limit !== UPLOAD_LIMIT) {
        if (rejectChunked()) {
            throw createError({ statusCode: 411, statusMessage: 'Length Required' })
        }
        const prefix = pathname.split('/').slice(0, 3).join('/')
        if (!seenChunkedPrefixes.has(prefix) && seenChunkedPrefixes.size < 50) {
            seenChunkedPrefixes.add(prefix)
            logger.warn('[body-limit] bounded chunked request', { prefix })
        }
    }
    limitStream(req, limit)
})
