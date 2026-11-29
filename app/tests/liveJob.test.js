import { describe, expect, it } from 'vitest'
import { pluralSelect, translate } from '../utils/i18n'
import {
    belongsToProject,
    pickAwaitingLocal,
    pickFinishedServerJob,
    pickLiveJob,
    pickRunningJob,
    frameFitsSheet,
    frameIsBetter,
    isPartialBppFrame,
    partialPlacedCount,
    liveBadgeKind,
    liveMaxFillText,
    lotsFrameClasses,
    livePartialText,
    liveJobDone,
    liveUsedLength,
    resolveLiveStage,
    serverJobState,
} from '../utils/liveJob'

const aLive = { slug: 'jA', projectSlug: 'pA', status: 'awaiting_local', isInProgress: true, liveLayout: { stage: 'x' } }
const bIdle = { slug: 'jB', projectSlug: 'pB', status: 'done', isInProgress: false, liveLayout: null }
const untagged = { slug: 'jOld', status: 'awaiting_local', isInProgress: true, liveLayout: { stage: 'y' } }

describe('liveJob — isolation by projectSlug', () => {
    it('refuses untagged items (stale SSE list during A→B navigation)', () => {
        expect(belongsToProject(untagged, 'pA')).toBe(false)
        expect(belongsToProject(untagged, 'pB')).toBe(false)
        expect(belongsToProject(aLive, 'pA')).toBe(true)
        expect(belongsToProject(aLive, 'pB')).toBe(false)
    })

    it('page B does not pick project A live / awaiting / running', () => {
        const list = [aLive, bIdle, untagged]
        expect(pickAwaitingLocal(list, 'pB')).toBe(null)
        expect(pickLiveJob(list, 'pB')).toBe(null)
        expect(pickRunningJob(list, 'pB')).toBe(null)
        expect(pickAwaitingLocal(list, 'pA')).toBe(aLive)
        expect(pickLiveJob(list, 'pA')).toBe(aLive)
        expect(pickRunningJob(list, 'pA')).toBe(aLive)
    })
})

// Le dernier job du projet vu par le flux serveur : la liste SSE arrive du plus
// récent au plus ancien, un job plus ancien ne parle plus pour le projet.
describe('serverJobState', () => {
    const job = (slug, status, extra = {}) => ({
        slug, projectSlug: 'pA', status,
        isInProgress: ['processing', 'pending', 'awaiting_local'].includes(status), ...extra,
    })
    const phase = (j) => serverJobState([j], 'pA')?.phase

    it('en attente ou en cours sur le worker : running', () => {
        expect(phase(job('j', 'pending'))).toBe('running')
        expect(phase(job('j', 'processing'))).toBe('running')
    })

    it('calculé dans le navigateur : local, le registre le suit déjà', () => {
        expect(phase(job('j', 'awaiting_local'))).toBe('local')
    })

    it('échec : error, et le job est rendu pour dire sa cause', () => {
        const failed = job('j', 'failed', { information: 'boom' })
        expect(serverJobState([failed], 'pA')).toEqual({ slug: 'j', phase: 'error', job: failed })
    })

    it('annulation et fin normale ne sont pas des échecs', () => {
        expect(phase(job('j', 'failed', { wasCancelled: true }))).toBe('done')
        expect(phase(job('j', 'done'))).toBe('done')
    })

    it('seul le plus récent compte : un échec ancien se tait quand un nouveau job part', () => {
        const old = job('old', 'failed', { information: 'boom' })
        expect(serverJobState([job('new', 'processing'), old], 'pA').slug).toBe('new')
        expect(serverJobState([job('new', 'done'), old], 'pA').phase).toBe('done')
    })

    it('piège 47 : jamais le job d’un autre projet, ni un job sans projet', () => {
        const other = { ...job('j', 'failed'), projectSlug: 'pB' }
        expect(serverJobState([other], 'pA')).toBe(null)
        expect(serverJobState([{ ...job('j', 'failed'), projectSlug: undefined }], 'pA')).toBe(null)
        expect(serverJobState([], 'pA')).toBe(null)
        expect(serverJobState(null, 'pA')).toBe(null)
    })
})

// ---------------------------------------------------------------------------
// Champion live partagé (R-6 audit 2026-08-31) — le filtre du registre de
// solves et le champion-lock de LiveNestingView consomment LA MÊME
// définition. L'ancien filtre registre comparait strip_width en égalité
// stricte : la fenêtre de corridor phase 2 et le remnant BPP étaient
// invisibles en amont de la vue.
// ---------------------------------------------------------------------------

