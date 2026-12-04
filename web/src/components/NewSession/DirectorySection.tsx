import { useEffect, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { Suggestion } from '@/hooks/useActiveSuggestions'
import { Autocomplete } from '@/components/ChatInput/Autocomplete'
import { FloatingOverlay } from '@/components/ChatInput/FloatingOverlay'
import { useTranslation } from '@/lib/use-translation'
import { getPathDisplayName } from '@/utils/path'
import { DirectoryInput } from './DirectoryInput'

function FolderIcon(props: { className?: string }) {
    return (
        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={props.className}>
            <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
        </svg>
    )
}

function trimTrailingSlashes(path: string): string {
    return path.length > 1 ? path.replace(/\/+$/, '') : path
}

export function joinBaseDirectory(base: string, folder: string): string {
    const name = folder.trim().replace(/^\/+/, '')
    if (!name) return ''
    const root = trimTrailingSlashes(base.trim())
    return root ? `${root === '/' ? '' : root}/${name}` : name
}

/**
 * Splits a full path into the base field and the folder field: below `base`
 * keeps `base`; elsewhere (a recent path, a browsed folder) the parent
 * becomes the base so both fields still describe the chosen path.
 */
export function splitDirectory(directory: string, base: string): { base: string; folder: string } {
    const root = trimTrailingSlashes(base.trim())
    if (!directory) return { base: root, folder: '' }
    if (root && directory.startsWith(`${root === '/' ? '' : root}/`)) {
        return { base: root, folder: directory.slice(root === '/' ? 1 : root.length + 1) }
    }
    const path = trimTrailingSlashes(directory)
    const cut = path.lastIndexOf('/')
    if (cut <= 0) return { base: cut === 0 ? '/' : '', folder: path.slice(cut + 1) }
    return { base: path.slice(0, cut), folder: path.slice(cut + 1) }
}

export function DirectorySection(props: {
    directory: string
    /** Hub default directory: when set, the form asks only for the folder below it. */
    baseDirectory?: string | null
    suggestions: readonly Suggestion[]
    selectedIndex: number
    isDisabled: boolean
    recentPaths: string[]
    statusMessage?: string | null
    statusTone?: 'warning' | 'error' | null
    onDirectoryChange: (value: string) => void
    onDirectoryFocus: () => void
    onDirectoryBlur: () => void
    onDirectoryKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => void
    onSuggestionSelect: (index: number) => void
    onPathClick: (path: string) => void
    onChooseFolder?: () => void
}) {
    const { t } = useTranslation()
    const [pathSelection, setPathSelection] = useState(0)
    const splitMode = Boolean(props.baseDirectory)
    const [base, setBase] = useState(() => splitDirectory(props.directory, props.baseDirectory ?? '').base)
    // A path set from outside (recent path, browse, suggestion) that is not
    // below the current base moves the base to its parent.
    useEffect(() => {
        if (!splitMode) return
        setBase((current) => splitDirectory(props.directory, current).base || current)
    }, [props.directory, splitMode])
    useEffect(() => {
        if (props.baseDirectory && !props.directory) setBase(trimTrailingSlashes(props.baseDirectory))
    }, [props.baseDirectory]) // eslint-disable-line react-hooks/exhaustive-deps
    const folder = splitMode ? splitDirectory(props.directory, base).folder : ''

    return (
        <div className="flex flex-col gap-1.5 px-3 py-3">
            <label className="text-xs font-medium text-[var(--app-hint)]">
                {t('newSession.directory')}
            </label>
            <div className="flex items-start gap-2">
                {splitMode ? (
                    <div className="flex min-w-0 flex-[2] items-center gap-1">
                        <DirectoryInput
                            type="text"
                            revealTailKey={pathSelection}
                            aria-label={t('newSession.baseDirectory')}
                            value={base}
                            onChange={(event) => {
                                const next = event.target.value
                                setBase(next)
                                props.onDirectoryChange(joinBaseDirectory(next, folder))
                            }}
                            disabled={props.isDisabled}
                            className="w-full min-w-0 rounded-md border border-[var(--app-border)] bg-[var(--app-subtle-bg)] p-2 text-sm text-[var(--app-hint)] focus:text-[var(--app-fg)] focus:outline-none focus:ring-2 focus:ring-[var(--app-link)] disabled:opacity-50"
                        />
                        <span className="shrink-0 text-sm text-[var(--app-hint)]">/</span>
                    </div>
                ) : null}
                <div className="relative flex-1 min-w-0">
                    <DirectoryInput
                        type="text"
                        revealTailKey={pathSelection}
                        aria-label={splitMode ? t('newSession.folderName') : t('newSession.directory')}
                        placeholder={splitMode ? t('newSession.folderNamePlaceholder') : t('newSession.placeholder')}
                        value={splitMode ? folder : props.directory}
                        onChange={(event) => props.onDirectoryChange(
                            splitMode ? joinBaseDirectory(base, event.target.value) : event.target.value
                        )}
                        onKeyDown={props.onDirectoryKeyDown}
                        onFocus={props.onDirectoryFocus}
                        onBlur={props.onDirectoryBlur}
                        disabled={props.isDisabled}
                        className="w-full rounded-md border border-[var(--app-border)] bg-[var(--app-bg)] p-2 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--app-link)] disabled:opacity-50"
                    />
                    {props.suggestions.length > 0 && (
                        <div className="absolute top-full left-0 right-0 z-10 mt-1">
                            <FloatingOverlay maxHeight={200}>
                                <Autocomplete
                                    suggestions={props.suggestions}
                                    selectedIndex={props.selectedIndex}
                                    onSelect={props.onSuggestionSelect}
                                />
                            </FloatingOverlay>
                        </div>
                    )}
                </div>
                {props.onChooseFolder && (
                    <button
                        type="button"
                        onClick={props.onChooseFolder}
                        disabled={props.isDisabled}
                        className="self-stretch shrink-0 flex items-center gap-1 rounded-md border border-[var(--app-border)] bg-[var(--app-subtle-bg)] px-2 py-2 text-xs text-[var(--app-fg)] hover:bg-[var(--app-secondary-bg)] transition-colors disabled:opacity-50"
                        title={t('newSession.browse')}
                    >
                        <FolderIcon className="h-3.5 w-3.5" />
                        {t('newSession.browse')}
                    </button>
                )}
            </div>

            {props.recentPaths.length > 0 && (
                <div className="flex flex-col gap-1 mt-1">
                    <span className="text-xs text-[var(--app-hint)]">{t('newSession.recent')}:</span>
                    <div className="flex flex-wrap gap-1">
                        {props.recentPaths.map((path) => (
                            <button
                                key={path}
                                type="button"
                                onClick={() => {
                                    setPathSelection(value => value + 1)
                                    props.onPathClick(path)
                                }}
                                disabled={props.isDisabled}
                                className="rounded bg-[var(--app-subtle-bg)] px-2 py-1 text-xs text-[var(--app-fg)] hover:bg-[var(--app-secondary-bg)] transition-colors truncate max-w-[200px] disabled:opacity-50"
                                title={path}
                                aria-label={path}
                            >
                                {getPathDisplayName(path)}
                            </button>
                        ))}
                    </div>
                </div>
            )}

            {props.statusMessage ? (
                <div
                    className={`mt-1 rounded-md px-2 py-1 text-xs ${
                        props.statusTone === 'error'
                            ? 'bg-red-50 text-red-600 dark:bg-red-900/20 dark:text-red-400'
                            : 'bg-amber-500/10 text-[var(--app-hint)]'
                    }`}
                >
                    {props.statusMessage}
                </div>
            ) : null}
        </div>
    )
}
