// Pattern check: no GoF pattern (-) — rejected — test wiring: a fake VIA keyboard on paired streams, connected through the real adapter, to check which lighting and macros the service exposes.
import { afterEach, describe, expect, it } from 'vitest'

import type { Transport } from '@firmware'
import type { KeyboardService } from '@firmware/service'

import { createQmkAdapter } from './adapter'
import { parseSideloadJson } from './layoutSideload'
import { VIA_ID, VIA_PAYLOAD_SIZE, writeU16BE } from './protocol'
import type { QmkKeyboardService } from './service'

const ID_UNHANDLED = 0xff
const MACRO = { COUNT: 0x0c, SIZE: 0x0d, GET: 0x0e, SET: 0x0f }

interface FakeOptions {
    protocol?: number
    /** Custom-value channel the firmware's lighting answers on. */
    lightingChannel?: number
    macros?: { count: number; size: number }
}

interface Fake {
    transport: Transport
    macroBuffer: Uint8Array
    /** Every macro-buffer write: offset and bytes. */
    writes: Array<{ offset: number; bytes: number[] }>
}

function fakeVia(opts: FakeOptions = {}): Fake {
    const values: Record<number, number[]> = {
        1: [100],
        2: [1],
        3: [50],
        4: [10, 20],
    }
    const macroBuffer = new Uint8Array(opts.macros?.size ?? 0)
    const writes: Fake['writes'] = []

    const respond = (req: Uint8Array): Uint8Array => {
        const out = new Uint8Array(VIA_PAYLOAD_SIZE)
        out.set(req.subarray(0, VIA_PAYLOAD_SIZE))
        const unhandled = (): Uint8Array => {
            out[0] = ID_UNHANDLED
            return out
        }
        switch (req[0]) {
            case VIA_ID.GET_PROTOCOL_VERSION:
                writeU16BE(out, 1, opts.protocol ?? 0x000c)
                return out
            case VIA_ID.GET_KEYBOARD_VALUE:
                out.fill(0, 2)
                return out
            case VIA_ID.DYNAMIC_KEYMAP_GET_LAYER_COUNT:
                out[1] = 2
                return out
            case VIA_ID.DYNAMIC_KEYMAP_GET_BUFFER:
                out.fill(0, 4) // every key KC_NO
                return out
            case VIA_ID.CUSTOM_GET_VALUE:
            case VIA_ID.CUSTOM_SET_VALUE:
            case VIA_ID.CUSTOM_SAVE:
                if (req[1] !== opts.lightingChannel) return unhandled()
                if (req[0] === VIA_ID.CUSTOM_GET_VALUE)
                    out.set(values[req[2]] ?? [0], 3)
                if (req[0] === VIA_ID.CUSTOM_SET_VALUE)
                    values[req[2]] = Array.from(req.subarray(3, 5))
                return out
        }
        if (!opts.macros) return unhandled()
        const offset = (req[1] << 8) | req[2]
        switch (req[0]) {
            case MACRO.COUNT:
                out[1] = opts.macros.count
                return out
            case MACRO.SIZE:
                writeU16BE(out, 1, opts.macros.size)
                return out
            case MACRO.GET:
                out.set(macroBuffer.subarray(offset, offset + req[3]), 4)
                return out
            case MACRO.SET: {
                const bytes = req.subarray(4, 4 + req[3])
                macroBuffer.set(bytes, offset)
                writes.push({ offset, bytes: Array.from(bytes) })
                return out
            }
        }
        return unhandled()
    }

    const inbound = new TransformStream<Uint8Array, Uint8Array>()
    const outbound = new TransformStream<Uint8Array, Uint8Array>()
    const writer = inbound.writable.getWriter()
    const reader = outbound.readable.getReader()
    void (async () => {
        try {
            while (true) {
                const { value, done } = await reader.read()
                if (done) break
                if (value?.length) await writer.write(respond(value))
            }
        } catch {
            /* torn down */
        } finally {
            await writer.close().catch(() => undefined)
        }
    })()

    return {
        transport: {
            label: 'fake-via',
            abortController: new AbortController(),
            readable: inbound.readable,
            writable: outbound.writable,
        },
        macroBuffer,
        writes,
    }
}

