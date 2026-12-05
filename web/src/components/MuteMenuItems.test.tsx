import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { MuteMenuItems } from './MuteMenuItems'

vi.mock('@/lib/use-translation', () => ({
    useTranslation: () => ({ t: (key: string) => key })
}))

describe('MuteMenuItems', () => {
    it('unfolds the durations and mutes for the chosen one', () => {
        const onMute = vi.fn()
        const onDone = vi.fn()
        render(<MuteMenuItems muted={false} itemClassName="" iconClassName="" onMute={onMute} onUnmute={vi.fn()} onDone={onDone} />)

        fireEvent.click(screen.getByRole('menuitem', { name: 'mute.menu' }))
        fireEvent.click(screen.getByRole('menuitem', { name: 'mute.8h' }))
        expect(onMute).toHaveBeenCalledWith(8 * 60 * 60 * 1000)
        expect(onDone).toHaveBeenCalled()
    })

    it('offers unmute for a muted target', () => {
        const onUnmute = vi.fn()
        render(<MuteMenuItems muted itemClassName="" iconClassName="" onMute={vi.fn()} onUnmute={onUnmute} onDone={vi.fn()} />)
        fireEvent.click(screen.getByRole('menuitem', { name: 'mute.unmute' }))
        expect(onUnmute).toHaveBeenCalled()
        expect(screen.queryByRole('menuitem', { name: 'mute.forever' })).toBeNull()
    })
})
