import { onScopeDispose, ref, watch } from 'vue'
import { countsByFile, currentOrderOwner, latestOrderJob } from './orderComparison'
import { cancelJob, ensureJob } from './localSolverRegistry'
import { getLocalResult } from './localResultsStore'
import { altDensityPctOf } from '../utils/resultQuality'
import { unsafeStoredCut } from '../utils/storedCutSafety'
import { belongsToProject, isActiveLocalPhase } from '../utils/liveJob'

// The engine can list directions before yield. Keep the original index so
// the dialog opens the exact plan that was priced without reordering exports.
// A rigid assembly can have several SVG paths for a single requested copy.
export function assessFormat(record, { slug, projectSlug, owner, files, format }) {
    const snapshot = record?.orderSnapshot
    const sheet = record?.sheets?.[0]
    if (!owner || record?.slug !== slug || record.projectSlug !== projectSlug
        || snapshot?.version !== 1 || snapshot.jobSlug !== slug || snapshot.ownerId !== owner
        || snapshot.projectSlug !== projectSlug || !Array.isArray(snapshot.files)
        || !Array.isArray(record.alternatives) || !Array.isArray(sheet)
        || ![sheet[0], sheet[1], format.width, format.height].every(n => Number.isFinite(n) && n > 0)
        || Math.abs(sheet[0] - format.width) > 0.001 || Math.abs(sheet[1] - format.height) > 0.001) return null
    const order = files.filter(f => Number(f.count) > 0)
    const requested = new Map(order.map(f => [f.slug, Number(f.count)]))
    if (!order.length || requested.size !== order.length || snapshot.files.length !== order.length
        || new Set(snapshot.files.map(f => f.slug)).size !== order.length
        || snapshot.files.some(f => f.mode !== 'fixed' || requested.get(f.slug) !== f.requested)) return null
    let best = null
    let unverified = false
    for (const [option, alt] of record.alternatives.entries()) {
        const v = alt?.report
        const sheets = alt?.layoutCount
        if (!Number.isSafeInteger(sheets) || sheets < 1) continue
        if (v?.insideSheet !== true || v.overlapFree !== true || v.spacingOk !== true || v.edgeOk === false
            || v.verifyStatus === 'skipped' || v.duplicatePoses || unsafeStoredCut(alt)) {
            unverified = true
            continue
        }
        const counts = countsByFile(alt, order)
        if (!counts) continue
        const placed = [...counts.values()].reduce((a, b) => a + b, 0)
        const complete = order.every(f => counts.get(f.slug) === requested.get(f.slug)) && !v.unplaced
        if (best?.complete && (!complete || best.sheets <= sheets)) continue
        if (best && !complete && best.placed >= placed) continue
        // Net cut area excludes holes and markings, including in rigid groups.
        // The displayed percentage is rounded and cannot price unused material.
        best = { slug, sheets, option, placed, complete, density: altDensityPctOf(alt),
            partsAreaMm2: v.totals?.partsAreaMm2 ?? v.partsAreaMm2 ?? null }
    }
    return best ?? (unverified ? { complete: false, unverified: true } : null)
}

function settled(job) {
    if (!isActiveLocalPhase(job.phase)) return Promise.resolve()
    return new Promise(resolve => {
        const stop = watch(() => job.phase, phase => {
            if (isActiveLocalPhase(phase)) return
            stop()
            resolve()
        })
    })
}

// A search can fail even if another placement would fit. Only a dimensional
// refusal establishes that the current settings rule out this format.
function failureReason(code) {
    if (['part_too_large', 'edge_too_large'].includes(code)) return 'geometry'
    if (['capacity_exceeded', 'item_unplaceable', 'spacing_too_large', 'strip_height'].includes(code)) return 'search'
    return 'interrupted'
}

function trialTime(job, record) {
    const { startedAt, finishedAt } = job
    const budget = record?.meta?.searchBudgetSec
    return {
        ...(Number.isFinite(startedAt) && Number.isFinite(finishedAt) && finishedAt >= startedAt
            ? { elapsedMs: finishedAt - startedAt } : {}),
        ...(Number.isFinite(budget) && budget > 0 ? { budgetSec: budget } : {}),
    }
}