const spp = (over = {}) => ({
    feasible: true, isSpp: true, sheets: [[3000, 1000]],
    strip_width: 900, used_height: 1900, density: 0.5, items: [[0, 0, 0, 1, 1]],
    ...over,
})
const bpp = (over = {}) => ({
    feasible: true, isSpp: false, bins: 3, remnant: 500,
    used_height: 900, density: 0.5, items: [[0, 0, 0, 1, 1]],
    ...over,
})

describe('frameFitsSheet — présentabilité (bande qui tient dans la tôle)', () => {
    it('hors-tôle = non présentable, même faisable moteur', () => {
        expect(frameFitsSheet(spp({ strip_width: 3100 }))).toBe(false)
        expect(frameFitsSheet(spp({ strip_width: 3000.4 }))).toBe(true)
        expect(frameFitsSheet(spp({ feasible: false }))).toBe(false)
        expect(frameFitsSheet({ feasible: true })).toBe(true) // pas de sheets → tolérant
    })
})

describe('frameIsBetter — ordre de qualité du champion', () => {
    it('SPP fenêtre phase 2 : champion + 1 mm avec hauteur plus basse détrône (verrou R-6)', () => {
        expect(frameIsBetter(spp({ strip_width: 901, used_height: 1500 }), spp())).toBe(true)
    })

    it('SPP fenêtre : hauteurs égales → l\'incumbent reste (stabilité)', () => {
        expect(frameIsBetter(spp({ strip_width: 901 }), spp())).toBe(false)
    })

    it('SPP hors fenêtre (champion + 50 mm) : jamais détrôné', () => {
        expect(frameIsBetter(spp({ strip_width: 950, used_height: 800 }), spp())).toBe(false)
    })

    it('plus étroit gagne hors fenêtre, SPP comme BPP', () => {
        expect(frameIsBetter(spp({ strip_width: 800 }), spp())).toBe(true)
        expect(frameIsBetter(bpp({ bins: 2 }), bpp())).toBe(true)
    })

    it('BPP : à tôles égales le remnant fait le progrès du plateau (verrou R-6)', () => {
        // D1 (audit 2026-09-03) : le moteur MAXIMISE le remnant (chute
        // plus propre) — 0,6 bat 0,4 (le sens inversé vivait la frame la
        // moins compacte).
        expect(frameIsBetter(bpp({ remnant: 0.6 }), bpp({ remnant: 0.4 }))).toBe(true)
        expect(frameIsBetter(bpp({ remnant: 0.4 }), bpp({ remnant: 0.6 }))).toBe(false)
    })

    it('D2 : une frame sans remnant (reveal/finale post-passée) bat le champion live à tôles égales', () => {
        expect(frameIsBetter(bpp({ stage: 'reveal' }), bpp({ remnant: 0.9 }))).toBe(true)
        expect(frameIsBetter(bpp({ stage: 'final' }), bpp({ remnant: 0.9 }))).toBe(true)
        // … mais pas à tôles suppérieures (le bins reste le critère n° 1).
        expect(frameIsBetter(bpp({ stage: 'reveal', bins: 3 }), bpp({ bins: 2, remnant: 0.1 }))).toBe(false)
    })

    it('égalité parfaite : BPP accepte la frame fraîche, SPP garde l\'incumbent', () => {
        expect(frameIsBetter(bpp(), bpp())).toBe(true)
        expect(frameIsBetter(spp(), spp())).toBe(false)
    })

    it('hors-tôle jamais champion contre une frame qui tient', () => {
        expect(frameIsBetter(spp({ strip_width: 3100 }), spp())).toBe(false)
        expect(frameIsBetter(spp(), spp({ strip_width: 3100 }))).toBe(true)
    })
})

describe('resolveLiveStage — P4 Finalisation visible malgré le champion', () => {
    it('finalizing gagne sur le stage champion `final`', () => {
        expect(resolveLiveStage(
            { progress: { stage: 'finalizing' }, liveLayout: { stage: 'finalizing' } },
            'final',
        )).toBe('finalizing')
        expect(resolveLiveStage(
            { liveLayout: { stage: 'finalizing' } },
            'final',
        )).toBe('finalizing')
    })
    it('sans finalizing, le champion reste la source', () => {
        expect(resolveLiveStage({ liveLayout: { stage: 'explore' } }, 'final')).toBe('final')
        expect(resolveLiveStage({}, 'compress')).toBe('compress')
        expect(resolveLiveStage({ liveLayout: { stage: 'explore' } }, null)).toBe('explore')
    })
})

