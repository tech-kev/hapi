/**
 * Global chat shortcuts stay out of fields that consume typing (inputs,
 * selects, other editors, dialogs). The rich composer itself is allowed.
 */
export function isShortcutBlockedTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false
    if (target.closest('[data-testid="rich-composer-input"]') !== null) return false
    if (target.closest('[role="dialog"]') !== null) return true
    if (target instanceof HTMLInputElement) return true
    if (target instanceof HTMLSelectElement) return true
    if (target.isContentEditable === true) return true
    return target.getAttribute('contenteditable') === 'true'
}
