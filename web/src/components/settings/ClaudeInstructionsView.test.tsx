import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ApiClient } from '@/api/client'
import { I18nProvider } from '@/lib/i18n-context'
import type { Machine } from '@/types/api'
import { ClaudeInstructionsView } from './ClaudeInstructionsView'

const machine = (id: string, active = true) => ({ id, active, metadata: { host: `host-${id}` } }) as unknown as Machine

function renderView(api: Partial<ApiClient>) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return render(
        <QueryClientProvider client={queryClient}>
            <I18nProvider>
                <ClaudeInstructionsView api={api as ApiClient} />
            </I18nProvider>
        </QueryClientProvider>
    )
}

describe('ClaudeInstructionsView (SOF-52)', () => {
    it('shows the machine CLAUDE.md read only, without an edit control', async () => {
        renderView({
            getMachines: vi.fn(async () => ({ machines: [machine('m1')] })),
            getMachineClaudeInstructions: vi.fn(async () => ({
                success: true,
                path: '/home/kevin/.claude/CLAUDE.md',
                content: '# Sprache\n\nAntworte immer auf Deutsch.'
            }))
        })
        expect(await screen.findByText(/Antworte immer auf Deutsch\./)).toBeInTheDocument()
        expect(screen.getByText('/home/kevin/.claude/CLAUDE.md')).toBeInTheDocument()
        expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
        expect(screen.queryByRole('button')).not.toBeInTheDocument()
    })

    it('says so when the file is missing or no machine is online', async () => {
        const { unmount } = renderView({
            getMachines: vi.fn(async () => ({ machines: [machine('m1')] })),
            getMachineClaudeInstructions: vi.fn(async () => ({ success: true, path: '/x/CLAUDE.md', content: null }))
        })
        expect(await screen.findByText('No CLAUDE.md on this machine yet.')).toBeInTheDocument()
        unmount()

        renderView({ getMachines: vi.fn(async () => ({ machines: [machine('m2', false)] })) })
        expect(await screen.findByText('No machine online.')).toBeInTheDocument()
    })
})
