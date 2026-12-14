// Pattern check: Facade (Tier 1) — applied — drives a plain VIA keyboard's
// global lighting effect behind the neutral RgbApi, at whatever channel and
// value ids a ViaLightingSpec names (rgbMatrix.ts is the fixed channel-3 twin
// Keychron composes; it stays as is).
//
// Plain QMK/VIA firmware exposes lighting through the VIA custom-value
// commands (id_custom_get/set/save_value, protocol 12+). Which channel and ids
// depends on the board: QMK's own RGB Matrix answers channel 3 (ids 1-4), while
// boards with their own lighting code answer the ids their VIA definition names
// (the original NK65: channel 0, ids 9-12). A command the firmware doesn't
// handle comes back as id_unhandled (0xFF), so one read tells whether the
// keyboard really speaks a spec before the editor is shown.
import type { HidClient } from '@firmware/hid/rawHidClient'
import type { RgbApi, RgbEffectState } from '@firmware/service'
import { UnsupportedError } from '@firmware/errors'
import {
    customGetCmd,
    customSaveCmd,
    customSetCmd,
    parseCustomGet,
} from '@firmware/clients/qmk/protocol'

import type { ViaLightingSpec, ViaLightingValue } from './lightingMenu'

/** First VIA protocol whose lighting rides channel-addressed custom values
 *  (QMK 0.19+). Older firmware used id_lighting_* with other value ids. */
export const VIA_CUSTOM_VALUE_PROTOCOL = 0x000c

/** Firmware range → the editor's 0-255. */
function toUi(raw: number, max: number): number {
    if (max === 255) return raw & 0xff
    return Math.round((Math.min(raw, max) * 255) / max)
}

/** The editor's 0-255 → firmware range. */
function toDevice(ui: number, max: number): number {
    const v = Math.min(Math.max(Math.round(ui), 0), 255)
    if (max === 255) return v
    return Math.round((v * max) / 255)
}

/**
 * True when the keyboard answers a read of the spec's first control on the
 * spec's channel. Any failure (id_unhandled, a channel/value mismatch, a
 * timeout) means no.
 */
export async function answersViaLighting(
    client: HidClient,
    spec: ViaLightingSpec,
    timeoutMs?: number,
): Promise<boolean> {
    const first = spec.brightness ?? spec.effect
    if (!first) return false
    try {
        const resp = await client.send(
            customGetCmd(spec.channel, first.id),
            timeoutMs,
        )
        parseCustomGet(resp, spec.channel, first.id)
        return true
    } catch {
        return false
    }
}

export interface ViaLightingController {
    /** Stable facade; it always drives the current spec. */
    readonly api: RgbApi
    /** The confirmed spec, or null while the keyboard has answered none. */
    readonly spec: ViaLightingSpec | null
    /** Switch to `spec` when the keyboard answers it. Resolves whether it did. */
    adopt(spec: ViaLightingSpec, timeoutMs?: number): Promise<boolean>
}

export function createViaLightingController(
    client: HidClient,
    initial: ViaLightingSpec | null = null,
): ViaLightingController {
    let spec = initial

    const current = (): ViaLightingSpec => {
        if (!spec) throw new UnsupportedError('This keyboard has no lighting')
        return spec
    }

    const read = async (
        s: ViaLightingSpec,
        value: ViaLightingValue | null,
    ): Promise<Uint8Array | null> => {
        if (!value) return null
        const resp = await client.send(customGetCmd(s.channel, value.id))
        return parseCustomGet(resp, s.channel, value.id)
    }

    const write = async (
        s: ViaLightingSpec,
        value: ViaLightingValue | null,
        data: number[],
    ): Promise<void> => {
        if (!value) return
        await client.send(customSetCmd(s.channel, value.id, data))
    }

    const api: RgbApi = {
        get effectCatalog() {
            return spec?.catalog
        },
        async getEffect(): Promise<RgbEffectState> {
            const s = current()
            const b = await read(s, s.brightness)
            const e = await read(s, s.effect)
            const sp = await read(s, s.speed)
            const c = await read(s, s.color)
            const brightness =
                b && s.brightness ? toUi(b[0], s.brightness.max) : 255
            return {
                mode: e ? e[0] & 0xff : 0,
                brightness,
                speed: sp && s.speed ? toUi(sp[0], s.speed.max) : 0,
                color: {
                    h: c ? c[0] & 0xff : 0,
                    s: c ? c[1] & 0xff : 0,
                    v: brightness,
                },
            }
        },
        async setEffect(state: RgbEffectState): Promise<void> {
            const s = current()
            await write(s, s.effect, [state.mode & 0xff])
            await write(s, s.brightness, [
                toDevice(state.brightness, s.brightness?.max ?? 255),
            ])
            await write(s, s.speed, [
                toDevice(state.speed, s.speed?.max ?? 255),
            ])
            await write(s, s.color, [
                state.color.h & 0xff,
                state.color.s & 0xff,
            ])
        },
        async save(): Promise<void> {
            // id_custom_save persists the whole channel to EEPROM.
            await client.send(customSaveCmd(current().channel))
        },
    }

    return {
        api,
        get spec() {
            return spec
        },
        async adopt(next, timeoutMs) {
            if (!(await answersViaLighting(client, next, timeoutMs)))
                return false
            spec = next
            return true
        },
    }
}
