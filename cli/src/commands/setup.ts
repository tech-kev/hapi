import chalk from 'chalk'
import type { CommandDefinition } from './types'

const MIN_PASSWORD_LENGTH = 12

type SetupArgs = {
    help: boolean
    resetPassword: boolean
    username?: string
    passwordStdin: boolean
    disable2fa: boolean
    removePasskeys: boolean
}

export function parseSetupArgs(args: string[]): SetupArgs {
    const result: SetupArgs = { help: false, resetPassword: false, passwordStdin: false, disable2fa: false, removePasskeys: false }
    for (let i = 0; i < args.length; i++) {
        const arg = args[i]
        if (arg === '-h' || arg === '--help') {
            result.help = true
        } else if (arg === '--reset-password') {
            result.resetPassword = true
        } else if (arg === '--password-stdin') {
            result.passwordStdin = true
        } else if (arg === '--disable-2fa') {
            result.disable2fa = true
        } else if (arg === '--remove-passkeys') {
            result.removePasskeys = true
        } else if (arg === '--username') {
            const value = args[i + 1]
            if (!value || value.startsWith('--')) throw new Error('--username needs a value')
            result.username = value
            i++
        } else if (arg.startsWith('--username=')) {
            result.username = arg.slice('--username='.length)
        } else {
            throw new Error(`Unknown option: ${arg}`)
        }
    }
    return result
}

function showHelp(): void {
    console.log(`${chalk.bold('hapi setup')} - Create or change the hub's admin account

${chalk.bold('Usage:')}
  hapi setup                                     Interactive (username, password twice)
  hapi setup --reset-password                    Keep the username, set a new password
  hapi setup --username <name> --password-stdin  Non-interactive (password from stdin)
  hapi setup --disable-2fa                       Turn two-factor (TOTP) off, e.g. phone lost
  hapi setup --remove-passkeys                   Remove every passkey

${chalk.bold('Emergency access:')} --disable-2fa and --remove-passkeys can be combined
and do not touch the password. They sign out every web and app session.

Works on the database in HAPI_HOME (default ~/.hapi), also while the hub is
stopped. Run it as the user the hub runs as, with the hub's environment.
Passwords need at least ${MIN_PASSWORD_LENGTH} characters. Changing the
password signs out every web and app session.`)
}

async function readLine(prompt: string): Promise<string> {
    process.stdout.write(prompt)
    return await new Promise<string>((resolve, reject) => {
        let buffer = ''
        const onData = (chunk: Buffer) => {
            buffer += chunk.toString('utf8')
            const newline = buffer.indexOf('\n')
            if (newline !== -1) {
                cleanup()
                resolve(buffer.slice(0, newline).replace(/\r$/, ''))
            }
        }
        const onEnd = () => { cleanup(); resolve(buffer.replace(/\r?\n$/, '')) }
        const onError = (error: Error) => { cleanup(); reject(error) }
        const cleanup = () => {
            process.stdin.off('data', onData)
            process.stdin.off('end', onEnd)
            process.stdin.off('error', onError)
            process.stdin.pause()
        }
        process.stdin.on('data', onData)
        process.stdin.once('end', onEnd)
        process.stdin.once('error', onError)
        process.stdin.resume()
    })
}

/** Prompt without echo (TTY only). */
async function readHidden(prompt: string): Promise<string> {
    const stdin = process.stdin
    if (!stdin.isTTY) {
        throw new Error('Hidden password input needs a terminal; use --password-stdin for scripts.')
    }
    process.stdout.write(prompt)
    return await new Promise<string>((resolve, reject) => {
        let value = ''
        stdin.setRawMode(true)
        stdin.resume()
        const finish = (error?: Error) => {
            stdin.off('data', onData)
            stdin.setRawMode(false)
            stdin.pause()
            process.stdout.write('\n')
            if (error) reject(error)
            else resolve(value)
        }
        const onData = (chunk: Buffer) => {
            for (const char of chunk.toString('utf8')) {
                if (char === '\r' || char === '\n') {
                    finish()
                    return
                }
                if (char === '\u0003') {
                    finish(new Error('Aborted'))
                    return
                }
                if (char === '\u007f' || char === '\b') {
                    value = value.slice(0, -1)
                } else if (char >= ' ') {
                    value += char
                }
            }
        }
        stdin.on('data', onData)
    })
}

