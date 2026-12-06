import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as agentAvailability from './agentAvailability'
import {
    _resetAgentQuotasCacheForTests,
    _setClaudeStatusProbeForTests,
    extractClaudeUsageBuckets,
    getAgentQuotasResponse,
    parseClaudeQuotaControlLine,
    probeClaudeQuota,
    recordClaudeRateLimitEvent,
    roundResetToMinute
} from './agentQuotas'

describe('agentQuotas parsers and probes', () => {
    beforeEach(() => {
        _resetAgentQuotasCacheForTests()
        vi.restoreAllMocks()
    })

    it('parses Claude control_response lines for initialize and get_status', () => {
        const target = {
            account: null as Record<string, unknown> | null,
            statusRows: new Map<string, string>()
        }

        const initStep = parseClaudeQuotaControlLine(JSON.stringify({
            type: 'control_response',
            response: {
                subtype: 'success',
                request_id: 'hapi-claude-quota-init',
                response: {
                    account: {
                        email: 'dev@example.com',
                        subscriptionType: 'Claude Max'
                    }
                }
            }
        }), target)
        expect(initStep).toEqual({ initDone: true, statusDone: false, usageDone: false })
        expect(target.account).toEqual({
            email: 'dev@example.com',
            subscriptionType: 'Claude Max'
        })

        const statusStep = parseClaudeQuotaControlLine(JSON.stringify({
            type: 'control_response',
            response: {
                subtype: 'success',
                request_id: 'hapi-claude-quota-status',
                response: {
                    sections: [
                        {
                            title: '',
                            rows: [
                                { label: 'Auth token', value: 'apiKeyHelper' },
                                { label: 'Anthropic base URL', value: 'https://any.s6o.org' }
                            ]
                        }
                    ]
                }
            }
        }), target)
        expect(statusStep).toEqual({ initDone: false, statusDone: true, usageDone: false })
        expect(Object.fromEntries(target.statusRows.entries())).toEqual({
            'Auth token': 'apiKeyHelper',
            'Anthropic base URL': 'https://any.s6o.org'
        })
    })

    it('parses Claude get_usage control_response and tolerates CLIs that reject it', () => {
        const target = {
            account: null as Record<string, unknown> | null,
            statusRows: new Map<string, string>(),
            rateLimits: undefined as Record<string, unknown> | null | undefined
        }
        const rateLimits = {
            five_hour: { utilization: 2, resets_at: '2026-11-16T18:49:59.838188+00:00' },
            seven_day: { utilization: 0, resets_at: '2026-11-19T15:59:59.838209+00:00' },
            seven_day_opus: null
        }

        const usageStep = parseClaudeQuotaControlLine(JSON.stringify({
            type: 'control_response',
            response: {
                subtype: 'success',
                request_id: 'hapi-claude-quota-usage',
                response: { subscription_type: 'pro', rate_limits_available: true, rate_limits: rateLimits }
            }
        }), target)
        expect(usageStep).toEqual({ initDone: false, statusDone: false, usageDone: true })
        expect(target.rateLimits).toEqual(rateLimits)

        const errorStep = parseClaudeQuotaControlLine(JSON.stringify({
            type: 'control_response',
            response: {
                subtype: 'error',
                request_id: 'hapi-claude-quota-usage',
                error: 'Unsupported control request subtype: get_usage'
            }
        }), target)
        expect(errorStep).toEqual({ initDone: false, statusDone: false, usageDone: true })
        expect(target.rateLimits).toBeNull()
    })

    it('rounds reset times to the full minute in both directions (SOF-101)', () => {
        expect(roundResetToMinute(Date.parse('2026-12-06T14:49:59.794Z'))).toBe(Date.parse('2026-12-06T14:50:00Z'))
        expect(roundResetToMinute(Date.parse('2026-12-08T19:00:01.369Z'))).toBe(Date.parse('2026-12-08T19:00:00Z'))
        expect(roundResetToMinute(Date.parse('2026-12-06T14:50:00Z'))).toBe(Date.parse('2026-12-06T14:50:00Z'))
    })

    it('extracts Claude 5h and weekly buckets from get_usage rate limits', () => {
        expect(extractClaudeUsageBuckets({
            five_hour: { utilization: 37.5, resets_at: '2026-11-16T18:49:59.838Z' },
            seven_day: { utilization: 120, resets_at: null },
            seven_day_opus: { utilization: 50, resets_at: null },
            extra_usage: { is_enabled: false, utilization: null }
        })).toEqual([
            {
                id: 'claude-five_hour',
                label: '5h window',
                group: null,
                window: '5h',
                usedPercent: 37.5,
                remainingPercent: 62.5,
                // Rounded to the full minute like claude.ai shows it (SOF-101).
                resetsAt: Date.parse('2026-11-16T18:50:00Z')
            },
            {
                id: 'claude-seven_day',
                label: 'Weekly (7d)',
                group: null,
                window: 'weekly',
                usedPercent: 100,
                remainingPercent: 0,
                resetsAt: null
            }
        ])
        expect(extractClaudeUsageBuckets(null)).toEqual([])
        expect(extractClaudeUsageBuckets({ five_hour: { utilization: 0, resets_at: '2026-12-06T19:50:00.368926+00:00' } })[0]?.resetsAt)
            .toBe(Date.parse('2026-12-06T19:50:00Z'))
        expect(extractClaudeUsageBuckets({ five_hour: { utilization: null, resets_at: null }, seven_day: null })).toEqual([])
    })

    it('prefers get_usage windows over live rate_limit_event observations and keeps the rest', async () => {
        const hapiHome = mkdtempSync(join(tmpdir(), 'hapi-usage-probe-'))
        try {
            const env = { HAPI_HOME: hapiHome }
            const resetSec = Math.floor(Date.now() / 1000) + 3600
            recordClaudeRateLimitEvent({
                status: 'allowed_warning',
                rateLimitType: 'five_hour',
                utilization: 0.85,
                resetsAt: resetSec
            }, env, 'userA@example.com')
            recordClaudeRateLimitEvent({
                status: 'allowed_warning',
                rateLimitType: 'seven_day_opus',
                utilization: 0.5,
                resetsAt: resetSec
            }, env, 'userA@example.com')

            vi.spyOn(agentAvailability, 'getAgentAvailability').mockImplementation((agent) => ({
                agent,
                available: agent === 'claude'
            }))
            _setClaudeStatusProbeForTests(async () => ({
                account: { email: 'userA@example.com', subscriptionType: 'Claude Pro' },
                statusRows: new Map([['Email', 'userA@example.com']]),
                rateLimits: {
                    five_hour: { utilization: 12, resets_at: '2026-11-16T18:00:00Z' },
                    seven_day: { utilization: 40, resets_at: '2026-11-19T16:00:00Z' }
                }
            }))

            const claude = await probeClaudeQuota(env)
            expect(claude.status).toBe('ok')
            expect(claude.note).toBeNull()
            expect(claude.buckets.map((bucket) => [bucket.id, bucket.usedPercent])).toEqual([
                ['claude-five_hour', 12],
                ['claude-seven_day', 40],
                ['claude-seven_day_opus', 50]
            ])
        } finally {
            rmSync(hapiHome, { recursive: true, force: true })
        }
    })

    it('returns unavailable when CLI is not installed and caches getAgentQuotasResponse until invalidated', async () => {
        const availabilitySpy = vi.spyOn(agentAvailability, 'getAgentAvailability').mockImplementation((agent) => ({
            agent,
            available: false
        }))

        recordClaudeRateLimitEvent({
            status: 'allowed',
            rateLimitType: 'five_hour',
            utilization: 0.35,
            resetsAt: Math.floor(Date.now() / 1000) + 3600
        })

        const first = await getAgentQuotasResponse({ env: {} })
        expect(first.accounts.map((a) => a.status)).toEqual(['unavailable'])
        expect(availabilitySpy).toHaveBeenCalledTimes(1)

        const second = await getAgentQuotasResponse({ env: {} })
        expect(second.fetchedAt).toBe(first.fetchedAt)
        expect(availabilitySpy).toHaveBeenCalledTimes(1)

        const third = await getAgentQuotasResponse({ env: {}, refresh: true })
        expect(availabilitySpy).toHaveBeenCalledTimes(2)
        expect(third.accounts).toHaveLength(1)
    })

    it('shares live quota observations across process boundaries, isolates session credentials, and binds to the producing session account across switches', async () => {
        const hapiHome = mkdtempSync(join(tmpdir(), 'hapi-live-quotas-'))
        try {
            const runnerEnv = { HOME: hapiHome, HAPI_HOME: hapiHome }
            const resetSec = Math.floor(Date.now() / 1000) + 3600

            // Write HOME/.claude.json for userA while HAPI_HOME is also configured
            writeFileSync(
                join(hapiHome, '.claude.json'),
                JSON.stringify({ oauthAccount: { emailAddress: 'userA@example.com' } }),
                'utf8'
            )

            // 1. Separate OS child process (default credentials) records a five_hour observation via SDKToLogConverter
            const childScript = `
                import { SDKToLogConverter } from './src/claude/utils/sdkToLogConverter.ts';
                const converter = new SDKToLogConverter({
                    sessionId: 'session-a',
                    cwd: process.cwd()
                });
                converter.convert({
                    type: 'rate_limit_event',
                    rate_limit_info: {
                        status: 'allowed',
                        rateLimitType: 'five_hour',
                        utilization: 0.4,
                        resetsAt: ${resetSec}
                    }
                });
            `
            const childRes = spawnSync('bun', ['-e', childScript], {
                cwd: process.cwd(),
                env: {
                    PATH: process.env.PATH,
                    HOME: hapiHome,
                    HAPI_HOME: hapiHome
                },
                encoding: 'utf8'
            })
            expect(childRes.status).toBe(0)

            // 2. Separate OS child process with its own CLAUDE_CODE_OAUTH_TOKEN records a conflicting observation
            const tokenChildScript = `
                import { recordClaudeRateLimitEvent } from './src/agent/agentQuotas.ts';
                recordClaudeRateLimitEvent({
                    status: 'allowed',
                    rateLimitType: 'five_hour',
                    utilization: 0.95,
                    resetsAt: ${resetSec}
                });
            `
            const tokenChildRes = spawnSync('bun', ['-e', tokenChildScript], {
                cwd: process.cwd(),
                env: {
                    PATH: process.env.PATH,
                    HOME: hapiHome,
                    HAPI_HOME: hapiHome,
                    CLAUDE_CODE_OAUTH_TOKEN: 'session-specific-oauth-token-b'
                },
                encoding: 'utf8'
            })
            expect(tokenChildRes.status).toBe(0)

            // Simulate separate runner process (clear module-local memory)
            _resetAgentQuotasCacheForTests()
            vi.spyOn(agentAvailability, 'getAgentAvailability').mockImplementation((agent) => ({
                agent,
                available: agent === 'claude'
            }))
            _setClaudeStatusProbeForTests(async () => ({
                account: { email: 'userA@example.com', subscriptionType: 'Claude Max' },
                statusRows: new Map([
                    ['Email', 'userA@example.com'],
                    ['Login method', 'Claude Max Account']
                ])
            }))

            const first = await getAgentQuotasResponse({ env: runnerEnv })
            const claudeFirst = first.accounts.find((a) => a.agent === 'claude')
            expect(claudeFirst?.status).toBe('ok')
            expect(claudeFirst?.accountLabel).toBe('userA@example.com')
            // Must return the 40% observation for userA, NOT the 95% observation from session B's token
            expect(claudeFirst?.buckets).toHaveLength(1)
            expect(claudeFirst?.buckets[0]?.usedPercent).toBe(40)
            expect(claudeFirst?.buckets[0]?.remainingPercent).toBe(60)

            // 3. Switch machine default Claude account to userB@example.com while a userA session is still running
            const lateSessionAScript = `
                import { writeFileSync } from 'node:fs';
                import { join } from 'node:path';
                import { SDKToLogConverter } from './src/claude/utils/sdkToLogConverter.ts';
                // Session A starts while HOME/.claude.json is still userA@example.com
                const converterA = new SDKToLogConverter({
                    sessionId: 'session-a-long-running',
                    cwd: process.cwd()
                });
                // Host config then switches to userB@example.com
                writeFileSync(
                    join(process.env.HOME, '.claude.json'),
                    JSON.stringify({ oauthAccount: { emailAddress: 'userB@example.com' } }),
                    'utf8'
                );
                // Session A emits a new event after the switch; it must stay bound to userA
                converterA.convert({
                    type: 'rate_limit_event',
                    rate_limit_info: {
                        status: 'allowed',
                        rateLimitType: 'five_hour',
                        utilization: 0.75,
                        resetsAt: ${resetSec}
                    }
                });
            `
            _resetAgentQuotasCacheForTests()
            vi.spyOn(agentAvailability, 'getAgentAvailability').mockImplementation((agent) => ({
                agent,
                available: agent === 'claude'
            }))
            _setClaudeStatusProbeForTests(async () => ({
                account: { email: 'userB@example.com', subscriptionType: 'Claude Pro' },
                statusRows: new Map([
                    ['Email', 'userB@example.com'],
                    ['Login method', 'Claude Pro Account']
                ])
            }))

            // Runner probes userB first
            const beforeLateEvent = await probeClaudeQuota(runnerEnv)
            expect(beforeLateEvent.accountLabel).toBe('userB@example.com')
            expect(beforeLateEvent.buckets).toEqual([])

            // Then the still-running userA session emits its late event after runner probed userB
            const lateRes = spawnSync('bun', ['-e', lateSessionAScript], {
                cwd: process.cwd(),
                env: {
                    PATH: process.env.PATH,
                    HOME: hapiHome,
                    HAPI_HOME: hapiHome
                },
                encoding: 'utf8'
            })
            expect(lateRes.status).toBe(0)

            // Probing userB still must NOT inherit session A's late event
            const afterLateEventB = await probeClaudeQuota(runnerEnv)
            expect(afterLateEventB.accountLabel).toBe('userB@example.com')
            expect(afterLateEventB.buckets).toEqual([])

            // Probing userA sees the updated 75% bucket
            _setClaudeStatusProbeForTests(async () => ({
                account: { email: 'userA@example.com', subscriptionType: 'Claude Max' },
                statusRows: new Map([
                    ['Email', 'userA@example.com'],
                    ['Login method', 'Claude Max Account']
                ])
            }))
            const afterLateEventA = await probeClaudeQuota(runnerEnv)
            expect(afterLateEventA.accountLabel).toBe('userA@example.com')
            expect(afterLateEventA.buckets).toHaveLength(1)
            expect(afterLateEventA.buckets[0]?.usedPercent).toBe(75)
        } finally {
            rmSync(hapiHome, { recursive: true, force: true })
        }
    })

    it('preserves concurrent live quota writes across simultaneous OS processes', async () => {
        const hapiHome = mkdtempSync(join(tmpdir(), 'hapi-concurrent-quotas-'))
        try {
            const env = { HAPI_HOME: hapiHome }
            const resetSec = Math.floor(Date.now() / 1000) + 3600

            const runChildProcess = (script: string): Promise<void> =>
                new Promise((resolve, reject) => {
                    const child = spawn('bun', ['-e', script], {
                        cwd: process.cwd(),
                        env: {
                            PATH: process.env.PATH,
                            HOME: hapiHome,
                            HAPI_HOME: hapiHome
                        },
                        stdio: 'ignore'
                    })
                    child.on('error', reject)
                    child.on('close', (code) => {
                        if (code === 0) resolve()
                        else reject(new Error(`Child exited with code ${code}`))
                    })
                })

            await Promise.all([
                runChildProcess(`
                    import { recordClaudeRateLimitEvent } from './src/agent/agentQuotas.ts';
                    recordClaudeRateLimitEvent({
                        status: 'allowed',
                        rateLimitType: 'five_hour',
                        utilization: 0.25,
                        resetsAt: ${resetSec}
                    }, process.env, 'userA@example.com');
                `),
                runChildProcess(`
                    import { recordClaudeRateLimitEvent } from './src/agent/agentQuotas.ts';
                    recordClaudeRateLimitEvent({
                        status: 'allowed',
                        rateLimitType: 'seven_day',
                        utilization: 0.5,
                        resetsAt: ${resetSec + 86400}
                    }, process.env, 'userA@example.com');
                `)
            ])

            _resetAgentQuotasCacheForTests()
            vi.spyOn(agentAvailability, 'getAgentAvailability').mockImplementation((agent) => ({
                agent,
                available: agent === 'claude'
            }))
            _setClaudeStatusProbeForTests(async () => ({
                account: { email: 'userA@example.com', subscriptionType: 'Claude Max' },
                statusRows: new Map([['Email', 'userA@example.com']])
            }))

            const claude = await probeClaudeQuota(env)
            expect(claude.buckets.map((b) => ({ id: b.id, usedPercent: b.usedPercent }))).toEqual([
                { id: 'claude-five_hour', usedPercent: 25 },
                { id: 'claude-seven_day', usedPercent: 50 }
            ])
        } finally {
            rmSync(hapiHome, { recursive: true, force: true })
        }
    })

    it('marks Claude window as exhausted when a rejected rate_limit_event omits utilization after a warning', async () => {
        const hapiHome = mkdtempSync(join(tmpdir(), 'hapi-rejected-quota-'))
        try {
            const env = { HAPI_HOME: hapiHome }
            const resetSec = Math.floor(Date.now() / 1000) + 3600

            recordClaudeRateLimitEvent({
                status: 'allowed_warning',
                rateLimitType: 'five_hour',
                utilization: 0.85,
                resetsAt: resetSec
            }, env, 'userA@example.com')

            recordClaudeRateLimitEvent({
                status: 'rejected',
                rateLimitType: 'five_hour',
                resetsAt: resetSec
            }, env, 'userA@example.com')

            _resetAgentQuotasCacheForTests()
            vi.spyOn(agentAvailability, 'getAgentAvailability').mockImplementation((agent) => ({
                agent,
                available: agent === 'claude'
            }))
            _setClaudeStatusProbeForTests(async () => ({
                account: { email: 'userA@example.com', subscriptionType: 'Claude Max' },
                statusRows: new Map([['Email', 'userA@example.com']])
            }))

            const claude = await probeClaudeQuota(env)
            expect(claude.buckets).toEqual([
                {
                    id: 'claude-five_hour',
                    label: '5h window',
                    group: null,
                    window: '5h',
                    usedPercent: 100,
                    remainingPercent: 0,
                    resetsAt: roundResetToMinute(resetSec * 1000)
                }
            ])
        } finally {
            rmSync(hapiHome, { recursive: true, force: true })
        }
    })

    it('preserves credential isolation across two distinct OAuth tokens when initialize returns only tokenSource through getAccountIdentity and updateAccountIdentity', async () => {
        const hapiHome = mkdtempSync(join(tmpdir(), 'hapi-token-source-isolation-'))
        try {
            const resetSec = Math.floor(Date.now() / 1000) + 3600

            const runTokenSession = (token: string, utilization: number) => {
                const script = `
                    import { Writable } from 'node:stream';
                    import { Query } from './src/claude/sdk/query.ts';
                    import { SDKToLogConverter } from './src/claude/utils/sdkToLogConverter.ts';

                    const converter = new SDKToLogConverter({
                        sessionId: 'session-${utilization}',
                        cwd: process.cwd()
                    });
                    const fakeQuery = Object.create(Query.prototype);
                    fakeQuery.childStdin = new Writable({ write(_chunk, _enc, cb) { cb(); } });
                    fakeQuery.request = async () => ({
                        response: {
                            account: {
                                tokenSource: 'CLAUDE_CODE_OAUTH_TOKEN',
                                apiProvider: 'firstParty'
                            }
                        }
                    });
                    const identity = await fakeQuery.getAccountIdentity();
                    converter.updateAccountIdentity(identity);
                    converter.convert({
                        type: 'rate_limit_event',
                        rate_limit_info: {
                            status: 'allowed',
                            rateLimitType: 'five_hour',
                            utilization: ${utilization},
                            resetsAt: ${resetSec}
                        }
                    });
                `
                return spawnSync('bun', ['-e', script], {
                    cwd: process.cwd(),
                    env: {
                        PATH: process.env.PATH,
                        HOME: hapiHome,
                        HAPI_HOME: hapiHome,
                        CLAUDE_CODE_OAUTH_TOKEN: token
                    },
                    encoding: 'utf8'
                })
            }

            expect(runTokenSession('oauth-token-alpha', 0.3).status).toBe(0)
            expect(runTokenSession('oauth-token-beta', 0.85).status).toBe(0)

            _resetAgentQuotasCacheForTests()
            vi.spyOn(agentAvailability, 'getAgentAvailability').mockImplementation((agent) => ({
                agent,
                available: agent === 'claude'
            }))
            _setClaudeStatusProbeForTests(async () => ({
                account: {
                    tokenSource: 'CLAUDE_CODE_OAUTH_TOKEN',
                    subscriptionType: 'Claude Max'
                },
                statusRows: new Map([
                    ['Login method', 'Claude Max Account'],
                    ['Auth token', 'CLAUDE_CODE_OAUTH_TOKEN']
                ])
            }))

            const alphaQuota = await probeClaudeQuota({
                HOME: hapiHome,
                HAPI_HOME: hapiHome,
                CLAUDE_CODE_OAUTH_TOKEN: 'oauth-token-alpha'
            })
            expect(alphaQuota.buckets).toHaveLength(1)
            expect(alphaQuota.buckets[0]?.usedPercent).toBe(30)

            const betaQuota = await probeClaudeQuota({
                HOME: hapiHome,
                HAPI_HOME: hapiHome,
                CLAUDE_CODE_OAUTH_TOKEN: 'oauth-token-beta'
            })
            expect(betaQuota.buckets).toHaveLength(1)
            expect(betaQuota.buckets[0]?.usedPercent).toBe(85)

            const gammaQuota = await probeClaudeQuota({
                HOME: hapiHome,
                HAPI_HOME: hapiHome,
                CLAUDE_CODE_OAUTH_TOKEN: 'oauth-token-gamma'
            })
            expect(gammaQuota.buckets).toEqual([])
        } finally {
            rmSync(hapiHome, { recursive: true, force: true })
        }
    })

})
