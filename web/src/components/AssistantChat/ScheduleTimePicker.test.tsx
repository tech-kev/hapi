import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { I18nProvider } from '@/lib/i18n-context'
import { computeAfterLimitReset, computeLimitResetOptions, parseCustomDelay, resolvePendingSchedule, ScheduleTimePicker } from './ScheduleTimePicker'

describe('ScheduleTimePicker interactions', () => {
    it('submits the specific datetime when Enter is pressed in the datetime input', () => {
        const anchorRef = { current: document.createElement('button') }
        const onSchedule = vi.fn()
        const onClose = vi.fn()
        const future = new Date(Date.now() + 60 * 60 * 1000)
        const pad = (n: number) => String(n).padStart(2, '0')
        const value = `${future.getFullYear()}-${pad(future.getMonth() + 1)}-${pad(future.getDate())}T${pad(future.getHours())}:${pad(future.getMinutes())}`

        const onParentKeyDown = vi.fn()

        render(
            <I18nProvider>
                <div onKeyDown={onParentKeyDown}>
                    <ScheduleTimePicker
                        anchorRef={anchorRef}
                        onSchedule={onSchedule}
                        onClose={onClose}
                        pendingSchedule={null}
                    />
                </div>
            </I18nProvider>
        )

        fireEvent.click(screen.getByRole('button', { name: /specific/i }))
        const input = screen.getByDisplayValue('')
        fireEvent.change(input, { target: { value } })

        const defaultNotPrevented = fireEvent.keyDown(input, { key: 'Enter' })

        expect(defaultNotPrevented).toBe(false)
        expect(onParentKeyDown).not.toHaveBeenCalled()
        expect(onSchedule).toHaveBeenCalledWith({ type: 'absolute', ms: new Date(value).getTime() })
        expect(onClose).toHaveBeenCalledTimes(1)
    })

    it('schedules a custom relative delay and offers the session-limit reset (SOF-35)', () => {
        const anchorRef = { current: document.createElement('button') }
        const onSchedule = vi.fn()
        const resetAt = Date.now() + 2 * 60 * 60 * 1000
        render(
            <I18nProvider>
                <ScheduleTimePicker anchorRef={anchorRef} onSchedule={onSchedule} onClose={vi.fn()} pendingSchedule={null} limitResetAt={resetAt} />
            </I18nProvider>
        )

        fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '90' } })
        fireEvent.keyDown(screen.getByRole('spinbutton'), { key: 'Enter' })
        expect(onSchedule).toHaveBeenLastCalledWith({ type: 'relative', delayMs: 90 * 60 * 1000 })

        fireEvent.click(screen.getByRole('button', { name: /session limit resets/i }))
        expect(onSchedule).toHaveBeenLastCalledWith({ type: 'absolute', ms: resetAt + 2 * 60 * 1000 })
    })
})

describe('after the session-limit reset (SOF-95)', () => {
    it('schedules two minutes after a known future reset', () => {
        expect(computeAfterLimitReset(10 * 60_000, 0)).toBe(12 * 60_000)
    })

    it('offers nothing when the reset is unknown or already passed', () => {
        expect(computeAfterLimitReset(null, 0)).toBeNull()
        expect(computeAfterLimitReset(undefined, 0)).toBeNull()
        expect(computeAfterLimitReset(5_000, 5_000)).toBeNull()
        expect(computeAfterLimitReset(5_000, 6_000)).toBeNull()
    })

    it('hides the option for a passed reset', () => {
        render(
            <I18nProvider>
                <ScheduleTimePicker anchorRef={{ current: document.createElement('button') }} onSchedule={vi.fn()} onClose={vi.fn()} pendingSchedule={null} limitResetAt={Date.now() - 60_000} />
            </I18nProvider>
        )
        expect(screen.queryByRole('button', { name: /session limit resets/i })).toBeNull()
        expect(screen.queryByRole('button', { name: /window(s)? later/i })).toBeNull()
    })
})

describe('later session windows (SOF-102)', () => {
    const hour = 60 * 60_000

    it('offers the next reset and the two windows after it with growing margins', () => {
        expect(computeLimitResetOptions(10 * 60_000, 0)).toEqual([
            { windowsLater: 0, ms: 12 * 60_000 },
            { windowsLater: 1, ms: 10 * 60_000 + 5 * hour + 5 * 60_000 },
            { windowsLater: 2, ms: 10 * 60_000 + 10 * hour + 10 * 60_000 },
        ])
    })

    it('offers nothing without a known future reset', () => {
        expect(computeLimitResetOptions(null, 0)).toEqual([])
        expect(computeLimitResetOptions(5_000, 6_000)).toEqual([])
    })

    it('schedules the later windows from the picker', () => {
        const onSchedule = vi.fn()
        const resetAt = Date.now() + 2 * hour
        render(
            <I18nProvider>
                <ScheduleTimePicker anchorRef={{ current: document.createElement('button') }} onSchedule={onSchedule} onClose={vi.fn()} pendingSchedule={null} limitResetAt={resetAt} />
            </I18nProvider>
        )
        fireEvent.click(screen.getByRole('button', { name: /one session window later/i }))
        expect(onSchedule).toHaveBeenLastCalledWith({ type: 'absolute', ms: resetAt + 5 * hour + 5 * 60_000 })
        fireEvent.click(screen.getByRole('button', { name: /two session windows later/i }))
        expect(onSchedule).toHaveBeenLastCalledWith({ type: 'absolute', ms: resetAt + 10 * hour + 10 * 60_000 })
    })
})

describe('custom schedule delays', () => {
    it('accepts minutes and hours up to seven days and counts from send time', () => {
        expect(parseCustomDelay('15', 'm')).toBe(15 * 60 * 1000)
        expect(parseCustomDelay('1,5', 'h')).toBe(90 * 60 * 1000)
        expect(parseCustomDelay('0', 'm')).toBeNull()
        expect(parseCustomDelay('200', 'h')).toBeNull()
        expect(resolvePendingSchedule({ type: 'relative', delayMs: 60_000 }, 1_000)).toBe(61_000)
    })
})