async function readPasswordFromStdin(): Promise<string> {
    const chunks: Buffer[] = []
    for await (const chunk of process.stdin) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    }
    // First line only; a trailing newline from `echo` / here-strings is not part of the password.
    return Buffer.concat(chunks).toString('utf8').split(/\r?\n/)[0] ?? ''
}

async function promptNewPassword(): Promise<string> {
    for (let attempt = 0; attempt < 3; attempt++) {
        const first = await readHidden('Password (min. 12 characters): ')
        if (first.length < MIN_PASSWORD_LENGTH) {
            console.error(chalk.red(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`))
            continue
        }
        const second = await readHidden('Repeat password: ')
        if (first !== second) {
            console.error(chalk.red('Passwords do not match.'))
            continue
        }
        return first
    }
    throw new Error('No valid password entered.')
}

export async function runSetup(args: string[]): Promise<void> {
    const parsed = parseSetupArgs(args)
    if (parsed.help) {
        showHelp()
        return
    }
    const { readAdminAccountStatus, writeAdminAccount, resetSecondFactors } = await import('hapi-hub/adminSetup')
    const status = readAdminAccountStatus()

    if (parsed.disable2fa || parsed.removePasskeys) {
        if (parsed.resetPassword || parsed.passwordStdin || parsed.username) {
            throw new Error('--disable-2fa and --remove-passkeys cannot be combined with password options.')
        }
        const reset = resetSecondFactors({ totp: parsed.disable2fa, passkeys: parsed.removePasskeys })
        if (parsed.disable2fa) {
            console.log(reset.totpDisabled ? chalk.green('Two-factor authentication turned off.') : 'Two-factor authentication was not on.')
        }
        if (parsed.removePasskeys) {
            console.log(reset.passkeysRemoved > 0 ? chalk.green(`Removed ${reset.passkeysRemoved} passkey(s).`) : 'No passkeys were registered.')
        }
        if (reset.totpDisabled || reset.passkeysRemoved > 0) {
            console.log('All web and app sessions have been signed out.')
        }
        return
    }

    let username: string
    let password: string
    if (parsed.passwordStdin) {
        username = parsed.username ?? status.username ?? ''
        if (!username) throw new Error('--password-stdin needs --username when no account exists yet.')
        if (parsed.resetPassword && status.username && username !== status.username) {
            throw new Error(`--reset-password keeps the username (${status.username}).`)
        }
        password = await readPasswordFromStdin()
    } else if (parsed.resetPassword) {
        if (!status.username) throw new Error('No admin account exists yet; run `hapi setup` first.')
        username = status.username
        console.log(`New password for ${chalk.bold(username)} (${status.dbPath})`)
        password = await promptNewPassword()
    } else {
        console.log(`Admin account for the hub database ${status.dbPath}`)
        if (status.username) {
            console.log(chalk.yellow(`An account exists (${status.username}). Continuing replaces it and signs out all clients.`))
        }
        const suggested = parsed.username ?? status.username ?? 'admin'
        const entered = (await readLine(`Username [${suggested}]: `)).trim()
        username = entered || suggested
        password = await promptNewPassword()
    }

    const result = await writeAdminAccount({ username, password })
    console.log(chalk.green(`${result.replaced ? 'Updated' : 'Created'} admin account "${result.username}".`))
    if (result.replaced) {
        console.log('All web and app sessions have been signed out.')
    }
    if (result.totpEnabled) {
        console.log('Two-factor authentication stays on; turn it off with `hapi setup --disable-2fa`.')
    }
}

export const setupCommand: CommandDefinition = {
    name: 'setup',
    requiresRuntimeAssets: false,
    run: async ({ commandArgs }) => {
        try {
            await runSetup(commandArgs)
        } catch (error) {
            console.error(chalk.red('Error:'), error instanceof Error ? error.message : 'Unknown error')
            process.exit(1)
        }
    }
}
