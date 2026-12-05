import { useQuery } from '@tanstack/react-query'
import type { ApiClient } from '@/api/client'
import { SettingsRow } from '@/components/settings/SettingsPrimitives'
import { useMachines } from '@/hooks/queries/useMachines'
import { getMachineTitle } from '@/hooks/useMachineLabels'
import { useTranslation } from '@/lib/use-translation'
import { queryKeys } from '@/lib/query-keys'
import type { Machine } from '@/types/api'

function MachineInstructions(props: { api: ApiClient; machine: Machine; showTitle: boolean }) {
    const { t } = useTranslation()
    const query = useQuery({
        queryKey: queryKeys.machineClaudeInstructions(props.machine.id),
        queryFn: async () => await props.api.getMachineClaudeInstructions(props.machine.id),
        staleTime: 30_000,
        retry: false,
    })
    const result = query.data
    const error = query.error instanceof Error
        ? query.error.message
        : result && !result.success ? result.error ?? null : null

    return (
        <div className="mt-2" data-testid="claude-instructions">
            {props.showTitle || result?.path ? (
                <div className="mb-1 font-mono text-xs text-[var(--app-hint)]">
                    {[props.showTitle ? getMachineTitle(props.machine) : null, result?.path].filter(Boolean).join(' · ')}
                </div>
            ) : null}
            {query.isLoading ? null : error ? (
                <div className="text-sm text-red-500">{t('settings.general.instructions.global.error', { error })}</div>
            ) : result?.content === null || result?.content === undefined || !result.content.trim() ? (
                <div className="text-sm text-[var(--app-hint)]">{t('settings.general.instructions.global.empty')}</div>
            ) : (
                <pre className="max-h-[28rem] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-[var(--app-border)] bg-[var(--app-subtle-bg)] p-3 font-mono text-xs text-[var(--app-fg)]">
                    {result.content}
                </pre>
            )}
        </div>
    )
}

/**
 * The machine's ~/.claude/CLAUDE.md, read only (SOF-52). It is the single
 * source of the global instructions; it is edited in a chat or a terminal.
 */
export function ClaudeInstructionsView(props: { api: ApiClient }) {
    const { t } = useTranslation()
    const { machines, isLoading } = useMachines(props.api, true)
    const online = machines.filter((machine) => machine.active)

    return (
        <SettingsRow
            label={t('settings.general.instructions.global')}
            description={t('settings.general.instructions.global.desc')}
        >
            {isLoading ? null : online.length === 0 ? (
                <div className="mt-2 text-sm text-[var(--app-hint)]">{t('settings.general.instructions.global.noMachine')}</div>
            ) : online.map((machine) => (
                <MachineInstructions key={machine.id} api={props.api} machine={machine} showTitle={online.length > 1} />
            ))}
        </SettingsRow>
    )
}
