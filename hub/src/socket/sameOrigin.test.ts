import { describe, expect, it } from 'bun:test'
import { isSameOrigin } from './server'

describe('isSameOrigin', () => {
    it('accepts the hub UI opened under any address that reaches the hub', () => {
        expect(isSameOrigin('http://127.0.0.1:3007', '127.0.0.1:3007')).toBe(true)
        expect(isSameOrigin('https://hapi-dev.example.org', 'hapi-dev.example.org')).toBe(true)
        expect(isSameOrigin('https://HAPI.example.org', 'hapi.example.org')).toBe(true)
    })

    it('rejects foreign pages and missing hosts', () => {
        expect(isSameOrigin('https://evil.example', 'hapi.example.org')).toBe(false)
        expect(isSameOrigin('http://127.0.0.1:3006', '127.0.0.1:3007')).toBe(false)
        expect(isSameOrigin('https://hapi.example.org', null)).toBe(false)
        expect(isSameOrigin('null', 'hapi.example.org')).toBe(false)
    })
})
