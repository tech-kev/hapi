import { useState } from 'react'
import { BellIcon, BellOffIcon } from '@/components/icons'
import { MUTE_DURATIONS } from '@/hooks/useNotificationMutes'
import { useTranslation } from '@/lib/use-translation'

/**
 * Menu entries to mute notifications (SOF-39): "Mute…" unfolds the durations
 * in place; a muted target offers "Unmute" instead.
 */
export function MuteMenuItems(props: {
    muted: boolean
    itemClassName: string
    iconClassName: string
    onMute: (durationMs: number | null) => void
    onUnmute: () => void
    onDone: () => void
}) {
    const { t } = useTranslation()
    const [open, setOpen] = useState(false)
    if (props.muted) {
        return (
            <button type="button" role="menuitem" className={props.itemClassName} onClick={() => { props.onUnmute(); props.onDone() }}>
                <BellIcon className={props.iconClassName} />
                {t('mute.unmute')}
            </button>
        )
    }
    return (
        <>
            <button type="button" role="menuitem" aria-expanded={open} className={props.itemClassName} onClick={() => setOpen((value) => !value)}>
                <BellOffIcon className={props.iconClassName} />
                {t('mute.menu')}
            </button>
            {open ? MUTE_DURATIONS.map((duration) => (
                <button
                    key={duration.key}
                    type="button"
                    role="menuitem"
                    className={`${props.itemClassName} pl-12 text-sm`}
                    onClick={() => { props.onMute(duration.ms); props.onDone() }}
                >
                    {t(duration.key)}
                </button>
            )) : null}
        </>
    )
}
