/**
 * Lecteur / écrivain de fichier `.job` SheetCam — lot J1 de
 * `docs/ETUDE-JOB-SHEETCAM-2026-09-11.md` §8.
 *
 * UN SEUL CODE pour le navigateur et pour le serveur : aucune dépendance
 * Node, aucun `TextDecoder` (l'encodage est traité octet par octet, voir
 * plus bas), entrée et sortie en `Uint8Array`.
 *
 * ---------------------------------------------------------------------------
 * Ce qu'est le fichier, MESURÉ sur les quatorze `.job` réels du propriétaire
 * (SheetCam TNG, `FileVersion=1003`) — chaque point est un fait, pas une
 * hypothèse :
 *
 *  - du TEXTE INI en `CRLF` (287 CRLF, zéro LF nu sur la fixture), puis un
 *    bloc BINAIRE ;
 *  - le fichier commence par une entrée HORS SECTION (`Config=`) : un parseur
 *    qui exige une section en tête perd cette ligne ;
 *  - `[BinaryDataStart]` n'est PAS suivi d'un CRLF : les octets commencent
 *    immédiatement après le crochet fermant. Écrire un saut de ligne ici
 *    décale tout le cache géométrique de SheetCam ;
 *  - le bloc binaire est la géométrie en cache des dessins ORIGINAUX, liée
 *    aux sections `[Part N]` par leur RANG (règle 6 de l'étude) : il est
 *    recopié tel quel, jamais décodé, jamais réordonné ;
 *  - les nombres sont écrits au format `%.15g` (`-1.5707963267949` pour
 *    −π/2, `66.828` sans zéros de queue), et le générateur du 11/09 a écrit
 *    `Angle=-0` pour un angle nul négatif : `formatJobNumber` reproduit les
 *    deux, **y compris le zéro négatif** (`String(-0)` rend « 0 » en
 *    JavaScript — un octet de différence sur le fichier rendu) ;
 *  - l'ordre des sections n'est ni alphabétique sensible à la casse ni
 *    insensible (`[pathRules]` vient APRÈS `[Part 4]` et AVANT `[Table]`) :
 *    c'est l'ordre de QSettings. On ne le recalcule donc jamais — on
 *    PRÉSERVE l'ordre lu, et une section `[Part N]` neuve s'insère juste
 *    après la dernière section `Part …` existante, ce qui reproduit à
 *    l'octet près le fichier de référence du 11/09.
 *
 * Ce module ne convertit AUCUNE pose (c'est le lot J2) : il lit ce qui est
 * écrit et écrit ce qu'on lui donne.
 */

// Versions dont la forme est mesurée. Tout le reste est refusé plutôt que
// deviné : un `.job` d'une autre version peut porter d'autres clés, et un
// fichier réécrit de travers casse le job de découpe d'un atelier.
export const SUPPORTED_JOB_VERSIONS = [1003]

/** Marqueur de début du bloc binaire (section sans saut de ligne derrière). */
const BINARY_MARKER = '[BinaryDataStart]'

/** Ordre de coupe « manuel, pièces groupées » — seul mode qui fait respecter
 *  `[OpOrder]` par l'optimiseur de trajet (règle 8 de l'étude). */
export const OPTIMISATION_MANUAL_KEEP_PARTS = 3

/**
 * Erreur de lecture d'un `.job`. `code` est une clé i18n (`sheetcamJob.*`) et
 * `params` porte les nombres à afficher — jamais de message technique brut à
 * l'écran (piège #24 : un nombre nu est incompréhensible).
 */
export class SheetCamJobError extends Error {
    constructor(code, params = {}) {
        super(code)
        this.name = 'SheetCamJobError'
        this.code = code
        this.params = params
    }
}

// --- encodage --------------------------------------------------------------
//
// La partie texte est traitée en latin-1 : un octet = un point de code. Ce
// n'est pas une hypothèse sur l'encodage de SheetCam, c'est le seul moyen de
// garantir que « lire puis écrire » rende les MÊMES OCTETS, quel que soit
// l'encodage réel des noms (un nom accentué en UTF-8 traverse intact, ses
// deux octets restant deux points de code). Un appelant qui veut AFFICHER un
// nom le décode lui-même à sa frontière (AGENTS #25, même discipline que les
// unités).

function bytesToLatin1(bytes) {
    let out = ''
    const CHUNK = 8192
    for (let i = 0; i < bytes.length; i += CHUNK) {
        out += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK))
    }
    return out
}

function latin1ToBytes(text) {
    const out = new Uint8Array(text.length)
    for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff
    return out
}

// --- nombres ---------------------------------------------------------------

/**
 * Format `%.15g` du C, celui qu'emploie le fichier de référence.
 *
 * Quinze chiffres significatifs, zéros de queue retirés, bascule en notation
 * exponentielle quand l'exposant sort de [−4, 15[ — et **zéro négatif rendu
 * « -0 »**, parce que le fichier de référence l'écrit ainsi (`Angle=-0` pour
 * un angle moteur nul, la règle 3 posant `Angle = −θ`).
 */
export function formatJobNumber(value) {
    const x = Number(value)
    if (!Number.isFinite(x)) {
        throw new SheetCamJobError('sheetcamJob.badNumber', { value: String(value) })
    }
    if (x === 0) return Object.is(x, -0) ? '-0' : '0'

    const exp = Math.floor(Math.log10(Math.abs(x)))
    if (exp < -4 || exp >= 15) {
        // %g : mantisse à 15 chiffres, zéros de queue retirés, exposant à
        // deux chiffres au moins (« 1e+16 », « 1.5e-07 »).
        let [mant, e] = x.toExponential(14).split('e')
        if (mant.includes('.')) mant = mant.replace(/0+$/, '').replace(/\.$/, '')
        const sign = e[0] === '-' ? '-' : '+'
        const digits = e.slice(1).padStart(2, '0')
        return `${mant}e${sign}${digits}`
    }
    let s = x.toPrecision(15)
    if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '')
    return s
}

function parseNumber(raw, fallback = null) {
    if (raw == null || raw === '') return fallback
    const x = Number(raw)
    return Number.isFinite(x) ? x : fallback
}

// --- lecture ---------------------------------------------------------------

/**
 * Découpe le `.job` en lignes STRUCTURÉES + bloc binaire.
 *
 * `lines` est la vérité de forme : chaque entrée est `{kind}` avec
 * `kind: 'section' | 'entry' | 'raw'`, et la sérialisation les réémet dans
 * l'ordre. Rien n'est trié, rien n'est normalisé.
 */
function splitJob(bytes) {
    const all = bytesToLatin1(bytes)
    const at = all.indexOf(BINARY_MARKER)
    if (at < 0) throw new SheetCamJobError('sheetcamJob.noBinaryBlock')

    const text = all.slice(0, at)
    // Le marqueur ET tout ce qui suit : recopiés en octets, jamais touchés.
    const binary = bytes.subarray(at)

    const lines = []
    // Le texte finit par un CRLF juste avant le marqueur : le dernier
    // morceau du split est vide et ne doit pas devenir une ligne.
    const rawLines = text.split('\r\n')
    if (rawLines.length && rawLines[rawLines.length - 1] === '') rawLines.pop()
    for (const line of rawLines) {
        if (line.startsWith('[') && line.endsWith(']')) {
            lines.push({ kind: 'section', name: line.slice(1, -1) })
            continue
        }
        const eq = line.indexOf('=')
        if (eq > 0) {
            lines.push({ kind: 'entry', key: line.slice(0, eq), value: line.slice(eq + 1) })
            continue
        }
        lines.push({ kind: 'raw', text: line })
    }
    return { lines, binary }
}

