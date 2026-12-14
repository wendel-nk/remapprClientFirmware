// Pattern check: no GoF pattern (-) — rejected — pure binary codec for stock QMK's dynamic-macro byte stream.
//
// What stock QMK plays (quantum/dynamic_keymap.c, dynamic_keymap_macro_send)
// and what the VIA app writes:
//   0x01 0x01 kc        : tap   (one-byte basic keycode, never 0x00)
//   0x01 0x02 kc        : down
//   0x01 0x03 kc        : up
//   0x01 0x04 d… '|'    : delay in ms, decimal ASCII digits (at most 4) then '|'
//   any other byte      : text, typed by send_string (ASCII)
//   0x00                : end of this macro
// Vial firmware extends the format (16-bit keycodes, binary delays — see
// qmk-vial/macroCodec); stock QMK plays those bytes wrong, so the two codecs
// never mix.
import { ProtocolError } from '@firmware/errors'
import type { MacroAction } from '@firmware/types'

const PREFIX = 0x01
const OP = { tap: 0x01, down: 0x02, up: 0x03, delay: 0x04 } as const
const PIPE = 0x7c // '|'
/** QMK reads at most four delay digits; longer waits become several delays. */
const MAX_DELAY_MS = 9999

/** Modifier keys a modded keycode (QK_MODS, 0x0100-0x1FFF) holds: bits 8-11
 *  are ctrl/shift/alt/gui, bit 12 picks the right-hand keys. */
function modifierKeys(keycode: number): number[] {
    const mods = (keycode >> 8) & 0x1f
    const base = mods & 0x10 ? 0xe4 : 0xe0
    const keys: number[] = []
    for (let bit = 0; bit < 4; bit++)
        if (mods & (1 << bit)) keys.push(base + bit)
    return keys
}

/** Printable ASCII plus the controls send_string types (\b \t \n Esc). 0x00
 *  ends a macro and 0x01 starts an action, so neither can be text. */
function typeable(code: number): boolean {
    return (
        (code >= 0x20 && code <= 0x7e) ||
        code === 0x08 ||
        code === 0x09 ||
        code === 0x0a ||
        code === 0x1b
    )
}

export function decodeViaMacro(bytes: Uint8Array): MacroAction[] {
    const out: MacroAction[] = []
    let text = ''
    const flushText = (): void => {
        if (text) out.push({ kind: 'text', text })
        text = ''
    }
    let i = 0
    while (i < bytes.length && bytes[i] !== 0x00) {
        const b = bytes[i]
        if (b !== PREFIX) {
            text += String.fromCharCode(b)
            i += 1
            continue
        }
        flushText()
        const op = bytes[i + 1]
        if (op === OP.tap || op === OP.down || op === OP.up) {
            const keycode = bytes[i + 2]
            if (!keycode) {
                throw new ProtocolError(
                    'Macro decode: key step with no keycode',
                )
            }
            const kind = op === OP.tap ? 'tap' : op === OP.down ? 'down' : 'up'
            out.push({ kind, keycode })
            i += 3
        } else if (op === OP.delay) {
            let j = i + 2
            let digits = ''
            while (j < bytes.length && bytes[j] !== PIPE && bytes[j] !== 0x00) {
                digits += String.fromCharCode(bytes[j])
                j += 1
            }
            if (bytes[j] !== PIPE || !/^\d{1,5}$/.test(digits)) {
                throw new ProtocolError('Macro decode: malformed delay')
            }
            out.push({ kind: 'delay', ms: Number(digits) })
            i = j + 1
        } else {
            throw new ProtocolError(
                `Macro decode: unknown action 0x${(op ?? 0).toString(16)}`,
            )
        }
    }
    flushText()
    return out
}

export function encodeViaMacro(actions: MacroAction[]): Uint8Array {
    const out: number[] = []
    actions.forEach((a, n) => {
        const step = n + 1
        switch (a.kind) {
            case 'tap':
            case 'down':
            case 'up': {
                const kc = a.keycode
                if (!kc) {
                    throw new ProtocolError(
                        `Step ${step} has no key. Pick one or remove the step.`,
                    )
                }
                if (kc <= 0xff) {
                    out.push(PREFIX, OP[a.kind], kc)
                    break
                }
                // Stock QMK only plays one-byte keycodes, so a modifier combo
                // (e.g. Ctrl+C) becomes its modifiers held around the key.
                const basic = kc & 0xff
                if (kc > 0x1fff || basic === 0) {
                    throw new ProtocolError(
                        `Step ${step}: this keyboard's macros can only press plain keys and modifier combos.`,
                    )
                }
                const mods = modifierKeys(kc)
                if (a.kind !== 'up') {
                    for (const m of mods) out.push(PREFIX, OP.down, m)
                }
                out.push(PREFIX, OP[a.kind], basic)
                if (a.kind !== 'down') {
                    for (const m of mods.slice().reverse())
                        out.push(PREFIX, OP.up, m)
                }
                break
            }
            case 'delay': {
                let ms = Math.max(0, Math.round(a.ms))
                do {
                    const chunk = Math.min(ms, MAX_DELAY_MS)
                    out.push(PREFIX, OP.delay)
                    for (const ch of String(chunk)) out.push(ch.charCodeAt(0))
                    out.push(PIPE)
                    ms -= chunk
                } while (ms > 0)
                break
            }
            case 'text': {
                for (const ch of a.text) {
                    const code = ch.codePointAt(0) ?? 0
                    if (!typeable(code)) {
                        throw new ProtocolError(
                            `Step ${step}: a macro can't type “${ch}”. Use plain ASCII text.`,
                        )
                    }
                    out.push(code)
                }
                break
            }
        }
    })
    return Uint8Array.from(out)
}