describe('liveJob : badge et longueur utilisée', () => {
    const fit = { feasible: true, strip_width: 800, sheets: [[1000, 500]], isSpp: true }

    it('« Terminé » seulement quand le job entier est fini, jamais sur une étape', () => {
        for (const stage of ['final', 'reveal', 'exploration', 'finalizing', null]) {
            // le badge ne lit plus l'étape : la frame `final` d'une direction
            // ou d'une recherche qui se termine pendant que d'autres tournent
            expect(liveBadgeKind({ ...fit, stage })).toBe('fits')
            expect(liveBadgeKind({ ...fit, stage }, false)).toBe('fits')
            expect(liveBadgeKind({ ...fit, stage }, true)).toBe('done')
        }
    })
    it('multi-sens : une direction finie (final) ne dit pas Terminé tant que le job tourne', () => {
        const left = { ...fit, stage: 'final', bias: 'left' }
        const right = { ...fit, stage: 'exploration', bias: 'right' }
        expect(liveBadgeKind(left, false)).toBe('fits')
        expect(liveBadgeKind(right, false)).toBe('fits')
        expect(liveBadgeKind(left, true)).toBe('done')
    })
    it('une fois le job fini, une frame moins bonne ne défait pas « Terminé »', () => {
        expect(liveBadgeKind(fit, true)).toBe('done')
        expect(liveBadgeKind({ ...fit, stage: 'exploration' }, true)).toBe('done')
    })
    it('recherche tant que rien ne tient', () => {
        expect(liveBadgeKind({ ...fit, feasible: false }, false)).toBe('searching')
        expect(liveBadgeKind({ ...fit, strip_width: 1200 }, true)).toBe('searching')
        expect(liveBadgeKind(null, true)).toBe(null)
    })
    it('signal de la page : fini seulement sans calcul en cours et résultat affiché', () => {
        const reveal = { slug: 'a' }
        const frame = { slug: 'a' }
        expect(liveJobDone({ computeRunning: true, stage: frame, reveal })).toBe(false)
        expect(liveJobDone({ computeRunning: true, stage: reveal, reveal })).toBe(false)
        expect(liveJobDone({ computeRunning: false, stage: frame, reveal })).toBe(false)
        expect(liveJobDone({ computeRunning: false, stage: reveal, reveal })).toBe(true)
        // Bouton encore sur « Calcul en cours » : pas encore « Terminé ».
        expect(liveJobDone({ computeRunning: false, jobPending: true, stage: reveal, reveal })).toBe(false)
        // serveur : pas de résultat local, jamais fini
        expect(liveJobDone({ computeRunning: false, stage: frame, reveal: null })).toBe(false)
        expect(liveJobDone({ computeRunning: false, stage: null, reveal: null })).toBe(false)
    })
    it('longueur utilisée : SPP en recherche, valeur saine seulement', () => {
        expect(liveUsedLength(fit, 'exploration')).toBe(800)
        expect(liveUsedLength(fit, 'final')).toBe(null)
        expect(liveUsedLength({ ...fit, isSpp: false }, 'exploration')).toBe(null)
        expect(liveUsedLength({ ...fit, strip_width: 1200 }, 'exploration')).toBe(null)
        expect(liveUsedLength({ ...fit, feasible: false }, 'exploration')).toBe(null)
        expect(liveUsedLength({ ...fit, strip_width: null }, 'exploration')).toBe(null)
        expect(liveUsedLength({ ...fit, strip_width: 0 }, 'exploration')).toBe(null)
        expect(liveUsedLength({ ...fit, strip_width: NaN }, 'exploration')).toBe(null)
        expect(liveUsedLength(null, 'exploration')).toBe(null)
    })
})

