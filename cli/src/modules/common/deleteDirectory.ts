import { lstat, rm, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute } from 'node:path'
import type { MachinePathPolicy } from '@/api/machinePathPolicy'

export type DeleteMachineDirectoryRequest = { path: string }
export type DeleteMachineDirectoryResponse = { success: true } | { success: false; error: string }

/**
 * Deletes a folder picked in the web browse dialog (SOF-20). Only folders
 * strictly inside a workspace root (or, without roots, inside the home
 * directory); never a root, never through a symlink.
 */
export async function deleteMachineDirectory(
    policy: MachinePathPolicy,
    params: DeleteMachineDirectoryRequest | undefined,
    home: string = homedir()
): Promise<DeleteMachineDirectoryResponse> {
    const rawPath = typeof params?.path === 'string' ? params.path.trim() : ''
    if (!rawPath || !isAbsolute(rawPath)) {
        return { success: false, error: 'An absolute path is required' }
    }
    try {
        if ((await lstat(rawPath)).isSymbolicLink()) {
            return { success: false, error: 'Refusing to delete through a symlink' }
        }
        const resolved = await policy.resolveForCheck(rawPath)
        if (!policy.isDeletableDirectory(resolved, home)) {
            return { success: false, error: 'Only folders inside a workspace root can be deleted' }
        }
        if (!(await stat(resolved)).isDirectory()) {
            return { success: false, error: 'Path is not a directory' }
        }
        await rm(resolved, { recursive: true })
        return { success: true }
    } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : 'Failed to delete directory' }
    }
}
