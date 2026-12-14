// Pattern check: no GoF pattern (-) — rejected — unit tests for the registry
// lookup's known-path shortcut and its fallback to the scan.
import { afterEach, describe, expect, it, vi } from 'vitest'

import { findDef, type LookupStatus } from './viaRegistry'

const RAW = 'https://raw.githubusercontent.com/the-via/keyboards/master/'
const TREE =
    'https://api.github.com/repos/the-via/keyboards/git/trees/master?recursive=1'
const CLASSIC_PATH = 'v3/yiancardesigns/nk_classic_tkl/nk_classic_tkl.json'

const classicDef = (productId = '0x4E54'): object => ({
    name: 'NK_ Classic TKL',
    vendorId: '0x8968',
    productId,
    matrix: { rows: 1, cols: 2 },
    layouts: { keymap: [['0,0', '0,1']] },
})

/** Stubs fetch with fixed answers (anything else is a 404); returns the
 *  URLs asked for, in order. */
function answer(routes: Record<string, unknown>): string[] {
    const asked: string[] = []
    vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) => {
            asked.push(url)
            return url in routes
                ? new Response(JSON.stringify(routes[url]), { status: 200 })
                : new Response('Not Found', { status: 404 })
        }),
    )
    return asked
}

afterEach(() => {
    vi.unstubAllGlobals()
})

describe('findDef', () => {
    it('fetches a known board’s own file without listing the repository', async () => {
        const asked = answer({ [RAW + CLASSIC_PATH]: classicDef() })
        const statuses: LookupStatus[] = []

        const def = await findDef(0x8968, 0x4e54, 'NK_ Classic TKL', (s) =>
            statuses.push(s),
        )

        expect(def?.name).toBe('NK_ Classic TKL')
        expect(asked).toEqual([RAW + CLASSIC_PATH])
        expect(statuses).toContainEqual(
            expect.objectContaining({ phase: 'hit', path: CLASSIC_PATH }),
        )
    })

    it('scans instead when the known file names another board', async () => {
        const moved = 'v3/yiancardesigns/moved/nk_classic_tkl.json'
        const asked = answer({
            [RAW + CLASSIC_PATH]: classicDef('0x4E55'),
            [TREE]: { tree: [{ path: moved, type: 'blob' }] },
            [RAW + moved]: classicDef(),
        })

        const def = await findDef(0x8968, 0x4e54, 'NK_ Classic TKL')

        expect(def?.name).toBe('NK_ Classic TKL')
        expect(asked).toEqual([RAW + CLASSIC_PATH, TREE, RAW + moved])
    })

    it('scans for a board it has no path for', async () => {
        const asked = answer({ [TREE]: { tree: [] } })

        await findDef(0x1234, 0x5678, 'Tiny')

        expect(asked[0]).toBe(TREE)
    })
})
