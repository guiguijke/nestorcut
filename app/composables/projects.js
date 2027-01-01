/**
 * Suppression d'un projet depuis la liste (home + aside).
 *
 * Logique extraite de UserProjectItem.vue pour rester testable en
 * environnement node (pas de harness DOM côté app — vitest.config.js,
 * environment 'node'). Le composant reste fin : bouton + dialogue +
 * affichage d'erreur.
 *
 * Contrat backend : DELETE /api/project/[slug]
 *   200 { ok, deleted } · 404 inconnu / pas à soi · 403 démo ·
 *   409 statusMessage 'jobs_in_progress' (un calcul tourne).
 *
 * J-090 : un projet « 100 % privé » (local === true) a ses fichiers et
 * résultats en IndexedDB — purge navigateur APRÈS le 200 serveur, sinon
 * des orphelins resteraient sur le poste (et un échec serveur ne doit
 * jamais détruire les données locales).
 *
 * Imports dynamiques RELATIFS ('./localFilesStore') : la convention des
 * composables app (cf. localImport.js → './geometryClient') — l'alias '~'
 * pointe sur la racine du repo côté vitest mais sur app/ côté Nuxt, seuls
 * les chemins relatifs résolvent dans les deux mondes (et vi.mock par
 * chemin relatif intercepte le même module).
 */
import { unref } from 'vue'
import { beginRestoreContext } from './restoreContext'
import { API_ROUTES } from './apiRoutes'
import { globalStore } from './index'
import { acquireProjectLock } from '../utils/projectLock'
import { titleFromFileName } from '../utils/projectTitle'

/**
 * Overlay IndexedDB filenames onto local projects so the sidebar/home show
 * the first file's name WITHOUT sending it to the server.
 */
export async function overlayLocalProjectTitles(projects) {
    if (!Array.isArray(projects) || !projects.some((p) => p?.local)) return projects
    try {
        const { listLocalFiles } = await import('./localFilesStore')
        const files = await listLocalFiles()
        const firstByProject = new Map()
        const firstJobNameByProject = new Map()
        for (const rec of files) {
            if (!firstByProject.has(rec.projectSlug)) firstByProject.set(rec.projectSlug, rec.name)
            if (rec.sheetcam?.jobName && !firstJobNameByProject.has(rec.projectSlug)) {
                firstJobNameByProject.set(rec.projectSlug, rec.sheetcam.jobName)
            }
        }
        return projects.map((p) => {
            if (!p?.local) return p
            // Lot J11-a (A1) : le titre préfère le nom du `.job` déposé.
            const jobName = (firstJobNameByProject.get(p.slug)) || null
            const fromFile = titleFromFileName(jobName || firstByProject.get(p.slug))
            return fromFile ? { ...p, name: fromFile } : p
        })
    } catch {
        return projects
    }
}

/** Le projet démo partagé n'est jamais supprimable (403 côté serveur). */
export function canDeleteProject(project) {
    return Boolean(project) && !project.isDemo
}

/**
 * Clé i18n du message de confirmation : cloud (fichiers/résultats/rapports
 * serveur) vs 100 % privé (aussi le stockage de ce navigateur, J-090).
 */
export function deleteConfirmMessageKey(project) {
    return project?.local ? 'project.deleteConfirmLocal' : 'project.deleteConfirmCloud'
}

/** Retire le projet de la liste partagée (home + aside restent en synchro). */
export function removeProjectFromStore(slug) {
    const list = unref(globalStore.getters.projectsList)
    if (!Array.isArray(list)) return
    globalStore.actions.setProjects(list.filter((item) => item.slug !== slug))
}

/**
 * Supprime le projet côté serveur, purge le stockage navigateur si projet
 * local, retire l'entrée de la liste et quitte la page si on est dessus.
 *
 * @param {object} project — { slug, local?, isDemo? }
 * @param {{ currentSlug?: string, restore?: object }} options — slug de la page projet
 *   éventuellement affichée (route.params.slug), pour le navigateTo('/home').
 * @returns {Promise<{ ok: true } | { ok: false, errorKey: string }>}
 *   errorKey distingue le verrou de l'éditeur et les refus du serveur.
 */
export async function deleteProject(project, { currentSlug, restore } = {}) {
    if (restore) return removeProject(project, currentSlug, restore, true)
    const context = beginRestoreContext()
    try {
        return await removeProject(project, currentSlug, context)
    } finally {
        context.stop()
    }
}

// Un refus de compte arrête le lot. Un projet occupé ne bloque pas les suivants.
const stale = Object.freeze({ ok: false, errorKey: 'project.deleteError' })

