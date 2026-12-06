import { useState } from 'react'
import {
    SESSION_TASK_MAX_ITEMS,
    SESSION_TASK_MAX_RUNS,
    checkSessionTaskStartAt,
    type SessionTaskKind
} from '@hapi/protocol'
import { useTranslation } from '@/lib/use-translation'
import {
    isValidTaskInterval,
    parseFirstRun,
    parseTaskInterval,
    splitTaskInterval,
    type TaskIntervalUnit
} from '@/lib/sessionTasks'

/** What the form hands over; the caller builds the create or update request. */
export type SessionTaskFormValues = {
    kind: SessionTaskKind
    /** repeat: the message. */
    text: string
    /** queue: the prompts (not sent yet). */
    items: string[]
    intervalMs: number
    /** Only offered when creating. */
    startAt: number | null
    /** repeat only; null = no limit. */
    maxRuns: number | null
}

type Props = {
    kind: SessionTaskKind
    mode: 'create' | 'edit'
    initialText?: string
    initialItems?: string[]
    initialIntervalMs?: number
    initialMaxRuns?: number | null
    onSubmit: (values: SessionTaskFormValues) => Promise<void>
    onCancel?: () => void
}

const inputClass = 'rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] px-2 py-1.5 text-sm text-[var(--app-fg)] focus:outline-none focus:ring-1 focus:ring-[var(--app-link)]'

/**
 * Form of a repeat or queue task (SOF-65), used by the clock panel to create
 * one and by the task bar to edit one.
 */
