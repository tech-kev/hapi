import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { I18nProvider } from '@/lib/i18n-context'
import { parseCustomDelay, resolvePendingSchedule, ScheduleTimePicker } from './ScheduleTimePicker'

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
        expect(onSchedule).toHaveBeenLastCalledWith({ type: 'absolute', ms: resetAt + 60 * 1000 })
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
