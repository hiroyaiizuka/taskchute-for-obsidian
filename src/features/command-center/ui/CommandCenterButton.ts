import { setIcon, type App, type EventRef, type TAbstractFile } from 'obsidian'
import { t } from '@/i18n'
import { ItemsInbox } from '@/features/bot/ItemsInbox'
import { itemsFolderPath, type AiPathSource } from '@/features/bot/aiPaths'

export interface CommandCenterButtonOptions {
  app: App
  paths: AiPathSource | null | undefined
  /** Component#registerEvent of the screen that draws the button. */
  registerEvent: (ref: EventRef) => void
  onClick: () => void
}

/**
 * LEV-505: [司令塔 (n)] — the way into the command center from today and from
 * the tree. `n` is how many items in TaskChute/AI/Items/ wait for you
 * (`status: needs_you`); it is hidden at 0.
 */
export function renderCommandCenterButton(parent: HTMLElement, options: CommandCenterButtonOptions): HTMLButtonElement {
  const label = t('commandCenter.title', 'Command center')
  const button = parent.createEl('button', {
    cls: 'tc-screen-button tc-command-center-button',
    attr: { type: 'button', title: label, 'aria-label': label, 'data-testid': 'tc-command-center-button' },
  })
  setIcon(button.createSpan({ cls: 'tc-screen-button__icon' }), 'radar')
  button.createSpan({ cls: 'tc-screen-button__label', text: label })
  const badge = button.createSpan({ cls: 'tc-badge', attr: { 'data-testid': 'tc-command-center-badge' } })

  const inbox = new ItemsInbox(options.app, () => itemsFolderPath(options.paths))
  const refresh = () => {
    const n = inbox.needsYouCount()
    badge.setText(String(n))
    badge.classList.toggle('is-hidden', n === 0)
    button.setAttribute('aria-label', n > 0 ? `${label} (${n})` : label)
  }
  refresh()
  const onFile = (file: TAbstractFile | null, oldPath?: string) => {
    if (!button.isConnected) return
    if ((file && inbox.contains(file.path)) || (oldPath && inbox.contains(oldPath))) refresh()
  }
  options.registerEvent(options.app.metadataCache.on('changed', (file) => onFile(file)))
  options.registerEvent(options.app.vault.on('delete', (file) => onFile(file)))
  options.registerEvent(options.app.vault.on('rename', (file, oldPath) => onFile(file, oldPath)))

  button.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    options.onClick()
  })
  return button
}

/** ↑ (to the tree) and ↓ (to today): the arrows beside [司令塔]. */
export function renderScreenArrow(
  parent: HTMLElement,
  direction: 'up' | 'down',
  onClick: () => void,
): HTMLButtonElement {
  const label = direction === 'up' ? t('commandCenter.toTree', 'Tree') : t('commandCenter.toToday', 'Today')
  const button = parent.createEl('button', {
    cls: `tc-screen-button tc-screen-arrow tc-screen-arrow--${direction}`,
    attr: { type: 'button', title: label, 'aria-label': label, 'data-testid': `tc-screen-${direction}` },
  })
  setIcon(button, direction === 'up' ? 'arrow-up' : 'arrow-down')
  button.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    onClick()
  })
  return button
}
