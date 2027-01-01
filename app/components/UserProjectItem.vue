<template>
    <div
        :class="projectClasses"
        class="project"
    >
        <!-- Sélection multiple : la carte entière coche/décoche (le label
             porte le voile ::after), aucune navigation. La démo n'est pas
             cochable (403 serveur). -->
        <label
            v-if="selecting"
            class="project__label project__label--select"
            :class="{ 'project__label--disabled': !canDelete }"
        >
            <input
                v-if="canDelete"
                type="checkbox"
                class="project__check"
                :checked="selected"
                :aria-label="t('project.selectItem', { name: projectName })"
                data-testid="project-select-check"
                @change="emit('toggle', project.slug)"
            />
            <span class="project__name">{{ projectName }}</span>
            <PrivacyChip
                :mode="privacyMode"
                class="project__badge"
            />
            <span
                v-if="nestingInProgress"
                class="project__nesting"
            >{{ t('project.nestingInProgress') }}</span>
        </label>
        <NuxtLink
            v-else
            :to="`/project/${project.slug}`"
            @click="refreshCurrentProject"
            class="project__label"
        >
            <span class="project__name">{{ projectName }}</span>
            <PrivacyChip
                :mode="privacyMode"
                class="project__badge"
            />
            <span
                v-if="nestingInProgress"
                class="project__nesting"
            >{{ t('project.nestingInProgress') }}</span>
        </NuxtLink>
        <div class="project__info info">
            <p class="info__time">
                {{ timeAgo }}
            </p>
            <p 
                v-if="project.results"
                class="info__results"
            >
                {{ resultsLabel }}
            </p>
        </div>
        <!-- Poubelle : jamais sur le projet démo partagé (403 serveur).
             Révélée au survol desktop, toujours visible en tactile (CSS). -->
        <MainButton
            v-if="canDelete && !selecting"
            class="project__btn"
            :icon="iconType.trash"
            :size="sizeType.m"
            :theme="themeType.secondary"
            :label="t('project.delete')"
            :isLabelShow="false"
            trackingTag="project_delete_open"
            @click.stop="openConfirm"
        />
        <DialogWrapper
            v-model:isModalOpen="confirmOpen"
            trackingTag="project_delete"
        >
            <div class="delete-dialog">
                <MainTitle
                    :label="t('project.deleteConfirmTitle', { name: projectName })"
                    class="delete-dialog__title"
                />
                <p class="delete-dialog__text">
                    {{ t(confirmMessageKey) }}
                </p>
                <p
                    v-if="deleteError"
                    class="delete-dialog__error"
                    role="alert"
                >
                    {{ deleteError }}
                </p>
                <div class="delete-dialog__actions">
                    <MainButton
                        :theme="themeType.secondary"
                        :label="t('project.deleteCancel')"
                        :isDisable="deleting"
                        trackingTag="project_delete_cancel"
                        class="delete-dialog__action"
                        @click="confirmOpen = false"
                    />
                    <MainButton
                        :theme="themeType.primary"
                        :label="t('project.deleteConfirm')"
                        :isDisable="deleting"
                        trackingTag="project_delete_confirm"
                        class="delete-dialog__action"
                        @click="confirmDelete"
                    />
                </div>
            </div>
        </DialogWrapper>
    </div>
</template>

<script setup>
import { usePanelFiles, useWorkspace } from '~/utils/projectWorkspace'
const workspace = useWorkspace()
const projectFilesStore = usePanelFiles(filesStore)
import { computed, onBeforeMount, onBeforeUnmount, onMounted, toRefs, unref } from 'vue';
import { iconType } from '~~/constants/icon.constants';
import { sizeType } from '~~/constants/size.constants';
import { themeType } from '~~/constants/theme.constants';
import { projectPrivacyMode } from '~/utils/privacyMode';
import { hasActiveJob } from '~/composables/localSolverRegistry';
import { relativeTimeParts } from '~/utils/relativeTime';

