import { useCallback, useMemo } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ApiClient } from '@/api/client'
import { queryKeys } from '@/lib/query-keys'

export type MuteTarget = 'session' | 'folder'

/** Mute durations like Telegram/WhatsApp; null = until turned off (SOF-39). */
export const MUTE_DURATIONS: ReadonlyArray<{ key: string; ms: number | null }> = [
    { key: 'mute.1h', ms: 60 * 60 * 1000 },
    { key: 'mute.8h', ms: 8 * 60 * 60 * 1000 },
    { key: 'mute.1d', ms: 24 * 60 * 60 * 1000 },
    { key: 'mute.1w', ms: 7 * 24 * 60 * 60 * 1000 },
    { key: 'mute.forever', ms: null },
]

function isActive(until: number | null | undefined, now: number): boolean {
    return until === null || (typeof until === 'number' && until > now)
}

function folderContains(folder: string, path: string): boolean {
    const root = folder.length > 1 ? folder.replace(/\/+$/, '') : folder
    return path === root || path.startsWith(root === '/' ? '/' : `${root}/`)
}

/** Muted sessions and folders from the hub settings, plus mute/unmute actions. */
export function useNotificationMutes(api: ApiClient | null) {
    const queryClient = useQueryClient()
    const query = useQuery({
        queryKey: queryKeys.hubSettings,
        queryFn: async () => {
            if (!api) throw new Error('API unavailable')
            return await api.getHubSettings()
        },
        enabled: Boolean(api),
        staleTime: 30_000,
        retry: false
    })
    const mutedSessions = query.data?.mutedSessions
    const mutedFolders = query.data?.mutedFolders

    const mutation = useMutation({
        mutationFn: async (args: { target: MuteTarget; key: string; until: number | null | 'off' }) => {
            if (!api) throw new Error('API unavailable')
            return await api.updateHubSettings({ mute: args })
        },
        onSuccess: (data) => queryClient.setQueryData(queryKeys.hubSettings, data)
    })

    const isFolderMuted = useCallback((folder: string) => {
        return isActive(mutedFolders?.[folder.length > 1 ? folder.replace(/\/+$/, '') : folder], Date.now())
    }, [mutedFolders])

    const isSessionMuted = useCallback((sessionId: string, path?: string | null) => {
        const now = Date.now()
        if (isActive(mutedSessions?.[sessionId], now)) return true
        if (!path) return false
        return Object.entries(mutedFolders ?? {}).some(([folder, until]) => folderContains(folder, path) && isActive(until, now))
    }, [mutedSessions, mutedFolders])

    const isSessionMutedDirectly = useCallback((sessionId: string) => {
        return isActive(mutedSessions?.[sessionId], Date.now())
    }, [mutedSessions])

    const mute = useCallback((target: MuteTarget, key: string, durationMs: number | null) => {
        mutation.mutate({ target, key, until: durationMs === null ? null : Date.now() + durationMs })
    }, [mutation])

    const unmute = useCallback((target: MuteTarget, key: string) => {
        mutation.mutate({ target, key, until: 'off' })
    }, [mutation])

    return useMemo(() => ({ isSessionMuted, isSessionMutedDirectly, isFolderMuted, mute, unmute }),
        [isSessionMuted, isSessionMutedDirectly, isFolderMuted, mute, unmute])
}
