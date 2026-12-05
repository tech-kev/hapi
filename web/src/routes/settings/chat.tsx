import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRestoreChatScroll } from '@/hooks/useRestoreChatScroll'
import { useTranslation } from '@/lib/use-translation'
import { useAppContext } from '@/lib/app-context'
import { getComposerEnterBehaviorOptions, useComposerEnterBehavior } from '@/hooks/useComposerEnterBehavior'
import { getToolCardDisplayModeOptions, useToolCardDisplayMode } from '@/hooks/useToolCardDisplayMode'
import { useCodexExplorationCollapse } from '@/hooks/useCodexExplorationCollapse'
import { useReasoningCollapse } from '@/hooks/useReasoningCollapse'
import { useConciseChatMode } from '@/hooks/useConciseChatMode'
import {
    getChatSurfaceColorPickerValue,
    getChatSurfaceColorPresetOptions,
    toCustomChatSurfaceColorPreference,
    toPresetChatSurfaceColorPreference,
    useChatSurfaceColors,
    type ChatSurfaceColorPreference,
    type ChatSurfaceColorPreset,
} from '@/hooks/useChatSurfaceColors'
import { SettingsChoiceGroup, SettingsFieldLabel, SettingsPageContent, SettingsSection, SettingsSwitch } from '@/components/settings/SettingsPrimitives'
import { getNamespaceFromToken } from '@/components/settings/SettingsNav'
import { ComposerToolbarLayoutControl } from '@/components/settings/ComposerToolbarLayoutControl'
import { ToolCardDisplayModePreview } from '@/components/settings/ToolCardDisplayModePreview'
import { queryKeys } from '@/lib/query-keys'

function ChatSurfaceColorControl(props: {
    label: string
    preference: ChatSurfaceColorPreference
    onPresetChange: (preset: ChatSurfaceColorPreset) => void
    onCustomChange: (value: string) => void
}) {
    const { t } = useTranslation()
    const pickerValue = getChatSurfaceColorPickerValue(props.preference)
    return (
        <div className="px-3 py-3">
            <SettingsFieldLabel>{props.label}</SettingsFieldLabel>
            <div role="radiogroup" aria-label={props.label} className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {getChatSurfaceColorPresetOptions().map((option) => {
                    const preference = toPresetChatSurfaceColorPreference(option.value)
                    const selected = props.preference === preference
                    return (
                        <button key={option.value} type="button" role="radio" aria-checked={selected} onClick={() => props.onPresetChange(option.value)} className={`flex min-w-0 items-center gap-2 rounded-lg border px-2.5 py-2 text-sm ${selected ? 'border-[var(--app-link)] bg-[var(--app-subtle-bg)] text-[var(--app-link)]' : 'border-[var(--app-border)] text-[var(--app-fg)]'}`}>
                            <span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: getChatSurfaceColorPickerValue(preference) }} />
                            <span className="truncate">{t(option.labelKey)}</span>
                        </button>
                    )
                })}
            </div>
            <label className="mt-3 flex items-center justify-between gap-3 text-sm text-[var(--app-hint)]">
                {t('settings.chat.surfaceColor.custom')}
                <input type="color" value={pickerValue} onChange={(event) => props.onCustomChange(event.target.value)} className="h-9 w-12 cursor-pointer border-0 bg-transparent p-0" />
            </label>
        </div>
    )
}