/** Valeur d'une clé dans une section (première occurrence), ou null. */
function getEntry(lines, section, key) {
    let inside = section === null
    for (const line of lines) {
        if (line.kind === 'section') {
            inside = line.name === section
            continue
        }
        if (inside && line.kind === 'entry' && line.key === key) return line.value
    }
    return null
}

/** Noms de sections présents, dans l'ordre du fichier. */
function sectionNames(lines) {
    return lines.filter((l) => l.kind === 'section').map((l) => l.name)
}

/** Toutes les entrées d'une section, dans l'ordre. */
function sectionEntries(lines, section) {
    const out = []
    let inside = false
    for (const line of lines) {
        if (line.kind === 'section') { inside = line.name === section; continue }
        if (inside && line.kind === 'entry') out.push(line)
    }
    return out
}

/**
 * Est-ce un `.job` SheetCam ? Par SIGNATURE DE CONTENU, jamais par extension
 * (piège AGENTS #31 : les slugs d'upload finissaient tous en `.dxf` quel que
 * soit le format réel).
 *
 * Ce que la signature regarde, mesuré sur les onze `.job` d'essai :
 *  - le fichier commence par l'entrée HORS SECTION `Config=` (les 80 premiers
 *    octets de chacun : `C o n f i g = \r \n [ C u t o f f ] …`) ;
 *  - et il porte `[Misc]` avec un `FileVersion=`, plus le marqueur
 *    `[BinaryDataStart]`.
 *
 * Pourquoi ce test doit vivre EN JS, avant le wasm : le détecteur de
 * l'importeur wasm est à deux branches (premier octet non blanc `<` ⇒ SVG,
 * TOUT LE RESTE ⇒ DXF). Un `.job` bien formé n'y serait donc pas rejeté : il
 * partirait dans l'importeur DXF et ressortirait en « erreur d'analyse »
 * générique — un message faux pour un fichier parfaitement valide. On ne
 * touche pas au détecteur Rust pour autant : l'étendre imposerait un rebuild
 * du wasm (piège #33b) et casserait le contrat à deux branches que ses
 * propres tests verrouillent.
 *
 * On ne lit que la TÊTE du fichier : un `.job` porte un bloc binaire, et un
 * fichier étranger de plusieurs mégaoctets n'a pas à être décodé en entier
 * pour être écarté.
 */
export function isSheetCamJob(bytes, headBytes = 64 * 1024) {
    if (!(bytes instanceof Uint8Array) || bytes.length < BINARY_MARKER.length) return false
    const head = bytesToLatin1(bytes.subarray(0, Math.min(bytes.length, headBytes)))
    // BOM UTF-8 toléré : un éditeur de texte peut en avoir posé un.
    const text = head.startsWith('﻿') || head.startsWith('ï»¿')
        ? head.replace(/^(﻿|ï»¿)/, '')
        : head
    if (!text.startsWith('Config=')) return false
    return text.includes('[Misc]') && /(^|\r\n)FileVersion=/.test(text)
}

/**
 * Répare un texte UTF-8 lu en latin1 — les chemins accentués des `.job`.
 *
 * Le texte d'un `.job` est décodé OCTET PAR OCTET (latin1, pour que le bloc
 * binaire fasse des allers-retours exacts). SheetCam écrit les chemins en
 * UTF-8 : « Pièce » y est `50 69 c3 a8 63 65` et la lecture latin1 rend
 * « PiÃ¨ce » — un nom qui n'apparie AUCUN fichier déposé. Cette réparation
 * ne s'applique qu'aux noms DÉRIVÉS (appariement, affichage) : le texte
 * canonique et le binaire ne passent JAMAIS ici, leurs octets ne bougent pas.
 * Idempotent sur l'ASCII pur ; rend la chaîne telle quelle si les octets ne
 * forment pas de l'UTF-8 valide (mieux vaut un nom approchant qu'un nom
 * détruit).
 */
function repairUtf8Latin1(s) {
    const str = String(s)
    let needs = false
    for (let i = 0; i < str.length; i++) {
        const c = str.charCodeAt(i)
        if (c >= 0x80) { needs = true; break }
    }
    if (!needs) return str
    try {
        const bytes = new Uint8Array(str.length)
        for (let i = 0; i < str.length; i++) bytes[i] = str.charCodeAt(i) & 0xff
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
        return str
    }
}

/** Nom de fichier seul, chemin Windows ou POSIX (règle 9 : un `.job` déposé
 *  chez nous porte le chemin absolu du disque de l'utilisateur). Les accents
 *  du chemin sont réparés (voir `repairUtf8Latin1`) : c'est LA clé qui
 *  appariée le dessin déposé — le fichier sur le disque de l'utilisateur
 *  s'appelle « Pièce », pas « PiÃ¨ce ». */
export function jobDrawingName(drawingFile) {
    const s = String(drawingFile || '')
    const cut = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'))
    return repairUtf8Latin1(cut >= 0 ? s.slice(cut + 1) : s)
}

/**
 * Lit un `.job`. Rend la forme préservée (`lines`, `binary`) ET la lecture
 * produit : tôle, kerf, pièces, opérations.
 *
 * Lève `SheetCamJobError` si le fichier n'a pas de bloc binaire, si la
 * version n'est pas dans la liste blanche, ou s'il ne porte aucune pièce.
 */
