import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import {
    CREATABLE_AGENT_FLAVORS,
    getPermissionModesForFlavor,
    getPermissionModeLabel,
    type AgentFlavor,
    type PermissionMode
} from '@hapi/protocol'
import type { UpdateHubSettingsRequest } from '@hapi/protocol/apiTypes'
import type { ResolvedPeerSpawnDefaults } from '@hapi/protocol/peerSpawnDefaults'
import { useTranslation, type Locale } from '@/lib/use-translation'
import { useAppContext } from '@/lib/app-context'
import { AccountSettings } from '@/components/settings/AccountSettings'
import { PushNotificationsControl } from '@/components/settings/PushNotificationsControl'
import { SettingsChoiceGroup, SettingsPageContent, SettingsRow, SettingsSection, SettingsSwitch } from '@/components/settings/SettingsPrimitives'
import { useFeatures, usePatchFeatures } from '@/hooks/queries/useFeatures'
import { queryKeys } from '@/lib/query-keys'

const locales: ReadonlyArray<{ value: Locale; label: string }> = [
    { value: 'en', label: 'English' },
    { value: 'de', label: 'Deutsch' },
    { value: 'zh-CN', label: '简体中文' },
    { value: 'ru', label: 'Русский' },
    { value: 'ja', label: '日本語' },
]

function getNamespace(token: string | null): string | null {
    if (!token) return null
    try {
        const payload = token.split('.')[1]
        if (!payload) return null
        const base64 = payload.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(payload.length / 4) * 4, '=')
        const decoded = JSON.parse(atob(base64)) as { ns?: unknown }
        return typeof decoded.ns === 'string' ? decoded.ns : null
    } catch {
        return null
    }
}

/** Global instructions for every session's system prompt (SOF-22). */
function GlobalInstructionsEditor(props: {
    stored: string
    isSaving: boolean
    error: string | null
    onSave: (text: string) => void
}) {
    const { t } = useTranslation()
    const [text, setText] = useState(props.stored)
    return (
        <SettingsRow
            label={t('settings.general.instructions.global')}
            description={props.error ?? t('settings.general.instructions.global.desc')}
        >
            <textarea
                aria-label={t('settings.general.instructions.global')}
                value={text}
                onChange={(event) => setText(event.target.value)}
                disabled={props.isSaving}
                rows={12}
                className="mt-2 w-full resize-y rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] p-2 font-mono text-sm text-[var(--app-fg)]"
            />
            <div className="mt-2 flex justify-end">
                <button
                    type="button"
                    onClick={() => props.onSave(text)}
                    disabled={props.isSaving || text.trim() === props.stored.trim()}
                    className="rounded-lg bg-[var(--app-button)] px-3 py-1.5 text-sm text-[var(--app-button-text)] disabled:opacity-50"
                >
                    {t('button.save')}
                </button>
            </div>
        </SettingsRow>
    )
}

