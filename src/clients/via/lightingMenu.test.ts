// Pattern check: no GoF pattern (-) — rejected — unit tests for the VIA lighting-menu parser, data assertions, no abstraction.
import { describe, it, expect } from 'vitest'

import {
    parseLightingMenu,
    parseViaLighting,
    VIA_RGB_MATRIX_SPEC,
} from './lightingMenu'

// Trimmed from the real Keychron K5 V2 ANSI RGB definition.
const K5_MENUS = [
    {
        label: 'Lighting',
        content: [
            {
                label: 'Backlight',
                content: [
                    {
                        label: 'Brightness',
                        type: 'range',
                        options: [0, 255],
                        content: ['id_qmk_rgb_matrix_brightness', 3, 1],
                    },
                    {
                        label: 'Effect',
                        type: 'dropdown',
                        content: ['id_qmk_rgb_matrix_effect', 3, 2],
                        options: [
                            ['None', 0],
                            ['Solid Color', 1],
                            ['Breathing', 2],
                            ['Band Spiral Val', 3],
                            ['Cycle All', 4],
                            ['Cycle Left Right', 5],
                            ['Solid Splash', 22],
                        ],
                    },
                    {
                        showIf: '{id_qmk_rgb_matrix_effect} > 1',
                        label: 'Effect Speed',
                        type: 'range',
                        options: [0, 255],
                        content: ['id_qmk_rgb_matrix_effect_speed', 3, 3],
                    },
                    {
                        label: 'Color',
                        type: 'color',
                        content: ['id_qmk_rgb_matrix_color', 3, 4],
                    },
                ],
            },
        ],
    },
]

describe('via/lightingMenu — parseLightingMenu', () => {
    it('parses the K5 lighting menu into a board catalog', () => {
        const cat = parseLightingMenu(K5_MENUS)
        expect(cat).not.toBeNull()
        expect(cat!.kind).toBe('rgb_matrix')
        expect(cat!.hasColor).toBe(true)
        expect(cat!.hasSpeed).toBe(true)
        // Effect names indexed by their firmware value.
        expect(cat!.effects[0]).toBe('None')
        expect(cat!.effects[3]).toBe('Band Spiral Val')
        expect(cat!.effects[5]).toBe('Cycle Left Right')
        expect(cat!.effects[22]).toBe('Solid Splash')
        // Gaps between sparse values are filled, not dropped.
        expect(cat!.effects).toHaveLength(23)
        expect(cat!.effects[10]).toMatch(/Effect 10/)
    })

    it('returns null when no effect dropdown is present', () => {
        expect(parseLightingMenu([])).toBeNull()
        expect(parseLightingMenu(undefined)).toBeNull()
        expect(
            parseLightingMenu([{ label: 'X', content: [{ label: 'Y' }] }]),
        ).toBeNull()
    })
})

// Trimmed from the original NK65 (0x8968:0x4E4B) definition: a board-specific
// wilba.tech-style backlight on channel 0, speed ranged 0-3, plus indicator
// colours that must not be taken for the effect colour.
const NK65_MENUS = [
    {
        label: 'Lighting',
        content: [
            {
                label: 'General',
                content: [
                    {
                        label: 'Brightness',
                        type: 'range',
                        options: [0, 255],
                        content: ['id_brightness', 0, 9],
                    },
                    {
                        label: 'Effect',
                        type: 'dropdown',
                        content: ['id_effect', 0, 10],
                        options: [
                            ['All Off', 0],
                            ['Solid Color 1', 1],
                            ['Alphas/Mods Color 1/2', 2],
                            ['Radial Color 1', 10],
                        ],
                    },
                    {
                        label: 'Effect Speed',
                        type: 'range',
                        options: [0, 3],
                        content: ['id_effect_speed', 0, 11],
                    },
                ],
            },
            {
                label: 'Advanced',
                content: [
                    {
                        label: 'Caps Lock Indicator Color',
                        type: 'color',
                        content: ['id_caps_lock_indicator_color', 0, 14],
                    },
                    {
                        label: 'Color 1',
                        type: 'color',
                        content: ['id_color_1', 0, 12],
                    },
                    {
                        label: 'Color 2',
                        type: 'color',
                        content: ['id_color_2', 0, 13],
                    },
                ],
            },
        ],
    },
]

describe('via/lightingMenu — parseViaLighting', () => {
    it('reads a board-specific menu: channel, ids, ranges, effect names', () => {
        const spec = parseViaLighting(NK65_MENUS)
        expect(spec).not.toBeNull()
        expect(spec!.channel).toBe(0)
        expect(spec!.brightness).toEqual({ id: 9, max: 255 })
        expect(spec!.effect).toEqual({ id: 10, max: 255 })
        expect(spec!.speed).toEqual({ id: 11, max: 3 })
        // Colour 1, not the caps-lock indicator listed before it.
        expect(spec!.color).toEqual({ id: 12, max: 255 })
        expect(spec!.catalog.kind).toBe('rgb_matrix')
        expect(spec!.catalog.effects).toHaveLength(11)
        expect(spec!.catalog.effects[2]).toBe('Alphas/Mods Color 1/2')
        expect(spec!.catalog.effects[10]).toBe('Radial Color 1')
        expect(spec!.catalog.hasColor).toBe(true)
        expect(spec!.catalog.hasSpeed).toBe(true)
        // The catalog the RGB panel reads agrees with the spec.
        expect(parseLightingMenu(NK65_MENUS)).toEqual(spec!.catalog)
    })

    it("expands VIA's built-in 'qmk_rgb_matrix' shorthand to channel 3", () => {
        // NK65 Gen2 / NK65B declare only this string.
        expect(parseViaLighting(['qmk_rgb_matrix'])).toBe(VIA_RGB_MATRIX_SPEC)
        expect(VIA_RGB_MATRIX_SPEC.channel).toBe(3)
        expect(VIA_RGB_MATRIX_SPEC.effect?.id).toBe(2)
        expect(parseLightingMenu(['qmk_rgb_matrix'])?.kind).toBe('rgb_matrix')
    })

    it('leaves unmapped shorthands alone', () => {
        expect(parseViaLighting(['qmk_rgblight'])).toBeNull()
        expect(parseViaLighting(['qmk_backlight'])).toBeNull()
    })

    it('addresses a QMK subsystem menu by the ids it lists', () => {
        const spec = parseViaLighting(K5_MENUS)
        expect(spec!.channel).toBe(3)
        expect(spec!.brightness?.id).toBe(1)
        expect(spec!.effect?.id).toBe(2)
        expect(spec!.speed?.id).toBe(3)
        expect(spec!.color?.id).toBe(4)
    })

    it('needs an addressable effect dropdown', () => {
        expect(
            parseViaLighting([
                {
                    label: 'Effect',
                    type: 'dropdown',
                    content: ['id_effect'],
                    options: [['Off', 0]],
                },
            ]),
        ).toBeNull()
    })
})