export function parseSheetCamJob(bytes) {
    if (!(bytes instanceof Uint8Array)) {
        throw new SheetCamJobError('sheetcamJob.notBytes')
    }
    const { lines, binary } = splitJob(bytes)

    const rawVersion = getEntry(lines, 'Misc', 'FileVersion')
    const fileVersion = parseNumber(rawVersion)
    if (fileVersion === null || !SUPPORTED_JOB_VERSIONS.includes(fileVersion)) {
        throw new SheetCamJobError('sheetcamJob.unsupportedVersion', {
            version: rawVersion == null ? '?' : String(rawVersion),
            supported: SUPPORTED_JOB_VERSIONS.join(', '),
        })
    }

    const names = sectionNames(lines)
    const partIndexes = names
        .map((n) => /^Part (\d+)$/.exec(n))
        .filter(Boolean)
        .map((m) => Number(m[1]))
    if (!partIndexes.length) throw new SheetCamJobError('sheetcamJob.noParts')

    const parts = partIndexes.map((index) => {
        const s = `Part ${index}`
        const drawingFile = getEntry(lines, s, 'DrawingFile') || ''
        const operations = names
            .map((n) => new RegExp(`^Part ${index}/Operation(\\d+)$`).exec(n))
            .filter(Boolean)
            .map((m) => {
                const os = `Part ${index}/Operation${m[1]}`
                return {
                    index: Number(m[1]),
                    type: getEntry(lines, os, 'Type') || '',
                    name: getEntry(lines, os, 'Name') || '',
                    layer: getEntry(lines, os, 'Layer') || '',
                    tool: parseNumber(getEntry(lines, os, 'Tool')),
                    contourMethod: parseNumber(getEntry(lines, os, 'Contour method')),
                    // Amorces : LONGUEUR et TYPE seulement — la géométrie de
                    // l'amorce est dessinée par SheetCam au G-code (§7 de
                    // l'étude). Le lot J3 s'en sert pour PRÉDIRE la réserve.
                    leadIn: parseNumber(getEntry(lines, os, 'Lead in')),
                    leadInType: parseNumber(getEntry(lines, os, 'Lead in type')),
                    leadOut: parseNumber(getEntry(lines, os, 'Lead out')),
                    leadOutType: parseNumber(getEntry(lines, os, 'Lead out type')),
                    startPosition: parseNumber(getEntry(lines, os, 'Start position')),
                    enabled: getEntry(lines, os, 'Enabled') !== '0',
                }
            })
        return {
            index,
            name: getEntry(lines, s, 'name') || '',
            drawingFile,
            drawingName: jobDrawingName(drawingFile),
            drawingDate: getEntry(lines, s, 'DrawingDate'),
            xPos: parseNumber(getEntry(lines, s, 'XPos'), 0),
            yPos: parseNumber(getEntry(lines, s, 'YPos'), 0),
            angle: parseNumber(getEntry(lines, s, 'Angle'), 0),
            hRef: parseNumber(getEntry(lines, s, 'HRef'), 0),
            vRef: parseNumber(getEntry(lines, s, 'VRef'), 0),
            // −1 = original ; sinon le RANG de l'original copié (règle 4).
            copyOf: parseNumber(getEntry(lines, s, 'copyOf'), -1),
            enabled: getEntry(lines, s, 'enabled') !== '0',
            locked: getEntry(lines, s, 'Locked') === '1',
            operations,
        }
    })

    return {
        lines,
        binary,
        fileVersion,
        count: parseNumber(getEntry(lines, 'Misc', 'Count'), parts.length),
        optimisation: parseNumber(getEntry(lines, 'Misc', 'Optimisation'), 0),
        // Tôle : le rectangle de travail, en millimètres (le `.job` est en mm
        // comme tout notre pipeline, AGENTS #25).
        work: {
            x1: parseNumber(getEntry(lines, 'Work', 'X1'), 0),
            x2: parseNumber(getEntry(lines, 'Work', 'X2'), 0),
            y1: parseNumber(getEntry(lines, 'Work', 'Y1'), 0),
            y2: parseNumber(getEntry(lines, 'Work', 'Y2'), 0),
            thickness: parseNumber(getEntry(lines, 'Work', 'Thickness')),
        },
        // Kerf de l'outil : la largeur que le plasma mange. Le lot J3 en
        // déduit l'espacement pré-rempli (2 × kerf + sécurité).
        kerfWidth: parseNumber(getEntry(lines, 'Tool0', 'Kerf width')),
        toolName: getEntry(lines, 'Tool0', 'Name') || '',
        // Les pièces ORIGINALES, dans l'ordre des rangs — cet ordre est celui
        // du bloc binaire, il ne se réarrange pas (règle 6).
        parts,
    }
}

/**
 * Lot J10-a (§9.77 point 11) — la section `[Work/keepout]` (zone
 * d'exclusion sur la tôle) est--elle ACTIVE ? Présente dans les 50 `.job`
 * du poste, mais à coins ZÉRO sur tous (« à zéro », mesure du §9.77) :
 * tant qu'elle n'est pas comprise, un fichier qui la porte NON NULLE doit
 * être DIT au dépôt — elle peut coûter de la matière en silence. Rend la
 * liste des coins non nuls (vide = inactive ou absente).
 */
export function jobKeepoutCorners(job) {
    const corners = []
    let inside = false
    for (const line of job.lines || []) {
        if (line.kind === 'section') { inside = line.name === 'Work/keepout'; continue }
        if (!inside || line.kind !== 'entry') continue
        const m = /^Corner (\d)([XY])$/.exec(line.key)
        if (m) {
            const v = Number(line.value)
            if (Number.isFinite(v) && v !== 0) corners.push({ corner: m[1], axis: m[2], value: v })
        }
    }
    return corners
}

/** Largeur et hauteur de la tôle lues dans `[Work]`. */
export function jobSheet(job) {
    return {
        width: Math.abs((job.work.x2 ?? 0) - (job.work.x1 ?? 0)),
        height: Math.abs((job.work.y2 ?? 0) - (job.work.y1 ?? 0)),
    }
}

// --- écriture --------------------------------------------------------------

/** Sérialise la forme préservée : lignes + CRLF, puis le bloc binaire COLLÉ
 *  au marqueur (aucun saut de ligne — mesuré). */
export function serializeSheetCamJob(job) {
    let text = ''
    for (const line of job.lines) {
        if (line.kind === 'section') text += `[${line.name}]\r\n`
        else if (line.kind === 'entry') text += `${line.key}=${line.value}\r\n`
        else text += `${line.text}\r\n`
    }
    const head = latin1ToBytes(text)
    const out = new Uint8Array(head.length + job.binary.length)
    out.set(head, 0)
    out.set(job.binary, head.length)
    return out
}

/** Copie profonde des lignes (l'écriture ne mute jamais le job lu). */
function cloneLines(lines) {
    return lines.map((l) => ({ ...l }))
}

/** Pose la valeur d'une clé existante d'une section ; rend false si la clé
 *  n'y est pas (on n'invente pas de clé dans un format qu'on ne maîtrise
 *  pas entièrement). */
function setEntry(lines, section, key, value) {
    let inside = false
    for (const line of lines) {
        if (line.kind === 'section') { inside = line.name === section; continue }
        if (inside && line.kind === 'entry' && line.key === key) {
            line.value = value
            return true
        }
    }
    return false
}

/** Remplace toutes les entrées d'une section par celles données (la section
 *  doit exister : `[OpOrder]` est présente, vide, dans les fichiers réels). */
function replaceSectionEntries(lines, section, entries) {
    const at = lines.findIndex((l) => l.kind === 'section' && l.name === section)
    if (at < 0) return false
    let end = at + 1
    while (end < lines.length && lines[end].kind !== 'section') end++
    lines.splice(at + 1, end - (at + 1), ...entries.map(([key, value]) => ({
        kind: 'entry', key, value,
    })))
    return true
}

/** Index de la ligne qui suit la dernière section `Part …`. */
function afterLastPartSection(lines) {
    let last = -1
    for (let i = 0; i < lines.length; i++) {
        if (lines[i].kind === 'section' && /^Part \d+(\/|$)/.test(lines[i].name)) last = i
    }
    if (last < 0) return lines.length
    let end = last + 1
    while (end < lines.length && lines[end].kind !== 'section') end++
    return end
}

export function sameSheetCamSource(a, b) {
    const bytes = (v) => v instanceof Uint8Array ? v : v instanceof ArrayBuffer ? new Uint8Array(v) : null
    const left = bytes(a)
    const right = bytes(b)
    return !!left && !!right && left.length === right.length && left.every((v, i) => v === right[i])
}

function sharedCutSettings(lines) {
    let section = ''
    return lines.flatMap((line) => {
        if (line.kind === 'section') section = line.name
        if (/^Part \d+(?:\/|$)/.test(section) || section === 'OpOrder') return []
        if (section === 'Misc' && ['Count', 'Optimisation'].includes(line.key)) return []
        return line.kind === 'entry' ? [[section, line.key, line.value]]
            : line.kind === 'section' ? [[section]] : []
    })
}