const { project, selecting, selected } = defineProps({
    project: {
        type: Object,
        required: true,
    },
    // Mode sélection multiple de la liste (UserProjects.vue).
    selecting: {
        type: Boolean,
        default: false,
    },
    selected: {
        type: Boolean,
        default: false,
    },
})
const emit = defineEmits(['toggle'])
const route = useRoute()
const now = ref(new Date())
const { t } = useLocale()

// The project page already reads each new route. Only a click on the
// current project needs a refresh (e.g. after dismissing the key dialog).
function refreshCurrentProject(event) {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button > 0) return
    if (workspace && (workspace.current.value?.status.value !== 'ready'
        || projectFilesStore.getters.projectSlug === API_ROUTES.PROJECT(project.slug))) return
    if (route.params.slug === project.slug) return projectFilesStore.actions.getProject(API_ROUTES.PROJECT(project.slug))
}

const projectClasses = computed(() => ({
    'project--active': unref(project).slug === route.params.slug,
    'project--selecting': selecting,
    'project--selected': selecting && selected,
}))
// The shared demo project carries a generic DB name — localize it.
const projectName = computed(() =>
    project.isDemo ? t('demo.projectName') : project.name
)
const vaultEnabled = computed(() =>
    Boolean(unref(authStore.getters.user)?.encryption?.enabled)
)
const privacyMode = computed(() =>
    projectPrivacyMode(unref(project), vaultEnabled.value)
)
const nestingInProgress = computed(() => hasActiveJob(unref(project).slug))

// Suppression (logique dans composables/projects.js — testée en node).
const canDelete = computed(() => canDeleteProject(unref(project)))
const confirmOpen = ref(false)
const deleting = ref(false)
const deleteError = ref('')
const confirmMessageKey = computed(() => deleteConfirmMessageKey(unref(project)))

function openConfirm() {
    deleteError.value = ''
    confirmOpen.value = true
}

async function confirmDelete() {
    if (deleting.value) return
    deleting.value = true
    deleteError.value = ''
    // Si l'utilisateur est SUR la page du projet supprimé (aside du layout
    // auth), deleteProject ramène à /home après succès.
    const result = await deleteProject(unref(project), { currentSlug: route.params.slug })
    deleting.value = false
    if (!result.ok) {
        deleteError.value = t(result.errorKey)
        return
    }
    confirmOpen.value = false
}
// Hydratation : le texte relatif dépend de l'heure d'affichage, donc il
// n'est rendu qu'après le montage ; avant, une espace insécable des deux
// côtés (serveur et navigateur) — même hauteur de ligne, rien à réconcilier.
const mounted = ref(false);
const timeAgo = computed(() => {
    if (!unref(mounted)) return '\u00a0';
    const past = new Date(project.createdAt);
    const diffMinutes = Math.floor((unref(now) - past) / 60000);
    const { key, n } = relativeTimeParts(diffMinutes);
    return t(key, { n });
})
const resultsLabel = computed(() => {
    const resultWord = unref(project).results === 1 ? t('project.result') : t('project.results');
    return `${unref(project).results} ${resultWord}`;
})

// Refresh "time ago" labels once a minute so they stay current.
let timer;
onBeforeMount(() => {
    timer = setInterval(() => {
        now.value = new Date()
    }, 60000)
})
onBeforeUnmount(() => {
    clearInterval(timer)
})
onMounted(() => {
    now.value = new Date()
    mounted.value = true
})
</script>

