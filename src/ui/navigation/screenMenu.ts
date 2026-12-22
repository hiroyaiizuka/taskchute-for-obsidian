import { setIcon } from 'obsidian'
import { t } from '@/i18n'
import { VIEW_TYPE_TASKCHUTE } from '@/types'
import { revealView } from '@/utils/showLeaf'
import { VIEW_EMOJI } from '@/ui/viewIcons'
import { openGoalScreen, openGoalTree } from '@/features/goal/registerGoalCommands'
import { hasBots, type BotPlugin } from '@/features/bot/BotService'
import { openBotScreen } from '@/features/bot/openBotScreen'
import { navigationItems } from './navigationItems'
import type { NavigationSection } from './NavigationSectionController'

type ScreenMenuPlugin = Pick<BotPlugin, 'app' | 'settings' | 'licenseManager' | 'bots'>

interface TaskChuteNavigation {
  navigationController?: { handleNavigationItemClick(section: NavigationSection): Promise<void> }
}

/**
 * The ☰ beside a screen's heading (goals, tree, projects): the same side panel
 * as the today list's ☰ (NavigationController), with the today list itself at
 * the top, so every screen reaches every other in one step. `current` is
 * marked as the active item; a screen the ☰ does not list passes null. The panel and its dimmed overlay live in the
 * screen's own content, as the today list's do.
 */
export function createScreenMenuButton(
  parent: HTMLElement,
  plugin: ScreenMenuPlugin,
  current: NavigationSection | null,
): HTMLButtonElement {
  const label = t('taskChuteView.header.openNavigation', 'Open navigation')
  const button = parent.createEl('button', {
    cls: 'clickable-icon taskchute-screen-menu',
    attr: { type: 'button', 'aria-label': label, title: label, 'aria-expanded': 'false' },
  })
  setIcon(button, 'menu')
  // A heading drawn again replaces its ☰: a panel the old one left open goes with it.
  removeStalePanels(parent.closest<HTMLElement>('.view-content') ?? parent)
  let overlay: HTMLElement | null = null
  let panel: HTMLElement | null = null
  const close = () => {
    overlay?.remove()
    panel?.remove()
    overlay = null
    panel = null
    button.setAttribute('aria-expanded', 'false')
  }
  const open = () => {
    const host = button.closest<HTMLElement>('.view-content') ?? parent
    removeStalePanels(host)
    overlay = host.createDiv({ cls: 'navigation-overlay' })
    overlay.addEventListener('click', close)
    panel = host.createDiv({ cls: 'navigation-panel taskchute-screen-menu__panel' })
    const nav = panel.createEl('nav', { cls: 'navigation-nav' })
    const addItem = (icon: string, text: string, active: boolean, go: () => Promise<unknown>) => {
      // Reached by Tab and taken with Enter or Space, as well as by a click.
      const item = nav.createDiv({ cls: 'navigation-nav-item', attr: { role: 'button', tabindex: '0' } })
      if (active) {
        item.addClass('active')
        item.setAttribute('aria-current', 'page')
      }
      item.createSpan({ cls: 'navigation-nav-icon', text: icon })
      item.createSpan({ cls: 'navigation-nav-label', text })
      const choose = () => {
        close()
        button.focus()
        if (!active) void go()
      }
      item.addEventListener('click', choose)
      item.addEventListener('keydown', (event: KeyboardEvent) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        choose()
      })
    }
    addItem(VIEW_EMOJI.today, t('taskChuteView.navigation.today', 'Today'), false, () =>
      revealView(plugin.app.workspace, VIEW_TYPE_TASKCHUTE),
    )
    for (const place of navigationItems(plugin.settings, (key, fallback) => t(`taskChuteView.${key}`, fallback), hasBots(plugin))) {
      addItem(place.icon, place.label, place.key === current, () => openPlace(plugin, place.key))
    }
    panel.addEventListener('keydown', (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      close()
      button.focus()
    })
    button.setAttribute('aria-expanded', 'true')
    nav.querySelector<HTMLElement>('.navigation-nav-item')?.focus()
  }
  button.addEventListener('click', (event) => {
    event.preventDefault()
    if (panel) close()
    else open()
  })
  return button
}

/** Takes away a screen menu's panel and overlay left in `host` by a ☰ that is gone. */
function removeStalePanels(host: HTMLElement): void {
  host.querySelectorAll(':scope > .taskchute-screen-menu__panel').forEach((panel) => {
    const overlay = panel.previousElementSibling
    if (overlay?.classList.contains('navigation-overlay')) overlay.remove()
    panel.remove()
  })
}

async function openPlace(plugin: ScreenMenuPlugin, section: NavigationSection): Promise<void> {
  try {
    if (section === 'goals') return await openGoalScreen(plugin)
    if (section === 'bots') return await openBotScreen(plugin)
    if (section === 'tree') return await openGoalTree(plugin)
    // Everything else is the today list's own ☰ item (dialogs, settings, the project board or base).
    const leaf = await revealView(plugin.app.workspace, VIEW_TYPE_TASKCHUTE)
    await (leaf.view as TaskChuteNavigation).navigationController?.handleNavigationItemClick(section)
  } catch (error) {
    console.error(`[ScreenMenu] Failed to open ${section}:`, error)
  }
}
