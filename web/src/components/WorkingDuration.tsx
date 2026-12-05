import { useEffect, useState } from 'react'

/** "42s", "3m 05s", "1h 02m": how long a turn has been running (SOF-33). */
export function formatWorkingDuration(ms: number): string {
    const totalSeconds = Math.max(0, Math.floor(ms / 1000))
    const hours = Math.floor(totalSeconds / 3600)
    const minutes = Math.floor((totalSeconds % 3600) / 60)
    const seconds = totalSeconds % 60
    if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m`
    if (minutes > 0) return `${minutes}m ${String(seconds).padStart(2, '0')}s`
    return `${seconds}s`
}

/** Live elapsed time since `startedAt`, ticking once a second. */
export function WorkingDuration(props: { startedAt: number; className?: string }) {
    const [now, setNow] = useState(() => Date.now())
    useEffect(() => {
        setNow(Date.now())
        const timer = window.setInterval(() => setNow(Date.now()), 1000)
        return () => window.clearInterval(timer)
    }, [props.startedAt])
    return (
        <span data-testid="working-duration" className={`tabular-nums ${props.className ?? ''}`}>
            {formatWorkingDuration(now - props.startedAt)}
        </span>
    )
}
