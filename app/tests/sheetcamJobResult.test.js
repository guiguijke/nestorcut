/**
 * Verrous du lot J4 — un `.job` SheetCam PAR TÔLE depuis un résultat de
 * nesting navigateur (`docs/ETUDE-JOB-SHEETCAM-2026-09-11.md` §8, point 4 de
 * la consigne).
 *
 * Ce qui est MESURÉ ici, et pas seulement affirmé :
 *
 *   - le fichier rendu a LA STRUCTURE DE LA RECETTE que le propriétaire a
 *     ouverte dans SheetCam : `Count` juste, `Optimisation=3`, une section
 *     `copyOf` par exemplaire supplémentaire, `[OpOrder]` qui sort les pièces
 *     nichées AVANT leur hôte, les chemins absolus masqués, le bloc binaire
 *     intact À L'OCTET PRÈS ;
 *   - les poses sont calculées sur les anneaux RÉELS, pas sur les anneaux
 *     réservés — le contrôle chiffre l'écart qu'aurait produit l'erreur ;
 *   - un dessin qui n'est pas dans le `.job` fait REFUSER le fichier, au lieu
 *     d'en livrer un amputé en silence (règle 5 de l'étude : on ne peut pas
 *     inventer une pièce, sa géométrie n'est pas dans le bloc binaire) ;
 *   - les index `nestedIn` sont PAR TÔLE (piège AGENTS #52).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { jobDrawings, jobPathRecords, parseSheetCamJob, serializeSheetCamJob, writeJobStartPoints } from '../../shared/sheetcamJob'
import { buildNestedJobs, buildNestedJobsFromSources, jobCoversPlacedFiles, jobRanksByDrawing } from '../composables/sheetcamJobResult'
import { attachSheetcamJobs, jobContextFromRecords } from '../composables/localJobPrivate'
import { hydrateLocalItem } from '../composables/localHydrate'
import { ambiguousJobDrawingNames, resolveJobDrawingSources } from '../composables/sheetcamJobImport'
import { partWithReserve } from '../../shared/sheetcamReserve'

const FIX = path.resolve(__dirname, 'fixtures/sheetcam')
const read = (p) => new Uint8Array(fs.readFileSync(p))
const SOURCE = parseSheetCamJob(read(path.join(FIX, 'source.job')))

// La géométrie des deux dessins du moulinet, telle que notre pipeline
// l'importe (mesurée au lot J2) : l'hôte est un carré 100 × 100 centré sur
// l'origine avec un trou circulaire r = 35 ; l'éventail vit de x ∈ [−19,799 ;
// 19,799] et de y ∈ [2,8284 ; 30,8284] — il n'est PAS centré à l'origine.
const circle = (r, n = 64) => Array.from({ length: n }, (_, i) => {
    const a = (2 * Math.PI * i) / n
    return [r * Math.cos(a), r * Math.sin(a)]
})
const HOST = [[-50, -50], [50, -50], [50, 50], [-50, 50]]
const HOST_HOLE = circle(35)
const FAN = [[-19.799, 2.8284], [19.799, 2.8284], [19.799, 30.8284], [-19.799, 30.8284]]

const SLUG_HOST = 'piece-trou'
const SLUG_FAN = 'piece-fillx4'
const NAMES = { [SLUG_HOST]: 'Piece_Trou.DXF', [SLUG_FAN]: 'Piece_Fillx4.DXF' }
const RINGS = { [SLUG_HOST]: [HOST, HOST_HOLE], [SLUG_FAN]: [FAN] }

/** La tôle de la recette : l'hôte posé en (50 ; 50), quatre éventails nichés
 *  dans son trou, chacun tourné d'un quart de tour de plus. */
const recipeSheet = () => [
    { fileSlug: SLUG_HOST, pose: { x: 50, y: 50, angle: 0 }, nestedIn: null },
    ...[0, 1, 2, 3].map((k) => ({
        fileSlug: SLUG_FAN,
        pose: { x: 50, y: 50, angle: (k * Math.PI) / 2 },
        nestedIn: 0,
    })),
]

// Le fichier témoin annonce 1000 × 1250. L’option peut utiliser des formats
// différents. Seules les deux bornes de [Work] doivent alors changer.
function expectWorkOnly(before, after, width, height) {
    const ref = parseSheetCamJob(before)
    let work = false
    for (const line of ref.lines) {
        if (line.kind === 'section') work = line.name === 'Work'
        if (work && line.key === 'X2') line.value = String(width)
        if (work && line.key === 'Y2') line.value = String(height)
    }
    expect(parseSheetCamJob(after).work).toEqual({ ...ref.work, x2: width, y2: height })
    expect(after).toEqual(serializeSheetCamJob(ref))
}

