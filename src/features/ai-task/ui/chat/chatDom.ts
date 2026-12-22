import { Notice } from 'obsidian'
import { t } from '@/i18n'
import { applyIcon } from '@/ui/icons'

/** An icon that does something, with its name as the tooltip. */
export function iconButton(parent: HTMLElement, icon: string, label: string, onClick: (button: HTMLButtonElement) => void): HTMLButtonElement {
  const button = parent.createEl('button', {
    cls: 'clickable-icon ai-chat__icon-button',
    attr: { type: 'button', 'aria-label': label },
  })
  applyIcon(button, icon)
  button.addEventListener('click', (event) => {
    event.stopPropagation()
    onClick(button)
  })
  return button
}

export function textButton(parent: HTMLElement, text: string, onClick: () => void, cls = ''): HTMLButtonElement {
  const button = parent.createEl('button', { cls, text, attr: { type: 'button' } })
  button.addEventListener('click', onClick)
  return button
}

export function copyButton(parent: HTMLElement, text: () => string): HTMLButtonElement {
  return iconButton(parent, 'copy', t('aiChat.copy', 'Copy'), (button) => void copyText(button, text()))
}

/** Copies the text, and says so on the button for a moment. */
async function copyText(button: HTMLButtonElement, text: string): Promise<void> {
  try {
    await button.win.navigator.clipboard.writeText(text)
  } catch (error) {
    new Notice(error instanceof Error ? error.message : String(error))
    return
  }
  applyIcon(button, 'check')
  button.setAttr('aria-label', t('aiChat.copied', 'Copied'))
  window.setTimeout(() => {
    applyIcon(button, 'copy')
    button.setAttr('aria-label', t('aiChat.copy', 'Copy'))
  }, 1500)
}

/** Three dots that move while something is going on. */
export function workingDots(parent: HTMLElement): HTMLElement {
  const dots = parent.createSpan({ cls: 'ai-chat__dots', attr: { 'aria-hidden': 'true' } })
  for (let index = 0; index < 3; index += 1) dots.createSpan({ cls: 'ai-chat__dot' })
  return dots
}
