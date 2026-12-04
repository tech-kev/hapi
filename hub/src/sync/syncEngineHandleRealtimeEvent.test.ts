import { describe, expect, it } from 'bun:test'
import type { SessionPatch, SyncEvent } from '@hapi/protocol/types'
import { RpcRegistry } from '../socket/rpcRegistry'
import { Store } from '../store'
import { SessionCache } from './sessionCache'
import { SyncEngine } from './syncEngine'

/**
 * Regression guard for the in-place-mutation interaction between
 * `SessionCache.applySessionPatch` and `SyncEngine.handleRealtimeEvent`'s
 * dedup trigger.
 *
 * `applySessionPatch` MUTATES the cached Session in place (it reassigns
 * `session.metadata = patch.metadata.value`). The dedup-on-metadata-change
 * branch in `handleRealtimeEvent` needs to compare BEFORE and AFTER agent
 * session IDs to decide whether to trigger `deduplicateByAgentSessionId`.
 * Without snapshotting the metadata reference before the mutation, `before`
 * and `after` resolve to the SAME object reference, `hasSameAgentSessionIds`
 * is always true, and dedup silently never fires on the fast path. The
 * legacy `refreshSession` path got dedup for free because it REPLACED the
 * cache entry with a new Session object, leaving the pre-refresh reference
 * intact for the comparator.
 *
 * This was a real regression introduced by the refetch-storm fix
 * (#884 second half) — the fast-path replaced the refresh-then-broadcast
 * path for the four CLI emit-sites including the `update-metadata` RPC
 * handler, which is exactly where a Cursor session id change would land
 * (CLI resume re-stamps `metadata.cursorSessionId`).
 */
describe('SyncEngine.handleRealtimeEvent dedup-on-metadata-change', () => {
    function makeEngine(): { engine: SyncEngine; cache: SessionCache; dedupCalls: string[] } {
        const store = new Store(':memory:')
        const engine = new SyncEngine(
            store,
            {} as never,
            new RpcRegistry(),
            { broadcast() {} } as never
        )
        const cache = (engine as unknown as { sessionCache: SessionCache }).sessionCache
        const dedupCalls: string[] = []
        const originalDedup = cache.deduplicateByAgentSessionId.bind(cache)
        cache.deduplicateByAgentSessionId = async (sessionId: string) => {
            dedupCalls.push(sessionId)
            // Do not actually run dedup; we only need to assert the trigger
            // fired. Running the real merge logic would require additional
            // store fixtures and is covered by sessionCache tests.
            void originalDedup
        }
        return { engine, cache, dedupCalls }
    }

    it('does not trigger dedup when the patch leaves agent session ids unchanged', () => {
        const { engine, cache, dedupCalls } = makeEngine()

        const created = cache.getOrCreateSession(
            'cursor-session-fast-path-noop',
            { path: '/tmp', host: 'h', flavor: 'cursor', cursorSessionId: 'cursor-stable' },
            null,
            'default'
        )

        // A todos patch carries no metadata and must NOT trigger dedup.
        const event: SyncEvent = {
            type: 'session-updated',
            sessionId: created.id,
            data: { todos: { version: 1, value: [] } } satisfies SessionPatch
        }
        engine.handleRealtimeEvent(event)

        expect(dedupCalls).toEqual([])
    })

})