describe('format réel de la tôle dans [Work]', () => {
    const jobBytes = read(path.join(FIX, 'x4-reference.job'))
    const sheetcamContext = { jobBytes, fileNamesBySlug: NAMES, ringsByFileSlug: RINGS }
    const sheets = [recipeSheet(), recipeSheet()]
    const render = (alternatives, payload = {}) => attachSheetcamJobs(alternatives, {
        sheetcamContext, jobSheets: alternatives.map(() => sheets), payload,
    }, { buildNestedJobs, parseSheetCamJob })

    it('suit les tôles de chaque option, indépendamment de la première tôle et des marges du moteur', () => {
        const [legacy] = render([{}])
        const [left, bottom] = render([
            { dxfs: [{ box: [235, 185] }, { box: [310.125, 265.75] }] },
            { report: { sheets: [
                { index: 1, widthMm: 235, heightMm: 185 },
                { index: 0, widthMm: 185, heightMm: 235 },
            ] } },
        ], { edgeShift: 8 })
        expectWorkOnly(legacy.jobs[0].bytes, left.jobs[0].bytes, 235, 185)
        expectWorkOnly(legacy.jobs[1].bytes, left.jobs[1].bytes, 310.125, 265.75)
        expectWorkOnly(legacy.jobs[0].bytes, bottom.jobs[0].bytes, 185, 235)
        expectWorkOnly(legacy.jobs[1].bytes, bottom.jobs[1].bytes, 235, 185)
        expect(parseSheetCamJob(legacy.jobs[0].bytes).work).toMatchObject({ x2: 1000, y2: 1250 })
    })

    it('ne transforme pas une tôle importée ni un format inconnu en rectangle', () => {
        const [legacy] = render([{}])
        const [mixed] = render([{
            dxfs: [{ box: [235, 185] }, { box: [185, 235] }],
            report: { sheets: [{ index: 0, shaped: true }, { index: 1 }] },
        }], { shapedSheets: [{ id: 0 }] })
        expect(mixed.jobs[0].bytes).toEqual(legacy.jobs[0].bytes)
        expectWorkOnly(legacy.jobs[1].bytes, mixed.jobs[1].bytes, 185, 235)
        const [unknown] = render([{ dxfs: [{ box: [235, 185] }, { box: [235, 185] }] }], { shapedSheets: [{ id: 0 }] })
        expect(unknown.jobs).toEqual(legacy.jobs)
        expect(render([{ dxfs: [{ box: [0, 40] }, { box: [40, Infinity] }] }])[0].jobs).toEqual(legacy.jobs)
    })

    it.each([['X1', '3'], ['Y1', '-1'], ['X2', '-1000'], ['Origin', '0'], ['isPolygon', '1'], ['Origin', '']])(
        'préserve toute la source si la convention diffère (%s = %s)', (key, value) => {
            const job = parseSheetCamJob(jobBytes)
            let work = false
            for (const line of job.lines) {
                if (line.kind === 'section') work = line.name === 'Work'
                if (work && line.key === key) line.value = value
            }
            const options = { sheets: [recipeSheet()], ringsByFileSlug: RINGS, fileNamesBySlug: NAMES }
            const ref = buildNestedJobs(job, options)
            expect(buildNestedJobs(job, { ...options, sheetSizes: [[235, 185]] })).toEqual(ref)
        })
})

// Deux sources synthétiques à partir de la fixture. Chaque source annonce
// le même nom et le même rang, tout en contenant son propre contour.
const oneOriginal = (rank) => {
    const marker = '[BinaryDataStart]'.length
    const view = new DataView(SOURCE.binary.buffer, SOURCE.binary.byteOffset, SOURCE.binary.byteLength)
    let start = marker
    let index = 0
    let end = marker
    for (let cursor = marker; cursor < SOURCE.binary.length;) {
        const tag = view.getUint16(cursor, true)
        cursor += 6 + view.getUint16(cursor + 4, true)
        if (tag !== 0x000b) continue
        if (index++ === rank) {
            end = cursor
            break
        }
        start = cursor
    }
    const binary = new Uint8Array(marker + end - start)
    binary.set(SOURCE.binary.subarray(0, marker))
    binary.set(SOURCE.binary.subarray(start, end), marker)
    let section = ''
    const lines = SOURCE.lines.flatMap((line) => {
        if (line.kind === 'section') section = line.name
        const part = /^Part (\d+)(.*)$/.exec(section)
        if (part && Number(part[1]) !== rank) return []
        if (part && line.kind === 'section') return [{ ...line, name: `Part 0${part[2]}` }]
        if (part && line.key === 'DrawingFile') return [{ ...line, value: 'Shared.DXF' }]
        if (part && line.key === 'name') return [{ ...line, value: 'Shared' }]
        if (section === 'Misc' && line.key === 'Count') return [{ ...line, value: '1' }]
        return [{ ...line }]
    })
    return serializeSheetCamJob({ lines, binary })
}

