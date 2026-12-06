import { useCallback } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { ScheduledStop, ScheduledStopResponse, ScheduledStopTrigger } from '@hapi/protocol/schemas'
import type { ApiClient } from '@/api/client'
import { queryKeys } from '@/lib/query-keys'

export type ScheduledStopState = {
    scheduledStop: ScheduledStop | null
    /** Arms (or replaces) the stop. Rejects with the hub's error. */
    schedule: (trigger: ScheduledStopTrigger) => Promise<void>
    /** Disarms the stop. */
    cancel: () => Promise<void>
}

/**
 * Der geplante Stopp einer Session (SOF-103). Der Hub meldet jede Änderung
 * per SSE (`scheduled-stop-changed`), die den Cache hier direkt setzt.
 */
export function useScheduledStop(api: ApiClient | null, sessionId: string): ScheduledStopState {
    const queryClient = useQueryClient()
    const query = useQuery({
        queryKey: queryKeys.scheduledStop(sessionId),
        queryFn: async () => await api!.getScheduledStop(sessionId),
        enabled: Boolean(api),
        // SSE keeps it current; a refetch on focus covers events lost in a reconnect gap.
        staleTime: 30_000,
        retry: false
    })

    const schedule = useCallback(async (trigger: ScheduledStopTrigger) => {
        if (!api) return
        const result = await api.setScheduledStop(sessionId, trigger)
        queryClient.setQueryData<ScheduledStopResponse>(queryKeys.scheduledStop(sessionId), result)
    }, [api, queryClient, sessionId])

    const cancel = useCallback(async () => {
        if (!api) return
        await api.cancelScheduledStop(sessionId)
        queryClient.setQueryData<ScheduledStopResponse>(queryKeys.scheduledStop(sessionId), { scheduledStop: null })
    }, [api, queryClient, sessionId])

    return {
        scheduledStop: query.data?.scheduledStop ?? null,
        schedule,
        cancel
    }
}
