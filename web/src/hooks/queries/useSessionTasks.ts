import { useQuery } from '@tanstack/react-query'
import type { SessionTask, SessionTaskRun } from '@hapi/protocol'
import { ApiError, type ApiClient } from '@/api/client'
import { queryKeys } from '@/lib/query-keys'

const EMPTY_TASKS: SessionTask[] = []
const EMPTY_RUNS: SessionTaskRun[] = []

/** A hub without the task routes answers 404: no retries, no task UI. */
function retryUnlessMissing(failureCount: number, error: unknown): boolean {
    if (error instanceof ApiError && error.status === 404) return false
    return failureCount < 2
}

/**
 * Session tasks (SOF-65). Refetched on the `session-tasks-changed` SSE event
 * (see useSSE), so no polling here.
 */
export function useSessionTasks(api: ApiClient | null, sessionId: string | null): {
    tasks: SessionTask[]
    unsupported: boolean
} {
    const enabled = Boolean(api && sessionId)
    const query = useQuery({
        queryKey: queryKeys.sessionTasks(sessionId ?? ''),
        queryFn: async () => (await api!.getSessionTasks(sessionId!)).tasks,
        enabled,
        staleTime: 30_000,
        retry: retryUnlessMissing
    })
    return {
        tasks: query.data ?? EMPTY_TASKS,
        unsupported: query.error instanceof ApiError && query.error.status === 404
    }
}

/** Run history; only fetched while it is shown. */
export function useSessionTaskHistory(api: ApiClient | null, sessionId: string | null, enabled: boolean): {
    runs: SessionTaskRun[]
    isLoading: boolean
    error: boolean
} {
    const active = Boolean(api && sessionId && enabled)
    const query = useQuery({
        queryKey: queryKeys.sessionTaskHistory(sessionId ?? ''),
        queryFn: async () => (await api!.getSessionTaskHistory(sessionId!, 50)).runs,
        enabled: active,
        staleTime: 0,
        retry: retryUnlessMissing
    })
    return {
        runs: query.data ?? EMPTY_RUNS,
        isLoading: active && query.isLoading,
        error: active && query.isError
    }
}
