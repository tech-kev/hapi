import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { ScheduledStop, ScheduledStopTrigger } from '@hapi/protocol/schemas'
import type { ApiClient } from '@/api/client'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { selectComposerQuotaBuckets } from '@/components/AssistantChat/AgentQuotaStatus'
import {
    parseCustomDelay,
    parsePreset,
    validateSpecificDatetime
} from '@/components/AssistantChat/ScheduleTimePicker'
import { queryKeys } from '@/lib/query-keys'
import { requestFailureMessage } from '@/lib/requestFailure'
import { useTranslation } from '@/lib/use-translation'

const PRESETS = ['+5m', '+30m', '+1h', '+4h'] as const
type QuotaWindow = '5h' | 'weekly'
type QuotaMode = 'used' | 'remaining'

/** A whole percentage from 1 to 99, or null. */
export function parseStopPercent(value: string): number | null {
    const trimmed = value.trim()
    if (!/^\d{1,2}$/.test(trimmed)) return null
    const percent = Number(trimmed)
    return percent >= 1 && percent <= 99 ? percent : null
}

/** Whether a quota condition already holds for a usage (mirrors the hub). */
export function stopQuotaConditionMet(mode: QuotaMode, percent: number, usedPercent: number): boolean {
    return mode === 'used' ? usedPercent >= percent : 100 - usedPercent <= percent
}