function independentDrawingCache(job) {
    const binary = job.binary
    const drawings = jobDrawings(binary)
    if (!drawings || drawings.length !== job.parts.filter((p) => p.copyOf < 0).length
        || drawings.some((d) => d.error)) return null
    const view = new DataView(binary.buffer, binary.byteOffset, binary.byteLength)
    let open = false
    let count = 0
    for (let cursor = BINARY_MARKER.length; cursor < binary.length;) {
        if (cursor + 6 > binary.length) return null
        const tag = view.getUint16(cursor, true)
        const length = view.getUint16(cursor + 4, true)
        if (tag === 0x0025) {
            if (open || length !== 16) return null
            open = true
        } else if (tag === 0x000b) {
            if (!open || length !== 0) return null
            open = false
            count += 1
        } else if (!open) return null
        cursor += 6 + length
    }
    return !open && count === drawings.length ? count : null
}

/**
 * Compose uniquement les fichiers aux réglages de coupe globaux identiques.
 * Les blocs de dessin sont transférés avec leurs octets et dans l'ordre de
 * chaque source : la sentinelle d'origine de SheetCam reste liée à son bloc.
 */
export function mergeSheetCamJobs(jobs) {
    const incompatible = () => new SheetCamJobError('sheetcamNest.incompatibleSources')
    const base = jobs[0]
    const expected = JSON.stringify(sharedCutSettings(base.lines))
    const lines = []
    const binary = [base.binary.subarray(0, BINARY_MARKER.length)]
    const mappings = []
    let partCount = 0
    let blockCount = 0
    const nameOwners = new Map()
    const usedNames = new Set(jobs.flatMap((job) => job.parts.map((p) => p.drawingName.toLowerCase())))

    for (const [source, job] of jobs.entries()) {
        const count = independentDrawingCache(job)
        if (count === null || JSON.stringify(sharedCutSettings(job.lines)) !== expected) throw incompatible()
        const parts = new Map(job.parts.map((part, i) => [part.index, partCount + i]))
        if (parts.size !== job.parts.length) throw incompatible()
        const sourceNames = new Map()
        const rename = (value) => {
            const name = jobDrawingName(value)
            const key = name.toLowerCase()
            if (!nameOwners.has(key)) nameOwners.set(key, source)
            if (nameOwners.get(key) === source) return { file: value, suffix: '' }
            if (!sourceNames.has(key)) {
                const dot = name.lastIndexOf('.')
                const stem = dot > 0 ? name.slice(0, dot) : name
                const extension = dot > 0 ? name.slice(dot) : ''
                let i = 2
                let file, suffix
                do {
                    suffix = ` (${i++})`
                    file = stem + suffix + extension
                } while (usedNames.has(file.toLowerCase()))
                usedNames.add(file.toLowerCase())
                sourceNames.set(key, { file, suffix })
            }
            return sourceNames.get(key)
        }
        const aliases = new Map(job.parts.map((p) => [parts.get(p.index), rename(p.drawingFile)]))
        let part = null
        let section = ''
        const sourceLines = []
        for (const line of job.lines) {
            if (line.kind === 'section') {
                const m = /^Part (\d+)(.*)$/.exec(line.name)
                part = m ? parts.get(Number(m[1])) : null
                section = m?.[2] || ''
                if (m && (part == null || (section && !/^\/(GroupSources|Operation\d+(?:\/Custom)?)$/.test(section)))) {
                    throw incompatible()
                }
                if (m) {
                    sourceLines.push({ ...line, name: `Part ${part}${section}` })
                    continue
                }
            }
            if (part != null && line.kind === 'entry') {
                if (section === '/GroupSources') throw incompatible()
                if (!section && line.key === 'copyOf' && Number(line.value) >= 0) {
                    const original = job.parts.find((p) => p.index === Number(line.value) && p.copyOf < 0)
                    if (!original) throw incompatible()
                    sourceLines.push({ ...line, value: String(parts.get(original.index)) })
                    continue
                }
                if (!section && line.key === 'DrawingFile') {
                    sourceLines.push({ ...line, value: aliases.get(part).file })
                    continue
                }
                if (!section && line.key === 'name' && aliases.get(part).suffix) {
                    sourceLines.push({ ...line, value: line.value + aliases.get(part).suffix })
                    continue
                }
            }
            if (part != null || source === 0) sourceLines.push({ ...line })
        }
        if (source === 0) lines.push(...sourceLines)
        else lines.splice(afterLastPartSection(lines), 0, ...sourceLines)
        mappings.push({ parts, blockOffset: blockCount })
        partCount += job.parts.length
        blockCount += count
        binary.push(job.binary.subarray(BINARY_MARKER.length))
    }
    const cache = new Uint8Array(binary.reduce((n, b) => n + b.length, 0))
    let offset = 0
    for (const block of binary) {
        cache.set(block, offset)
        offset += block.length
    }
    setEntry(lines, 'Misc', 'Count', String(partCount))
    return { job: parseSheetCamJob(serializeSheetCamJob({ lines, binary: cache })), mappings }
}

// Seule convention vérifiée sur les fichiers de référence : rectangle en mm,
// origine 6 et coin (0, 0). Préserver les autres repères et les anciens jobs.
function resizeRectangularWork(lines, size) {
    if (!Array.isArray(size) || size.length !== 2) return
    const [width, height] = size
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return
    const value = key => parseNumber(getEntry(lines, 'Work', key)?.trim())
    if (value('isPolygon') !== 0 || value('Origin') !== 6 || value('X1') !== 0 || value('Y1') !== 0) return
    const x2 = value('X2'), y2 = value('Y2')
    if (!(x2 > 0 && y2 > 0)) return
    if (x2 !== width) setEntry(lines, 'Work', 'X2', formatJobNumber(width))
    if (y2 !== height) setEntry(lines, 'Work', 'Y2', formatJobNumber(height))
}

/**
 * Réécrit le `.job` avec de nouvelles poses, ses copies, son ordre de coupe.
 *
 * `placements` : une entrée par EXEMPLAIRE à écrire,
 * `{ part, xPos, yPos, angle, hRef, vRef }` où `part` est le rang de
 * l'original. Le PREMIER exemplaire d'un original réécrit sa section (le
 * rang, donc le lien vers le bloc binaire, est conservé — règle 6) ; les
 * suivants deviennent des sections `copyOf` ajoutées à la suite (règle 4).
 *
 * `order` : liste `[rangDePiece, rangDOperation]` écrite dans `[OpOrder]`,
 * plus `[Misc] Optimisation=3` — sans quoi l'optimiseur de trajet de
 * SheetCam impose le sien (règle 8).
 *
 * `maskPaths` (défaut vrai) : `DrawingFile` réduit au nom de fichier, pour
 * ne pas renvoyer à l'utilisateur le chemin absolu qu'il nous a confié
 * (règle 9). Le mettre à faux sert aux verrous de comparaison.
 */
