import { useEffect } from 'react'
import type { ApiClient } from '@/api/client'
import { SettingsSync } from '@/lib/settingsSync'

const PULL_INTERVAL_MS = 60_000

/** Keeps this browser's settings in step with the hub (SOF-16). */
export function useSettingsSync(api: ApiClient | null): void {
    useEffect(() => {
        if (!api) return
        const sync = new SettingsSync(api)
        sync.start()
        const pull = () => { void sync.pull().catch(() => { /* offline: next pull retries */ }) }
        pull()
        const onVisible = () => {
            if (document.visibilityState === 'visible') pull()
        }
        window.addEventListener('focus', pull)
        document.addEventListener('visibilitychange', onVisible)
        const interval = setInterval(pull, PULL_INTERVAL_MS)
        return () => {
            clearInterval(interval)
            window.removeEventListener('focus', pull)
            document.removeEventListener('visibilitychange', onVisible)
            void sync.flush()
            sync.stop()
        }
    }, [api])
}
