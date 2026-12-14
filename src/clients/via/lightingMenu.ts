// pattern-check: skip — pure VIA-menu → LightingCatalog parser; tree walk + marshalling
//
// A VIA keyboard definition's `menus` array describes the board's lighting
// controls — including the EXACT effect list (names + values) the firmware
// supports, which differs per board and per firmware revision. This parses the
// lighting menu into a LightingCatalog so the RGB modal shows the board's real
// effect names instead of the hardcoded full QMK enum.
//
// Item shape (VIA): { label, type, content: [valueIdName, channel, valueId], options }
//   - effect dropdown: type 'dropdown', content[0] ~ /_effect$/, options [[label,value],…]
//   - brightness/speed: type 'range', content[0] ~ /_brightness$/ | /_effect_speed$/
//   - colour:           type 'color',  content[0] ~ /_color$/ (or _color_1)
//
// The same walk also yields WHERE each control lives ({@link ViaLightingSpec}:
// custom channel + value ids + ranges), so a plain VIA keyboard can be driven
// exactly as the VIA app drives it. Two shapes occur on real boards:
//   - the built-in shorthand string 'qmk_rgb_matrix' (VIA expands it to
//     channel 3, value ids 1-4 — the same ids as qmk/protocol's
//     VIA_RGB_MATRIX_VALUE), e.g. NK65 Gen2 / NK65B;
//   - a board-specific custom menu with its own ids, e.g. the original NK65's
//     wilba.tech-style backlight on channel 0 (brightness 9, effect 10,
//     speed 11 ranged 0-3, colour 12).
// Other shorthands (qmk_rgblight, qmk_backlight, …) aren't mapped: their VIA
// effect values don't line up with this package's effect lists.
import {
    RGB_MATRIX_CATALOG,
    type LightingCatalog,
    type LightingKind,
} from '@firmware/lighting'
import {
    VIA_CHANNEL,
    VIA_RGB_MATRIX_VALUE,
} from '@firmware/clients/qmk/protocol'

/** One VIA custom value: its value id on the spec's channel, and for ranges the
 *  firmware's maximum (the UI works in 0-255 and scales). */
export interface ViaLightingValue {
    id: number
    max: number
}

/** Where a VIA keyboard's lighting controls live, and what they offer. */
export interface ViaLightingSpec {
    catalog: LightingCatalog
    /** VIA custom channel shared by every control below. */
    channel: number
    brightness: ViaLightingValue | null
    effect: ViaLightingValue | null
    speed: ViaLightingValue | null
    /** Two data bytes: hue, saturation (0-255 each). */
    color: ViaLightingValue | null
}

/** VIA's built-in 'qmk_rgb_matrix' menu, expanded. */
export const VIA_RGB_MATRIX_SPEC: ViaLightingSpec = {
    catalog: RGB_MATRIX_CATALOG,
    channel: VIA_CHANNEL.RGB_MATRIX,
    brightness: { id: VIA_RGB_MATRIX_VALUE.BRIGHTNESS, max: 255 },
    effect: { id: VIA_RGB_MATRIX_VALUE.EFFECT, max: 255 },
    speed: { id: VIA_RGB_MATRIX_VALUE.EFFECT_SPEED, max: 255 },
    color: { id: VIA_RGB_MATRIX_VALUE.COLOR, max: 255 },
}

const SHORTHAND_SPECS: Record<string, ViaLightingSpec> = {
    qmk_rgb_matrix: VIA_RGB_MATRIX_SPEC,
}

interface MenuLeaf {
    type: string
    content: unknown[]
    options?: unknown
}

function collectLeaves(
    node: unknown,
    out: MenuLeaf[],
    shorthands: string[] = [],
): void {
    if (Array.isArray(node)) {
        for (const n of node) collectLeaves(n, out, shorthands)
        return
    }
    if (typeof node === 'string') {
        shorthands.push(node)
        return
    }
    if (!node || typeof node !== 'object') return
    const o = node as Record<string, unknown>
    if (typeof o.type === 'string' && Array.isArray(o.content)) {
        out.push({
            type: o.type,
            content: o.content,
            options: o.options,
        })
        return
    }
    if (Array.isArray(o.content)) collectLeaves(o.content, out, shorthands)
}

function valueIdName(leaf: MenuLeaf): string {
    return typeof leaf.content[0] === 'string' ? leaf.content[0] : ''
}

function kindFromId(id: string): LightingKind | null {
    if (id.startsWith('id_qmk_rgb_matrix')) return 'rgb_matrix'
    if (id.startsWith('id_qmk_rgblight')) return 'rgblight'
    if (id.startsWith('id_qmk_led_matrix')) return 'led_matrix'
    if (id.startsWith('id_qmk_backlight')) return 'backlight'
    return null
}

