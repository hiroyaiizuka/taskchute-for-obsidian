import { setIcon } from 'obsidian'
import { t } from '@/i18n'
import { VIEW_TYPE_TASKCHUTE, type TaskChutePluginLike } from '@/types'
import { revealView } from '@/utils/showLeaf'
import { VIEW_EMOJI } from '@/ui/viewIcons'
import { openGoalScreen, openGoalTree } from '@/features/goal/registerGoalCommands'
import { navigationItems } from './navigationItems'
import type { NavigationSection } from './NavigationSectionController'

type ScreenMenuPlugin = Pick<TaskChutePluginLike, 'app' | 'settings'>

interface TaskChuteNavigation {
  navigationController?: { handleNavigationItemClick(section: NavigationSection): Promise<void> }
}

/**
 * The ☰ beside a screen's heading (goals, tree, projects): the same side panel
 * as the today list's ☰ (NavigationController), with the today list itself at
 * the top, so every screen reaches every other in one step. `current` is
 * marked as the active item. The panel and its dimmed overlay live in the
 * screen's own content, as the today list's do.
 */
export function createScreenMenuButton(
  parent: HTMLElement,
  plugin: ScreenMenuPlugin,
  current: NavigationSection,
): HTMLButtonElement {
  const label = t('taskChuteView.header.openNavigation', 'Open navigation')
  const button = parent.createEl('button', {
    cls: 'clickable-icon taskchute-screen-menu',
    attr: { type: 'button', 'aria-label': label, title: label, 'aria-expanded': 'false' },
  })
  setIcon(button, 'menu')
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
    overlay = host.createDiv({ cls: 'navigation-overlay' })
    overlay.addEventListener('click', close)
    panel = host.createDiv({ cls: 'navigation-panel taskchute-screen-menu__panel' })
    const nav = panel.createEl('nav', { cls: 'navigation-nav' })
    const addItem = (icon: string, text: string, active: boolean, go: () => Promise<unknown>) => {
      const item = nav.createDiv({ cls: 'navigation-nav-item' })
      if (active) item.addClass('active')
      item.createSpan({ cls: 'navigation-nav-icon', text: icon })
      item.createSpan({ cls: 'navigation-nav-label', text })
      item.addEventListener('click', () => {
        close()
        if (!active) void go()
      })
    }
    addItem(VIEW_EMOJI.today, t('taskChuteView.navigation.today', 'Today'), false, () =>
      revealView(plugin.app.workspace, VIEW_TYPE_TASKCHUTE),
    )
    for (const place of navigationItems(plugin.settings, (key, fallback) => t(`taskChuteView.${key}`, fallback))) {
      addItem(place.icon, place.label, place.key === current, () => openPlace(plugin, place.key))
    }
    button.setAttribute('aria-expanded', 'true')
  }
  button.addEventListener('click', (event) => {
    event.preventDefault()
    if (panel) close()
    else open()
  })
  return button
}

async function openPlace(plugin: ScreenMenuPlugin, section: NavigationSection): Promise<void> {
  try {
    if (section === 'goals') return await openGoalScreen(plugin)
    if (section === 'tree') return await openGoalTree(plugin)
    // Everything else is the today list's own ☰ item (dialogs, settings, the project board or base).
    const leaf = await revealView(plugin.app.workspace, VIEW_TYPE_TASKCHUTE)
    await (leaf.view as TaskChuteNavigation).navigationController?.handleNavigationItemClick(section)
  } catch (error) {
    console.error(`[ScreenMenu] Failed to open ${section}:`, error)
  }
}