describe('export SheetCam de sources homonymes', () => {
    const host = oneOriginal(0)
    const fan = oneOriginal(1)
    const names = { [SLUG_HOST]: 'Shared.DXF', [SLUG_FAN]: 'Shared.DXF' }
    const sources = { [SLUG_HOST]: 0, [SLUG_FAN]: 1 }
    const placement = { fileSlug: SLUG_FAN, pose: { x: 150, y: 50, angle: Math.PI / 7 }, nestedIn: null }
    const options = {
        sheets: [[...recipeSheet(), placement]], ringsByFileSlug: RINGS, fileNamesBySlug: names,
        partIndexByFileSlug: { [SLUG_HOST]: 0, [SLUG_FAN]: 0 },
    }
    const signatures = (job) => jobDrawings(job.binary).map((drawing) => ({
        origin: drawing.origin,
        paths: drawing.paths.map(({ startRaw, leadIn, leadOut, moved, segments }) => ({ startRaw, leadIn, leadOut, moved, segments })),
    }))

    it('conserve le bon format à chaque rang mono-source et multisource, même en réutilisant la fusion', () => {
        const input = { ...options, sheets: [[recipeSheet()[0]], options.sheets[0], options.sheets[0]] }
        const sheetSizes = [[235, 185], [290, 230], [450, 330]]
        const before = buildNestedJobsFromSources([host, fan], sources, input)
        const after = buildNestedJobsFromSources([host, fan], sources, { ...input, sheetSizes })
        expect(after).toHaveLength(3)
        for (const [i, file] of after.entries()) {
            expect(file.fileName).toBe(before[i].fileName)
            expectWorkOnly(before[i].bytes, file.bytes, ...sheetSizes[i])
        }
    })

    it('livre 1 hôte et 5 éventails avec leurs sections et leurs blocs de coupe', () => {
        const jobs = [host, fan].map(parseSheetCamJob)
        const context = jobContextFromRecords([SLUG_HOST, SLUG_FAN].map((slug, i) => ({
            slug, name: 'Shared.DXF', sheetcamJobBytes: [host, fan][i].buffer,
            sheetcam: { partIndex: 0, drawingName: 'Shared.DXF' },
            parts: [{ coordinates: RINGS[slug][0], holes: RINGS[slug].slice(1) }],
        })))
        expect(context.jobSources).toHaveLength(2)
        expect(context.sourceByFileSlug).toEqual(sources)
        const [alternative] = attachSheetcamJobs([{}], { jobSheets: [options.sheets], sheetcamContext: context }, {
            buildNestedJobsFromSources,
        })
        const [file] = alternative.jobs
        const written = parseSheetCamJob(file.bytes)
        const originals = written.parts.filter((p) => p.copyOf < 0)
        expect(written.parts.map((p) => p.copyOf)).toEqual([-1, -1, 1, 1, 1, 1])
        expect(originals.map((p) => p.drawingName)).toEqual(['Shared.DXF', 'Shared (2).DXF'])
        expect(originals.map((p) => p.name)).toEqual(['Shared', 'Shared (2)'])
        expect(originals.map((p) => p.operations)).toEqual(jobs.map((j) => j.parts[0].operations))
        expect(signatures(written)).toEqual(jobs.flatMap(signatures))
        expect(file.nestedPairs).toEqual([[1, 0], [2, 0], [3, 0], [4, 0]])
        expect(file.order.indexOf(0)).toBeGreaterThan(file.order.indexOf(4))
    })

    it('rend le même fichier à l’octet près quand toutes les fiches ont la même source', () => {
        const input = read(path.join(FIX, 'source.job'))
        const normal = { ...options, fileNamesBySlug: NAMES, partIndexByFileSlug: null }
        const [before] = buildNestedJobs(SOURCE, normal)
        const [after] = buildNestedJobsFromSources([input], { [SLUG_HOST]: 0, [SLUG_FAN]: 0 }, normal)
        expect(after.bytes).toEqual(before.bytes)
    })

    it('refuse les outils incompatibles sur la même tôle et préserve les autres variantes', () => {
        const changed = parseSheetCamJob(fan)
        const start = changed.lines.findIndex((line) => line.kind === 'section' && line.name === 'Tool0')
        expect(start).toBeGreaterThan(-1)
        changed.lines[start + 1].value += ' DIFF'
        const incompatible = serializeSheetCamJob(changed)
        expect(() => buildNestedJobsFromSources([host, incompatible], sources, options))
            .toThrow(expect.objectContaining({ code: 'sheetcamNest.incompatibleSources' }))
        const separated = buildNestedJobsFromSources([host, incompatible], sources, {
            ...options, sheets: [[recipeSheet()[0]], [placement]], baseName: 'deux-toles',
        })
        expect(separated.map(({ sheet, fileName }) => [sheet, fileName]))
            .toEqual([[1, 'deux-toles_tole1.job'], [2, 'deux-toles_tole2.job']])
        expect(separated.map(({ bytes }) => parseSheetCamJob(bytes).parts.length)).toEqual([1, 1])
        const alternatives = [{ dxfs: [{ content: 'first dxf' }], positions: [{ sheet: 1, rows: [] }] },
            { dxfs: [{ content: 'second dxf' }], positions: [{ sheet: 1, rows: [] }] }]
        const sheetcamContext = {
            ...options, jobSources: [host, incompatible], sourceByFileSlug: sources,
        }
        attachSheetcamJobs(alternatives, {
            sheetcamContext, jobSheets: [options.sheets, [[recipeSheet()[0]]]],
        }, { buildNestedJobsFromSources })
        const hydrated = hydrateLocalItem({ slug: 'mixed' }, { alternatives })
        expect(hydrated.alternatives[0].sheetcamJobError?.code).toBe('sheetcamNest.incompatibleSources')
        expect(hydrated.alternatives[0].jobs).toHaveLength(0)
        expect(hydrated.alternatives[1].sheetcamJobError).toBeUndefined()
        expect(hydrated.alternatives[1].jobs).toHaveLength(1)
        expect(hydrated.alternatives.map((a) => [a.dxfs.length, a.hasPositions])).toEqual([[1, true], [1, true]])
    })

    it('réutilise une source redéposée et laisse distincte une source homonyme', () => {
        const drawing = { name: 'Shared.DXF', label: 'Shared.DXF', partIndex: 0, originalRank: 0 }
        const existing = [{ slug: SLUG_HOST, name: drawing.name, source: 'job', sheetcamJobBytes: host,
            sheetcam: { partIndex: 0, drawingName: drawing.name } }]
        const h = resolveJobDrawingSources({ job: parseSheetCamJob(host), drawings: [drawing] }, [], existing, host)
        expect(h.reusable.map((r) => r.slug)).toEqual([SLUG_HOST])
        const f = resolveJobDrawingSources({ job: parseSheetCamJob(fan), drawings: [drawing] }, [], existing, fan)
        expect(f.reusable).toHaveLength(0)
        expect(f.fromJob[0].block.paths.map((p) => p.segments))
            .toEqual(jobDrawings(parseSheetCamJob(fan).binary)[0].paths.map((p) => p.segments))
        const ambiguous = ambiguousJobDrawingNames([{ jobBytes: host }, { jobBytes: fan }])
        expect(ambiguous).toEqual(new Set(['shared.dxf']))
        const unlinked = [{ slug: 'plain', name: 'Shared.DXF' }]
        const group = resolveJobDrawingSources({ job: parseSheetCamJob(fan), drawings: [drawing] }, [], unlinked, fan, ambiguous)
        expect(group.reusable).toHaveLength(0)
        expect(group.fromJob).toHaveLength(1)
    })
})