describe("liveJob — résultat d'un calcul serveur terminé", () => {
    const done = { slug: 'jS', projectSlug: 'pA', status: 'done', isInProgress: false, liveLayout: null, svgs: ['/api/files/result/svg/a.svg'] }
    it('rend le dernier job du projet quand il est fini avec un aperçu', () => {
        expect(pickFinishedServerJob([done], 'pA')).toBe(done)
    })
    it('ne rend rien tant que le job tourne, ni pour un échec', () => {
        expect(pickFinishedServerJob([{ ...done, status: 'processing', isInProgress: true }], 'pA')).toBe(null)
        expect(pickFinishedServerJob([{ ...done, status: 'failed' }], 'pA')).toBe(null)
    })
    it('un job plus récent, en cours, masque le résultat plus ancien', () => {
        const running = { ...done, slug: 'jN', status: 'pending', isInProgress: true, svgs: [] }
        expect(pickFinishedServerJob([running, done], 'pA')).toBe(null)
    })
    it('ignore un autre projet, un job calculé ailleurs, purgé ou sans aperçu', () => {
        expect(pickFinishedServerJob([done], 'pB')).toBe(null)
        expect(pickFinishedServerJob([{ ...done, localOnly: true }], 'pA')).toBe(null)
        expect(pickFinishedServerJob([{ ...done, purgedAt: '2026-11-07' }], 'pA')).toBe(null)
        expect(pickFinishedServerJob([{ ...done, svgs: [] }], 'pA')).toBe(null)
        expect(pickFinishedServerJob(null, 'pA')).toBe(null)
    })
})

// ---- disposition partielle BPP (tôle importée : toutes les pièces ne tiennent pas) ----
const partial = (over = {}) => ({
    feasible: false, isSpp: false, bins: 1, unplaced: 3, remnant: 0.2,
    items: [[0, 0, 0, 1, 1], [1, 0, 90, 5, 5]],
    ...over,
})

describe('isPartialBppFrame', () => {
    it('vrai pour une frame BPP qui ne tient pas, avec des pièces non posées et des pièces posées', () => {
        expect(isPartialBppFrame(partial())).toBe(true)
    })
    it('jamais pour du SPP : « ne tient pas » y veut dire collisions ou bande trop large', () => {
        expect(isPartialBppFrame(partial({ isSpp: true }))).toBe(false)
        expect(isPartialBppFrame(partial({ isSpp: undefined }))).toBe(false)
        expect(isPartialBppFrame(partial({ items: [[0, 0, 1, 1], [1, 5, 5, 0]] }))).toBe(false)
        expect(isPartialBppFrame(spp({ feasible: false, unplaced: 2 }))).toBe(false)
    })
    it('faux pour une frame qui tient, sans non-posées, ou d’un ancien worker', () => {
        expect(isPartialBppFrame(partial({ feasible: true }))).toBe(false)
        expect(isPartialBppFrame(partial({ unplaced: 0 }))).toBe(false)
        expect(isPartialBppFrame(partial({ unplaced: undefined }))).toBe(false)
        expect(isPartialBppFrame(partial({ unplaced: NaN }))).toBe(false)
        expect(isPartialBppFrame(partial({ unplaced: 2.5 }))).toBe(false)
        expect(isPartialBppFrame(partial({ items: [] }))).toBe(false)
        expect(isPartialBppFrame(partial({ items: undefined }))).toBe(false)
        expect(isPartialBppFrame(null)).toBe(false)
    })
})

describe('frameIsBetter : deux frames BPP qui ne tiennent pas', () => {
    it('moins de pièces non posées gagne, même avec plus de tôles et moins de remnant', () => {
        expect(frameIsBetter(partial({ unplaced: 2, bins: 4, remnant: 0.1 }), partial({ unplaced: 3 }))).toBe(true)
        expect(frameIsBetter(partial({ unplaced: 3 }), partial({ unplaced: 2, bins: 4, remnant: 0.1 }))).toBe(false)
    })
    it('à non-posées égal, l’ordre d’avant : tôles, puis remnant', () => {
        expect(frameIsBetter(partial({ bins: 1 }), partial({ bins: 2 }))).toBe(true)
        expect(frameIsBetter(partial({ remnant: 0.5 }), partial({ remnant: 0.2 }))).toBe(true)
    })
    it('une frame sans `unplaced` retombe sur l’ordre d’avant', () => {
        const old = partial({ unplaced: undefined })
        expect(frameIsBetter(partial({ unplaced: 9, bins: 1 }), { ...old, bins: 2 })).toBe(true)
    })
    it('une frame qui tient bat toujours une partielle, quel que soit le reste', () => {
        expect(frameIsBetter(bpp({ bins: 9, remnant: 0 }), partial({ unplaced: 1, bins: 1 }))).toBe(true)
        expect(frameIsBetter(partial({ unplaced: 1 }), bpp({ bins: 9 }))).toBe(false)
    })
    it('l’ordre de deux frames qui tiennent ne change pas (unplaced ignoré)', () => {
        expect(frameIsBetter(bpp({ unplaced: 5 }), bpp({ unplaced: 0, remnant: 500 }))).toBe(true)
        expect(frameIsBetter(bpp({ bins: 2, unplaced: 9 }), bpp({ bins: 3, unplaced: 0 }))).toBe(true)
    })
})

