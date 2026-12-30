import { fileURLToPath } from 'node:url'
import { nextTick, ref } from 'vue'
import { it, expect } from 'vitest'
import { mountSfc } from './helpers/mountSfc'
import * as sheetView from '../utils/sheetView'
import * as overhangView from '../utils/overhangView'

const file = fileURLToPath(new URL('../components/SheetSvgPreview.vue', import.meta.url))
const remote = '/api/files/result/svg/old-sheet.svg'
const local = 'data:image/svg+xml,%3Csvg%2F%3E'

it.each([0, 100])('retries only archived previews after a successful unlock, width %i', async width => {
    const revision = ref(0)
    async function mount(src) {
        const view = await mountSfc(file, {
            props: { src, width, height: 50, margin: 0 },
            globals: { useVaultUnlockRevision: () => revision },
            components: { SheetAxes: { render: () => null } },
            modules: { '~/utils/sheetView': sheetView, '~/utils/overhangView': overhangView },
        })
        return () => {
            const [root] = view.byClass('sheet-preview')
            return width ? root.children.find(n => n.tag === 'g').children.find(n => n.tag === 'image').props.href
                : root.props.src
        }
    }
    const archive = await mount(remote)
    const device = await mount(local)
    expect(archive()).toBe(remote)
    expect(device()).toBe(local)
    for (const n of [1, 2]) {
        revision.value = n
        await nextTick()
        expect(archive()).toBe(remote + '?rev=' + n)
        expect(device()).toBe(local)
    }
})