export function useFormatTrials({ project, request, geometry, unit, disabled, submit, concurrency, errorText, attempted }) {
    const results = ref([])
    const running = ref(false)
    const progress = ref(0)
    let active
    function invalidate() {
        // Navigation leaves an already submitted calculation with the global
        // solver. Never submit the remaining formats for an obsolete order.
        active = null
        running.value = false
        progress.value = 0
        results.value = []
    }
    // La page construit un nouveau tableau de géométries à chaque lecture.
    // Le remplacement du profil pour un même compte ne doit pas le relire.
    watch([project, request, unit, currentOrderOwner], invalidate, { flush: 'sync' })
    watch(geometry, invalidate, { flush: 'sync' })
    onScopeDispose(invalidate)

    async function stop() {
        if (!active || active.stopped) return
        active.stopped = true
        if (active.slug) await cancelJob(active.slug)
    }

    async function start(formats) {
        if (running.value || disabled() || !Array.isArray(formats) || ![2, 3].includes(formats.length)) return
        const projectSlug = project.value
        const owner = currentOrderOwner()
        const files = JSON.parse(request()).files
        const batch = { stopped: false, slug: null }
        active = batch
        results.value = []
        running.value = true
        try {
            for (const [index, format] of formats.entries()) {
                if (active !== batch || batch.stopped) break
                progress.value = index + 1
                const slug = await submit(projectSlug, format)
                if (!slug) {
                    if (active === batch && !batch.stopped) results.value.push({ index, reason: 'interrupted', error: errorText('submission') })
                    break
                }
                // SSE can have claimed this slug before the POST returned.
                // In particular, never retry a fast geometric refusal.
                if (!owner || owner !== currentOrderOwner()) break
                attempted.add(slug)
                const job = ensureJob({ slug }, { projectSlug, maxConcurrent: concurrency(), reuseTerminal: true })
                if (active !== batch) break
                if (batch.stopped) {
                    await cancelJob(slug)
                    break
                }
                batch.slug = slug
                await settled(job)
                batch.slug = null
                if (active !== batch || batch.stopped) break
                if (job.phase === 'cancelled') {
                    batch.stopped = true
                    break
                }
                const record = job.ok && await getLocalResult(slug)
                if (active !== batch || batch.stopped) break
                const row = job.ok && assessFormat(record, { slug, projectSlug, owner, files, format })
                const timing = trialTime(job, record)
                if (row && !row.unverified) {
                    results.value.push({ index, ...row, ...timing })
                    continue
                }
                const reason = row?.unverified ? 'unverified' : failureReason(job.error)
                results.value.push({ index, reason, error: errorText(row?.unverified ? 'unverified' : job.error), ...timing })
                // A geometry refusal can be specific to the format. A storage
                // or infrastructure failure must not consume further jobs.
                if (reason === 'interrupted') break
            }
        } catch {
            if (active === batch && !batch.stopped) results.value.push({ index: progress.value - 1, reason: 'interrupted', error: errorText(null) })
        } finally {
            if (active === batch) {
                if (batch.stopped) results.value.push({ index: progress.value - 1, reason: 'interrupted' })
                active = null
                running.value = false
                progress.value = 0
            }
        }
    }
    // IndexedDB peut précéder la liste SSE. Relire le même couple essai/résultat
    // au clic pour tenir compte des suppressions et des changements de compte.
    function resolveTrial(slug, jobs) {
        if (!slug || running.value) return null
        const trial = results.value.find(row => row.slug === slug)
        const job = jobs.find(item => item.slug === slug && belongsToProject(item, project.value))
        if (!trial || job?.wasCancelled || !latestOrderJob([job], project.value)
            || !job.alternatives?.[trial.option]) return null
        return { job, option: trial.option }
    }
    return { results, progress, running, start, stop, resolveTrial }
}
