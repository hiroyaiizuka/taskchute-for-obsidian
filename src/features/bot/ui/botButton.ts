import { t } from '@/i18n'
import { textButton } from '@/features/ai-task/ui/chat/chatDom'
import { createIconSpan } from '@/ui/icons'
import { hasBots, type BotPlugin } from '../BotService'
import { openBotScreen } from '../openBotScreen'

/** A red number; hidden while there is none. */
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

/**
 * The button to the Bots, with how many questions wait: on today's list and
 * the tree. Null while there are no Bots to go to. `onRemove` gets what ends it.
 */
export function createBotButton(
  parent: HTMLElement,
  plugin: Pick<BotPlugin, 'app' | 'settings' | 'licenseManager' | 'bots'>,
  onRemove: (stop: () => void) => void,
): HTMLButtonElement | null {
  const { bots } = plugin
  if (!bots || !hasBots(plugin)) return null
  const button = parent.createEl('button', { cls: 'bot-button', attr: { type: 'button' } })
  button.createSpan({ text: '🤖', attr: { 'aria-hidden': 'true' } })
  button.createSpan({ cls: 'bot-button__label', text: t('bot.title', 'Bot') })
  const badge = button.createSpan({ cls: 'bot-badge' })
  const draw = (): void => drawBadge(badge, bots.store.waiting())
  draw()
  onRemove(bots.store.onChange(draw))
  button.addEventListener('click', (event) => {
    event.stopPropagation()
    void openBotScreen(plugin)
  })
  return button
}
