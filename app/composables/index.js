import { computed, getCurrentInstance, onBeforeUnmount, onMounted, reactive, readonly } from "vue";
import { API_ROUTES } from './apiRoutes'
import { beginRestoreContext, visibleOwner } from './restoreContext'
import { statusType } from "~~/constants/status.constants";

const state = reactive({
    resultsList: [],
    // La liste des résultats a été lue au moins une fois (une liste vide avant cela
    // ne veut pas dire « aucun résultat »).
    resultsLoaded: false,
    projects: null,
    resultModalData: {},
    screenshotModalData: {},
    fileModalData: {},
    nestDialogData: {},
    needNotification: false
})

function setResults(results, loaded = true) {
    state.resultsList = [...results]
    state.resultsLoaded = loaded
}

// Le volet et l'accueil peuvent commencer leur setup en même temps. Ne
// partager que la lecture initiale d'une même app Vue (une requête en SSR).
const firstReads = new WeakMap()
let projectsRevision = 0

// Une lecture de liste déjà partie peut contenir un titre plus ancien.
// Conserver ses autres données et ne retenir les changements que le temps de la lecture.
const readingLists = new Set()
function trackTitles(owner) {
    const read = { owner, titles: new Map() }
    readingLists.add(read)
    return read
}
function withTitles(rows, titles) {
    if (!titles.size) return rows
    return rows.map(row => row?.local && !row.isDemo && titles.has(row.slug)
        ? { ...row, name: titles.get(row.slug) } : row)
}
function setLocalProjectTitle(owner, slug, name) {
    if (!owner || owner !== visibleOwner() || !slug) return
    for (const read of readingLists) {
        if (read.owner === owner) read.titles.set(slug, name)
    }
    if (state.projects?.owner === owner) {
        state.projects.rows = withTitles(state.projects.rows, new Map([[slug, name]]))
    }
}

export async function useInitialProjects({ getters, actions }, fetchList) {
    const app = getCurrentInstance().appContext.app
    const context = beginRestoreContext()
    const revision = projectsRevision
    const current = () => import.meta.server || (revision === projectsRevision && context.isCurrent())
    let entry = firstReads.get(app)
    if (!getters.projectsList && (!entry || entry.owner !== context.owner || !entry.current())) {
        const response = fetchList(API_ROUTES.PROJECTS, { retry: 0, ...context.request }).catch(() => null)
        entry = { owner: context.owner, current, response }
        firstReads.set(app, entry)
    }
    let active = true
    let rows
    function release() {
        if (firstReads.get(app) === entry) firstReads.delete(app)
    }
    onBeforeUnmount(() => {
        active = false
        release()
        context.stop()
    })
    onMounted(async () => {
        const read = trackTitles(context.owner)
        try {
            if (!rows || !active || !current() || getters.projectsList) return
            const { overlayLocalProjectTitles } = await import('./projects')
            if (!active || !current() || getters.projectsList) return
            entry.titles ??= overlayLocalProjectTitles(rows)
            const list = await entry.titles
            if (active && current() && !getters.projectsList) actions.setProjects(withTitles(list, read.titles), context.owner)
        } finally {
            readingLists.delete(read)
            release()
        }
    })
    if (!getters.projectsList) rows = (await entry.response)?.projects
    return computed(() => getters.projectsList || (current() && rows) || [])
}

async function getProjects(restore) {
    const context = restore || beginRestoreContext()
    const read = trackTitles(context.owner)
    try {
        if (!context.isCurrent()) return
        const revision = ++projectsRevision
        const data = await $fetch(API_ROUTES.PROJECTS, { retry: 0, ...context.request })
        if (!context.isCurrent()) return
        const { overlayLocalProjectTitles } = await import('./projects')
        if (!context.isCurrent()) return
        const projects = await overlayLocalProjectTitles(data.projects)
        if (context.isCurrent() && revision === projectsRevision) setProjects(withTitles(projects, read.titles), context.owner)
    } catch (error) {
        // L'onglet peut encore afficher le compte précédent alors que
        // le cookie a changé ailleurs. Ne pas ouvrir la copie dans ce cas.
        if (restore) {
            if ([401, 403, 409].includes(error?.statusCode ?? error?.status)) return false
            return
        }
        if (context.isCurrent()) console.error("Error fetching projects:", error)
    } finally {
        readingLists.delete(read)
        if (!restore) context.stop()
    }
}
function setProjects(projects, owner = visibleOwner()) {
    if (owner !== visibleOwner()) return
    projectsRevision++
    state.projects = { owner, rows: [...projects] }
}
function setModalResultData(result) {
    state.resultModalData = { ...result }
}
function setModalScreenshotData(result) {
    state.screenshotModalData = result
}
function setModalNestData(result) {
    state.nestDialogData = { ...result }
}
function setModalFileData(file) {
    state.fileModalData = { ...file }
}
function updateNotification(value) {
    state.needNotification = value
}
export const globalStore = readonly({
    getters: {
        resultsList: computed(() => state.resultsList),
        resultsLoaded: computed(() => state.resultsLoaded),
        isNesting: computed(() => state.resultsList && state.resultsList.some(item => [statusType.unfinished, statusType.pending].includes(item.status))),
        projectsList: computed(() => state.projects && state.projects.owner === visibleOwner() ? state.projects.rows : null),
        resultModalData: computed(() => state.resultModalData),
        screenshotModalData: computed(() => state.screenshotModalData),
        fileModalData: computed(() => state.fileModalData),
        nestDialogData: computed(() => state.nestDialogData),
        needNotification: computed(() => state.needNotification)
    },
    actions: {
        setResults,
        getProjects,
        setProjects,
        setLocalProjectTitle,
        setModalFileData,
        setModalResultData,
        setModalScreenshotData,
        updateNotification,
        setModalNestData
    }
})