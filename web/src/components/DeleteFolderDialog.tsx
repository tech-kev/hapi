import { useState } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { useTranslation } from '@/lib/use-translation'

/** Confirms deleting a folder from disk by typing its name (SOF-20). */
export function DeleteFolderDialog(props: {
    path: string
    name: string
    machineLabel: string
    onClose: () => void
    onConfirm: () => Promise<void>
}) {
    const { t } = useTranslation()
    const [typed, setTyped] = useState('')
    const [pending, setPending] = useState(false)
    const [error, setError] = useState<string | null>(null)

    const confirm = async () => {
        setPending(true)
        setError(null)
        try {
            await props.onConfirm()
            props.onClose()
        } catch (err) {
            setError(err instanceof Error ? err.message : t('dialog.error.default'))
        } finally {
            setPending(false)
        }
    }

    return (
        <Dialog open onOpenChange={(open) => !open && !pending && props.onClose()}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle>{t('folderBrowser.delete.title')}</DialogTitle>
                    <DialogDescription className="mt-2 text-left">
                        {t('folderBrowser.delete.description', { path: props.path, machine: props.machineLabel })}
                    </DialogDescription>
                </DialogHeader>
                <input
                    type="text"
                    aria-label={t('folderBrowser.delete.typeName')}
                    placeholder={props.name}
                    value={typed}
                    onChange={(event) => setTyped(event.target.value)}
                    disabled={pending}
                    autoFocus
                    className="mt-3 w-full rounded-md border border-[var(--app-border)] bg-[var(--app-bg)] p-2 text-sm text-[var(--app-fg)] focus:outline-none focus:ring-2 focus:ring-red-500"
                />
                {error ? (
                    <div className="mt-2 rounded-md bg-red-50 p-2 text-sm text-red-600 dark:bg-red-900/20 dark:text-red-400">{error}</div>
                ) : null}
                <div className="mt-4 flex justify-end gap-2">
                    <Button type="button" variant="secondary" onClick={props.onClose} disabled={pending}>
                        {t('button.cancel')}
                    </Button>
                    <Button
                        type="button"
                        variant="destructive"
                        onClick={() => void confirm()}
                        disabled={pending || typed.trim() !== props.name}
                    >
                        {pending ? t('folderBrowser.delete.confirming') : t('folderBrowser.delete.confirm')}
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    )
}