function datetimeLocal(ms: number): string {
    const date = new Date(ms)
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

const fieldClass = 'rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] px-2 py-1.5 text-sm text-[var(--app-fg)] focus:outline-none focus:ring-1 focus:ring-[var(--app-link)]'
const tabClass = (active: boolean) => `flex-1 rounded-md px-2 py-1 text-xs font-medium transition-colors ${active
    ? 'bg-[var(--app-secondary-bg)] text-[var(--app-fg)]'
    : 'text-[var(--app-hint)] hover:text-[var(--app-fg)]'}`

type ScheduleStopDialogProps = {
    isOpen: boolean
    onClose: () => void
    api: ApiClient | null
    /** The session's machine and agent, for the current usage of the plan windows. */
    machineId: string | null
    agentFlavor: string | null
    scheduledStop: ScheduledStop | null
    onSchedule: (trigger: ScheduledStopTrigger) => Promise<void>
    onCancelStop: () => Promise<void>
}

/**
 * „Stopp planen“ (SOF-103): wie „Senden planen“, nur fürs Stoppen. Zu einer
 * Zeit (relativ oder fest) oder sobald ein Plan-Limit eine Grenze erreicht.
 */
export function ScheduleStopDialog(props: ScheduleStopDialogProps) {
    const { t } = useTranslation()
    const { isOpen, onClose, api, machineId, agentFlavor, scheduledStop, onSchedule, onCancelStop } = props
    const [tab, setTab] = useState<'time' | 'limit'>('time')
    const [customAmount, setCustomAmount] = useState('')
    const [customUnit, setCustomUnit] = useState<'m' | 'h'>('m')
    const [specificValue, setSpecificValue] = useState('')
    const [quotaWindow, setQuotaWindow] = useState<QuotaWindow>('5h')
    const [mode, setMode] = useState<QuotaMode>('remaining')
    const [percentValue, setPercentValue] = useState('40')
    const [error, setError] = useState<string | null>(null)
    const [pending, setPending] = useState(false)

    // Opening shows what is armed, so it can be changed from there.
    useEffect(() => {
        if (!isOpen) return
        setError(null)
        setPending(false)
        const trigger = scheduledStop?.trigger
        if (trigger?.type === 'quota') {
            setTab('limit')
            setQuotaWindow(trigger.window)
            setMode(trigger.mode)
            setPercentValue(String(trigger.percent))
        } else {
            setTab('time')
            setSpecificValue(trigger?.type === 'time' ? datetimeLocal(trigger.at) : '')
        }
        // Only on opening: later SSE updates (a new reading) must not reset the form.
    }, [isOpen])

    const quotaQuery = useQuery({
        queryKey: queryKeys.machineAgentQuotas(machineId ?? ''),
        queryFn: async () => await api!.getMachineAgentQuotas(machineId!),
        enabled: isOpen && tab === 'limit' && Boolean(api) && Boolean(machineId),
        staleTime: 60_000,
        retry: false
    })
    const bucket = quotaQuery.isError
        ? null
        : selectComposerQuotaBuckets(quotaQuery.data, agentFlavor ?? 'claude').find((entry) => entry.window === quotaWindow) ?? null

    const customDelayMs = parseCustomDelay(customAmount, customUnit)
    const percent = parseStopPercent(percentValue)

    const submit = async (trigger: ScheduledStopTrigger) => {
        setPending(true)
        setError(null)
        try {
            await onSchedule(trigger)
            onClose()
        } catch (failure) {
            setError(requestFailureMessage(failure, t('scheduledStop.failed'), t))
        } finally {
            setPending(false)
        }
    }

    const submitSpecific = () => {
        if (!specificValue) return
        const at = new Date(specificValue).getTime()
        if (Number.isNaN(at)) return
        const invalid = validateSpecificDatetime(at, Date.now())
        if (invalid) {
            setError(t(invalid === 'scheduleErrorPast' ? 'composer.scheduleErrorPast' : 'composer.scheduleErrorTooFar'))
            return
        }
        void submit({ type: 'time', at: Math.max(at, Date.now() + 1_000) })
    }

    const submitLimit = () => {
        if (percent === null) {
            setError(t('scheduledStop.errorPercent'))
            return
        }
        void submit({ type: 'quota', window: quotaWindow, mode, percent })
    }

    const cancelStop = async () => {
        setPending(true)
        setError(null)
        try {
            await onCancelStop()
            onClose()
        } catch (failure) {
            setError(requestFailureMessage(failure, t('scheduledStop.cancelFailed'), t))
        } finally {
            setPending(false)
        }
    }

    const now = Date.now()

    return (
        <Dialog open={isOpen} onOpenChange={(open) => { if (!open) onClose() }}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle>{t('scheduledStop.title')}</DialogTitle>
                    <DialogDescription>{t('scheduledStop.description')}</DialogDescription>
                </DialogHeader>

                <div className="mt-3 flex gap-1" role="tablist">
                    <button type="button" role="tab" aria-selected={tab === 'time'} className={tabClass(tab === 'time')} onClick={() => { setTab('time'); setError(null) }}>
                        {t('scheduledStop.tabTime')}
                    </button>
                    <button type="button" role="tab" aria-selected={tab === 'limit'} className={tabClass(tab === 'limit')} onClick={() => { setTab('limit'); setError(null) }}>
                        {t('scheduledStop.tabLimit')}
                    </button>
                </div>

                {tab === 'time' ? (
                    <div className="mt-3 flex flex-col gap-3">
                        <div className="grid grid-cols-4 gap-1.5">
                            {PRESETS.map((preset) => (
                                <button
                                    key={preset}
                                    type="button"
                                    disabled={pending}
                                    onClick={() => void submit({ type: 'time', at: parsePreset(preset, Date.now()) })}
                                    className="rounded-lg border border-[var(--app-border)] px-2 py-2 text-sm font-medium text-[var(--app-fg)] transition-colors hover:border-[var(--app-link)] hover:bg-[var(--app-secondary-bg)] disabled:opacity-50"
                                >
                                    {preset}
                                </button>
                            ))}
                        </div>
                        <div className="flex items-center gap-1.5">
                            <input
                                type="number"
                                inputMode="decimal"
                                min={1}
                                aria-label={t('composer.scheduleCustomAmount')}
                                placeholder={t('composer.scheduleCustomAmount')}
                                value={customAmount}
                                onChange={(event) => setCustomAmount(event.target.value)}
                                className={`min-w-0 flex-1 ${fieldClass}`}
                            />
                            <select
                                aria-label={t('composer.scheduleCustomUnit')}
                                value={customUnit}
                                onChange={(event) => setCustomUnit(event.target.value as 'm' | 'h')}
                                className={fieldClass}
                            >
                                <option value="m">{t('composer.scheduleCustomMinutes')}</option>
                                <option value="h">{t('composer.scheduleCustomHours')}</option>
                            </select>
                            <Button
                                type="button"
                                size="sm"
                                disabled={pending || customDelayMs === null}
                                onClick={() => { if (customDelayMs !== null) void submit({ type: 'time', at: Date.now() + customDelayMs }) }}
                            >
                                {t('composer.scheduleCustomApply')}
                            </Button>
                        </div>
                        <div className="flex items-center gap-1.5">
                            <input
                                type="datetime-local"
                                aria-label={t('scheduledStop.specific')}
                                value={specificValue}
                                min={datetimeLocal(now + 60_000)}
                                max={datetimeLocal(now + 7 * 24 * 60 * 60 * 1000)}
                                onChange={(event) => { setSpecificValue(event.target.value); setError(null) }}
                                className={`min-w-0 flex-1 ${fieldClass}`}
                            />
                            <Button type="button" size="sm" disabled={pending || !specificValue} onClick={submitSpecific}>
                                {t('composer.scheduleCustomApply')}
                            </Button>
                        </div>
                    </div>
                ) : (
                    <div className="mt-3 flex flex-col gap-3">
                        <div className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2 text-sm">
                            <label htmlFor="scheduled-stop-window" className="text-[var(--app-hint)]">{t('scheduledStop.window')}</label>
                            <select id="scheduled-stop-window" value={quotaWindow} onChange={(event) => setQuotaWindow(event.target.value as QuotaWindow)} className={fieldClass}>
                                <option value="5h">{t('scheduledStop.window5h')}</option>
                                <option value="weekly">{t('scheduledStop.windowWeekly')}</option>
                            </select>
                            <label htmlFor="scheduled-stop-mode" className="text-[var(--app-hint)]">{t('scheduledStop.mode')}</label>
                            <select id="scheduled-stop-mode" value={mode} onChange={(event) => setMode(event.target.value as QuotaMode)} className={fieldClass}>
                                <option value="used">{t('scheduledStop.modeUsed')}</option>
                                <option value="remaining">{t('scheduledStop.modeRemaining')}</option>
                            </select>
                            <label htmlFor="scheduled-stop-percent" className="text-[var(--app-hint)]">{t('scheduledStop.percent')}</label>
                            <div className="flex items-center gap-1.5">
                                <input
                                    id="scheduled-stop-percent"
                                    type="number"
                                    inputMode="numeric"
                                    min={1}
                                    max={99}
                                    value={percentValue}
                                    onChange={(event) => { setPercentValue(event.target.value); setError(null) }}
                                    className={`w-20 ${fieldClass}`}
                                />
                                <span className="text-[var(--app-hint)]">%</span>
                            </div>
                        </div>
                        <p className="text-xs text-[var(--app-hint)]">
                            {bucket
                                ? t('scheduledStop.current', {
                                    used: String(Math.round(bucket.usedPercent)),
                                    left: String(Math.round(bucket.remainingPercent))
                                })
                                : t('scheduledStop.currentUnknown')}
                            {' '}
                            {t('scheduledStop.limitHint')}
                        </p>
                        {bucket && percent !== null && stopQuotaConditionMet(mode, percent, bucket.usedPercent) ? (
                            <p className="text-xs text-amber-500">{t('scheduledStop.limitAlreadyMet')}</p>
                        ) : null}
                        <Button type="button" disabled={pending} onClick={submitLimit}>
                            {t('scheduledStop.apply')}
                        </Button>
                    </div>
                )}

                {error ? (
                    <div className="mt-3 rounded-md bg-red-50 p-3 text-sm text-red-600 dark:bg-red-900/20 dark:text-red-400">
                        {error}
                    </div>
                ) : null}

                <div className="mt-4 flex justify-end gap-2">
                    {scheduledStop ? (
                        <Button type="button" variant="secondary" disabled={pending} onClick={() => void cancelStop()}>
                            {t('scheduledStop.cancel')}
                        </Button>
                    ) : null}
                    <Button type="button" variant="secondary" onClick={onClose} disabled={pending}>
                        {t('button.cancel')}
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    )
}
