import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ApiClient } from '@/api/client'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { queryKeys } from '@/lib/query-keys'
import { useTranslation } from '@/lib/use-translation'

/**
 * Folder settings (SOF-22): instructions every session in `directory` (and
 * below it) gets in its system prompt. Stored in the hub settings, so agents
 * cannot change them; they apply from the next session start.
 */
export function FolderInstructionsDialog(props: {
    api: ApiClient
    directory: string
    displayName: string
    onClose: () => void
}) {
    const { t } = useTranslation()
    const queryClient = useQueryClient()
    const hubSettings = useQuery({
        queryKey: queryKeys.hubSettings,
        queryFn: async () => props.api.getHubSettings(),
        staleTime: 30_000,
        retry: false
    })
    const stored = hubSettings.data?.folderPrompts?.[props.directory] ?? ''
    const [text, setText] = useState(stored)
    useEffect(() => setText(stored), [stored])

    const save = useMutation({
        mutationFn: async () => props.api.updateHubSettings({
            folderPrompt: { path: props.directory, prompt: text.trim() || null }
        }),
        onSuccess: (data) => {
            queryClient.setQueryData(queryKeys.hubSettings, data)
            props.onClose()
        }
    })

    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="max-w-xl">
                <DialogHeader>
                    <DialogTitle>{t('folderSettings.title', { name: props.displayName })}</DialogTitle>
                    <DialogDescription className="mt-2 text-left">
                        {t('folderSettings.instructions.description')}
                    </DialogDescription>
                </DialogHeader>
                <div className="mt-3 truncate font-mono text-xs text-[var(--app-hint)]" title={props.directory}>
                    {props.directory}
                </div>
                <textarea
                    aria-label={t('folderSettings.instructions.label')}
                    value={text}
                    onChange={(event) => setText(event.target.value)}
                    disabled={hubSettings.isPending || save.isPending}
                    rows={10}
                    className="mt-2 w-full resize-y rounded-md border border-[var(--app-border)] bg-[var(--app-bg)] p-2 font-mono text-sm text-[var(--app-fg)] focus:outline-none focus:ring-2 focus:ring-[var(--app-link)]"
                />
                {save.error instanceof Error ? (
                    <div className="mt-2 rounded-md bg-red-50 p-2 text-sm text-red-600 dark:bg-red-900/20 dark:text-red-400">
                        {save.error.message}
                    </div>
                ) : null}
                <div className="mt-4 flex justify-end gap-2">
                    <Button type="button" variant="secondary" onClick={props.onClose} disabled={save.isPending}>
                        {t('button.cancel')}
                    </Button>
                    <Button
                        type="button"
                        onClick={() => save.mutate()}
                        disabled={hubSettings.isPending || save.isPending || text.trim() === stored.trim()}
                    >
                        {t('button.save')}
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    )
}