describe('J4 — la structure du `.job` rendu est celle de la recette', () => {
    it('Count, copyOf, Optimisation=3, chemins masqués, binaire intact', () => {
        const files = buildNestedJobs(SOURCE, {
            sheets: [recipeSheet()],
            ringsByFileSlug: RINGS,
            fileNamesBySlug: NAMES,
            baseName: 'recette',
        })
        expect(files).toHaveLength(1)
        expect(files[0].fileName).toBe('recette_tole1.job')

        const out = parseSheetCamJob(files[0].bytes)
        expect(out.count).toBe(5)
        expect(out.optimisation).toBe(3)     // « manual, keep parts together »
        // Un original par dessin, puis les copies — comme la référence.
        expect(out.parts.map((p) => p.copyOf)).toEqual([-1, -1, 1, 1, 1])
        expect(out.parts.map((p) => p.drawingName))
            .toEqual(['Piece_Trou.DXF', 'Piece_Fillx4.DXF', 'Piece_Fillx4.DXF',
                'Piece_Fillx4.DXF', 'Piece_Fillx4.DXF'])

        // Règle 9 : un `.job` déposé chez nous porte le chemin absolu du
        // disque de l'utilisateur. Il ne ressort pas.
        for (const p of out.parts) {
            expect(p.drawingFile).not.toMatch(/[\\/]/)
        }

        // Le bloc binaire est la géométrie en cache des dessins : recopié,
        // jamais décodé, jamais réordonné (règle 6).
        expect(Array.from(out.binary)).toEqual(Array.from(SOURCE.binary))
    })

    it('`ranks` donne le rang ÉCRIT, pas celui du dessin', () => {
        // La confusion a coûté une mesure fausse au lot J4-bis :
        // `placements[i].part` est le rang du DESSIN d'origine (0 ou 1 ici),
        // celui que le bloc binaire indexe ; `ranks[i]` est le rang de la
        // SECTION écrite (0 à 4). Les quatre éventails partagent le même
        // dessin et ont quatre rangs écrits distincts.
        const files = buildNestedJobs(SOURCE, {
            sheets: [recipeSheet()],
            ringsByFileSlug: RINGS,
            fileNamesBySlug: NAMES,
        })
        expect(files[0].placements.map((p) => p.part)).toEqual([0, 1, 1, 1, 1])
        expect(files[0].ranks).toEqual([0, 1, 2, 3, 4])
        // Et l'ordre de coupe parle en rangs ÉCRITS.
        expect(files[0].order.map((o) => o[0]).sort((a, b) => a - b))
            .toEqual([0, 1, 2, 3, 4])
    })

    it('[OpOrder] sort les pièces nichées AVANT leur hôte', () => {
        // C'est la règle 8 de l'étude, et ce n'est pas cosmétique : couper le
        // contour extérieur de l'hôte avant les pièces logées dans son trou
        // libère la pièce, qui bouge sous la torche.
        const files = buildNestedJobs(SOURCE, {
            sheets: [recipeSheet()],
            ringsByFileSlug: RINGS,
            fileNamesBySlug: NAMES,
        })
        // Rangs écrits : l'hôte garde 0, l'éventail original garde 1, ses
        // copies prennent 2, 3, 4.
        expect(files[0].order).toEqual([[1, 0], [2, 0], [3, 0], [4, 0], [0, 0]])
    })

    it('un `.job` par tôle, chacun ne portant que SES pièces', () => {
        const files = buildNestedJobs(SOURCE, {
            sheets: [
                [{ fileSlug: SLUG_HOST, pose: { x: 50, y: 50, angle: 0 }, nestedIn: null }],
                [{ fileSlug: SLUG_FAN, pose: { x: 200, y: 200, angle: 0 }, nestedIn: null }],
            ],
            ringsByFileSlug: RINGS,
            fileNamesBySlug: NAMES,
            baseName: 'deux',
        })
        expect(files.map((f) => f.fileName)).toEqual(['deux_tole1.job', 'deux_tole2.job'])
        const first = parseSheetCamJob(files[0].bytes).parts
        const second = parseSheetCamJob(files[1].bytes).parts
        // Le format ne porte qu'une `[Work]` : une tôle = un fichier, et les
        // pièces de l'autre tôle y sont DÉSACTIVÉES, pas supprimées (leur
        // géométrie est liée au bloc binaire par le rang, règle 6).
        expect([first[0].enabled, first[1].enabled]).toEqual([true, false])
        expect([second[0].enabled, second[1].enabled]).toEqual([false, true])
    })
})