export function writeNestedSheetCamJob(job, { placements, order = null, maskPaths = true, sheetSize = null } = {}) {
    if (!Array.isArray(placements) || placements.length === 0) {
        throw new SheetCamJobError('sheetcamJob.noPlacements')
    }
    const byPart = new Map()
    for (const p of placements) {
        const index = Number(p.part)
        const original = job.parts.find((q) => q.index === index && q.copyOf < 0)
        if (!original) {
            throw new SheetCamJobError('sheetcamJob.unknownPart', { part: String(p.part) })
        }
        if (!byPart.has(index)) byPart.set(index, [])
        byPart.get(index).push(p)
    }

    const lines = cloneLines(job.lines)
    resizeRectangularWork(lines, sheetSize)

    // 1) les ORIGINAUX : première pose, à leur rang, jamais déplacés.
    for (const [index, poses] of byPart) {
        const s = `Part ${index}`
        const first = poses[0]
        setEntry(lines, s, 'XPos', formatJobNumber(first.xPos))
        setEntry(lines, s, 'YPos', formatJobNumber(first.yPos))
        setEntry(lines, s, 'Angle', formatJobNumber(first.angle))
        if (first.hRef != null) setEntry(lines, s, 'HRef', formatJobNumber(first.hRef))
        if (first.vRef != null) setEntry(lines, s, 'VRef', formatJobNumber(first.vRef))
    }

    // 2) les pièces NON posées restent en place mais sortent du job : on ne
    //    les supprime pas (leur rang porte le binaire), on les désactive.
    for (const part of job.parts) {
        if (part.copyOf < 0 && !byPart.has(part.index)) {
            setEntry(lines, `Part ${part.index}`, 'enabled', '0')
        }
    }

    // 3) les COPIES.
    //
    // UN `.job` DÉJÀ NESTÉ EN CONTIENT DÉJÀ, et les ignorer était un défaut :
    // on écrivait alors des sections NEUVES par-dessus, si bien qu'un job de
    // référence à 5 pièces (1 hôte + 1 éventail + 3 `copyOf`) re-nesté en
    // 5 pièces ressortait avec 8 sections — les 3 copies d'origine restaient
    // ACTIVES, à leur ancienne pose, et SheetCam aurait coupé trois pièces
    // fantômes. Mesuré au harnais du lot J4 (`Count=8`, `[OpOrder]` sautant
    // les rangs 2, 3 et 4).
    //
    // On RÉUTILISE donc les sections de copie que le fichier porte déjà pour
    // le même original — c'est exactement la forme qu'écrit SheetCam, et
    // celle du fichier de référence — puis on en ajoute s'il en manque, et
    // enfin on désactive celles qui restent en trop.
    const freeCopies = new Map()
    for (const part of job.parts) {
        if (part.copyOf < 0) continue
        if (!freeCopies.has(part.copyOf)) freeCopies.set(part.copyOf, [])
        freeCopies.get(part.copyOf).push(part.index)
    }
    const reused = new Set()
    const existing = job.parts.map((p) => p.index)
    let nextIndex = existing.length ? Math.max(...existing) + 1 : 0
    const copies = []
    for (const [index, poses] of byPart) {
        const original = job.parts.find((q) => q.index === index)
        const pool = freeCopies.get(index) || []
        for (const pose of poses.slice(1)) {
            const recycled = pool.shift()
            if (recycled != null) {
                const s = `Part ${recycled}`
                reused.add(recycled)
                setEntry(lines, s, 'XPos', formatJobNumber(pose.xPos))
                setEntry(lines, s, 'YPos', formatJobNumber(pose.yPos))
                setEntry(lines, s, 'Angle', formatJobNumber(pose.angle))
                setEntry(lines, s, 'enabled', '1')
                setEntry(lines, s, 'copyOf', String(index))
                if (pose.hRef != null) setEntry(lines, s, 'HRef', formatJobNumber(pose.hRef))
                if (pose.vRef != null) setEntry(lines, s, 'VRef', formatJobNumber(pose.vRef))
                continue
            }
            const rank = nextIndex++
            copies.push({ kind: 'section', name: `Part ${rank}` })
            // MÊMES clés, MÊME ordre que la section d'un original : c'est ce
            // que SheetCam écrit, et ce que le fichier de référence contient.
            copies.push(
                { kind: 'entry', key: 'Angle', value: formatJobNumber(pose.angle) },
                { kind: 'entry', key: 'copyOf', value: String(index) },
                { kind: 'entry', key: 'DrawingDate', value: original.drawingDate ?? '0' },
                { kind: 'entry', key: 'DrawingFile', value: original.drawingFile },
                { kind: 'entry', key: 'enabled', value: '1' },
                { kind: 'entry', key: 'HRef', value: formatJobNumber(pose.hRef ?? original.hRef ?? 0) },
                { kind: 'entry', key: 'Locked', value: '0' },
                { kind: 'entry', key: 'name', value: original.name },
                { kind: 'entry', key: 'VRef', value: formatJobNumber(pose.vRef ?? original.vRef ?? 0) },
                { kind: 'entry', key: 'XPos', value: formatJobNumber(pose.xPos) },
                { kind: 'entry', key: 'YPos', value: formatJobNumber(pose.yPos) },
            )
        }
    }
    if (copies.length) lines.splice(afterLastPartSection(lines), 0, ...copies)

    // 3b) les copies d'origine dont on n'a pas eu besoin sortent du job —
    //     même traitement que les originaux non posés : désactivées, jamais
    //     supprimées (leur rang appartient à la numérotation du fichier).
    for (const part of job.parts) {
        if (part.copyOf >= 0 && !reused.has(part.index)) {
            setEntry(lines, `Part ${part.index}`, 'enabled', '0')
        }
    }

    // 4) `Count` = originaux (toutes sections `Part N` d'origine) + copies.
    setEntry(lines, 'Misc', 'Count', String(job.parts.length + copies.filter(
        (l) => l.kind === 'section').length))

    // 5) l'ordre de coupe.
    if (order && order.length) {
        setEntry(lines, 'Misc', 'Optimisation', String(OPTIMISATION_MANUAL_KEEP_PARTS))
        replaceSectionEntries(lines, 'OpOrder', order.map(([part, op], k) => [
            `Op${String(k).padStart(6, '0')}`, `${part},${op}`,
        ]))
    }

    // 6) chemins masqués (règle 9) — après les copies, pour couvrir les deux.
    if (maskPaths) {
        for (const line of lines) {
            if (line.kind === 'entry' && line.key === 'DrawingFile') {
                line.value = jobDrawingName(line.value)
            }
        }
    }

    return serializeSheetCamJob({ ...job, lines })
}

// --- le bloc binaire : les points de départ, lus (lot J4-bis-2) -------------

