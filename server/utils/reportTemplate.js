import { crc32, inflateSync, deflateSync } from 'node:zlib'

const MAX_PNG_BYTES = 1_400_000
const PREFIX = 'data:image/png;base64,'
const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

export function reportAccount(event) {
    const id = event.context?.auth?.userId
    if (!id) throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })
    if (getRequestHeader(event, 'x-report-account') !== encodeURIComponent(id)) {
        throw createError({ statusCode: 409, statusMessage: 'report_account_changed' })
    }
    return id
}

function invalid() {
    throw createError({ statusCode: 400, statusMessage: 'invalid_report_template' })
}

function chunk(name, data) {
    const out = Buffer.alloc(12 + data.length)
    out.writeUInt32BE(data.length)
    out.write(name, 4)
    data.copy(out, 8)
    out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4)
    return out
}

// The browser rasterizes uploads with canvas. Accept its bounded RGB/RGBA PNG,
// verify the scanlines and rebuild only the pixels, without ancillary metadata.
function cleanLogo(value) {
    if (value == null) return null
    if (typeof value !== 'string' || value.length > PREFIX.length + 4 * Math.ceil(MAX_PNG_BYTES / 3)
        || !value.startsWith(PREFIX)) invalid()
    const base64 = value.slice(PREFIX.length)
    const png = Buffer.from(base64, 'base64')
    if (png.toString('base64') !== base64 || !png.subarray(0, 8).equals(SIGNATURE)) invalid()
    let header, width, height, channels, ended = false
    const compressed = []
    for (let i = 8; i < png.length;) {
        if (i + 12 > png.length) invalid()
        const size = png.readUInt32BE(i)
        const end = i + size + 8
        if (end + 4 > png.length || png.readUInt32BE(end) !== crc32(png.subarray(i + 4, end))) invalid()
        const type = png.toString('ascii', i + 4, i + 8)
        const data = png.subarray(i + 8, end)
        if (!header && type !== 'IHDR') invalid()
        if (type === 'IHDR') {
            if (header || size !== 13) invalid()
            header = data
            width = data.readUInt32BE(0)
            height = data.readUInt32BE(4)
            channels = data[9] === 6 ? 4 : data[9] === 2 ? 3 : 0
            if (!width || width > 800 || !height || height > 400 || data[8] !== 8 || !channels
                || data[10] || data[11] || data[12]) invalid()
        } else if (type === 'IDAT') {
            compressed.push(data)
        } else if (type === 'IEND') {
            if (size || end + 4 !== png.length) invalid()
            ended = true
        } else if (type[0] === type[0].toUpperCase()) {
            invalid()
        }
        i = end + 4
    }
    if (!ended || !compressed.length) invalid()
    const stride = 1 + width * channels
    let pixels
    try {
        pixels = inflateSync(Buffer.concat(compressed), { maxOutputLength: stride * height })
    } catch { invalid() }
    if (pixels.length !== stride * height) invalid()
    for (let i = 0; i < pixels.length; i += stride) if (pixels[i] > 4) invalid()
    const clean = Buffer.concat([SIGNATURE, chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))])
    return PREFIX + clean.toString('base64')
}

function field(value, max) {
    if (value == null) return ''
    if (typeof value !== 'string' || value.length > max) invalid()
    return value.trim()
}

export function normalizeReportTemplate(body) {
    if (body?.mode === 'basic') return { mode: 'basic' }
    if (body?.mode !== 'advanced') invalid()
    return {
        mode: 'advanced',
        branding: { company: field(body.branding?.company, 120), line: field(body.branding?.line, 200), logo: cleanLogo(body.branding?.logo) },
        fields: { client: field(body.fields?.client, 200), reference: field(body.fields?.reference, 200),
            material: field(body.fields?.material, 200), comment: field(body.fields?.comment, 1000) },
    }
}