describe('J4 — re-nester un `.job` DÉJÀ nesté', () => {
    // Le cas que personne n'avait mesuré : le fichier d'entrée porte déjà des
    // copies. Avant ce lot, on écrivait des sections NEUVES par-dessus — un
    // job de 5 pièces (1 hôte + 1 éventail + 3 `copyOf`) re-nesté en 5 pièces
    // ressortait avec 8 sections, les 3 copies d'origine restant ACTIVES à
    // leur ANCIENNE pose. SheetCam aurait coupé trois pièces fantômes.
    // Mesuré au harnais navigateur : `Count=8`, `[OpOrder]` sautant 2, 3, 4.
    const X4 = parseSheetCamJob(read(path.join(FIX, 'x4-reference.job')))

    it('réutilise les sections de copie au lieu d’en empiler', () => {
        expect(X4.parts).toHaveLength(5)
        expect(X4.parts.filter((p) => p.copyOf >= 0)).toHaveLength(3)

        const files = buildNestedJobs(X4, {
            sheets: [recipeSheet()],
            ringsByFileSlug: RINGS,
            fileNamesBySlug: NAMES,
            baseName: 'renest',
        })
        const out = parseSheetCamJob(files[0].bytes)

        // 5 pièces demandées ⇒ 5 sections, pas 8.
        expect(out.parts).toHaveLength(5)
        expect(out.count).toBe(5)
        expect(out.parts.map((p) => p.copyOf)).toEqual([-1, -1, 1, 1, 1])
        // Toutes actives : aucune copie orpheline laissée allumée.
        expect(out.parts.every((p) => p.enabled)).toBe(true)
        // Et l'ordre de coupe désigne bien ces cinq rangs-là.
        expect(files[0].order.map((o) => o[0]).sort()).toEqual([0, 1, 2, 3, 4])
    })

    it('une copie en trop est DÉSACTIVÉE, jamais laissée à son ancienne pose', () => {
        // Deux pièces posées seulement : les deux copies restantes sortent
        // du job. On ne les supprime pas — leur rang appartient à la
        // numérotation du fichier — on les éteint.
        const files = buildNestedJobs(X4, {
            sheets: [recipeSheet().slice(0, 3)],
            ringsByFileSlug: RINGS,
            fileNamesBySlug: NAMES,
        })
        const out = parseSheetCamJob(files[0].bytes)
        expect(out.parts).toHaveLength(5)
        const enabled = out.parts.filter((p) => p.enabled)
        expect(enabled).toHaveLength(3)
        expect(files[0].order.map((o) => o[0]).sort()).toEqual([0, 1, 2])
    })
})

