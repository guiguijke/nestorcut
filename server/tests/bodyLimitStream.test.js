import { PassThrough } from 'node:stream'
import { createEvent, readBody, readMultipartFormData, readRawBody } from 'h3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import './helpers/h3Shims'
import bodyLimit from '../middleware/0_body_limit'

vi.mock('~~/server/utils/logger', () => ({ default: { warn: vi.fn() } }))

const MB = 1024 * 1024
function request(path = '/api/stripe/webhook', contentType = 'application/json') {
    const req = new PassThrough()
    req.method = 'POST'
    req.url = path
    req.headers = { 'content-type': contentType, 'transfer-encoding': 'chunked' }
    return createEvent(req, {})
}

describe('limites des requêtes en flux avec les lecteurs H3', () => {
    beforeEach(() => vi.stubEnv('BODY_LIMIT_REJECT_CHUNKED', 'false'))
    afterEach(() => vi.unstubAllEnvs())

    it.each([MB - 1, MB])('garde les %i octets bruts, même si un caractère est coupé', async size => {
        const e = request()
        await bodyLimit(e)
        expect(e.node.req.readableFlowing).toBeNull()
        const text = JSON.stringify({ label: 'é', value: '' })
        const raw = Buffer.from(text + ' '.repeat(size - Buffer.byteLength(text)))
        const i = raw.indexOf('é') + 1
        const promise = readRawBody(e, false)
        e.node.req.write(raw.subarray(0, i))
        e.node.req.end(raw.subarray(i))
        expect((await promise).equals(raw)).toBe(true)
        expect(await readRawBody(e)).toBe(raw.toString())
        expect(await readBody(e)).toEqual({ label: 'é', value: '' })
    })

    it('renvoie 413 dès le premier octet excédentaire, avant la fin du flux', async () => {
        const e = request()
        await bodyLimit(e)
        const result = readRawBody(e, false)
        e.node.req.write(Buffer.alloc(MB))
        await new Promise(resolve => setImmediate(resolve))
        e.node.req.write(Buffer.from('!'))
        try {
            const outcome = await Promise.race([
                result.catch(err => err.statusCode),
                new Promise(resolve => setImmediate(() => resolve('pending'))),
            ])
            expect(outcome).toBe(413)
            expect(e.node.req.destroyed).toBe(false)
            await expect(readBody(e)).rejects.toMatchObject({ statusCode: 413 })
        } finally {
            e.node.req.end()
        }
    })

    it('borne la création JSON d’un projet sans lui accorder le plafond multipart', async () => {
        const fixed = request('/api/project')
        fixed.node.req.headers = { 'content-type': 'application/json', 'content-length': String(MB + 1) }
        expect(() => bodyLimit(fixed)).toThrow(expect.objectContaining({ statusCode: 413 }))
        const e = request('/api/project/?local=1', 'application/json; charset=utf-8')
        await bodyLimit(e)
        e.node.req.end(Buffer.alloc(MB + 1))
        await expect(readBody(e)).rejects.toMatchObject({ statusCode: 413 })
    })

    it('conserve les plafonds distincts du modèle, du résultat et des pièces jointes', async () => {
        for (const path of ['/api/user/report-template', '/api/results/job/local-result']) {
            const e = request(path)
            await bodyLimit(e)
            e.node.req.end(Buffer.alloc(MB + 1))
            expect((await readRawBody(e, false)).length).toBe(MB + 1)
        }
        const e = request('/api/project/p/addfiles', 'multipart/form-data; boundary=example')
        await bodyLimit(e)
        const result = readMultipartFormData(e)
        e.node.req.write('--example\r\nContent-Disposition: form-data; name="dxf"; filename="a.dxf"\r\n\r\n')
        e.node.req.write(Buffer.alloc(MB + 1, 65))
        e.node.req.end('\r\n--example--\r\n')
        expect((await result)[0].data.length).toBe(MB + 1)
    })

    it('ne transmet aucun corps partiel en cas de coupure', async () => {
        const e = request()
        await bodyLimit(e)
        const result = readRawBody(e)
        e.node.req.write('{"x":')
        e.node.req.destroy(new Error('interrupted'))
        await expect(result).rejects.toThrow('interrupted')
    })
})
