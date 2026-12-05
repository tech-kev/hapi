import { describe, expect, it } from 'vitest'
import { parseSetupArgs } from './setup'

describe('parseSetupArgs', () => {
    it('defaults to the interactive mode', () => {
        expect(parseSetupArgs([])).toEqual({ help: false, resetPassword: false, passwordStdin: false, disable2fa: false, removePasskeys: false })
    })

    it('reads the non-interactive form', () => {
        expect(parseSetupArgs(['--username', 'dev', '--password-stdin'])).toEqual({
            help: false, resetPassword: false, passwordStdin: true, username: 'dev', disable2fa: false, removePasskeys: false
        })
        expect(parseSetupArgs(['--username=dev', '--password-stdin']).username).toBe('dev')
    })

    it('reads --reset-password and --help', () => {
        expect(parseSetupArgs(['--reset-password']).resetPassword).toBe(true)
        expect(parseSetupArgs(['-h']).help).toBe(true)
    })

    it('reads the emergency resets for second factors', () => {
        expect(parseSetupArgs(['--disable-2fa', '--remove-passkeys'])).toMatchObject({ disable2fa: true, removePasskeys: true })
    })

    it('rejects unknown options and a missing username value', () => {
        expect(() => parseSetupArgs(['--password', 'x'])).toThrow('Unknown option')
        expect(() => parseSetupArgs(['--username'])).toThrow('--username needs a value')
    })
})
