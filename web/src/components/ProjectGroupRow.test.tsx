import { fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import type { ApiClient } from '@/api/client'
import { ProjectGroupRow } from './ProjectGroupRow'

vi.mock('@/lib/use-translation', () => ({
    useTranslation: () => ({ t: (key: string) => key })
}))

vi.mock('@/lib/toast-context', () => ({
    useAddToast: () => vi.fn()
}))

function renderRow(api: Partial<ApiClient>) {
    const onClick = vi.fn()
    render(
        <QueryClientProvider client={new QueryClient()}>
            <ProjectGroupRow
                className="row"
                directory="/home/kevin/projekte/hapi"
                displayName="hapi"
                sessions={[]}
                api={api as ApiClient}
                onClick={onClick}
            >
                <span>hapi</span>
            </ProjectGroupRow>
        </QueryClientProvider>
    )
    return { onClick }
}

describe('ProjectGroupRow', () => {
    it('opens the folder menu from the ⋯ button without toggling the group', () => {
        const { onClick } = renderRow({ getHubSettings: vi.fn() })

        fireEvent.click(screen.getByRole('button', { name: 'sessions.group.menu' }))

        expect(onClick).not.toHaveBeenCalled()
        expect(screen.getByRole('menuitem', { name: 'folderSettings.instructions.menu' })).toBeInTheDocument()
    })

    it('saves the folder instructions through the hub settings', async () => {
        const updateHubSettings = vi.fn(async () => ({ folderPrompts: { '/home/kevin/projekte/hapi': 'Nie Port 3006.' } }))
        renderRow({
            getHubSettings: vi.fn(async () => ({ folderPrompts: {} })) as never,
            updateHubSettings: updateHubSettings as never
        })

        fireEvent.click(screen.getByRole('button', { name: 'sessions.group.menu' }))
        fireEvent.click(screen.getByRole('menuitem', { name: 'folderSettings.instructions.menu' }))
        const textarea = await screen.findByRole('textbox', { name: 'folderSettings.instructions.label' })
        await vi.waitFor(() => expect(textarea).not.toBeDisabled())
        fireEvent.change(textarea, { target: { value: 'Nie Port 3006.' } })
        fireEvent.click(screen.getByRole('button', { name: 'button.save' }))

        await vi.waitFor(() => expect(updateHubSettings).toHaveBeenCalledWith({
            folderPrompt: { path: '/home/kevin/projekte/hapi', prompt: 'Nie Port 3006.' }
        }))
    })
})