describe('partialPlacedCount : pièces posées, comptées comme le résultat final', () => {
    const itemMap = [
        { id: 0, slug: 'a', part: 0 },
        { id: 1, slug: 'a', part: 1 },
        { id: 2, slug: 'blk', part: 0, parts: 3 },
        { id: 3, slug: 'absent', part: 0 },
    ]
    const cache = { a: [{ d: 'M0 0' }, { d: 'M1 1' }], blk: [{ d: 'M0 0' }, { d: 'M1 1' }, { d: 'M2 2' }] }
    const frame = (ids) => ({ items: ids.map((id) => [id, 0, 0, 0, 0]) })

    it('une pièce posée compte un, un bloc compte un', () => {
        expect(partialPlacedCount(frame([0, 1, 2]), itemMap, cache)).toBe(3)
    })
    it('une pièce dont la géométrie n’est pas chargée n’est pas dessinée : pas comptée', () => {
        expect(partialPlacedCount(frame([0, 3]), itemMap, cache)).toBe(1)
        expect(partialPlacedCount(frame([0, 1]), itemMap, {})).toBe(0)
    })
    it('rien de posé ou rien à lire : zéro', () => {
        expect(partialPlacedCount(null, itemMap, cache)).toBe(0)
        expect(partialPlacedCount(frame([0]), undefined, cache)).toBe(0)
        expect(partialPlacedCount({ items: [] }, itemMap, cache)).toBe(0)
    })
})

// ---------------------------------------------------------------------------
// Remplissage maximum : la vue préfère PLUS DE LOTS, et ne dit jamais « sur {total} ».
// ---------------------------------------------------------------------------
describe("frameIsBetter : remplissage maximum, plus de lots d'abord", () => {
    // L'image à 61 lots est construite pour PERDRE selon l'ordre d'avant : même nombre de
    // tôles, remnant plus petit (la chute est moins propre), densité plus basse.
    const f60 = bpp({ lots: 60, bins: 1, remnant: 0.8, density: 0.6, stage: 'final' })
    const f61 = bpp({ lots: 61, bins: 1, remnant: 0.4, density: 0.5, stage: 'final' })

    it('61 lots battent 60 lots malgré le remnant et la densité', () => {
        expect(frameIsBetter(f61, f60)).toBe(true)
        expect(frameIsBetter(f60, f61)).toBe(false)
    })
    it('le même verdict dans les deux sens, même avec plus de tôles pour 61 lots', () => {
        expect(frameIsBetter({ ...f61, bins: 2 }, f60)).toBe(true)
        expect(frameIsBetter(f60, { ...f61, bins: 2 })).toBe(false)
    })
    it("à lots égaux : l'ordre d'avant (remnant)", () => {
        expect(frameIsBetter({ ...f61, lots: 60, remnant: 0.9 }, f60)).toBe(true)
        expect(frameIsBetter({ ...f61, lots: 60 }, f60)).toBe(false)
    })
    it("une seule des deux images porte des lots : l'ordre d'avant, inchangé", () => {
        const old = bpp({ bins: 1, remnant: 0.8, density: 0.6 })
        expect(frameIsBetter(f61, old)).toBe(false)
        expect(frameIsBetter(old, f61)).toBe(true)
    })
    it('une image qui ne tient pas ne gagne jamais par ses lots', () => {
        expect(frameIsBetter({ ...f61, feasible: false }, f60)).toBe(false)
    })
})