/** Effect dropdown options → names indexed by their firmware value (gaps filled). */
function effectsFromOptions(options: unknown): string[] | null {
    if (!Array.isArray(options) || options.length === 0) return null
    const pairs: Array<[string, number]> = []
    for (const opt of options) {
        if (!Array.isArray(opt) || opt.length < 2) continue
        const label = String(opt[0])
        const value = Number(opt[1])
        if (Number.isFinite(value)) pairs.push([label, value])
    }
    if (pairs.length === 0) return null
    const max = pairs.reduce((m, [, v]) => Math.max(m, v), 0)
    const names: string[] = Array.from(
        { length: max + 1 },
        (_, i) => `Effect ${i}`,
    )
    for (const [label, value] of pairs) names[value] = label
    return names
}

/** The leaf's [channel, valueId] address, when it carries one. */
function address(leaf: MenuLeaf): { channel: number; id: number } | null {
    const channel = Number(leaf.content[1])
    const id = Number(leaf.content[2])
    if (!Number.isInteger(channel) || !Number.isInteger(id)) return null
    if (channel < 0 || channel > 0xff || id < 0 || id > 0xff) return null
    return { channel, id }
}

/** A range's maximum from its `options: [min, max]`; 255 when absent. */
function rangeMax(leaf: MenuLeaf): number {
    const opts = leaf.options
    if (Array.isArray(opts) && opts.length >= 2) {
        const max = Number(opts[1])
        if (Number.isFinite(max) && max > 0 && max <= 255) return max
    }
    return 255
}

/**
 * Parse a VIA definition's `menus` into the lighting it describes: the effect
 * catalog plus the channel and value ids that drive it. Null when there's no
 * lighting menu with an effect dropdown (brightness-only menus included).
 */
export function parseViaLighting(menus: unknown): ViaLightingSpec | null {
    const leaves: MenuLeaf[] = []
    const shorthands: string[] = []
    collectLeaves(menus, leaves, shorthands)

    // The effect dropdown anchors the spec: its channel is the lighting's. A
    // standard QMK subsystem's dropdown wins over a board-specific one.
    let effectLeaf: MenuLeaf | null = null
    let effects: string[] | null = null
    for (const leaf of leaves) {
        const id = valueIdName(leaf)
        if (leaf.type !== 'dropdown' || !/_effect$/.test(id)) continue
        const names = effectsFromOptions(leaf.options)
        if (!names || !address(leaf)) continue
        if (
            effectLeaf &&
            (kindFromId(valueIdName(effectLeaf)) || !kindFromId(id))
        )
            continue
        effectLeaf = leaf
        effects = names
    }
    if (!effectLeaf || !effects) {
        for (const name of shorthands) {
            const spec = SHORTHAND_SPECS[name]
            if (spec) return spec
        }
        return null
    }
    const effectAt = address(effectLeaf)!
    const channel = effectAt.channel

    let brightness: ViaLightingValue | null = null
    let speed: ViaLightingValue | null = null
    let color: ViaLightingValue | null = null
    for (const leaf of leaves) {
        const at = address(leaf)
        if (!at || at.channel !== channel) continue
        const id = valueIdName(leaf)
        if (leaf.type === 'range' && /_effect_speed$/.test(id)) {
            speed ??= { id: at.id, max: rangeMax(leaf) }
        } else if (leaf.type === 'range' && /_brightness$/.test(id)) {
            brightness ??= { id: at.id, max: rangeMax(leaf) }
        } else if (
            leaf.type === 'color' &&
            !/indicator/.test(id) &&
            /_color(_1)?$/.test(id)
        ) {
            color ??= { id: at.id, max: 255 }
        }
    }

    let named = kindFromId(valueIdName(effectLeaf))
    for (const leaf of leaves) {
        if (named) break
        if (address(leaf)?.channel === channel)
            named = kindFromId(valueIdName(leaf))
    }
    // A board-specific menu (ids like 'id_effect') names no subsystem; a
    // coloured one is per-key RGB on every board seen, else monochrome.
    const kind: LightingKind = named ?? (color ? 'rgb_matrix' : 'led_matrix')
    return {
        catalog: { kind, effects, hasColor: !!color, hasSpeed: !!speed },
        channel,
        brightness,
        effect: { id: effectAt.id, max: 255 },
        speed,
        color,
    }
}

/**
 * Parse a VIA definition's `menus` into a LightingCatalog, or null when no
 * lighting menu with an effect dropdown is present.
 */
export function parseLightingMenu(menus: unknown): LightingCatalog | null {
    return parseViaLighting(menus)?.catalog ?? null
}
