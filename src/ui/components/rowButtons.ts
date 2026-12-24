import { applyIcon, createIconSpan } from '../icons'

/** Adds one more item to the list above it, drawn as that list's next row. */
export function createAddRowButton(parent: HTMLElement, label: string): HTMLButtonElement {
  const button = parent.createEl('button', { cls: 'taskchute-add-row', attr: { type: 'button' } })
  createIconSpan(button, 'plus')
  button.createSpan({ text: label })
  return button
}

/** The × that takes one row out of a list. */
export function createRemoveRowButton(parent: HTMLElement, label: string): HTMLButtonElement {
  const button = parent.createEl('button', {
    cls: 'clickable-icon taskchute-remove-row',
    attr: { type: 'button', title: label, 'aria-label': label },
  })
  applyIcon(button, 'x')
  return button
}