export default function SettingsChatPage() {
    const { restoreChatScroll, setRestoreChatScroll } = useRestoreChatScroll()
    const { t } = useTranslation()
    const { api, token } = useAppContext()
    const isOwner = Boolean(token) && getNamespaceFromToken(token) === 'default'
    const queryClient = useQueryClient()
    const { composerEnterBehavior, setComposerEnterBehavior } = useComposerEnterBehavior()
    const { toolCardDisplayMode, setToolCardDisplayMode } = useToolCardDisplayMode()
    const { codexExplorationCollapsed, setCodexExplorationCollapsed } = useCodexExplorationCollapse()
    const { reasoningCollapsed, setReasoningCollapsed } = useReasoningCollapse()
    const { conciseChatMode, setConciseChatMode } = useConciseChatMode()
    const { toolGroupBackground, userMessageBackground, setToolGroupBackground, setUserMessageBackground } = useChatSurfaceColors()

    const hubSettingsQuery = useQuery({
        queryKey: queryKeys.hubSettings,
        queryFn: async () => {
            if (!api) throw new Error('API unavailable')
            return await api.getHubSettings()
        },
        enabled: Boolean(api) && isOwner,
        staleTime: 30_000,
        retry: false,
    })

    const followUpMutation = useMutation({
        mutationFn: async (followUpDefault: 'queue' | 'steer') => {
            if (!api) throw new Error('API unavailable')
            return await api.updateHubSettings({ followUpDefault })
        },
        onSuccess: (data) => {
            queryClient.setQueryData(queryKeys.hubSettings, data)
        },
        onError: async () => {
            await queryClient.invalidateQueries({ queryKey: queryKeys.hubSettings })
        },
    })

    const continueQueueMutation = useMutation({
        mutationFn: async (continueQueueAfterStop: boolean) => {
            if (!api) throw new Error('API unavailable')
            return await api.updateHubSettings({ continueQueueAfterStop })
        },
        onSuccess: (data) => {
            queryClient.setQueryData(queryKeys.hubSettings, data)
        },
        onError: async () => {
            await queryClient.invalidateQueries({ queryKey: queryKeys.hubSettings })
        },
    })

    return (
        <SettingsPageContent description={t('settings.chat.description')}>
            <SettingsSection title={t('settings.chat.input')}>
                <SettingsChoiceGroup
                    label={t('settings.chat.enterBehavior')}
                    value={composerEnterBehavior}
                    options={getComposerEnterBehaviorOptions().map((option) => ({ value: option.value, label: t(option.labelKey) }))}
                    onChange={setComposerEnterBehavior}
                />
                {isOwner && hubSettingsQuery.data ? (
                    <SettingsChoiceGroup
                        label={t('settings.chat.followUpDefault')}
                        description={followUpMutation.error instanceof Error
                            ? followUpMutation.error.message
                            : t('settings.chat.followUpDefault.desc')}
                        value={followUpMutation.isPending ? followUpMutation.variables : hubSettingsQuery.data.followUpDefault ?? 'queue'}
                        options={[
                            { value: 'steer', label: t('settings.chat.followUpDefault.steer') },
                            { value: 'queue', label: t('settings.chat.followUpDefault.queue') },
                        ]}
                        onChange={(value) => {
                            if (!followUpMutation.isPending) followUpMutation.mutate(value)
                        }}
                    />
                ) : null}
                {isOwner && hubSettingsQuery.data ? (
                    <SettingsSwitch
                        label={t('settings.chat.continueQueueAfterStop')}
                        description={continueQueueMutation.error instanceof Error
                            ? continueQueueMutation.error.message
                            : t('settings.chat.continueQueueAfterStop.desc')}
                        checked={continueQueueMutation.isPending
                            ? continueQueueMutation.variables
                            : hubSettingsQuery.data.continueQueueAfterStop !== false}
                        disabled={continueQueueMutation.isPending}
                        onChange={(checked) => {
                            if (!continueQueueMutation.isPending) continueQueueMutation.mutate(checked)
                        }}
                    />
                ) : null}
                <ComposerToolbarLayoutControl />
            </SettingsSection>
            <SettingsSection title={t('settings.chat.scroll')}>
                <SettingsSwitch
                    label={t('settings.chat.restoreScroll')}
                    description={t('settings.chat.restoreScroll.desc')}
                    checked={restoreChatScroll}
                    onChange={setRestoreChatScroll}
                />
            </SettingsSection>
            <SettingsSection title={t('settings.chat.tools')}>
                <SettingsSwitch
                    label={t('settings.chat.conciseView')}
                    description={t('settings.chat.conciseView.desc')}
                    checked={conciseChatMode}
                    onChange={setConciseChatMode}
                />
                <SettingsChoiceGroup
                    label={t('settings.chat.toolCardDisplay')}
                    value={toolCardDisplayMode}
                    options={getToolCardDisplayModeOptions().map((option) => ({ value: option.value, label: t(option.labelKey) }))}
                    onChange={setToolCardDisplayMode}
                    columns={3}
                >
                    <ToolCardDisplayModePreview mode={toolCardDisplayMode} />
                </SettingsChoiceGroup>
                <SettingsSwitch
                    label={t('settings.chat.codexExplorationCollapsed')}
                    description={t('settings.chat.codexExplorationCollapsed.desc')}
                    checked={codexExplorationCollapsed}
                    onChange={setCodexExplorationCollapsed}
                    disabled={toolCardDisplayMode === 'grouped'}
                />
                <SettingsSwitch
                    label={t('settings.chat.reasoningCollapsed')}
                    description={t('settings.chat.reasoningCollapsed.desc')}
                    checked={reasoningCollapsed}
                    onChange={setReasoningCollapsed}
                />
            </SettingsSection>
            <SettingsSection title={t('settings.chat.colors')}>
                <ChatSurfaceColorControl label={t('settings.chat.groupedToolBackground')} preference={toolGroupBackground} onPresetChange={(preset) => setToolGroupBackground(toPresetChatSurfaceColorPreference(preset))} onCustomChange={(value) => setToolGroupBackground(toCustomChatSurfaceColorPreference(value))} />
                <ChatSurfaceColorControl label={t('settings.chat.userMessageBackground')} preference={userMessageBackground} onPresetChange={(preset) => setUserMessageBackground(toPresetChatSurfaceColorPreference(preset))} onCustomChange={(value) => setUserMessageBackground(toCustomChatSurfaceColorPreference(value))} />
            </SettingsSection>
        </SettingsPageContent>
    )
}
