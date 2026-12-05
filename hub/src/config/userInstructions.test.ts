import { describe, expect, it } from 'bun:test'
import { buildUserInstructions } from './userInstructions'

describe('buildUserInstructions', () => {
    const settings = {
        systemPrompt: 'Antworte auf Deutsch.',
        folderPrompts: {
            '/home/kevin/projekte': 'Projekte liegen hier.',
            '/home/kevin/projekte/hapi/': 'Nie Port 3006 anfassen.',
            '/home/kevin/projekte/hapi-other': 'Nicht für hapi.',
            '/srv': '   '
        }
    }

    it('combines every enclosing folder, outermost first, and leaves out the old global prompt (SOF-52)', () => {
        expect(buildUserInstructions(settings, '/home/kevin/projekte/hapi/web')).toBe([
            'Instructions for /home/kevin/projekte:\nProjekte liegen hier.',
            'Instructions for /home/kevin/projekte/hapi:\nNie Port 3006 anfassen.'
        ].join('\n\n'))
    })

    it('does not match sibling folders sharing a name prefix', () => {
        expect(buildUserInstructions(settings, '/home/kevin/projekte/hapi')).not.toContain('Nicht für hapi.')
    })

    it('is undefined without any folder prompt', () => {
        expect(buildUserInstructions({}, '/srv/x')).toBeUndefined()
        expect(buildUserInstructions({ systemPrompt: 'Antworte auf Deutsch.' }, '/srv/x')).toBeUndefined()
        expect(buildUserInstructions({ folderPrompts: { '/srv': ' ' } }, '/srv/x')).toBeUndefined()
    })
})