describe('J4 — les poses se calculent sur les anneaux RÉELS', () => {
    it('la réserve d’amorce ne déplace AUCUNE pose', () => {
        // La réserve ajoute au contour une bosse qui couvre l'amorce, sa
        // sortie et le perçage. Si elle entrait dans le calcul du centre de
        // boîte, chaque pose se décalerait — ce contrôle chiffre de combien.
        // Le point de départ est celui qu'un `.job` donnerait : le milieu de
        // l'arête gauche de l'éventail.
        const reserved = partWithReserve(
            { coordinates: FAN, holes: [] },
            {
                starts: [{
                    point: [-19.799, 16.8284],
                    leadIn: 5, leadInType: 1, leadOut: 10, leadOutType: 1,
                }],
                kerf: 1.5,
                pierceMarginMm: 3,
            },
        )
        expect(reserved.reserve.applied).toBe(true)

        const sheet = recipeSheet()
        const vrai = buildNestedJobs(SOURCE, {
            sheets: [sheet], ringsByFileSlug: RINGS, fileNamesBySlug: NAMES,
        })[0].placements
        const faux = buildNestedJobs(SOURCE, {
            sheets: [sheet],
            ringsByFileSlug: { ...RINGS, [SLUG_FAN]: [reserved.coordinates] },
            fileNamesBySlug: NAMES,
        })[0].placements

        // Les éventails (rangs 1 à 4) bougeraient de plusieurs millimètres.
        const ecarts = vrai.slice(1).map((p, k) => Math.hypot(
            p.xPos - faux[k + 1].xPos, p.yPos - faux[k + 1].yPos,
        ))
        expect(Math.max(...ecarts)).toBeGreaterThan(2)
        // Et la pose correcte est bien celle de la référence du 11/09 :
        // l'éventail à θ = 0 se pose au centre de boîte translaté.
        expect(vrai[1].xPos).toBeCloseTo(50, 9)
        expect(vrai[1].yPos).toBeCloseTo(50 + 16.8284, 4)
    })
})

describe('J4 — refuser plutôt que livrer un fichier amputé', () => {
    it('un dessin absent du `.job` fait refuser, avec son nom', () => {
        // Règle 5 : on ne peut pas inventer une pièce hors de SheetCam, sa
        // géométrie n'est pas dans le bloc binaire (« Layer 0 not found »).
        expect(() => buildNestedJobs(SOURCE, {
            sheets: [[{ fileSlug: 'un-dxf-depose-a-part', pose: { x: 0, y: 0, angle: 0 }, nestedIn: null }]],
            ringsByFileSlug: { 'un-dxf-depose-a-part': [FAN] },
            fileNamesBySlug: { 'un-dxf-depose-a-part': 'Autre.dxf' },
        })).toThrow(/drawingNotInJob/)
    })

    it('la couverture se CONSTATE avant, et nomme ce qui manque', () => {
        const ok = jobCoversPlacedFiles(SOURCE, NAMES, [SLUG_HOST, SLUG_FAN])
        expect(ok).toEqual({ ok: true, missing: [] })

        const ko = jobCoversPlacedFiles(
            SOURCE,
            { ...NAMES, autre: 'Autre.dxf' },
            [SLUG_HOST, 'autre'],
        )
        expect(ko.ok).toBe(false)
        expect(ko.missing).toEqual(['Autre.dxf'])
    })

    it('les rangs de dessin ignorent les copies', () => {
        // Une copie n'a pas de géométrie propre : seul l'original en a une
        // dans le bloc binaire.
        const x4 = parseSheetCamJob(read(path.join(FIX, 'x4-reference.job')))
        const ranks = jobRanksByDrawing(x4)
        expect([...ranks.entries()]).toEqual([
            ['Piece_Trou.DXF', 0],
            ['Piece_Fillx4.DXF', 1],
        ])
    })

    it('un `nestedIn` incohérent est refusé, jamais bouclé', () => {
        const sheet = recipeSheet()
        sheet[1].nestedIn = 99
        expect(() => buildNestedJobs(SOURCE, {
            sheets: [sheet], ringsByFileSlug: RINGS, fileNamesBySlug: NAMES,
        })).toThrow(/nestingCycle/)
    })
})

