import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

// Scan bytes without decoding arbitrary WASM as UTF-8. Never print a matched path.
// The neutral build root can have mixed separators after remapping on Windows.
function buildPaths(bytes) {
    const text = bytes.toString('latin1').replaceAll('\\', '/')
    return (text.match(/[a-z]:\/(?!\/)|\/(?:users|root|tmp|private\/var|workspace|builds)\/|\/home\/(?!build\/)/gi) || []).length
}

it('distinguishes local build paths from neutral paths and URLs', () => {
    expect(buildPaths(Buffer.from('/home/build\\.cargo\\registry\\src /home/build/src /rustc/hash/library https://example.org'))).toBe(0)
    for (const root of ['X:\\Work Dir\\', 'X:/Work Dir/', '/Users/test/', '/home/test/', '/home/build-test/', '/root/']) {
        expect(buildPaths(Buffer.from(root + 'src/lib.rs'))).toBeGreaterThan(0)
    }
})

it.each([
    'engine/nest_wasm_bg.wasm',
    'geometry/nest_geometry_bg.wasm',
])('does not ship local build paths in %s', file => {
    const bytes = readFileSync(new URL('../../public/' + file, import.meta.url))
    expect(buildPaths(bytes)).toBe(0)
})