export default function SettingsGeneralPage() {
    const { t, locale, setLocale } = useTranslation()
    const { api, token } = useAppContext()
    const queryClient = useQueryClient()
    const isOwner = getNamespace(token) === 'default'
    const { features, isLoading: featuresLoading } = useFeatures(api)
    const { setGithubPrAwareness, isPending } = usePatchFeatures(api)
    const awareness = features?.githubPrAwareness
    const envPinned = awareness?.source === 'env'
    const [featureError, setFeatureError] = useState<string | null>(null)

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

    const hubSettingsMutation = useMutation({
        mutationFn: async (patch: UpdateHubSettingsRequest) => {
            if (!api) throw new Error('API unavailable')
            return await api.updateHubSettings(patch)
        },
        onSuccess: (data) => {
            queryClient.setQueryData(queryKeys.hubSettings, data)
        },
    })

    const peerDefaults = hubSettingsQuery.data?.peerSpawnDefaults
    const agentOptions = CREATABLE_AGENT_FLAVORS.map((value) => ({ value, label: value }))
    const permissionOptions = getPermissionModesForFlavor(peerDefaults?.agent).map((mode) => ({
        value: mode,
        label: getPermissionModeLabel(mode)
    }))

    function updatePeerSpawnDefaults(next: ResolvedPeerSpawnDefaults) {
        if (hubSettingsMutation.isPending) return
        hubSettingsMutation.mutate({
            peerSpawnDefaults: {
                agent: next.agent,
                permissionMode: next.permissionMode,
                models: next.models
            }
        })
    }

    const currentModel = peerDefaults?.models[peerDefaults.agent] ?? ''

    return (
        <SettingsPageContent description={t('settings.general.description')}>
            <SettingsSection title={t('settings.language.label')}>
                <SettingsChoiceGroup hideLabel label={t('settings.language.label')} value={locale} options={locales} onChange={setLocale} />
            </SettingsSection>
            <SettingsSection title={t('settings.notifications.title')}>
                <PushNotificationsControl />
            </SettingsSection>
            {isOwner ? (
                <SettingsSection title={t('settings.general.githubPrAwareness')}>
                    <SettingsSwitch
                        label={t('settings.general.githubPrAwareness')}
                        description={featureError
                            ?? (envPinned
                                ? t('settings.general.githubPrAwareness.envPinned')
                                : t('settings.general.githubPrAwareness.desc'))}
                        checked={Boolean(awareness?.enabled)}
                        disabled={featuresLoading || !awareness || envPinned || isPending}
                        onChange={(checked) => {
                            void setGithubPrAwareness(checked)
                                .then(() => setFeatureError(null))
                                .catch((error) => {
                                    setFeatureError(error instanceof Error ? error.message : t('dialog.error.default'))
                                })
                        }}
                    />
                </SettingsSection>
            ) : null}
            {isOwner && features?.inputTranslation?.available ? (
                <SettingsSection title={t('settings.general.inputTranslation.title')}>
                    <SettingsSwitch
                        label={t('settings.general.inputTranslation.default')}
                        description={hubSettingsMutation.error instanceof Error && hubSettingsMutation.variables?.translateInputByDefault !== undefined
                            ? hubSettingsMutation.error.message
                            : t('settings.general.inputTranslation.default.desc')}
                        checked={hubSettingsQuery.data?.translateInputByDefault === true}
                        disabled={!hubSettingsQuery.data || hubSettingsMutation.isPending}
                        onChange={(checked) => {
                            if (hubSettingsMutation.isPending) return
                            hubSettingsMutation.mutate({ translateInputByDefault: checked })
                        }}
                    />
                </SettingsSection>
            ) : null}
            {isOwner ? (
                <SettingsSection
                    title={t('settings.general.sessionSummary.title')}
                    description={t('settings.general.sessionSummary.description')}
                >
                    {hubSettingsQuery.data ? (
                        <>
                            <SettingsSwitch
                                label={t('settings.general.sessionSummaryContract')}
                                description={t('settings.general.sessionSummaryContract.desc')}
                                checked={hubSettingsQuery.data.sessionSummaryContract}
                                onChange={(checked) => {
                                    if (hubSettingsMutation.isPending) return
                                    hubSettingsMutation.mutate({ sessionSummaryContract: checked })
                                }}
                            />
                            <SettingsSwitch
                                label={t('settings.general.sessionSummaryInChat')}
                                description={t('settings.general.sessionSummaryInChat.desc')}
                                checked={hubSettingsQuery.data.sessionSummaryInChat}
                                onChange={(checked) => {
                                    if (hubSettingsMutation.isPending) return
                                    hubSettingsMutation.mutate({ sessionSummaryInChat: checked })
                                }}
                            />
                        </>
                    ) : null}
                </SettingsSection>
            ) : null}
            {isOwner ? (
                <SettingsSection
                    title={t('settings.general.agents.title')}
                    description={t('settings.general.agents.description')}
                >
                    {peerDefaults ? (
                        <>
                            <SettingsChoiceGroup
                                hideLabel
                                label={t('settings.general.peerSpawn.agent')}
                                description={t('settings.general.peerSpawn.agent.desc')}
                                value={peerDefaults.agent}
                                options={agentOptions}
                                columns={5}
                                onChange={(agent) => {
                                    updatePeerSpawnDefaults({
                                        ...peerDefaults,
                                        agent: agent as AgentFlavor
                                    })
                                }}
                            />
                            <SettingsChoiceGroup
                                hideLabel
                                label={t('settings.general.peerSpawn.permissionMode')}
                                description={t('settings.general.peerSpawn.permissionMode.desc')}
                                value={peerDefaults.permissionMode}
                                options={permissionOptions}
                                columns={4}
                                onChange={(permissionMode) => {
                                    updatePeerSpawnDefaults({
                                        ...peerDefaults,
                                        permissionMode: permissionMode as PermissionMode
                                    })
                                }}
                            />
                            <SettingsRow label={t('settings.general.peerSpawn.model')} description={t('settings.general.peerSpawn.model.desc')}>
                                <input
                                    key={`${peerDefaults.agent}:${currentModel}`}
                                    type="text"
                                    defaultValue={currentModel}
                                    onBlur={(event) => {
                                        const model = event.target.value.trim()
                                        if (model === currentModel) return
                                        // Empty string is the clear sentinel for this flavor override.
                                        updatePeerSpawnDefaults({
                                            ...peerDefaults,
                                            models: {
                                                ...peerDefaults.models,
                                                [peerDefaults.agent]: model
                                            }
                                        })
                                    }}
                                    className="w-full max-w-xs rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] px-3 py-2 text-sm text-[var(--app-fg)]"
                                />
                            </SettingsRow>
                        </>
                    ) : null}
                </SettingsSection>
            ) : null}
            {isOwner && hubSettingsQuery.data ? (
                <SettingsSection title={t('settings.general.instructions.title')}>
                    <GlobalInstructionsEditor
                        key={hubSettingsQuery.data.systemPrompt ?? ''}
                        stored={hubSettingsQuery.data.systemPrompt ?? ''}
                        isSaving={hubSettingsMutation.isPending}
                        error={hubSettingsMutation.error instanceof Error && hubSettingsMutation.variables?.systemPrompt !== undefined
                            ? hubSettingsMutation.error.message
                            : null}
                        onSave={(text) => hubSettingsMutation.mutate({ systemPrompt: text.trim() || null })}
                    />
                </SettingsSection>
            ) : null}
            {isOwner && hubSettingsQuery.data ? (
                <SettingsSection title={t('settings.general.newSession.title')}>
                    <SettingsRow
                        label={t('settings.general.newSession.baseDir')}
                        description={hubSettingsMutation.error instanceof Error && hubSettingsMutation.variables?.defaultSessionBaseDir !== undefined
                            ? hubSettingsMutation.error.message
                            : t('settings.general.newSession.baseDir.desc')}
                    >
                        <input
                            key={hubSettingsQuery.data.defaultSessionBaseDir ?? ''}
                            type="text"
                            aria-label={t('settings.general.newSession.baseDir')}
                            placeholder="/home/user/projects"
                            defaultValue={hubSettingsQuery.data.defaultSessionBaseDir ?? ''}
                            onBlur={(event) => {
                                const dir = event.target.value.trim()
                                if (dir === (hubSettingsQuery.data?.defaultSessionBaseDir ?? '')) return
                                hubSettingsMutation.mutate({ defaultSessionBaseDir: dir || null })
                            }}
                            className="mt-2 w-full max-w-md rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] px-3 py-2 text-sm text-[var(--app-fg)]"
                        />
                    </SettingsRow>
                </SettingsSection>
            ) : null}
            <SettingsSection title={t('settings.account.title')}>
                <AccountSettings />
            </SettingsSection>
        </SettingsPageContent>
    )
}