/**
 * LE BLOC BINAIRE N'EST PLUS OPAQUE, ET C'EST UNE MESURE.
 *
 * La règle 6 de l'étude disait : « on recopie le cache binaire sans jamais le
 * décoder ». Elle tenait tant qu'on n'y cherchait rien. Le §9.42 a montré que
 * le point de départ de CHAQUE contour y est écrit, à jour dans les dix-sept
 * fichiers de la série `retro-eng-job` — y compris quand l'opérateur le
 * déplace à la main. Comme `Start position` s'est révélé être le coin d'où
 * part la SÉQUENCE de coupe (codes mesurés : centre 0, haut gauche 1, haut
 * droit 2, bas droit 3, bas gauche 4) et non le départ d'un contour, le bloc
 * binaire est la SEULE source juste — d'où ce lecteur.
 *
 * LA FORME, relevée octet à octet puis vérifiée en rejouant le flux jusqu'au
 * dernier octet des dix-sept fichiers (aucun ne se désynchronise) :
 *
 *   enregistrement = tag u16 | type u16 | longueur u16 | charge utile
 *
 * Les tags qui nous intéressent, et rien d'autre :
 *
 *   0x0025  (16 o)  ouvre un DESSIN ; charge = deux doubles.
 *   0x0012  ( 8 o)  longueur d'amorce d'entrée — ouvre un CONTOUR.
 *   0x0013  ( 8 o)  longueur d'amorce de sortie.
 *   0x0018  ( 8 o)  x du point de départ, RELATIF au centre de la boîte
 *                   englobante du dessin.
 *   0x0019  ( 8 o)  y du point de départ.
 *   0x001a  ( 4 o)  rang du contour dans l'ORDRE DE COUPE (0 = coupé en
 *                   premier). Les trous avant l'extérieur, mesuré.
 *   0x001d  ( 1 o)  1 si le point a été déplacé à la main, 0 sinon.
 *   0x000b  ( 0 o)  ferme le dessin.
 *
 * Le repère : `[x, y]` est relatif au CENTRE DE LA BOÎTE ENGLOBANTE du
 * dessin — le même point que `XPos, YPos` place dans le monde (règle 3).
 * Vérifié sur `Pièce L` : le trou rectangulaire (10…40 × 90…190 dans le DXF)
 * porte `(−65, −10)`, et la boîte du dessin est 0…180 × 0…200, donc de centre
 * (90, 100) : (90, 100) + (−65, −10) = (25, 90), le MILIEU de l'arête basse
 * du trou — exactement le point de départ lu dans le G-code, à kerf/2 près
 * (le chemin est décalé, le point du binaire est sur le contour).
 *
 * Rend `null` — et non une liste partielle — si le flux ne se relit pas
 * jusqu'au bout : un cache d'une version inconnue ne doit pas produire des
 * points inventés. L'appelant dégrade alors franchement (`partWithReserve`
 * retire les trous du nesting et le dit).
 */
export function jobPathRecords(binary) {
    if (!(binary instanceof Uint8Array)) return null
    const view = new DataView(binary.buffer, binary.byteOffset, binary.byteLength)
    let o = BINARY_MARKER.length
    const drawings = []
    let drawing = null
    let path = null
    while (o + 6 <= binary.length) {
        const tag = view.getUint16(o, true)
        const len = view.getUint16(o + 4, true)
        const at = o + 6
        if (at + len > binary.length) return null
        switch (tag) {
            case 0x0025:
                if (len !== 16) return null
                drawing = { origin: [view.getFloat64(at, true), view.getFloat64(at + 8, true)], paths: [] }
                drawings.push(drawing)
                path = null
                break
            case 0x0012:
                if (len !== 8 || !drawing) break
                path = {
                    leadIn: view.getFloat64(at, true),
                    leadOut: null,
                    start: null,
                    order: null,
                    moved: false,
                    // Les OFFSETS de la charge utile, pour pouvoir RÉÉCRIRE le
                    // point de départ sans re-décoder le flux (lot J4-ter).
                    // Relatifs au tableau `binary`.
                    at: { x: null, y: null, moved: null },
                }
                drawing.paths.push(path)
                break
            case 0x0013:
                if (len === 8 && path) path.leadOut = view.getFloat64(at, true)
                break
            case 0x0018:
                if (len === 8 && path) {
                    path.start = [view.getFloat64(at, true), 0]
                    path.at.x = at
                }
                break
            case 0x0019:
                if (len === 8 && path?.start) {
                    path.start[1] = view.getFloat64(at, true)
                    path.at.y = at
                }
                break
            case 0x001a:
                if (len === 4 && path) path.order = view.getInt32(at, true)
                break
            case 0x001d:
                if (len === 1 && path) {
                    path.moved = binary[at] === 1
                    path.at.moved = at
                }
                break
            case 0x000b:
                drawing = null
                path = null
                break
            default:
                break
        }
        o = at + len
    }
    // Le flux doit tomber EXACTEMENT sur la fin du fichier : un reste de
    // quelques octets veut dire qu'on a mal lu une longueur quelque part, et
    // qu'un des points rendus peut être du bruit.
    if (o !== binary.length) return null
    for (const d of drawings) {
        for (const p of d.paths) {
            if (!p.start || !Number.isFinite(p.start[0]) || !Number.isFinite(p.start[1])) return null
        }
    }
    return drawings
}

// --- le bloc binaire : les CONTOURS en segments, décodés (lot J6) ----------

/**
 * LE `.job` PORTE LA GÉOMÉTRIE DE SES DESSINS (mesure du 14/09, étude §9.61).
 *
 * Au-delà des points de départ, chaque contour y est écrit SEGMENT PAR
 * SEGMENT dans le même flux tag / type / longueur, relevé puis vérifié sur
 * la fixture du dépôt et sur les dix-huit `.job` de la série et de la
 * recette :
 *
 *   0x0003  ( 2 o)  ouvre un GROUPE DE SEGMENTS (un par contour).
 *   0x002f  ( 4 o)  constante du groupe (−1 sur tous les fichiers mesurés).
 *   0x0002  ( 0 o)  sépare deux segments (vidé de sens pour nous).
 *   0x0004  ( 4 o)  type du segment : 1 = ligne, 2 = arc.
 *   0x0005 / 0x0006 (16 o) point de départ / d'arrivée du segment.
 *   0x0007 (16 o)  centre de l'arc.
 *   0x0008 ( 8 o)  balayage signé. MESURÉ : négatif = sens trigonométrique
 *                  (le cercle r = 35 du carré à trou est écrit en quatre
 *                  quarts `sweep = −π/2` parcourus dans le sens positif),
 *                  positif = sens horaire (l'arc de tête de l'éventail va de
 *                  135° à 45°). La valeur interne de `0x0009` est l'angle de
 *                  départ dans un repère TRANSPOSÉ (x↔y) : on ne l'utilise
 *                  jamais, `a`, `b`, `c` suffisent.
 *   0x000a ( 8 o)  rayon de l'arc.
 *   0x0001  ( 0 o)  ferme le groupe de segments.
 *
 * Puis, APRÈS tous les groupes du dessin, viennent les ENREGISTREMENTS DE
 * CHEMIN de `jobPathRecords` — un par groupe, DANS LE MÊME ORDRE (le k-ième
 * enregistrement parle du k-ième groupe : vérifié par le point de départ qui
 * tombe sur son contour, série et recette).
 *
 * Une LIGNE porte aussi les charges 0x0007-0x000a — avec les valeurs DE
 * L'ARC PRÉCÉDENT (le carré du dépôt : rayon 35 sur ses quatre côtés). On
 * les ignore pour une ligne ; un arc sans centre, rayon ou balayage est un
 * refus. L'entité POINT du DXF source est une ligne DÉGÉNÉRÉE (a = b) : ce
 * n'est pas un contour, le DXF canonique l'omet (notre import ne la retient
 * pas non plus — le compte de pièces coïncide).
 *
 * Le repère : coordonnée du dessin = coordonnée du segment + origine `0x25`.
 * Vérifié sur l'éventail : origine (0 ; 15,4142), apex local (0 ; −12,5858)
 * ⇒ apex dessin (0 ; 2,8284), l'étendue mesurée du DXF (piège AGENTS #48).
 *
 * Rend `null` — comme `jobPathRecords` — si le flux ne se relit pas jusqu'au
 * dernier octet : un cache d'une version inconnue ne doit produire aucune
 * géométrie. Sinon, une entrée par bloc de dessin, DANS L'ORDRE DU CACHE :
 *
 *   {
 *     origin,                    // [x, y] brut du 0x0025 (jamais appliqué ici)
 *     paths: [{                  // le k-ième groupe de segments…
 *       segments,                // …et SES segments, ORIGINE APPLIQUÉE :
 *                                //   { kind:'line', a, b }
 *                                //   { kind:'arc', a, b, c, r, ccw }
 *       closed,                  // arrivée == départ à 1e-6 (fermeture
 *                                // implicite du dernier segment, rendue
 *                                // explicite par ce drapeau)
 *       start,                   // point de départ ORIGINE APPLIQUÉE — au
 *                                // contraire de jobPathRecords, qui rend le
 *                                // point BRUT (l'origine y est ajoutée par
 *                                // assignJobBlocks)
 *       leadIn, leadOut, order, moved, at,
 *     }],
 *     error,                     // { code, params } — refus nommé du DESSIN :
 *                                // segment de type inconnu, arc incohérent,
 *                                // chaîne ou fermeture rompue, enregistrement
 *       en trop ou en moins. Les paths restent remplis pour l'inspection,
 *       mais l'appelant n'en fait AUCUNE fiche : jamais un contour deviné.
 *   }
 */
