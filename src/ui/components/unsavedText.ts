import type { TFile } from 'obsidian'
import { t } from '@/i18n'

/** Text that was typed into a field and not saved, because the note changed elsewhere. */
export interface UnsavedText {
  text: string
  /** What the field showed before it was typed over. */
  shown: string
}

/** By note, so that a redraw, or leaving the screen and coming back, does not lose it. */
const unsaved = new WeakMap<TFile, Map<string, UnsavedText>>()

export function unsavedText(file: TFile, field: string): UnsavedText | undefined {
  return unsaved.get(file)?.get(field)
}

export function keepUnsavedText(file: TFile, field: string, text: UnsavedText): void {
  const fields = unsaved.get(file) ?? new Map<string, UnsavedText>()
  fields.set(field, text)
  unsaved.set(file, fields)
}

export function dropUnsavedText(file: TFile, field: string): void {
  unsaved.get(file)?.delete(field)
}

/** Under a field with unsaved text: puts the note's text in its place. */
export function showLatestButton(field: HTMLTextAreaElement, onClick: () => void): void {
  hideLatestButton(field)
  const button = field.ownerDocument.win.createEl('button')
  button.type = 'button'
  button.className = 'taskchute-show-latest'
  button.textContent = t('common.showLatest', 'Show the latest')
  button.addEventListener('click', (event) => {
    event.preventDefault()
    onClick()
  })
  field.after(button)
}

export function hideLatestButton(field: HTMLTextAreaElement): void {
  const next = field.nextElementSibling
  if (next?.classList.contains('taskchute-show-latest')) next.remove()
}
