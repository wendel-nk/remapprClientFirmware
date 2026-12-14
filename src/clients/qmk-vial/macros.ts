// Pattern check: no GoF pattern (-) — rejected — read/write one macro by index over the shared VIA buffer; pure helpers over wire bytes.
// VIA macro buffer is a single byte-array shared by all macros, separated by 0x00 terminators.
// Macro index N = bytes between (N-1)th and Nth 0x00 (or buffer start for N=0).

import { ProtocolError } from '@firmware/errors'
import type { HidClient } from '@firmware/clients/qmk/hidClient'
import {
    getMacroBufferSize,
    getMacroCount,
    joinMacros,
    readMacroBuffer,
    splitMacros,
    writeMacroBuffer,
} from '@firmware/clients/qmk/macroBuffer'

// The buffer io moved to the QMK client (plain VIA uses it too); re-exported
// so existing importers keep working.
export {
    getMacroBufferSize,
    getMacroCount,
    joinMacros,
    readMacroBuffer,
    splitMacros,
    writeMacroBuffer,
}

export async function readMacro(
    client: HidClient,
    idx: number,
): Promise<Uint8Array> {
    const count = await getMacroCount(client)
    if (idx < 0 || idx >= count) {
        throw new ProtocolError(
            `Macro index out of range: ${idx} (count ${count})`,
        )
    }
    const buffer = await readMacroBuffer(client)
    return splitMacros(buffer, count)[idx]
}

export async function writeMacro(
    client: HidClient,
    idx: number,
    bytes: Uint8Array,
): Promise<void> {
    const count = await getMacroCount(client)
    if (idx < 0 || idx >= count) {
        throw new ProtocolError(
            `Macro index out of range: ${idx} (count ${count})`,
        )
    }
    const size = await getMacroBufferSize(client)
    const buffer = await readMacroBuffer(client)
    const macros = splitMacros(buffer, count)
    if (bytes.indexOf(0x00) !== -1) {
        throw new ProtocolError('Macro body must not contain 0x00 (terminator)')
    }
    macros[idx] = bytes
    const next = joinMacros(macros, size)
    await writeMacroBuffer(client, next)
}