const open: KeyboardService[] = []
async function connect(fake: Fake): Promise<QmkKeyboardService> {
    const adapter = createQmkAdapter({ rows: 2, cols: 2 })
    const service = await adapter.connect(
        fake.transport,
        new AbortController().signal,
    )
    open.push(service)
    return service as QmkKeyboardService
}
afterEach(async () => {
    await Promise.all(
        open.splice(0).map((s) => s.disconnect().catch(() => undefined)),
    )
})

describe('qmk-via: lighting and macros', () => {
    it('finds RGB Matrix lighting and the macro slots at connect', async () => {
        const fake = fakeVia({
            lightingChannel: 3,
            macros: { count: 4, size: 64 },
        })
        const service = await connect(fake)
        expect(service.rgb?.effectCatalog?.kind).toBe('rgb_matrix')
        expect((await service.rgb!.getEffect!()).brightness).toBe(100)
        expect(service.macros?.getCount()).toBe(4)
        expect(service.capabilities.macros).toEqual({
            count: 4,
            bufferSize: 64,
        })
    })

    it('saves a macro the way the VIA app does and reads it back', async () => {
        const fake = fakeVia({ macros: { count: 4, size: 64 } })
        const service = await connect(fake)
        const actions = [
            { kind: 'text' as const, text: 'hi' },
            { kind: 'tap' as const, keycode: 0x28 },
        ]
        await service.macros!.setMacro!(1, actions)
        // Last byte flagged first and cleared last.
        expect(fake.writes[0]).toEqual({ offset: 63, bytes: [0xff] })
        expect(fake.writes.at(-1)).toEqual({ offset: 63, bytes: [0x00] })
        expect(Array.from(fake.macroBuffer.subarray(0, 8))).toEqual([
            0, 0x68, 0x69, 1, 1, 0x28, 0, 0,
        ])
        await expect(service.macros!.getMacro(1)).resolves.toEqual(actions)
        await expect(service.macros!.getMacro(0)).resolves.toEqual([])
    })

    it('refuses a macro set that overflows the buffer', async () => {
        const fake = fakeVia({ macros: { count: 2, size: 8 } })
        const service = await connect(fake)
        await expect(
            service.macros!.setMacro!(0, [{ kind: 'text', text: 'too long' }]),
        ).rejects.toThrow(/Not enough macro memory/)
        expect(fake.writes).toEqual([])
    })

    it('shows neither on a keyboard without them', async () => {
        const service = await connect(fakeVia())
        expect(service.rgb).toBeUndefined()
        expect(service.macros).toBeUndefined()
        expect(service.capabilities.macros).toBeUndefined()
    })

    it('skips lighting on firmware older than the custom-value protocol', async () => {
        const service = await connect(
            fakeVia({ protocol: 0x000b, lightingChannel: 3 }),
        )
        expect(service.rgb).toBeUndefined()
    })

    it('attaches board-specific lighting when its definition arrives later', async () => {
        const service = await connect(fakeVia({ lightingChannel: 0 }))
        expect(service.rgb).toBeUndefined() // channel 3 isn't answered
        const def = parseSideloadJson(
            JSON.stringify({
                name: 'NK65-like',
                matrix: { rows: 2, cols: 2 },
                layouts: {
                    keymap: [
                        ['0,0', '0,1'],
                        ['1,0', '1,1'],
                    ],
                },
                menus: [
                    {
                        label: 'Lighting',
                        content: [
                            {
                                label: 'Brightness',
                                type: 'range',
                                options: [0, 255],
                                content: ['id_brightness', 0, 1],
                            },
                            {
                                label: 'Effect',
                                type: 'dropdown',
                                content: ['id_effect', 0, 2],
                                options: [
                                    ['All Off', 0],
                                    ['Solid Color 1', 1],
                                ],
                            },
                        ],
                    },
                ],
            }),
        )
        await service.applyLayout(def)
        expect(service.rgb?.effectCatalog?.effects).toEqual([
            'All Off',
            'Solid Color 1',
        ])
        expect((await service.rgb!.getEffect!()).mode).toBe(1)
    })
})
