import { describe, expect, it, test } from 'bun:test'
import {
    AGENT_FLAVORS,
    AgentFlavorSchema,
    CREATABLE_AGENT_FLAVORS,
    getPermissionModeLabel,
    getPermissionModeTone,
    hasActiveSteeringTurn,
    isSteeringSupportedForFlavor,
    isSteeringSupportedForSession,
    STEERING_SUPPORTED_FLAVORS,
} from './modes'
import { isRemovedFlavor, isRunnableFlavor } from './flavors'

describe('Claude-only build', () => {
    test('claude is the only known and creatable flavor', () => {
        expect([...AGENT_FLAVORS]).toEqual(['claude'])
        expect([...CREATABLE_AGENT_FLAVORS]).toEqual(['claude'])
        expect(AgentFlavorSchema.safeParse('claude').success).toBe(true)
        expect(AgentFlavorSchema.safeParse('codex').success).toBe(false)
    })

    test('removed agents stay recognisable for read-only legacy sessions', () => {
        for (const flavor of ['codex', 'cursor', 'opencode', 'gemini', 'pi', 'agy']) {
            expect(isRemovedFlavor(flavor)).toBe(true)
            expect(isRunnableFlavor(flavor)).toBe(false)
        }
        for (const flavor of ['claude', null, undefined, '']) {
            expect(isRemovedFlavor(flavor)).toBe(false)
            expect(isRunnableFlavor(flavor)).toBe(true)
        }
    })
})

describe('getPermissionModeLabel', () => {
    test("yolo label is 'Yolo'", () => {
        expect(getPermissionModeLabel('yolo')).toBe('Yolo')
    })

    test("default label is 'Default'", () => {
        expect(getPermissionModeLabel('default')).toBe('Default')
    })
})

describe('getPermissionModeTone', () => {
    test("yolo tone is danger", () => {
        expect(getPermissionModeTone('yolo')).toBe('danger')
    })

    test("default tone is neutral", () => {
        expect(getPermissionModeTone('default')).toBe('neutral')
    })
})

describe('isSteeringSupportedForFlavor', () => {
    it('supports only claude', () => {
        expect(isSteeringSupportedForFlavor('claude')).toBe(true)
        for (const flavor of ['agy', 'codex', 'cursor', 'opencode', 'pi']) {
            expect(isSteeringSupportedForFlavor(flavor)).toBe(false)
        }
        expect(isSteeringSupportedForFlavor('gemini')).toBe(false)
        expect(isSteeringSupportedForFlavor(undefined)).toBe(false)
        expect(isSteeringSupportedForFlavor(null)).toBe(false)
    })
})

describe('isSteeringSupportedForSession', () => {
    it('supports claude sessions only', () => {
        expect(isSteeringSupportedForSession({ flavor: 'claude' })).toBe(true)
        expect(isSteeringSupportedForSession({ flavor: 'agy', agyProtocol: 'acp' })).toBe(false)
        expect(isSteeringSupportedForSession({ flavor: 'codex' })).toBe(false)
        expect(isSteeringSupportedForSession({ flavor: 'opencode' })).toBe(false)
        expect(isSteeringSupportedForSession({ flavor: 'pi' })).toBe(false)
    })

    it('rejects legacy Cursor stream-json sessions', () => {
        expect(isSteeringSupportedForSession({
            flavor: 'cursor',
            cursorSessionProtocol: 'stream-json',
            cursorSessionId: 'legacy-1',
        })).toBe(false)
        expect(isSteeringSupportedForSession({
            flavor: 'cursor',
            cursorSessionId: 'legacy-without-protocol',
        })).toBe(false)
    })

    it('rejects non-steerable flavors', () => {
        expect(isSteeringSupportedForSession({ flavor: 'gemini' })).toBe(false)
        expect(isSteeringSupportedForSession(null)).toBe(false)
    })
})

describe('hasActiveSteeringTurn', () => {
    it.each(['claude'])('uses steeringActive rather than thinking for %s', (flavor) => {
        expect(hasActiveSteeringTurn({ metadata: { flavor }, thinking: false,
            agentState: { steeringActive: true } })).toBe(true)
        expect(hasActiveSteeringTurn({ metadata: { flavor }, thinking: true,
            agentState: { steeringActive: false } })).toBe(false)
        expect(hasActiveSteeringTurn({ metadata: { flavor }, thinking: true })).toBe(false)
    })

    it.each([
        null, undefined, { flavor: 'gemini' }, { flavor: 'unknown' },
        { flavor: '__proto__' }, { flavor: 'constructor' },
        { flavor: 'cursor', cursorSessionProtocol: 'stream-json' as const },
        { flavor: 'cursor', cursorSessionId: 'legacy' },
    ])('rejects unsupported metadata even when every turn signal is true: %j', (metadata) => {
        expect(hasActiveSteeringTurn({ metadata, thinking: true,
            agentState: { steeringActive: true } })).toBe(false)
        expect(isSteeringSupportedForSession(metadata)).toBe(false)
        if (metadata?.flavor !== 'cursor') {
            expect(isSteeringSupportedForFlavor(metadata?.flavor)).toBe(false)
        }
    })
})

describe('steering support table', () => {
    // Only Claude sessions steer; removed agents never do, whatever their shape.
    type Metadata = { flavor?: string | null; cursorSessionId?: string | null; cursorSessionProtocol?: 'acp' | 'stream-json' | null; agyProtocol?: 'acp' | null }
    function referenceSupportsSession(metadata?: Metadata | null): boolean {
        return metadata?.flavor === 'claude'
    }

    const flavors = [
        'claude', 'codex', 'cursor', 'opencode', 'pi', 'gemini', 'agy', 'unknown', '',
        '__proto__', 'constructor', 'toString', null, undefined,
    ]
    const cursorShapes: Array<Pick<Metadata, 'cursorSessionId' | 'cursorSessionProtocol' | 'agyProtocol'>> = [
        { agyProtocol: 'acp' }, { agyProtocol: null }, { cursorSessionProtocol: 'acp', agyProtocol: 'acp' },
        {}, { cursorSessionId: 'id' }, { cursorSessionId: null }, { cursorSessionProtocol: 'acp' },
        { cursorSessionProtocol: 'stream-json' }, { cursorSessionProtocol: null },
        { cursorSessionId: 'id', cursorSessionProtocol: 'acp' },
        { cursorSessionId: 'id', cursorSessionProtocol: 'stream-json' },
        { cursorSessionId: 'id', cursorSessionProtocol: null },
    ]

    it('gives the reference answer for every flavor and legacy shape', () => {
        for (const flavor of flavors) {
            for (const shape of cursorShapes) {
                const metadata = { flavor, ...shape }
                expect(isSteeringSupportedForSession(metadata), JSON.stringify(metadata))
                    .toBe(referenceSupportsSession(metadata))
            }
        }
        expect(isSteeringSupportedForSession(null)).toBe(referenceSupportsSession(null))
        expect(isSteeringSupportedForSession(undefined)).toBe(referenceSupportsSession(undefined))
    })

    it('answers the flavor-only gate from the same flavor list', () => {
        for (const flavor of flavors) {
            expect(isSteeringSupportedForFlavor(flavor), String(flavor))
                .toBe((STEERING_SUPPORTED_FLAVORS as readonly string[]).includes(flavor ?? ''))
        }
    })
})
