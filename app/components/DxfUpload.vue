<template>
    <div
        class="upload"
        @dragover.prevent="updateDragStatus()"
        @dragenter.prevent="updateDragStatus()"
        @dragleave.prevent="updateDragStatus(false)"
        @drop.prevent="onDrop"
    >
        <label
            class="upload__label"
            :class="labelClasses"
            :aria-busy="!ready || undefined"
        >
            <input
                type="file"
                name="dxf"
                :accept="pickerExtensions.join(',')"
                :disabled="!ready"
                multiple
                @change="onDXFChange"
                class="upload__input"
            />
            <MainButton
                :label="t('upload.choose')"
                :isDisable="!ready"
                tag="div"
                :theme="themeType.primary"
                trackingTag="choose_files"
                class="upload__btn"
            />
            <span class="upload__text">
                {{ t('upload.drop') }}
            </span>
            <span class="upload__text upload__text--gray">
                {{ limitLabel }}
            </span>
        </label>

        <!-- Lot E4-d : plus NI fenêtre de choix NI aperçu ici — le dépôt est
             l'import ordinaire, l'échelle et l'éclatement se demandent sur
             la fiche après import (ProjectFiles porte l'aperçu). -->
    </div>
</template>

<script setup>
import { themeType } from '~~/constants/theme.constants';
import { MAX_UPLOAD_FILE_BYTES } from '~~/shared/constants/upload.constants'
import { computePolicy } from '~/utils/computePolicy'

const { t } = useLocale()

const props = defineProps({
    extensions: {
        type: Array,
        default: () => [".dxf", ".svg", ".dwg"],
    },
    compact: {
        type: Boolean,
        default: false,
    },
    // Lot J9-bis : la légende affichée est celle du MODE (appareil vs
    // serveur), pas déduite de la liste d'extensions — le filtre de la
    // création porte désormais l'UNION des formats des deux modes.
    limitDevice: {
        type: Boolean,
        default: null,
    },
});
const emit = defineEmits(["files", "rejected", "oversize"]);

const { extensions } = toRefs(props);
// Le HTML serveur précède l'écoute de change. Ne jamais rejouer un fichier
// choisi hors de la session montée.
const ready = ref(false)
onMounted(() => { ready.value = true })

// In browser-only mode, inspect the entire drop before filtering by size
// or extension. Otherwise the project could silently acquire a partial order.
const { browserOnly } = computePolicy(useRuntimeConfig().public)
const pickerExtensions = computed(() => browserOnly
    ? extensions.value.filter(ext => ext !== '.dwg')
    : extensions.value)
const isDragOver = ref(false);

const fileExt = (name) => {
    const n = String(name || '').toLowerCase()
    const i = n.lastIndexOf('.')
    return i >= 0 ? n.slice(i) : ''
}

const limitLabel = computed(() => {
    const device = props.limitDevice === null
        ? !unref(extensions).includes('.dwg')
        : props.limitDevice === true
    return device ? t('upload.limitDevice') : t('upload.limit')
})

const updateDragStatus = (newValue = true) => {
    isDragOver.value = ready.value && newValue;
};
// Fichier de projet `.nestorcut` (accueil) : il porte plusieurs dessins, la
// borne d'un dessin ne le vise pas ; sa lecture a ses propres bornes.
const withinSize = (file) => fileExt(file.name) === '.nestorcut' || file.size <= MAX_UPLOAD_FILE_BYTES
const setFiles = (newFiles) => {
    if (!ready.value) return
    if (browserOnly) {
        const dwg = newFiles.filter(file => fileExt(file.name) === '.dwg')
        if (dwg.length) {
            emit('rejected', dwg)
            return
        }
    }
    const allowed = unref(extensions)
    const typed = newFiles.filter((file) => allowed.includes(fileExt(file.name)))
    const sized = typed.filter(withinSize)
    if (sized.length) emit("files", sized)
    // Lot J8-bis (§9.75) : tout fichier ÉCARTÉ est NOMMÉ, quel que soit le
    // sort des autres. L'ancien code ne disait rien dès qu'UN fichier
    // passait — un .dwg mêlé à un .job disparaissait en silence : la même
    // famille de défaut que le mutisme d'uploadToServer que J8-e a corrigé.
    const wrongType = newFiles.filter((file) => !allowed.includes(fileExt(file.name)))
    const oversize = typed.filter((file) => !withinSize(file))
    if (wrongType.length) emit("rejected", wrongType)
    if (oversize.length) emit("oversize", oversize)
};
const onDrop = (event) => {
    updateDragStatus(false);
    const droppedFiles = Array.from(event.dataTransfer.files);
    setFiles(droppedFiles);
};
const onDXFChange = (event) => {
    const addedFiles = Array.from(event.target.files);
    event.target.value = ''
    setFiles(addedFiles);
};

const labelClasses = computed(() => ({
    'upload__label--hover': unref(isDragOver),
    'upload__label--compact': unref(props.compact),
}));
</script>

<style lang="scss" scoped>
.upload {
    $self: &;
    position: relative;
    text-align: center;

    &__label {
        padding: 10px;
        cursor: pointer;
        display: flex;
        justify-content: center;
        flex-direction: column;
        align-items: center;
        min-height: 164px;
        background-color: var(--fill-tertiary);
        border: dashed 1px var(--accent-primary);
        border-radius: var(--radius-l);
        transition: background-color 0.3s;

        &[aria-busy='true'] {
            cursor: wait;
        }

        // Le vrai champ est masqué (0 × 0) : le repère de focus se dessine
        // sur la zone de dépôt dès que le champ reçoit le focus clavier.
        &:has(.upload__input:focus-visible) {
            outline: 2px solid var(--accent-primary);
            outline-offset: 2px;
            background-color: var(--fill-secondary);
        }

        &--hover {
            background-color: var(--fill-secondary);
        }

        &--compact {
            min-height: 88px;
            flex-direction: row;
            flex-wrap: wrap;
            gap: 8px 16px;
            padding: 16px 20px;

            .upload__btn {
                margin-bottom: 0;
            }

            .upload__text--gray {
                margin-top: 0;
                flex-basis: 100%;
            }
        }
    }
    &__btn {
        position: relative;
        z-index: 1;
        margin-bottom: 16px;
    }
    &__text {
        color: var(--label-primary);

        &--gray {
            margin-top: 8px;
            color: var(--label-secondary);
        }
    }
    &__input {
        opacity: 0;
        width: 0;
        height: 0;
        overflow: hidden;
        position: absolute;
        z-index: -1;
        top: 0;
        left: 0;
    }

    @media (hover:hover) {
        &:hover {
            #{$self}__label:not([aria-busy='true']) {
                background-color: var(--fill-secondary);
            }
        }
    }
}

</style>
