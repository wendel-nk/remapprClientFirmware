// Pattern check: no GoF pattern (-) — rejected — unit tests for the spec-driven VIA lighting facade against a fake keyboard, byte-level assertions.
import { describe, expect, it } from 'vitest'

import type { HidClient } from '@firmware/hid/rawHidClient'
import { VIA_ID, VIA_PAYLOAD_SIZE } from '@firmware/clients/qmk/protocol'

import { parseViaLighting, VIA_RGB_MATRIX_SPEC } from './lightingMenu'
import type { ViaLightingSpec } from './lightingMenu'
import { answersViaLighting, createViaLightingController } from './viaLighting'

const ID_UNHANDLED = 0xff

/** A keyboard whose firmware handles custom values on one channel only, the
 *  way QMK answers anything else: id_unhandled in byte 0. */
function fakeKeyboard(channel: number, values: Record<number, number[]>) {
    const sent: number[][] = []
    const client: HidClient = {
        async send(frame: Uint8Array): Promise<Uint8Array> {
            sent.push(Array.from(frame.subarray(0, 6)))
            const out = new Uint8Array(VIA_PAYLOAD_SIZE)
            out.set(frame.subarray(0, VIA_PAYLOAD_SIZE))
            const [cmd, ch, id] = frame
            const custom =
                cmd === VIA_ID.CUSTOM_GET_VALUE ||
                cmd === VIA_ID.CUSTOM_SET_VALUE ||
                cmd === VIA_ID.CUSTOM_SAVE
            if (!custom || ch !== channel) {
                out[0] = ID_UNHANDLED
                return out
            }
            if (cmd === VIA_ID.CUSTOM_GET_VALUE) out.set(values[id] ?? [0], 3)
            if (cmd === VIA_ID.CUSTOM_SET_VALUE)
                values[id] = Array.from(frame.subarray(3, 5))
            return out
        },
        close: () => Promise.resolve(),
        subscribe: () => () => undefined,
        onClosed: () => () => undefined,
    }
    return { client, sent, values }
}

// The original NK65's addresses (channel 0; speed 0-3).
const NK65: ViaLightingSpec = parseViaLighting([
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
            ['Cycle All', 5],
        ],
    },
    {
        label: 'Effect Speed',
        type: 'range',
        options: [0, 3],
        content: ['id_effect_speed', 0, 11],
    },
    { label: 'Color 1', type: 'color', content: ['id_color_1', 0, 12] },
])!

describe('via/viaLighting', () => {
    it('reads the effect at the spec ids, scaling a 0-3 speed to 0-255', async () => {
        const kb = fakeKeyboard(0, {
            9: [128],
            10: [5],
            11: [3],
            12: [40, 200],
        })
        const { api } = createViaLightingController(kb.client, NK65)
        await expect(api.getEffect!()).resolves.toEqual({
            mode: 5,
            brightness: 128,
            speed: 255,
            color: { h: 40, s: 200, v: 128 },
        })
    })

    it('writes effect, brightness, scaled speed and colour; saves the channel', async () => {
        const kb = fakeKeyboard(0, {})
        const { api } = createViaLightingController(kb.client, NK65)
        await api.setEffect!({
            mode: 1,
            brightness: 200,
            speed: 170, // two-thirds of 255 → 2 of 3
            color: { h: 10, s: 20, v: 200 },
        })
        expect(kb.values[10][0]).toBe(1)
        expect(kb.values[9][0]).toBe(200)
        expect(kb.values[11][0]).toBe(2)
        expect(kb.values[12]).toEqual([10, 20])
        await api.save()
        expect(kb.sent.at(-1)!.slice(0, 2)).toEqual([VIA_ID.CUSTOM_SAVE, 0])
    })

    it('knows whether a keyboard answers a spec', async () => {
        const matrix = fakeKeyboard(3, {}).client
        expect(await answersViaLighting(matrix, VIA_RGB_MATRIX_SPEC)).toBe(true)
        expect(await answersViaLighting(matrix, NK65)).toBe(false)
    })

    it('adopts a spec only when the keyboard answers it', async () => {
        const kb = fakeKeyboard(0, { 9: [64] })
        const ctl = createViaLightingController(kb.client)
        expect(ctl.spec).toBeNull()
        expect(ctl.api.effectCatalog).toBeUndefined()
        expect(await ctl.adopt(VIA_RGB_MATRIX_SPEC)).toBe(false)
        expect(ctl.spec).toBeNull()
        expect(await ctl.adopt(NK65)).toBe(true)
        expect(ctl.spec).toBe(NK65)
        // The facade object stays the same and now drives the adopted spec.
        expect(ctl.api.effectCatalog).toBe(NK65.catalog)
        expect((await ctl.api.getEffect!()).brightness).toBe(64)
    })
})
