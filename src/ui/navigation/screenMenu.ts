import { Menu, setIcon } from 'obsidian'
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
 * The ☰ beside a screen's heading (goals, tree, projects): the same places as
 * the today list's ☰, plus the today list itself, so every screen reaches
 * every other in one step. `current` is ticked.
 */
export function createScreenMenuButton(
  parent: HTMLElement,
  plugin: ScreenMenuPlugin,
  current: NavigationSection,
): HTMLButtonElement {
  const label = t('taskChuteView.header.openNavigation', 'Open navigation')
  const button = parent.createEl('button', {
    cls: 'clickable-icon taskchute-screen-menu',
    attr: { type: 'button', 'aria-label': label, title: label, 'aria-haspopup': 'menu' },
  })
  setIcon(button, 'menu')
  button.addEventListener('click', (event) => {
    event.preventDefault()
    const menu = new Menu()
    menu.addItem((item) =>
      item
        .setTitle(`${VIEW_EMOJI.today} ${t('taskChuteView.navigation.today', 'Today')}`)
        .onClick(() => void revealView(plugin.app.workspace, VIEW_TYPE_TASKCHUTE)),
    )
    for (const place of navigationItems(plugin.settings, (key, fallback) => t(`taskChuteView.${key}`, fallback))) {
      menu.addItem((item) => {
        item.setTitle(`${place.icon} ${place.label}`).onClick(() => void openPlace(plugin, place.key))
        if (place.key === current) item.setChecked(true)
      })
    }
    const rect = button.getBoundingClientRect()
    menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 })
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
