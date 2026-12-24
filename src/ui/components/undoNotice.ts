import { Notice } from 'obsidian'
import { t } from '@/i18n'

const UNDO_MS = 8000

/** Says what was done, with a button that takes it back. */
export function showUndoNotice(message: string, undo: () => void): void {
  const notice = new Notice('', UNDO_MS)
  const el = notice.messageEl
  el.addClass('taskchute-undo-notice')
  el.createSpan({ text: message })
  const button = el.createEl('button', { text: t('common.undo', 'Undo'), attr: { type: 'button' } })
  button.addEventListener('click', () => {
    notice.hide()
    undo()
  })
}