describe('J4-ter — NestorCut ÉCRIT le point de départ, et lève le drapeau', () => {
    /** Les points du cache, par dessin, dans la forme que porte la fiche. */
    const startsFromJob = (job) => {
        const blocks = jobPathRecords(job.binary)
        const bySlug = {}
        const names = ['Piece_Trou.DXF', 'Piece_Fillx4.DXF']
        names.forEach((name, blockIndex) => {
            const slug = Object.keys(NAMES).find((s) => NAMES[s] === name)
            bySlug[slug] = {
                blockIndex,
                starts: blocks[blockIndex].paths.map((p, pathIndex) => ({
                    pathIndex, offset: p.start,
                })),
            }
        })
        return bySlug
    }

    it('le point écrit est celui où la réserve a été posée, `moved` levé', () => {
        // POURQUOI CE LOT EXISTE (§9.50). Un point `moved = false` du cache
        // est une INDICATION, pas une garantie : SheetCam le RECALCULE à
        // l'ouverture — mesuré en rouvrant et re-sauvegardant le fichier du
        // propriétaire, le point du trou passe d'un bout du cercle à l'autre.
        // Réserver au point lu et laisser SheetCam en choisir un autre, c'est
        // le défaut de la recette sous une autre forme.
        const before = jobPathRecords(SOURCE.binary)
        expect(before[0].paths.every((p) => p.moved)).toBe(false)

        const [file] = buildNestedJobs(SOURCE, {
            sheets: [recipeSheet()],
            ringsByFileSlug: RINGS,
            fileNamesBySlug: NAMES,
            startsByFileSlug: startsFromJob(SOURCE),
        })
        const out = parseSheetCamJob(file.bytes)
        const after = jobPathRecords(out.binary)

        // L'hôte a deux contours chez nous (carré + trou) et TROIS chemins
        // dans le cache : le troisième est l'entité POINT de son DXF, qui ne
        // tombe sur aucun contour. On n'écrit QUE pour les deux premiers —
        // figer un point qu'on ne modélise pas serait un pari.
        const host = after[0].paths
        const written = host.filter((p) => p.moved)
        expect(written).toHaveLength(2)
        // Et les points écrits sont INCHANGÉS : c'est bien là qu'on a réservé.
        host.forEach((p, k) => {
            expect(p.start[0]).toBeCloseTo(before[0].paths[k].start[0], 12)
            expect(p.start[1]).toBeCloseTo(before[0].paths[k].start[1], 12)
        })
    })

    it('le reste du cache binaire ne bouge PAS d’un octet', () => {
        const [file] = buildNestedJobs(SOURCE, {
            sheets: [recipeSheet()],
            ringsByFileSlug: RINGS,
            fileNamesBySlug: NAMES,
            startsByFileSlug: startsFromJob(SOURCE),
        })
        const out = parseSheetCamJob(file.bytes)
        expect(out.binary.length).toBe(SOURCE.binary.length)

        // Les seuls octets qui changent sont les drapeaux « déplacé ». On a
        // réécrit les MÊMES coordonnées, donc les doubles sont identiques ;
        // ce verrou dit que rien d'autre n'a été touché — le cache de
        // géométrie de SheetCam reste le sien.
        const bougés = []
        for (let i = 0; i < out.binary.length; i++) {
            if (out.binary[i] !== SOURCE.binary[i]) bougés.push(i)
        }
        const drapeaux = jobPathRecords(SOURCE.binary)
            .flatMap((d) => d.paths.map((p) => p.at.moved))
        expect(bougés.every((i) => drapeaux.includes(i))).toBe(true)
        expect(bougés.length).toBeGreaterThan(0)
    })

    it('CONTRÔLE NÉGATIF : sans les points, le binaire est intact', () => {
        // C'est le comportement d'avant le lot, et il doit rester atteignable :
        // un appelant qui ne fournit pas les points recopie le cache tel quel.
        const [file] = buildNestedJobs(SOURCE, {
            sheets: [recipeSheet()],
            ringsByFileSlug: RINGS,
            fileNamesBySlug: NAMES,
        })
        const out = parseSheetCamJob(file.bytes)
        expect(Array.from(out.binary)).toEqual(Array.from(SOURCE.binary))
    })

    it('un chemin sans contour chez nous n’est JAMAIS figé', () => {
        // L'éventail a UN contour et DEUX chemins dans le cache (le second est
        // son entité POINT, sous la pièce). Un seul drapeau doit se lever.
        const [file] = buildNestedJobs(SOURCE, {
            sheets: [recipeSheet()],
            ringsByFileSlug: RINGS,
            fileNamesBySlug: NAMES,
            startsByFileSlug: startsFromJob(SOURCE),
        })
        const after = jobPathRecords(parseSheetCamJob(file.bytes).binary)
        expect(after[1].paths.filter((p) => p.moved)).toHaveLength(1)
    })
})

