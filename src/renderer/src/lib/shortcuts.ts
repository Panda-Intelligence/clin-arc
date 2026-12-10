// Keyboard shortcuts for the review workbench.
//
//   J / K          next / previous finding in the current filtered order
//   1 – 4          choose a decision (Confirm, Mark verified, Dismiss, Defer)
//   Mod + Enter    record the decision (Cmd on macOS, Ctrl elsewhere; works while typing a note)
//
// Single-key shortcuts never fire while the user types in a field, while an IME composition is
// active, or while a dialog is open.

const isEditable = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))

export const isDialogOpen = (): boolean => document.querySelector('[role="dialog"]') !== null

/** True for an unmodified key press that is free to act as a single-key shortcut. */
export const isPlainShortcut = (event: KeyboardEvent): boolean =>
  !event.defaultPrevented &&
  !event.isComposing &&
  !event.metaKey &&
  !event.ctrlKey &&
  !event.altKey &&
  !isEditable(event.target) &&
  !isDialogOpen()

/** True for Cmd+Enter (macOS) or Ctrl+Enter (elsewhere) outside a dialog. */
export const isSubmitShortcut = (event: KeyboardEvent): boolean =>
  event.key === 'Enter' &&
  (event.metaKey || event.ctrlKey) &&
  !event.isComposing &&
  !event.defaultPrevented &&
  !isDialogOpen()

const isMac = (): boolean =>
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

/** The submit shortcut as shown in a tooltip, e.g. "⌘↵" or "Ctrl+Enter". */
export const submitShortcutLabel = (): string => (isMac() ? '⌘↵' : 'Ctrl+Enter')

/** The submit shortcut for `aria-keyshortcuts`. */
export const submitShortcutAria = (): string => (isMac() ? 'Meta+Enter' : 'Control+Enter')
