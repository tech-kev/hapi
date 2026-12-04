import { describe, expect, it } from 'bun:test'
import { DEFAULT_NAMESPACE, parseAccessToken } from './accessToken'

describe('parseAccessToken', () => {
    it('defaults namespace when missing', () => {
        const parsed = parseAccessToken('token')
        expect(parsed).toEqual({ baseToken: 'token', namespace: DEFAULT_NAMESPACE })
    })

    it('accepts an explicit default namespace suffix', () => {
        const parsed = parseAccessToken('token:default')
        expect(parsed).toEqual({ baseToken: 'token', namespace: DEFAULT_NAMESPACE })
    })

    it('refuses any other namespace suffix (single namespace)', () => {
        expect(parseAccessToken('token:alice')).toBeNull()
    })

    it('rejects empty namespace', () => {
        expect(parseAccessToken('token:')).toBeNull()
    })

    it('rejects missing base token', () => {
        expect(parseAccessToken(':alice')).toBeNull()
    })

    it('rejects whitespace inside namespace', () => {
        expect(parseAccessToken('token: alice')).toBeNull()
    })
})