describe('§9.59 — un point de départ déplacé à la main est INTOUCHABLE', () => {
    /** `startsFromJob` du describe J4-ter, avec un `moved` posé par chemin. */
    const startsWithMoved = (job, movedByPath = {}) => {
        const blocks = jobPathRecords(job.binary)
        const bySlug = {}
        const names = ['Piece_Trou.DXF', 'Piece_Fillx4.DXF']
        names.forEach((name, blockIndex) => {
            const slug = Object.keys(NAMES).find((s) => NAMES[s] === name)
            bySlug[slug] = {
                blockIndex,
                starts: blocks[blockIndex].paths.map((p, pathIndex) => ({
                    pathIndex,
                    offset: p.start,
                    moved: movedByPath[`${blockIndex}.${pathIndex}`] === true,
                })),
            }
        })
        return bySlug
    }

    it('le WRITER écarte un édit marqué déplacé — octets identiques', () => {
        const path0 = jobPathRecords(SOURCE.binary)[0].paths[0]
        const out = writeJobStartPoints(SOURCE.binary, [
            { at: path0.at, point: [123.456, 789.012], moved: true },
        ])
        expect(Array.from(out)).toEqual(Array.from(SOURCE.binary))
    })

    it('défense en profondeur : le WRITER lit le drapeau COURANT du binaire', () => {
        // Un appelant qui oublierait `moved` ne peut quand même pas réécrire un
        // chemin déjà marqué déplacé : la garde lit l'octet du binaire.
        const blocks = jobPathRecords(SOURCE.binary)
        const path0 = blocks[0].paths[0]
        const flagged = new Uint8Array(SOURCE.binary)
        flagged[path0.at.moved] = 1
        const out = writeJobStartPoints(flagged, [
            { at: path0.at, point: [123.456, 789.012] },
        ])
        expect(Array.from(out)).toEqual(Array.from(flagged))
    })

    it('par le chemin complet : les 17 octets du chemin déplacé sortent IDENTIQUES', () => {
        // L'hôte (bloc 0) : chemin 0 = contour automatique, chemin 1 = trou
        // automatique, chemin 2 = entité POINT. On marque le TROU (chemin 1)
        // comme déplacé à la main : ses 16 octets de point + son drapeau ne
        // doivent PAS bouger, alors que les chemins automatiques, eux, sont
        // figés (drapeau levé) par le même passage.
        const starts = startsWithMoved(SOURCE, { '0.1': true })
        const [file] = buildNestedJobs(SOURCE, {
            sheets: [recipeSheet()],
            ringsByFileSlug: RINGS,
            fileNamesBySlug: NAMES,
            startsByFileSlug: starts,
        })
        const out = parseSheetCamJob(file.bytes)
        const before = jobPathRecords(SOURCE.binary)
        const after = jobPathRecords(out.binary)

        // Le chemin déplacé : valeur ET drapeau inchangés.
        const at = before[0].paths[1].at
        for (let i = 0; i < 8; i++) {
            expect(out.binary[at.x + i]).toBe(SOURCE.binary[at.x + i])
            expect(out.binary[at.y + i]).toBe(SOURCE.binary[at.y + i])
        }
        expect(out.binary[at.moved]).toBe(SOURCE.binary[at.moved])
        expect(after[0].paths[1].start[0]).toBeCloseTo(before[0].paths[1].start[0], 12)

        // CONTRÔLE NÉGATIF : les chemins automatiques du même fichier, eux,
        // PEUVENT être réécrits — le contour de l'hôte est figé (drapeau levé).
        expect(after[0].paths[0].moved).toBe(true)
        expect(before[0].paths[0].moved).toBe(false)
    })

    it('le constat de réserve dit lequel des deux cas s’applique', () => {
        // Règle 3 : le rapport compte les points APPARIÉS par cas. Deux points
        // sur le contour extérieur de l'hôte : un déplacé à la main, un
        // automatique.
        const starts = [
            { point: [-50, -50], moved: true, leadIn: 0, leadInType: 0 },
            { point: [50, -50], moved: false, leadIn: 0, leadInType: 0 },
        ]
        const { reserve } = partWithReserve(
            { coordinates: HOST, holes: [HOST_HOLE] },
            { starts },
        )
        expect(reserve.userPoints).toBe(1)
        expect(reserve.nestorcutPoints).toBe(1)
    })
})
