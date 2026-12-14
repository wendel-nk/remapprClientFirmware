// Pattern check: Facade (Tier 1) — applied — stock VIA dynamic macros behind the
// neutral MacroApi: the shared buffer io (macroBuffer) plus the stock-QMK
// action codec (viaMacroCodec). Mirrors the Vial client's macros, minus Vial's
// extended encoding and minus the pending flag: VIA writes are already durable.
import { ProtocolError } from '@firmware/errors'
import type { MacroApi } from '@firmware/service'
import type { MacroAction } from '@firmware/types'

import type { HidClient } from './hidClient'
import {
    readMacroBuffer,
    splitMacros,
    VIA_MACRO,
    writeMacroBytes,
} from './macroBuffer'
import { makeFrame } from './protocol'
import { decodeViaMacro, encodeViaMacro } from './viaMacroCodec'

/** First VIA protocol whose macro delays use the ASCII form this codec writes
 *  (the VIA app's own cut-off for its current macro format). */
export const VIA_MACRO_PROTOCOL = 0x000b

export interface ViaMacroInfo {
    /** DYNAMIC_KEYMAP_MACRO_COUNT. */
    count: number
    /** Bytes shared by all macros, terminators included. */
    bufferSize: number
}

/**
 * Ask the keyboard for its macro slots. Null when the protocol predates the
 * format, the firmware has no dynamic macros (an unhandled command answers with
 * id 0xFF), or it reports none.
 */
export async function probeViaMacros(
    client: HidClient,
    protocolVersion: number,
    timeoutMs?: number,
): Promise<ViaMacroInfo | null> {
    if (protocolVersion < VIA_MACRO_PROTOCOL) return null
    try {
        const countResp = await client.send(
            makeFrame(VIA_MACRO.GET_COUNT),
            timeoutMs,
        )
        if (countResp[0] !== VIA_MACRO.GET_COUNT) return null
        const count = countResp[1] & 0xff
        if (count === 0) return null
        const sizeResp = await client.send(
            makeFrame(VIA_MACRO.GET_BUFFER_SIZE),
            timeoutMs,
        )
        if (sizeResp[0] !== VIA_MACRO.GET_BUFFER_SIZE) return null
        const bufferSize = ((sizeResp[1] << 8) | sizeResp[2]) & 0xffff
        if (bufferSize === 0) return null
        return { count, bufferSize }
    } catch {
        return null
    }
}

export function createViaMacroApi(
    client: HidClient,
    info: ViaMacroInfo,
): MacroApi {
    const checkIndex = (idx: number): void => {
        if (!Number.isInteger(idx) || idx < 0 || idx >= info.count) {
            throw new ProtocolError(
                `Macro index out of range: ${idx} (count ${info.count})`,
            )
        }
    }
    const readAll = async (): Promise<Uint8Array[]> =>
        splitMacros(await readMacroBuffer(client), info.count)

    return {
        getCount: () => info.count,
        async getMacro(idx: number): Promise<MacroAction[]> {
            checkIndex(idx)
            return decodeViaMacro((await readAll())[idx])
        },
        async setMacro(idx: number, actions: MacroAction[]): Promise<void> {
            checkIndex(idx)
            const bytes = encodeViaMacro(actions)
            const macros = await readAll()
            macros[idx] = bytes
            // Every macro plus its 0x00 terminator shares one buffer.
            const needed = macros.reduce((sum, m) => sum + m.length + 1, 0)
            if (needed > info.bufferSize) {
                throw new ProtocolError(
                    `Not enough macro memory: this keyboard holds ${info.bufferSize} bytes of macros, and these need ${needed}. Shorten this macro or another one.`,
                )
            }
            const buffer = new Uint8Array(info.bufferSize)
            let off = 0
            for (const m of macros) {
                buffer.set(m, off)
                off += m.length + 1
            }
            // The VIA app's write order: QMK won't play any macro while the
            // buffer's last byte is non-zero, so flag it, write the rest, then
            // clear it. A write cut short leaves macros silent, not garbled.
            const last = info.bufferSize - 1
            await writeMacroBytes(client, last, Uint8Array.of(0xff))
            await writeMacroBytes(client, 0, buffer.subarray(0, last))
            await writeMacroBytes(client, last, Uint8Array.of(0x00))
        },
    }
}
