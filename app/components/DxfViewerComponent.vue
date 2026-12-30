<template>
    <div
        ref="containerRef"
        :class="containerClasses"
        class="dxf-viewer-container"
    >
        <div
            v-if="isLoading"
            class="loading-overlay"
        >
            <MainLoader :size="sizeType.s" />
        </div>
        <div
            v-if="error"
            class="error-overlay"
        >
            <span class="error-overlay__title">{{ t('result.dxfView') }}</span>
            <span class="error-overlay__msg">{{ error }}</span>
        </div>
    </div>
</template>

<script setup>
import { defaultSizeType, sizeType } from "~~/constants/size.constants";

const props = defineProps({
    size: {
        type: String,
        default: defaultSizeType
    },
    dxfUrl: {
        type: String,
        default: null
    },
    options: {
        type: Object,
        default: () => ({
            autoResize: true,
            colorCorrection: true,
            clearColor: 0xE9E9E7,
        })
    },
    // Passed by the modal parents (FileModal/ResultModal) to force
    // a remount via :key and signal fullscreen mode. Declared here so it does
    // not leak into $attrs as an invalid `isfullscreen` HTML attribute.
    isFullScreen: {
        type: Boolean,
        default: false
    }
})
const { t } = useLocale()
const containerRef = ref(null)
const isLoading = ref(false)
const error = ref(null)
let dxfViewer = null
let disposed = false

const waitForSize = async () => {
    const el = containerRef.value
    if (!el) return
    if (el.clientWidth > 8 && el.clientHeight > 8) return
    await new Promise((resolve) => {
        const ro = new ResizeObserver(() => {
            if (el.clientWidth > 8 && el.clientHeight > 8) {
                ro.disconnect()
                resolve()
            }
        })
        ro.observe(el)
        setTimeout(() => { ro.disconnect(); resolve() }, 800)
    })
}

const loadDxf = async (url) => {
    if (!dxfViewer) return
    if (!url) {
        error.value = t('result.dxfMissing')
        return
    }

    isLoading.value = true
    error.value = null

    try {
        await waitForSize()
        if (disposed) return
        await dxfViewer.Load({ url })
    } catch (err) {
        if (disposed) return
        console.error('DXF loading error:', err)
        error.value = String(err?.message || err)
    } finally {
        if (!disposed) isLoading.value = false
    }
}

const clearViewer = () => {
    if (dxfViewer) {
        dxfViewer.Clear()
        error.value = null
    }
}

const containerClasses = computed(() => ({
    [`dxf-viewer-container--size-${unref(props.size)}`]: Boolean(unref(props.size))
}))

onMounted(async () => {
    await nextTick()
    if (!process.client || disposed || !containerRef.value) return

    try {
        const { DxfViewer } = await import('dxf-viewer')
        if (disposed || !containerRef.value) return
        const viewerOptions = { ...props.options }
        if (viewerOptions.clearColor !== undefined) {
            // Utiliser la couleur de la visionneuse sans modifier son défaut partagé.
            // Comme new Color(value), partir du blanc si la valeur est ignorée.
            viewerOptions.clearColor = DxfViewer.DefaultOptions.clearColor.clone()
                .setRGB(1, 1, 1).set(viewerOptions.clearColor)
        }
        dxfViewer = new DxfViewer(containerRef.value, viewerOptions)
    } catch {
        if (!disposed) error.value = t('error.generic')
        return
    }
    if (props.dxfUrl) await loadDxf(props.dxfUrl)
})

onBeforeUnmount(() => {
    disposed = true
    if (dxfViewer) {
        dxfViewer.Destroy()
        dxfViewer = null
    }
})

watch(() => props.dxfUrl, async (newUrl, oldUrl) => {
    if (newUrl !== oldUrl) {
        if (newUrl) {
            await loadDxf(newUrl)
        } else {
            clearViewer()
        }
    }
})

defineExpose({
    getViewer: () => dxfViewer,
    loadDxf,
    clearViewer
})
</script>

<style scoped lang="scss">
$loading: '.loading-overlay';
$error: '.error-overlay';

.dxf-viewer-container {
    position: relative;
    max-height: 100%;
    max-width: 100%;
    min-height: 320px;
    border-radius: var(--radius-l);
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;

    canvas {
        display: block;
        max-width: 100%;
        max-height: 100%;
        width: 100%;
    }

    &--size-s {
        border-radius: var(--radius);

        #{$loading} {
            border-radius: var(--radius);
        }
        #{$error} {
            border-radius: var(--radius);
        }
    }
}

.loading-overlay {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    bottom: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    background: var(--fill-tertiary);
    z-index: 10;
    border-radius: var(--radius-l);
}

.error-overlay {
    z-index: 1;
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    bottom: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
    align-items: center;
    justify-content: center;
    text-align: center;
    padding: 16px;
    border-radius: var(--radius-l);
    background-color: var(--error-background);
    border: solid 1px var(--error-border);
    color: var(--label-primary);

    &__title {
        font-weight: 600;
    }
    &__msg {
        max-width: 36rem;
        font-size: var(--fs-13);
        color: var(--text-2);
        word-break: break-word;
    }
}
</style>
