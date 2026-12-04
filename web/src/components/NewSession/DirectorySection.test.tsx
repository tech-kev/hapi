import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { DirectorySection, joinBaseDirectory, splitDirectory } from './DirectorySection'

vi.mock('@/lib/use-translation', () => ({
    useTranslation: () => ({ t: (key: string) => key })
}))

describe('base directory split', () => {
    it('joins base and folder and keeps an empty folder empty', () => {
        expect(joinBaseDirectory('/home/kevin/projekte/', 'app')).toBe('/home/kevin/projekte/app')
        expect(joinBaseDirectory('/home/kevin/projekte', '  ')).toBe('')
        expect(joinBaseDirectory('/', 'tmp')).toBe('/tmp')
    })

    it('keeps the base for paths below it and moves it to the parent otherwise', () => {
        expect(splitDirectory('/home/kevin/projekte/app/web', '/home/kevin/projekte')).toEqual({ base: '/home/kevin/projekte', folder: 'app/web' })
        expect(splitDirectory('', '/home/kevin/projekte/')).toEqual({ base: '/home/kevin/projekte', folder: '' })
        expect(splitDirectory('/srv/other/tool', '/home/kevin/projekte')).toEqual({ base: '/srv/other', folder: 'tool' })
    })
})

describe('DirectorySection', () => {
    it('asks only for the folder name below the hub default directory', () => {
        const onDirectoryChange = vi.fn()
        render(
            <DirectorySection
                directory=""
                baseDirectory="/home/kevin/projekte"
                suggestions={[]}
                selectedIndex={0}
                isDisabled={false}
                recentPaths={[]}
                onDirectoryChange={onDirectoryChange}
                onDirectoryFocus={vi.fn()}
                onDirectoryBlur={vi.fn()}
                onDirectoryKeyDown={vi.fn()}
                onSuggestionSelect={vi.fn()}
                onPathClick={vi.fn()}
            />
        )

        expect(screen.getByLabelText('newSession.baseDirectory')).toHaveValue('/home/kevin/projekte')
        fireEvent.change(screen.getByLabelText('newSession.folderName'), { target: { value: 'neu' } })
        expect(onDirectoryChange).toHaveBeenCalledWith('/home/kevin/projekte/neu')
    })

    it('stretches the Browse button to the directory input height', () => {
        render(
            <DirectorySection
                directory=""
                suggestions={[]}
                selectedIndex={0}
                isDisabled={false}
                recentPaths={[]}
                onDirectoryChange={vi.fn()}
                onDirectoryFocus={vi.fn()}
                onDirectoryBlur={vi.fn()}
                onDirectoryKeyDown={vi.fn()}
                onSuggestionSelect={vi.fn()}
                onPathClick={vi.fn()}
                onChooseFolder={vi.fn()}
            />
        )

        expect(screen.getByRole('button', { name: 'newSession.browse' })).toHaveClass('self-stretch')
    })

    it('shows the last two path segments while preserving the full path on click', () => {
        const onPathClick = vi.fn()
        const path = 'C:\\Users\\Ananovo\\Downloads\\Agent\\Hapi'

        render(
            <DirectorySection
                directory=""
                suggestions={[]}
                selectedIndex={0}
                isDisabled={false}
                recentPaths={[path]}
                onDirectoryChange={vi.fn()}
                onDirectoryFocus={vi.fn()}
                onDirectoryBlur={vi.fn()}
                onDirectoryKeyDown={vi.fn()}
                onSuggestionSelect={vi.fn()}
                onPathClick={onPathClick}
            />
        )

        const recentPath = screen.getByRole('button', { name: path })
        expect(recentPath).toHaveTextContent('Agent/Hapi')
        expect(recentPath).toHaveAttribute('title', path)

        fireEvent.click(recentPath)
        expect(onPathClick).toHaveBeenCalledWith(path)
    })
})
