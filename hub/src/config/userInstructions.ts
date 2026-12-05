import type { Settings } from './settings'

function normalizeFolder(path: string): string {
    return path.length > 1 ? path.replace(/\/+$/, '') : path
}

/**
 * The operator instructions a session in `sessionPath` gets: every folder
 * prompt whose folder contains the session, from the outermost folder inward.
 * Undefined when there are none. Global instructions are not part of this:
 * they live in ~/.claude/CLAUDE.md, which Claude loads itself (SOF-52).
 */
export function buildUserInstructions(settings: Settings, sessionPath: string | null | undefined): string | undefined {
    const parts: string[] = []

    if (sessionPath) {
        const path = normalizeFolder(sessionPath)
        const matches = Object.entries(settings.folderPrompts ?? {})
            .map(([folder, prompt]) => [normalizeFolder(folder), prompt.trim()] as const)
            .filter(([folder, prompt]) => prompt
                && (path === folder || path.startsWith(folder === '/' ? '/' : `${folder}/`)))
            .sort(([a], [b]) => a.length - b.length)
        for (const [folder, prompt] of matches) {
            parts.push(`Instructions for ${folder}:\n${prompt}`)
        }
    }
    return parts.length > 0 ? parts.join('\n\n') : undefined
}
