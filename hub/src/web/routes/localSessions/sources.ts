import { AGENT_MESSAGE_PAYLOAD_TYPE } from '@hapi/protocol'
import { MACHINE_CAPABILITIES } from '@hapi/protocol/runnerCapabilities'
import type {
    LocalSessionFlavor,
    LocalTranscript,
    LocalTranscriptSummary
} from '@hapi/protocol/localTranscript'
import type { MachineCapability } from '@hapi/protocol/runnerCapabilities'
import type { SyncEngine } from '../../../sync/syncEngine'
import { truncateOversizedMessageContent } from '../../../store/contentCodec'
import { normalizeComparableText, stableSerializeContent } from './compare'

/**
 * Declarative hub-side source descriptors. Sources only describe
 * HOW to find and match their transcripts; the generic importer owns
 * persistence, lifecycle and launch config.
 */

export type LocalSessionNativeIdKey =
    | 'piSessionId'
    | 'opencodeSessionId'
    | 'claudeSessionId'
    | 'claudeSessionIdHistory'
    | 'codexSessionId'
    | 'codexSourceSessionId'

export type HubLocalSessionSource = {
    flavor: LocalSessionFlavor
    displayName: string
    /** REST route base under /api (e.g. 'pi' -> /api/pi/sessions). */
    routeBase: string
    /** First key is primary; the rest are aliases matched on lookup. */
    nativeIdKeys: LocalSessionNativeIdKey[]
    /** How the target HAPI session and the delta are found. */
    match: {
        strategy: 'anchored'
        cursorKey?: 'piHistoryLeafEntryId'
        /** Maps stored and transcript content to the fields that must stay equal. */
        canonicalContent?: (content: unknown) => unknown
    }
        | { strategy: 'contentPrefix'; compareKey?: (content: unknown) => string | null }
    /** Lifecycle stamped on create. */
    lifecycleOnCreate: 'archived' | 'imported'
    /** Multi-import loop policy. */
    batch: 'continue' | 'stopOnFirstError'
    /** Flavor-only import progress metadata key (Pi). */
    importStateKey?: 'piImportState'
    /**
     * Stored localId prefix identifying this flavor's imported rows. Defaults
     * to `${flavor}:${nativeId}:`; Claude omits the native id because resumed
     * sessions rotate it while message uuids stay stable.
     */
    localIdPrefix?: string
    /** Per-request import cap enforced by the route (400 above it). */
    importLimit?: number
    /**
     * Fallback for runners that do not advertise `local-session-import`:
     * fetch via the flavor's legacy RPC and convert raw rows to transcripts.
     * `resultIdKey` stays the legacy response field name for result items.
     */
    legacy?: {
        resultIdKey: string
        fetch(ctx: {
            engine: SyncEngine
            machineId: string
            cwd: string | null
            sessionIds: string[] | null
        }): Promise<{ success: true; sessions: unknown[] } | { success: false; error: string }>
        toTranscript(raw: unknown): LocalTranscriptSummary | LocalTranscript
    }
    requiredMachineCapability?: MachineCapability
    /** Codex request flag yolo -> metadata.preferredPermissionMode. */
    requestMetadata?: (body: Record<string, unknown>) => Record<string, unknown>
    /** Optional hub-owned timestamp used to label imported sessions. */
    importTimestampKey?: 'codexImportedAt'
}

/** True when the machine advertises the source's required capability. */
export function machineSupportsLocalSessionImport(source: HubLocalSessionSource, machine: {
    metadata?: { capabilities?: readonly string[] | null } | null
} | null | undefined): boolean {
    const capability = source.requiredMachineCapability
    if (!capability) return true
    return machine?.metadata?.capabilities?.includes(capability) === true
}

/**
 * Codex compare key: agent payload `id` fields are ignored so
 * re-converted transcripts compare equal against stored rows; user text is
 * trailing-whitespace insensitive. Stored rows are truncated at ingest
 * (contentCodec) while transcripts arrive in full; truncation is idempotent,
 * so applying it here keeps both sides canonical. Duplicate handling
 * happens in the matcher, not here.
 */
export function codexCompareKey(content: unknown): string | null {
    const canonical = truncateOversizedMessageContent(content)
    const record = canonical !== null && typeof canonical === 'object' && !Array.isArray(canonical)
        ? canonical as Record<string, unknown>
        : null
    if (!record) return null
    if (record.role === 'user') {
        const body = record.content !== null && typeof record.content === 'object' && !Array.isArray(record.content)
            ? record.content as Record<string, unknown>
            : null
        if (body?.type !== 'text' || typeof body.text !== 'string') return null
        return stableSerializeContent({ role: 'user', text: normalizeComparableText(body.text) })
    }
    if (record.role === 'agent') {
        const body = record.content !== null && typeof record.content === 'object' && !Array.isArray(record.content)
            ? record.content as Record<string, unknown>
            : null
        if (!body || body.type !== AGENT_MESSAGE_PAYLOAD_TYPE) return null
        const data = body.data !== null && typeof body.data === 'object' && !Array.isArray(body.data)
            ? { ...(body.data as Record<string, unknown>) }
            : body.data
        if (data && typeof data === 'object' && !Array.isArray(data)) {
            delete (data as Record<string, unknown>).id
        }
        return stableSerializeContent({ role: 'agent', data })
    }
    return null
}

/**
 * Fields Claude Code rewrites when it copies earlier entries into a resumed
 * transcript (same uuid, new session file) or that describe the process that
 * wrote the entry rather than the conversation.
 */
const CLAUDE_REPLAY_METADATA_KEYS = ['sessionId', 'timestamp', 'cwd', 'gitBranch', 'version'] as const

/**
 * Claude compare form: a raw transcript entry kept as agent output is
 * compared without its replay metadata, so a resumed transcript still lines
 * up with the imported rows; uuid, type and message content stay compared.
 */
export function claudeCanonicalContent(content: unknown): unknown {
    const record = content !== null && typeof content === 'object' && !Array.isArray(content)
        ? content as Record<string, unknown>
        : null
    const body = record?.content !== null && typeof record?.content === 'object' && !Array.isArray(record?.content)
        ? record.content as Record<string, unknown>
        : null
    const data = body?.data !== null && typeof body?.data === 'object' && !Array.isArray(body?.data)
        ? body.data as Record<string, unknown>
        : null
    if (record?.role !== 'agent' || body?.type !== 'output' || !data) return content
    const entry = { ...data }
    for (const key of CLAUDE_REPLAY_METADATA_KEYS) delete entry[key]
    return { ...record, content: { ...body, data: entry } }
}

export const CLAUDE_LOCAL_SESSION_SOURCE: HubLocalSessionSource = {
    flavor: 'claude',
    displayName: 'Claude',
    routeBase: 'claude',
    nativeIdKeys: ['claudeSessionId', 'claudeSessionIdHistory'],
    match: { strategy: 'anchored', canonicalContent: claudeCanonicalContent },
    lifecycleOnCreate: 'archived',
    batch: 'continue',
    importLimit: 200,
    localIdPrefix: 'claude:',
    requiredMachineCapability: MACHINE_CAPABILITIES.LocalSessionImport
}
