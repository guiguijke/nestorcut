import { DEMO_PROJECT_SLUG } from '~~/shared/constants/demo.constants'
import { importLocalBytes, localRecordToUiFile } from '../composables/localImport'

// Keep the same project/part keys on reload, so quantity overrides and
// previous results still refer to the correct drawing. Only publish the
// complete set of parsed records to the UI.
export async function browserDemoUiFiles() {
    const sources = await $fetch('/api/demo-files')
    const records = []
    for (const { slug, name, dxf, demoQuantity } of sources) {
        const bytes = Uint8Array.from(atob(dxf), c => c.charCodeAt(0))
        const [record] = await importLocalBytes(bytes, name, DEMO_PROJECT_SLUG, { replace: { slug } })
        if (record.parts.length !== 1) throw new Error('Invalid demo drawing')
        records.push({ record, demoQuantity })
    }
    return records.map(({ record, demoQuantity }) => ({ ...localRecordToUiFile(record), demoQuantity }))
}
