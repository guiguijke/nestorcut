import { DEMO_PROJECT_SLUG } from '../../../shared/constants/demo.constants'
import manifest from '../../seed/demo/manifest.json'

// Keep the historical URL and file identifiers, including when switching
// back to the shared, worker-prepared project. No Mongo project is needed.
export const browserDemo = Object.freeze({
    slug: DEMO_PROJECT_SLUG,
    name: 'Demo — Marine sheet metal',
    isDemo: true,
    local: true,
})

export const browserDemoFiles = manifest.map(({ file, name, quantity }) => ({
    file,
    name,
    slug: `demo-${file.replaceAll('_', '-')}`,
    demoQuantity: quantity,
}))