describe('vue en direct : chaque sens garde sa meilleure image à lots', () => {
    const f = (lots, bias) => bpp({ lots, bias, stage: 'final', bins: 1 })
    const classes = ['left', 'bottom', 'balanced', 'best']

    it('une image finale à lots ne remplace jamais une classe qui en a plus', () => {
        const champs = { left: f(60, 'left'), bottom: f(54, 'bottom'), best: f(60, 'left') }
        // Le sens `bottom` trouve 58 lots : il dépasse sa propre image (54) ; la classe
        // `balanced` (autre sens) ne la prend jamais, `best` (60 de `left`) non plus.
        expect(lotsFrameClasses(f(58, 'bottom'), classes, (c) => champs[c])).toEqual(['bottom'])
        // (la classe `best` garde le 60 de `left` : 58 ne la bat pas)
        // 61 lots du sens `balanced` : sa classe et la meilleure globale, pas `left` ni `bottom`.
        expect(lotsFrameClasses(f(61, 'balanced'), classes, (c) => champs[c])).toEqual(['balanced', 'best'])
        // 50 lots de `bottom` (déjà 54) : aucune classe ne la prend.
        expect(lotsFrameClasses(f(50, 'bottom'), classes, (c) => champs[c])).toEqual([])
    })
    it("une image sans lots n'est pas concernée", () => {
        expect(lotsFrameClasses(bpp({ stage: 'final' }), classes, () => null)).toEqual([])
        expect(lotsFrameClasses(null, classes, () => null)).toEqual([])
    })
})

describe('vue en direct : la ligne des lots, accordée (banc du 29/11)', () => {
    const NB = '\u00a0'
    const tr = (code) => (key, p) => translate(key, code, p)
    const trp = (code) => (key, n, p) => translate(`${key}.${pluralSelect(code, n)}`, code, { n, ...(p || {}) })
    const fr = (mf) => liveMaxFillText(tr('fr'), mf, trp('fr'))

    it('« 0 lot tient, essai à 1 lot » : singulier en français pour 0 et 1', () => {
        expect(fr({ lots: 0, cible: 1, phase: 'search' })).toBe(`Remplissage maximum${NB}: 0 lot tient, essai à 1 lot`)
        expect(fr({ lots: 1, cible: 2, phase: 'search' })).toBe(`Remplissage maximum${NB}: 1 lot tient, essai à 2 lots`)
        expect(fr({ lots: 53, cible: 61, phase: 'search' })).toBe(`Remplissage maximum${NB}: 53 lots tiennent, essai à 61 lots`)
    })
    it('une seule fiche cochée parle en pièces, comme « Maximum posé : 83 A »', () => {
        expect(fr({ lots: 83, cible: 88, phase: 'search', single: true })).toBe(`Remplissage maximum${NB}: 83 pièces tiennent, essai à 88 pièces`)
    })
    it('les autres langues accordent aussi (0 est pluriel hors du français)', () => {
        expect(liveMaxFillText(tr('en'), { lots: 1, cible: 2, phase: 'search' }, trp('en'))).toBe('Maximum fill: 1 batch fits, trying 2 batches')
        expect(liveMaxFillText(tr('de'), { lots: 53, cible: 61, phase: 'search' }, trp('de'))).toBe('Maximale Füllung: 53 Sätze passen, Versuch mit 61 Sätzen')
        expect(liveMaxFillText(tr('de'), { lots: 0, cible: 1, phase: 'search' }, trp('de'))).toBe('Maximale Füllung: 0 Sätze passen, Versuch mit 1 Satz')
    })
})

describe('vue en direct : remplissage maximum', () => {
    const t = (key, p) => `${key}${JSON.stringify(p ?? {})}`

    it('jamais « sur {total} » sous remplissage maximum, même avec une disposition partielle', () => {
        expect(livePartialText(t, { total: 200, placed: 150, maxFill: { lots: 54, cible: 62, phase: 'search' } })).toBeNull()
        expect(livePartialText(t, { total: 200, placed: 150, maxFill: null })).toBe('live.partial{"placed":150,"total":200}')
        expect(livePartialText(t, { total: 200, placed: 0, maxFill: null })).toBeNull()
        expect(livePartialText(t, { total: null, placed: 5, maxFill: null })).toBeNull()
    })
    it('la ligne suit la recherche, puis la recharge', () => {
        expect(liveMaxFillText(t, { lots: 54, cible: 62, phase: 'search' })).toBe(
            'live.maxFillSearch{"fit":"live.maxFillFit.other{\\"n\\":54}","target":"live.maxFillLots.other{\\"n\\":62}"}')
        expect(liveMaxFillText(t, { lots: 60, cible: null, phase: 'topup' })).toBe('live.maxFillTopUp{}')
        expect(liveMaxFillText(t, null)).toBeNull()
        expect(liveMaxFillText(t, { lots: 3, cible: undefined, phase: 'search' })).toBeNull()
    })
})
