/**
 * Clock time of `ms` in the browser's locale, plus the short date when it
 * does not fall on the same local day as `now` (SOF-101/SOF-102), e.g.
 * `{ date: null, time: '15:50' }` or `{ date: '8. Dez.', time: '20:00' }`.
 */
export function formatClockParts(ms: number, now: number): { date: string | null; time: string } {
    const target = new Date(ms)
    const today = new Date(now)
    const time = target.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    const sameDay = target.getFullYear() === today.getFullYear()
        && target.getMonth() === today.getMonth()
        && target.getDate() === today.getDate()
    if (sameDay) return { date: null, time }
    return { date: target.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }), time }
}

/** `15:50` today, otherwise `8. Dez., 20:00` (SOF-102). */
export function formatClockWithDay(ms: number, now: number): string {
    const { date, time } = formatClockParts(ms, now)
    return date ? `${date}, ${time}` : time
}
