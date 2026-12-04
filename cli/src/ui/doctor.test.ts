import { describe, expect, it } from 'vitest'
import { redactSettingsForDisplay } from './doctor'

describe('redactSettingsForDisplay', () => {
    it('redacts tokens and extra headers from diagnostic output', () => {
        const displaySettings = redactSettingsForDisplay({
            apiUrl: 'https://hapi.example.com',
            cliApiToken: 'cli-secret',
            extraHeaders: {
                'CF-Access-Client-Id': 'client-id',
                'CF-Access-Client-Secret': 'client-secret'
            }
        })

        expect(displaySettings).toEqual({
            apiUrl: 'https://hapi.example.com',
            cliApiToken: '***',
            extraHeaders: '***'
        })
        expect(JSON.stringify(displaySettings)).not.toContain('cli-secret')
        expect(JSON.stringify(displaySettings)).not.toContain('client-secret')
    })

    it('masks every field named like token/secret/key/password/privatekey at any depth, case-insensitively', () => {
        const displaySettings = redactSettingsForDisplay({
            machineId: 'm-1',
            accessTOKEN: 't1',
            refreshToken: 't2',
            clientSecret: 's1',
            apiKey: 'k1',
            KEY: 'k2',
            Password: 'p1',
            privateKey: 'pk1',
            nested: {
                PrivateKeyPem: 'pk2',
                deeper: [{ webhookSecret: 's2', name: 'keep-me' }],
                url: 'https://example.com'
            },
            emptyToken: '',
            unsetKey: undefined
        })

        expect(displaySettings).toEqual({
            machineId: 'm-1',
            accessTOKEN: '***',
            refreshToken: '***',
            clientSecret: '***',
            apiKey: '***',
            KEY: '***',
            Password: '***',
            privateKey: '***',
            nested: {
                PrivateKeyPem: '***',
                deeper: [{ webhookSecret: '***', name: 'keep-me' }],
                url: 'https://example.com'
            },
            emptyToken: '',
            unsetKey: undefined
        })
        for (const secret of ['t1', 't2', 's1', 'k1', 'k2', 'p1', 'pk1', 'pk2', 's2']) {
            expect(JSON.stringify(displaySettings)).not.toContain(`"${secret}"`)
        }
    })

    it('masks a whole object stored under a secret-like name', () => {
        expect(redactSettingsForDisplay({ providerKeys: { openai: 'sk-1' } })).toEqual({ providerKeys: '***' })
    })
})