<style lang="scss" scoped>
.project {
    $self: &;

    color: var(--label-tertiary);
    position: relative;
    /* U1 : ligne compacte — 56 px, une ligne de nom tronquée ; le cadre
       global disparaît (la ligne active porte une barre d'accent). */
    padding: var(--sp-3) var(--sp-4);
    min-height: 56px;
    border-radius: var(--radius);
    transition: color 0.2s, background-color 0.2s;

    @media (hover: hover) {
        &:hover {
            background-color: var(--fill-tertiary);
        }
    }

    &__label {
        display: flex;
        /* U1 : nom sur UNE ligne tronquée (méta à la ligne suivante). */
        /* Le nom passe d'abord en entier ; le badge (« Cet appareil »…) et la
           mention d'imbrication descendent sous le nom quand la place manque,
           au lieu de lui voler sa largeur. */
        flex-wrap: wrap;
        align-items: center;
        gap: 2px 6px;
        white-space: nowrap;
        // Room for the trash (absolute, top-right) so the local-project
        // badge never sits on top of it on a narrow aside.
        padding-right: 36px;
        color: var(--label-secondary);
        transition: color 0.3s;

        &::after {
            content: '';
            position: absolute;
            top: 0;
            left: 0;
            bottom: 0;
            right: 0;
        }
    }

    /* U2-ter bis : le nom porte l'ellipse (un noeud texte nu dans un
       conteneur flex ne s'ellipse JAMAIS : le texte gardait sa largeur et
       c'est le badge qui se faisait comprimer, puis pousser hors de la
       carte). Le badge et la mention d'imbrication gardent leur largeur
       naturelle. */
    &__name {
        flex: 0 1 auto;
        min-width: 0;
        max-width: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    &__badge {
        position: relative;
        z-index: 0;
        flex-shrink: 0;
    }

    &__nesting {
        position: relative;
        z-index: 0;
        flex-shrink: 0;
        font-size: var(--fs-12);
        font-weight: 500;
        letter-spacing: 0.02em;
        color: var(--accent-primary);
        text-transform: lowercase;
    }

    &__btn {
        opacity: 0;
        position: absolute;
        top: 8px;
        right: 8px;
        z-index: 2;
        transition: opacity 0.3s;

        // Tactile : pas de survol — la poubelle reste visible en permanence.
        @media (hover: none) {
            opacity: 1;
        }
    }

    &__info {
        margin-top: 16px;
        /* U1 passe 2 (a11y) : --label-tertiary échoue au contraste AA sur
           le fond de page à cette taille — la méta passe en secondaire. */
        color: var(--label-secondary);
    }

    @media (hover:hover) {
        &:hover {
            color: var(--label-secondary);

            &::after {
                border-color: var(--separator-primary);
            }
            #{$self}__label {
                color: var(--label-primary);
            }
            #{$self}__btn {
                opacity: 1;
            }
        }
    }

    &--active {
        pointer-events: none;
        color: var(--label-secondary);
        /* U1 : barre d'accent 2 px à gauche + fond surface-2 — plus de
           cadre bleu. */
        background-color: var(--fill-tertiary);
        box-shadow: inset 2px 0 0 var(--accent-primary);
        #{$self}__label {
            color: var(--label-primary);
        }
        // Le :hover ne se déclenche pas sur une carte en pointer-events:none :
        // la poubelle du projet courant (aside) reste visible et cliquable —
        // c'est le seul chemin pour supprimer le projet qu'on consulte.
        #{$self}__btn {
            pointer-events: auto;
            opacity: 1;
        }
    }

    // Après --active : le projet consulté reste cochable en sélection.
    &--selecting {
        pointer-events: auto;
    }
    // Teinte d'accent : ne pas confondre « coché » et « projet consulté ».
    &--selected {
        background-color: color-mix(in srgb, var(--accent-primary) 14%, transparent);
    }

    &__label--select {
        cursor: pointer;
        // Pas de poubelle en sélection : le nom reprend la place.
        padding-right: 0;
    }
    &__label--disabled {
        cursor: default;
        opacity: 0.6;
    }
    &__check {
        position: relative;
        z-index: 1;
        flex-shrink: 0;
        width: 16px;
        height: 16px;
        margin: 0;
        accent-color: var(--accent-primary);
        cursor: pointer;
    }
}

.info {
    display: flex;

    &__time,
    &__results {
        flex-basis: 50%;
    }
    &__results {
        text-align: right;
    }
}

.delete-dialog {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 24px;
    max-width: 420px;
    text-align: center;

    &__text {
        color: var(--label-secondary);
        font-size: var(--fs-14);
        line-height: 1.5;
    }
    &__error {
        color: var(--error-text, var(--danger));
        font-size: var(--fs-14);
    }
    &__actions {
        display: flex;
        gap: 8px;
        margin-top: 8px;
    }
    &__action {
        flex: 1;
    }
}
</style>
