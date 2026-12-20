import { describe, expect, it } from 'vitest'
import { parseTaskArgs } from './task'

describe('parseTaskArgs', () => {
    it('reads add with its flags', () => {
        expect(parseTaskArgs(['add', 'sid', '--at', '+3d', '--text', 'Prüfen'])).toEqual({
            help: false, action: 'add', sessionIdPrefix: 'sid', at: '+3d', text: 'Prüfen'
        })
        expect(parseTaskArgs(['add', 'sid', '--every', '1d', '--times', '3', '--text', 'x'])).toEqual({
            help: false, action: 'add', sessionIdPrefix: 'sid', every: '1d', times: 3, text: 'x'
        })
    })

    it('reads list, rm and help', () => {
        expect(parseTaskArgs(['list', 'sid'])).toEqual({ help: false, action: 'list', sessionIdPrefix: 'sid' })
        expect(parseTaskArgs(['rm', 'sid', 'task-1'])).toEqual({ help: false, action: 'rm', sessionIdPrefix: 'sid', taskId: 'task-1' })
        expect(parseTaskArgs(['--help']).help).toBe(true)
    })

    it('rejects unknown actions, flags and stray arguments', () => {
        expect(() => parseTaskArgs(['set', 'sid'])).toThrow(/unknown action/)
        expect(() => parseTaskArgs(['add', 'sid', '--label', 'x'])).toThrow(/unexpected flag/)
        expect(() => parseTaskArgs(['add', 'sid', '--text'])).toThrow(/requires a value/)
        expect(() => parseTaskArgs(['add', 'sid', '--times', 'drei'])).toThrow(/whole number/)
        expect(() => parseTaskArgs(['list', 'sid', 'extra'])).toThrow(/unexpected argument/)
    })
})
