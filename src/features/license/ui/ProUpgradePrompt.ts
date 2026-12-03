import { Platform, type App } from 'obsidian'
import { getCurrentLocale, t } from '@/i18n'
import { isAiTaskLicensed, type AiTaskAvailabilityHost } from '@/features/ai-task/availability'
import { licensePurchaseUrl } from '../config'

/**
 * "Upgrade to Pro" at an AI entry point (LEV-432) — the one component every
 * AI feature uses for people without a license.
 *
 * Shown only on desktop, where Pro unlocks something: AI tasks run a local
 * CLI, so on a phone a license would buy nothing and nothing is shown. It is
 * drawn only where the person is looking (a dialog they opened); it never
 * pops up by itself, and the dismissible form stays closed once closed.
 */
export function shouldOfferProUpgrade(host: AiTaskAvailabilityHost): boolean {
  return Platform.isDesktop && !isAiTaskLicensed(host)
}

export interface ProUpgradePromptOptions {
  app: App
  /** The plugin's id, to open its settings for entering a license. */
  pluginId: string
  /** What Pro would unlock here, in one sentence. */
  message?: string
  /**
   * Makes the prompt closable. Once closed it stays closed on this device
   * (per key), so it never nags.
   */
  dismissKey?: string
}

const DISMISS_PREFIX = 'taskchute-pro-upgrade-dismissed:'

type LocalStorageApp = App & {
  loadLocalStorage?: (key: string) => unknown
  saveLocalStorage?: (key: string, value: unknown) => void
  setting?: {
    open(): void
    openTabById(id: string): void
    activeTab?: { containerEl?: HTMLElement } | null
  }
}

/**
 * Opens TaskChute's settings at "Pro settings", where the license code is
 * entered. Obsidian has no API to open a sub-page, so this presses the page's
 * entry once the tab has drawn it; if it never appears, the tab stays open at
 * its top, which is still the right screen.
 */
export function openLicenseSettings(app: App, pluginId: string): void {
  const setting = (app as LocalStorageApp).setting
  setting?.open()
  setting?.openTabById(pluginId)
  const heading = t('settings.pro.heading', 'Pro settings')
  const deadline = Date.now() + 2000
  const press = () => {
    const root = setting?.activeTab?.containerEl
    const entry = root
      ? Array.from(root.querySelectorAll<HTMLElement>('.setting-item')).find(
          (item) => item.querySelector('.setting-item-name')?.textContent?.trim() === heading,
        )
      : undefined
    if (entry) {
      entry.click()
      return
    }
    if (Date.now() < deadline) window.setTimeout(press, 50)
  }
  window.setTimeout(press, 0)
}

/** Draws the prompt into `parent`; null when it was dismissed before. */
export function renderProUpgradePrompt(
  parent: HTMLElement,
  options: ProUpgradePromptOptions,
): HTMLElement | null {
  const app = options.app as LocalStorageApp
  const storageKey = options.dismissKey ? `${DISMISS_PREFIX}${options.dismissKey}` : null
  if (storageKey && app.loadLocalStorage?.(storageKey) === true) return null

  const box = parent.createDiv({
    cls: `taskchute-pro-upgrade${storageKey ? ' is-dismissible' : ''}`,
    attr: { role: 'note' },
  })
  const body = box.createDiv({ cls: 'taskchute-pro-upgrade__body' })
  body.createDiv({
    cls: 'taskchute-pro-upgrade__title',
    text: t('proUpgrade.title', 'Upgrade to TaskChute Plus Pro'),
  })
  body.createDiv({
    cls: 'taskchute-pro-upgrade__message',
    text: options.message ?? t('proUpgrade.message', 'This AI feature needs TaskChute Plus Pro.'),
  })
  const actions = body.createDiv({ cls: 'taskchute-pro-upgrade__actions' })
  const learn = actions.createEl('button', {
    cls: 'mod-cta taskchute-pro-upgrade__learn',
    text: t('proUpgrade.learnMore', 'About TaskChute Plus Pro'),
    attr: { type: 'button' },
  })
  learn.addEventListener('click', (event) => {
    event.preventDefault()
    activeWindow.open(licensePurchaseUrl(getCurrentLocale()))
  })
  const enter = actions.createEl('button', {
    cls: 'taskchute-pro-upgrade__license',
    text: t('proUpgrade.enterLicense', 'Enter a license code'),
    attr: { type: 'button' },
  })
  enter.addEventListener('click', (event) => {
    event.preventDefault()
    try {
      openLicenseSettings(app, options.pluginId)
    } catch (error) {
      console.warn('[ProUpgradePrompt] Could not open the settings', error)
    }
  })

  if (storageKey) {
    const label = t('proUpgrade.dismiss', 'Close')
    const close = box.createEl('button', {
      cls: 'clickable-icon taskchute-pro-upgrade__dismiss',
      text: '✕',
      attr: { type: 'button', 'aria-label': label, title: label },
    })
    close.addEventListener('click', (event) => {
      event.preventDefault()
      app.saveLocalStorage?.(storageKey, true)
      box.remove()
    })
  }
  return box
}