export function jobDrawings(binary) {
    if (!(binary instanceof Uint8Array)) return null
    const view = new DataView(binary.buffer, binary.byteOffset, binary.byteLength)
    let o = BINARY_MARKER.length

    const CHAIN_TOL = 1e-6
    const ARC_TOL_MM = 0.01
    const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1])

    const drawings = []
    let drawing = null
    let group = null
    let seg = null
    let record = null
    const closeSeg = () => {
        if (!seg) return
        if (group && drawing) group.push(seg)
        seg = null
    }

    while (o + 6 <= binary.length) {
        const tag = view.getUint16(o, true)
        const len = view.getUint16(o + 4, true)
        const at = o + 6
        if (at + len > binary.length) return null
        switch (tag) {
            case 0x0025:
                if (len !== 16) return null
                closeSeg()
                drawing = {
                    origin: [view.getFloat64(at, true), view.getFloat64(at + 8, true)],
                    groups: [],
                    records: [],
                    error: null,
                }
                drawings.push(drawing)
                group = null
                record = null
                break
            case 0x0003:
                closeSeg()
                group = []
                if (drawing) drawing.groups.push(group)
                record = null
                break
            case 0x0004:
                closeSeg()
                seg = { type: view.getInt32(at, true), a: null, b: null, c: null, sweep: null, r: null }
                break
            case 0x0005:
                if (seg) seg.a = [view.getFloat64(at, true), view.getFloat64(at + 8, true)]
                break
            case 0x0006:
                if (seg) seg.b = [view.getFloat64(at, true), view.getFloat64(at + 8, true)]
                break
            case 0x0007:
                if (seg) seg.c = [view.getFloat64(at, true), view.getFloat64(at + 8, true)]
                break
            case 0x0008:
                if (seg) seg.sweep = view.getFloat64(at, true)
                break
            case 0x000a:
                if (seg) seg.r = view.getFloat64(at, true)
                break
            case 0x000b:
                closeSeg()
                drawing = null
                group = null
                record = null
                break
            // Les enregistrements de chemin (les mêmes que jobPathRecords).
            case 0x0012:
                closeSeg()
                if (len === 8 && drawing) {
                    record = {
                        leadIn: view.getFloat64(at, true),
                        leadOut: null,
                        start: null,
                        order: null,
                        moved: false,
                        at: { x: null, y: null, moved: null },
                    }
                    drawing.records.push(record)
                }
                break
            case 0x0013:
                if (len === 8 && record) record.leadOut = view.getFloat64(at, true)
                break
            case 0x0018:
                if (len === 8 && record) {
                    record.start = [view.getFloat64(at, true), 0]
                    record.at.x = at
                }
                break
            case 0x0019:
                if (len === 8 && record?.start) {
                    record.start[1] = view.getFloat64(at, true)
                    record.at.y = at
                }
                break
            case 0x001a:
                if (len === 4 && record) record.order = view.getInt32(at, true)
                break
            case 0x001d:
                if (len === 1 && record) {
                    record.moved = binary[at] === 1
                    record.at.moved = at
                }
                break
            default:
                break
        }
        o = at + len
    }
    // Le flux doit tomber EXACTEMENT sur la fin du fichier (même contrat que
    // jobPathRecords) : un reste veut dire qu'une longueur a été mal lue, et
    // qu'un des contours rendus peut être du bruit.
    if (o !== binary.length) return null

    // Assemblage : validation par groupe, puis appariement k-ième
    // enregistrement ↔ k-ième groupe, dans le repère du dessin.
    // Lot J9 (§9.76) — LA SENTINELLE D'ORIGINE. Quand plusieurs sections
    // partagent un dessin (plusieurs ORIGINAUX du même nom), SheetCam
    // n'écrit l'origine 0x25 réelle que sur le PREMIER bloc ; les suivants
    // portent ≈ 3×10³⁸ sur les deux coordonnées : « même origine que le
    // bloc précédent ». L'additionner rendrait des coordonnées à 10³⁸ —
    // on PROPAGE la dernière origine réelle, et une sentinelle sans
    // origine réelle précédente est un refus nommé du dessin, jamais une
    // géométrie fabuleuse. Mesuré sur j9-1 : blocs 2 à 4 sentinelle,
    // origine réelle (60 ; 60) propagée, les POINTS DE DÉPART restent
    // réels dans chaque bloc.
    const SENTINEL_ORIGIN = 1e30
    let lastRealOrigin = null
    for (const d of drawings) {
        const isSentinel = Math.abs(Number(d.origin[0])) > SENTINEL_ORIGIN
            || Math.abs(Number(d.origin[1])) > SENTINEL_ORIGIN
        if (isSentinel) {
            if (lastRealOrigin) d.origin = [...lastRealOrigin]
            else {
                d.error = d.error || { code: 'sheetcamJobDrawing.sentinelOrigin', params: {} }
                d.origin = [0, 0]
            }
        } else {
            lastRealOrigin = [...d.origin]
        }
    }

    for (const d of drawings) {
        const ox = Number(d.origin[0]) || 0
        const oy = Number(d.origin[1]) || 0
        const fail = (code, params = {}) => {
            if (!d.error) d.error = { code, params }
        }
        if (d.groups.length !== d.records.length) {
            fail('sheetcamJobDrawing.recordMismatch', {
                groups: String(d.groups.length), records: String(d.records.length),
            })
        }
        const paths = []
        for (let k = 0; k < Math.max(d.groups.length, d.records.length); k++) {
            const g = d.groups[k] || []
            const rec = d.records[k] || null
            const segments = []
            for (const s of g) {
                if (!s.a || !s.b) {
                    fail('sheetcamJobDrawing.incompleteSegment', { k: String(k) })
                    continue
                }
                if (s.type === 1) {
                    segments.push({ kind: 'line', a: [s.a[0] + ox, s.a[1] + oy], b: [s.b[0] + ox, s.b[1] + oy] })
                } else if (s.type === 2) {
                    if (!s.c || !Number.isFinite(s.sweep) || !Number.isFinite(s.r)) {
                        fail('sheetcamJobDrawing.incompleteSegment', { k: String(k) })
                        continue
                    }
                    const r = Math.abs(s.r)
                    const da = Math.abs(dist(s.a, s.c) - r)
                    const db = Math.abs(dist(s.b, s.c) - r)
                    if (da > ARC_TOL_MM || db > ARC_TOL_MM) {
                        fail('sheetcamJobDrawing.badArc', { k: String(k), da: da.toFixed(3), db: db.toFixed(3) })
                        continue
                    }
                    segments.push({
                        kind: 'arc',
                        a: [s.a[0] + ox, s.a[1] + oy],
                        b: [s.b[0] + ox, s.b[1] + oy],
                        c: [s.c[0] + ox, s.c[1] + oy],
                        r,
                        // Balayage négatif = trigonométrique (mesure §9.61).
                        ccw: s.sweep < 0,
                        sweep: Math.abs(s.sweep),
                    })
                } else {
                    fail('sheetcamJobDrawing.unknownSegment', { k: String(k), type: String(s.type) })
                }
            }
            // Chaîne et fermeture : la fermeture implicite du contour (le
            // dernier segment revient au départ) est VÉRIFIÉE, pas supposée.
            let closed = false
            if (segments.length) {
                const first = segments[0].a
                const last = segments[segments.length - 1].b
                closed = dist(first, last) <= CHAIN_TOL
                if (!closed) fail('sheetcamJobDrawing.openPath', { k: String(k) })
                for (let i = 0; i + 1 < segments.length; i++) {
                    if (dist(segments[i].b, segments[i + 1].a) > CHAIN_TOL) {
                        fail('sheetcamJobDrawing.openPath', { k: String(k) })
                        break
                    }
                }
            }
            paths.push({
                segments,
                closed,
                // `start` : origine RÉSOLUE appliquée (monde). `startRaw` :
                // le point TEL QU'ÉCRIT dans le cache, relatif à l'origine —
                // c'est lui que l'écrivain doit réécrire, et lui que la
                // fiche porte en `offset` (relatif, jamais monde).
                start: rec?.start ? [rec.start[0] + ox, rec.start[1] + oy] : null,
                startRaw: rec?.start ? [rec.start[0], rec.start[1]] : null,
                leadIn: rec?.leadIn ?? null,
                leadOut: rec?.leadOut ?? null,
                order: rec?.order ?? null,
                moved: rec?.moved ?? false,
                at: rec?.at ?? { x: null, y: null, moved: null },
            })
        }
        d.paths = paths
        delete d.groups
        delete d.records
    }
    return drawings
}

