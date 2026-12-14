// Pattern check: no GoF pattern (-) — rejected — byte-level tests for the stock-QMK macro codec, no abstraction.
import { describe, expect, it } from 'vitest'

import { decodeViaMacro, encodeViaMacro } from './viaMacroCodec'

// One step each, as stock QMK stores it.
const ascii = (text: string): number[] =>
    Array.from(text, (c) => c.charCodeAt(0))
const tap = (kc: number): number[] => [1, 1, kc]
const down = (kc: number): number[] => [1, 2, kc]
const up = (kc: number): number[] => [1, 3, kc]
const delay = (ms: number): number[] => [1, 4, ...ascii(`${ms}|`)]

describe('qmk/viaMacroCodec', () => {
    it('writes text, taps, holds and ASCII delays the way QMK plays them', () => {
        const out = encodeViaMacro([
            { kind: 'text', text: 'hi' },
            { kind: 'tap', keycode: 0x28 }, // Enter
            { kind: 'down', keycode: 0xe1 }, // Left Shift
            { kind: 'tap', keycode: 0x04 }, // A
            { kind: 'up', keycode: 0xe1 },
            { kind: 'delay', ms: 250 },
        ])
        expect(Array.from(out)).toEqual([
            ...ascii('hi'),
            ...tap(0x28),
            ...down(0xe1),
            ...tap(0x04),
            ...up(0xe1),
            ...delay(250),
        ])
    })

    it('reads the same stream back', () => {
        const stream = Uint8Array.from([
            ...ascii('ok'),
            ...tap(0x28),
            ...delay(1500),
            ...down(0xe0),
            ...up(0xe0),
            0, // end of this macro: what follows isn't read
            ...ascii('next'),
        ])
        expect(decodeViaMacro(stream)).toEqual([
            { kind: 'text', text: 'ok' },
            { kind: 'tap', keycode: 0x28 },
            { kind: 'delay', ms: 1500 },
            { kind: 'down', keycode: 0xe0 },
            { kind: 'up', keycode: 0xe0 },
        ])
    })

    it('holds a combo’s modifiers around the key, right-hand ones included', () => {
        // LCTL(KC_C) = 0x0106; RSFT(KC_1) = 0x121E (mods 0x12: right + shift).
        expect(
            Array.from(encodeViaMacro([{ kind: 'tap', keycode: 0x0106 }])),
        ).toEqual([...down(0xe0), ...tap(0x06), ...up(0xe0)])
        expect(
            Array.from(encodeViaMacro([{ kind: 'tap', keycode: 0x121e }])),
        ).toEqual([...down(0xe5), ...tap(0x1e), ...up(0xe5)])
        // Ctrl+Shift: pressed in order, released in reverse.
        expect(
            Array.from(encodeViaMacro([{ kind: 'tap', keycode: 0x0306 }])),
        ).toEqual([
            ...down(0xe0),
            ...down(0xe1),
            ...tap(0x06),
            ...up(0xe1),
            ...up(0xe0),
        ])
    })

    it('splits a wait QMK can’t read in one delay', () => {
        expect(
            Array.from(encodeViaMacro([{ kind: 'delay', ms: 12000 }])),
        ).toEqual([...delay(9999), ...delay(2001)])
    })

    it('refuses what stock QMK can’t play, saying which step', () => {
        expect(() =>
            encodeViaMacro([
                { kind: 'text', text: 'x' },
                { kind: 'tap', keycode: 0 },
            ]),
        ).toThrow(/Step 2 has no key/)
        expect(() =>
            encodeViaMacro([{ kind: 'tap', keycode: 0x5220 }]),
        ).toThrow(/plain keys and modifier combos/)
        expect(() => encodeViaMacro([{ kind: 'text', text: 'café' }])).toThrow(
            /can't type “é”/,
        )
        expect(() =>
            encodeViaMacro([{ kind: 'text', text: '\u0001' }]),
        ).toThrow()
    })

    it('never writes the 0x00 that ends a macro', () => {
        const out = encodeViaMacro([
            { kind: 'text', text: 'a\tb\n' },
            { kind: 'delay', ms: 0 },
            { kind: 'tap', keycode: 0xff },
        ])
        expect(out.includes(0)).toBe(false)
    })
})
