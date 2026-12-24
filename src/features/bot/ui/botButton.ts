import { textButton } from '@/features/ai-task/ui/chat/chatDom'
import { createIconSpan } from '@/ui/icons'

/** A number; hidden while there is none. */
export function drawBadge(el: HTMLElement, count: number): void {
  el.setText(count > 99 ? '99+' : String(count))
  el.toggleClass('is-hidden', count === 0)
}

export function iconTextButton(parent: HTMLElement, icon: string, text: string, onClick: () => void): HTMLButtonElement {
  const button = textButton(parent, '', onClick, 'bot-icon-button')
  createIconSpan(button, icon)
  button.createSpan({ text })
  return button
}