/**
 * Réécrit des points de départ dans le bloc binaire — lot J4-ter, règle du
 * propriétaire §9.59 (14/09).
 *
 * ---------------------------------------------------------------------------
 * POURQUOI IL FAUT ÉCRIRE, ET PAS SEULEMENT LIRE.
 *
 * Le lot J4-bis-2 réservait la place de l'amorce AU POINT LU dans le cache
 * binaire. Le G-code du propriétaire a montré que ce n'est sûr que pour un
 * point DÉPLACÉ À LA MAIN (§9.50) : un point automatique (`moved = false`)
 * est un CACHE que SheetCam RECALCULE à l'ouverture. Mesuré sur
 * `Piece_Trou+Fill_x4_OK.job`, rouvert et re-sauvegardé sans rien toucher :
 * le point du trou passe de (24,7 ; −24,7) à (24,7 ; 24,7) — l'autre bout du
 * cercle. Réserver au point lu revient alors à réserver au mauvais endroit,
 * et l'amorce coupe une pièce nichée : c'est le défaut de la recette du
 * 13/09, sous une autre forme.
 *
 * Les points marqués déplacés, eux, sont respectés à l'octet (L-2 et L-3 de
 * la série). Donc : NestorCut écrit le point où il a réservé et LÈVE le
 * drapeau. SheetCam ne le recalcule plus, et le G-code amorce là où la place
 * a été gardée. C'est vérifiable sur machine, et c'est la recette du lot.
 *
 * ---------------------------------------------------------------------------
 * §9.59 — UN POINT DÉPLACÉ À LA MAIN EST INTOUCHABLE, ET C'EST UNE GARDE DU
 * WRITER, PAS UN EFFET DE L'APPELANT.
 *
 * « Si j'ai mis un starting point custom sur mon .job, NestorCut le garde et
 * ne le modifie pas. » Un chemin `moved = true` est celui de l'utilisateur :
 * ni sa valeur ni son drapeau ne sont réécrits — les 16 octets du point et
 * l'octet du drapeau sortent IDENTIQUES à l'entrée. Aucun lot ne peut le
 * déplacer (J4-quater compris : sa recherche ne parcourt que les points
 * automatiques). La garde lit le drapeau COURANT du binaire ET celui que
 * l'appelant déclare : un édit marqué déplacé, ou visant un chemin dont le
 * drapeau est déjà levé, est écarté ICI, structurellement.
 *
 * `edits` : `[{ at: { x, y, moved }, point: [x, y], moved }]` — les offsets
 * viennent de `jobPathRecords`, le point est en coordonnées LOCALES du dessin
 * (les mêmes que celles qu'on a lues).
 *
 * Rend un NOUVEAU tableau, identique à l'octet près partout ailleurs : rien
 * n'est réencodé, on écrit deux doubles et un octet par chemin. C'est ce qui
 * permet au harnais de vérifier que le reste du cache n'a pas bougé.
 */
export function writeJobStartPoints(binary, edits) {
    if (!(binary instanceof Uint8Array)) throw new SheetCamJobError('sheetcamJob.notBytes')
    const out = new Uint8Array(binary)
    if (!Array.isArray(edits) || !edits.length) return out
    const view = new DataView(out.buffer, out.byteOffset, out.byteLength)
    for (const edit of edits) {
        const at = edit?.at
        if (!at) continue
        // §9.59 : point de l'utilisateur — ni la valeur ni le drapeau ne
        // bougent. Le drapeau courant est lu sur le BINAIRE (défense en
        // profondeur : même un appelant qui oublierait `moved` ne peut pas
        // réécrire un chemin déjà marqué déplacé).
        const userMoved = edit.moved === true
            || (Number.isInteger(at.moved) && at.moved >= 0 && at.moved < binary.length
                && binary[at.moved] === 1)
        if (userMoved) continue
        const p = edit.point
        if (Array.isArray(p) && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1]))
            && Number.isInteger(at.x) && Number.isInteger(at.y)
            && at.x >= 0 && at.x + 8 <= out.length && at.y >= 0 && at.y + 8 <= out.length) {
            view.setFloat64(at.x, Number(p[0]), true)
            view.setFloat64(at.y, Number(p[1]), true)
        }
        // Le drapeau « déplacé à la main » : sans lui, tout le reste est un
        // cache que SheetCam jettera.
        if (Number.isInteger(at.moved) && at.moved >= 0 && at.moved < out.length) {
            out[at.moved] = 1
        }
    }
    return out
}
