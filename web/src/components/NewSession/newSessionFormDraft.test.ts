import { afterEach, describe, expect, it } from 'vitest'
import {
    clearNewSessionFormDraft,
    loadNewSessionFormDraft,
    newSessionDraftMatchesMachine,
    saveNewSessionFormDraft,
    shouldRestoreNewSessionFormDraft,
    type NewSessionFormDraft
} from './newSessionFormDraft'

const baseDraft: NewSessionFormDraft = {
    model: 'opus',
    machineId: 'machine-1',
    effort: 'high',
    permissionMode: 'plan',
    sessionType: 'worktree',
    worktreeName: 'feature'
}

describe('newSessionFormDraft', () => {
    afterEach(() => {
        clearNewSessionFormDraft()
    })

    it('round-trips the form fields through sessionStorage', () => {
        saveNewSessionFormDraft(baseDraft)
        expect(loadNewSessionFormDraft()).toEqual(baseDraft)
    })

    it('restores only when returning from browse with a directory in search', () => {
        expect(shouldRestoreNewSessionFormDraft({})).toBe(false)
        expect(shouldRestoreNewSessionFormDraft({ initialDirectory: '/tmp/proj' })).toBe(true)
        expect(shouldRestoreNewSessionFormDraft({
            initialDirectory: '/tmp/proj',
            initialMachineId: 'machine-1'
        })).toBe(true)
    })

    it('matches machine when draft has no machine id', () => {
        saveNewSessionFormDraft({ ...baseDraft, machineId: null })
        const loaded = loadNewSessionFormDraft()!
        expect(newSessionDraftMatchesMachine(loaded, 'machine-1')).toBe(true)
    })

    it('rejects draft when machine id differs', () => {
        saveNewSessionFormDraft({ ...baseDraft, machineId: 'machine-a' })
        const draft = loadNewSessionFormDraft()!
        expect(newSessionDraftMatchesMachine(draft, 'machine-b')).toBe(false)
    })

    it('drops the model and effort of a draft written for a removed agent', () => {
        sessionStorage.setItem('hapi:new-session-form-draft', JSON.stringify({
            agent: 'codex',
            model: 'gpt-5.6-sol',
            machineId: 'machine-1',
            effort: 'high',
            nativePermissionMode: 'yolo',
            sessionType: 'simple',
            worktreeName: ''
        }))

        expect(loadNewSessionFormDraft()).toEqual({
            model: 'auto',
            machineId: 'machine-1',
            effort: 'auto',
            permissionMode: 'default',
            sessionType: 'simple',
            worktreeName: ''
        })
    })

    it('drops a permission mode Claude does not offer', () => {
        sessionStorage.setItem('hapi:new-session-form-draft', JSON.stringify({
            ...baseDraft,
            permissionMode: 'safe-yolo'
        }))
        expect(loadNewSessionFormDraft()?.permissionMode).toBe('default')
    })
})