export function SessionTaskForm(props: Props) {
    const { t } = useTranslation()
    const defaultInterval = splitTaskInterval(props.initialIntervalMs ?? (props.kind === 'repeat' ? 60 * 60_000 : 0))
    const [text, setText] = useState(props.initialText ?? '')
    const [items, setItems] = useState<string[]>(() => {
        const initial = props.initialItems?.filter((item) => item.length > 0) ?? []
        return initial.length > 0 ? initial : ['']
    })
    const [amount, setAmount] = useState(defaultInterval.amount)
    const [unit, setUnit] = useState<TaskIntervalUnit>(defaultInterval.unit)
    const [firstRun, setFirstRun] = useState('')
    const [maxRuns, setMaxRuns] = useState(props.initialMaxRuns != null ? String(props.initialMaxRuns) : '')
    const [error, setError] = useState<string | null>(null)
    const [busy, setBusy] = useState(false)

    const updateItem = (index: number, value: string) => {
        setItems((previous) => previous.map((item, i) => (i === index ? value : item)))
    }
    const removeItem = (index: number) => {
        setItems((previous) => (previous.length > 1 ? previous.filter((_, i) => i !== index) : ['']))
    }
    const moveUp = (index: number) => {
        if (index === 0) return
        setItems((previous) => {
            const next = [...previous]
            ;[next[index - 1], next[index]] = [next[index], next[index - 1]]
            return next
        })
    }

    const submit = async () => {
        if (busy) return
        const intervalMs = parseTaskInterval(amount, unit)
        if (!isValidTaskInterval(props.kind, intervalMs)) {
            setError(t(props.kind === 'repeat' ? 'tasks.form.invalidInterval' : 'tasks.form.invalidGap'))
            return
        }
        const cleanItems = items.filter((item) => item.trim().length > 0)
        if (props.kind === 'repeat' && text.trim().length === 0) {
            setError(t('tasks.form.emptyPrompt'))
            return
        }
        if (props.kind === 'queue' && cleanItems.length === 0) {
            setError(t('tasks.form.emptyQueue'))
            return
        }
        const startAt = props.mode === 'create' ? parseFirstRun(firstRun) : null
        if (startAt !== null && checkSessionTaskStartAt(startAt, Date.now()) !== null) {
            setError(t('tasks.form.invalidFirstRun'))
            return
        }
        let parsedMaxRuns: number | null = null
        if (props.kind === 'repeat' && maxRuns.trim() !== '') {
            const value = Number(maxRuns)
            if (!Number.isInteger(value) || value < 1 || value > SESSION_TASK_MAX_RUNS) {
                setError(t('tasks.form.invalidMaxRuns'))
                return
            }
            parsedMaxRuns = value
        }
        setError(null)
        setBusy(true)
        try {
            await props.onSubmit({
                kind: props.kind,
                text,
                items: cleanItems,
                intervalMs,
                startAt,
                maxRuns: parsedMaxRuns
            })
        } catch (cause) {
            setError(t('tasks.form.failed', { error: cause instanceof Error ? cause.message : String(cause) }))
        } finally {
            setBusy(false)
        }
    }

    return (
        <div className="flex flex-col gap-2" data-testid={`session-task-form-${props.kind}`}>
            {props.kind === 'repeat' ? (
                <label className="flex flex-col gap-1 text-xs text-[var(--app-hint)]">
                    {t('tasks.form.prompt')}
                    <textarea
                        value={text}
                        rows={3}
                        placeholder={t('tasks.form.promptPlaceholder')}
                        onChange={(event) => setText(event.target.value)}
                        className={`${inputClass} resize-y`}
                    />
                </label>
            ) : (
                <div className="flex flex-col gap-1.5">
                    {items.map((item, index) => (
                        <div key={index} className="flex items-start gap-1">
                            <textarea
                                value={item}
                                rows={2}
                                aria-label={t('tasks.form.item', { n: index + 1 })}
                                placeholder={t('tasks.form.item', { n: index + 1 })}
                                onChange={(event) => updateItem(index, event.target.value)}
                                className={`${inputClass} min-w-0 flex-1 resize-y`}
                            />
                            <div className="flex flex-col gap-0.5">
                                <button
                                    type="button"
                                    aria-label={t('tasks.form.moveUp')}
                                    title={t('tasks.form.moveUp')}
                                    disabled={index === 0}
                                    onClick={() => moveUp(index)}
                                    className="flex h-6 w-6 items-center justify-center rounded text-[var(--app-hint)] hover:bg-[var(--app-secondary-bg)] disabled:opacity-30"
                                >
                                    ↑
                                </button>
                                <button
                                    type="button"
                                    aria-label={t('tasks.form.removeItem')}
                                    title={t('tasks.form.removeItem')}
                                    onClick={() => removeItem(index)}
                                    className="flex h-6 w-6 items-center justify-center rounded text-[var(--app-hint)] hover:bg-[var(--app-secondary-bg)]"
                                >
                                    ×
                                </button>
                            </div>
                        </div>
                    ))}
                    {items.length < SESSION_TASK_MAX_ITEMS ? (
                        <button
                            type="button"
                            onClick={() => setItems((previous) => [...previous, ''])}
                            className="self-start rounded-md px-2 py-1 text-xs font-medium text-[var(--app-link)] hover:bg-[var(--app-secondary-bg)]"
                        >
                            + {t('tasks.form.addItem')}
                        </button>
                    ) : null}
                </div>
            )}

            <div className="flex flex-col gap-1 text-xs text-[var(--app-hint)]">
                <span>{props.kind === 'repeat' ? t('tasks.form.every') : t('tasks.form.gap')}</span>
                <div className="flex items-center gap-1.5">
                    <input
                        type="number"
                        inputMode="decimal"
                        min={0}
                        aria-label={props.kind === 'repeat' ? t('tasks.form.every') : t('tasks.form.gap')}
                        value={amount}
                        onChange={(event) => setAmount(event.target.value)}
                        className={`${inputClass} w-20`}
                    />
                    <select
                        aria-label={t('composer.scheduleCustomUnit')}
                        value={unit}
                        onChange={(event) => setUnit(event.target.value as TaskIntervalUnit)}
                        className={inputClass}
                    >
                        <option value="m">{t('tasks.unit.minutes')}</option>
                        <option value="h">{t('tasks.unit.hours')}</option>
                        <option value="d">{t('tasks.unit.days')}</option>
                    </select>
                </div>
                {props.kind === 'queue' ? <span>{t('tasks.form.gapHint')}</span> : null}
            </div>

            {props.mode === 'create' ? (
                <label className="flex flex-col gap-1 text-xs text-[var(--app-hint)]">
                    {t('tasks.form.firstRun')}
                    <input
                        type="datetime-local"
                        value={firstRun}
                        onChange={(event) => setFirstRun(event.target.value)}
                        className={inputClass}
                    />
                </label>
            ) : null}

            {props.kind === 'repeat' ? (
                <label className="flex flex-col gap-1 text-xs text-[var(--app-hint)]">
                    {t('tasks.form.maxRuns')}
                    <input
                        type="number"
                        inputMode="numeric"
                        min={1}
                        value={maxRuns}
                        onChange={(event) => setMaxRuns(event.target.value)}
                        className={`${inputClass} w-24`}
                    />
                </label>
            ) : null}

            {error ? (
                <p role="alert" className="text-xs text-red-500">{error}</p>
            ) : props.mode === 'create' ? (
                <p className="break-words text-xs text-[var(--app-hint)]">{t('tasks.form.hint')}</p>
            ) : null}

            <div className="flex gap-1.5">
                <button
                    type="button"
                    disabled={busy}
                    onClick={() => { void submit() }}
                    className="flex-1 rounded-lg bg-blue-500 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-600 disabled:cursor-not-allowed disabled:opacity-40"
                >
                    {props.mode === 'create' ? t('tasks.form.create') : t('tasks.form.save')}
                </button>
                {props.onCancel ? (
                    <button
                        type="button"
                        onClick={props.onCancel}
                        className="rounded-lg border border-[var(--app-border)] px-3 py-1.5 text-sm text-[var(--app-fg)] hover:bg-[var(--app-secondary-bg)]"
                    >
                        {t('tasks.form.cancel')}
                    </button>
                ) : null}
            </div>
        </div>
    )
}