async function removeProject(project, currentSlug, context, rollback = false) {
    // Une restauration avortée nettoie un nouveau projet qui n'a jamais
    // été ouvert. Elle conserve sa procédure de reprise et son contexte.
    if (rollback || !import.meta.client) return performRemoval(project, currentSlug, context, rollback)
    if (!context.owner || !context.sameOwner()) return stale
    let lock
    try {
        lock = await acquireProjectLock(context.owner, project.slug)
    } catch {
        return { ok: false, errorKey: 'projectTabs.unavailable' }
    }
    if (!lock) return { ok: false, errorKey: 'projectTabs.closeBeforeDelete' }
    try {
        // Garder le verrou du DELETE jusqu'à la fin de la purge IndexedDB.
        return await performRemoval(project, currentSlug, context, false)
    } finally {
        await lock.release()
    }
}

async function performRemoval(project, currentSlug, context, rollback) {
    if (!context.sameOwner()) return stale
    try {
        await $fetch(API_ROUTES.PROJECT(project.slug), { method: 'DELETE', ...context.request })
    } catch (err) {
        // 404 : déjà supprimé (autre onglet, réponse perdue) — le but est
        // atteint, et le garder dans la liste le ferait échouer à chaque essai.
        if (err?.statusCode !== 404 && err?.status !== 404) {
            const code = err?.data?.statusMessage
            if (code === 'project_account_changed' || (err?.statusCode ?? err?.status) === 401) return stale
            return {
                ok: false,
                errorKey: code === 'jobs_in_progress'
                    ? 'project.deleteErrorActive'
                    : 'project.deleteError',
            }
        }
    }

    // Une restauration incomplète nettoie elle-même ses deux bases,
    // y compris si le compte a changé pendant la réponse.
    if (!context.sameOwner()) return stale
    if (rollback) {
        removeProjectFromStore(project.slug)
        return { ok: true }
    }

    // J-090 — purge IndexedDB après le 200 uniquement. Au mieux : le serveur a
    // déjà supprimé, une base navigateur indisponible ne doit pas laisser un
    // projet fantôme dans la liste.
    if (project.local) {
        try {
            const { purgeProjectFiles } = await import('./localFilesStore')
            const { purgeProject } = await import('./localResultsStore')
            if (!context.sameOwner()) return stale
            await purgeProjectFiles(project.slug)
            if (!context.sameOwner()) return stale
            await purgeProject(project.slug)
            // Tôles importées du projet (jamais la bibliothèque « récentes »).
            const { deleteProjectSheets } = await import('./localSheetsStore')
            if (!context.sameOwner()) return stale
            await deleteProjectSheets(project.slug)
        } catch {
            // Orphelins possibles sur ce poste, rien de récupérable ici.
        }
    }

    if (!context.sameOwner()) return stale
    removeProjectFromStore(project.slug)

    // Supprimé alors qu'on consulte la page du projet → retour dashboard.
    if (currentSlug && currentSlug === project.slug) {
        await navigateTo('/home')
    }

    return { ok: true }
}

/**
 * Suppression de plusieurs projets (demande du propriétaire, 03/11) : UN
 * PAR UN, chacun quitte la liste dès son 200 — la liste fond sous les yeux.
 * Un échec (409 calcul en cours…) n'arrête pas les suivants. Le projet
 * consulté passe en dernier : son navigateTo('/home') n'interrompt rien.
 *
 * @param {object[]} projects
 * @param {{ currentSlug?: () => string | undefined, onProgress?: (p: { done: number, total: number }) => void }} options
 *   currentSlug : relu à chaque projet — l'utilisateur a pu changer de page
 *   pendant la suppression, on ne le renvoie pas à /home depuis ailleurs.
 * @returns {Promise<{ deleted: number, failed: { project: object, errorKey: string }[] }>}
 */
export async function deleteProjects(projects, { currentSlug, onProgress } = {}) {
    const context = beginRestoreContext()
    try {
        return await removeMany(projects, currentSlug, onProgress, context)
    } finally {
        context.stop()
    }
}

async function removeMany(projects, currentSlug, onProgress, context) {
    const queue = (projects || []).filter(canDeleteProject)
    const viewed = currentSlug?.()
    queue.sort((a, b) => (a.slug === viewed) - (b.slug === viewed))
    const failed = []
    let done = 0
    for (const project of queue) {
        try {
            const result = await removeProject(project, currentSlug?.(), context)
            if (result === stale) {
                for (const remaining of queue.slice(done)) failed.push({ project: remaining, errorKey: stale.errorKey })
                break
            }
            if (!result.ok) failed.push({ project, errorKey: result.errorKey })
        } catch {
            failed.push({ project, errorKey: 'project.deleteError' })
        }
        done++
        if (context.sameOwner()) onProgress?.({ done, total: queue.length })
    }
    return { deleted: queue.length - failed.length, failed }
}
