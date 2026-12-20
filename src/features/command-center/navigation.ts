import { setIcon } from 'obsidian'
import { t } from '@/i18n'
import {
  VIEW_TYPE_COMMAND_CENTER, VIEW_TYPE_GOAL_TREE, VIEW_TYPE_TASKCHUTE, type TaskChutePluginLike,
} from '@/types'
import { revealView } from '@/utils/showLeaf'

export function screenArrow(parent: HTMLElement, plugin: TaskChutePluginLike, direction: 'up' | 'down'): void {
  const tree = direction === 'up'
  const title = tree ? t('goals.tree.title', 'Tree') : t('taskChuteView.navigation.today', 'Today')
  const button = parent.createEl('button', {
    cls: 'clickable-icon tc-screen-' + direction,
    attr: { type: 'button', title, 'aria-label': title },
  })
  setIcon(button, 'arrow-' + direction)
  button.addEventListener('click', () => {
    void revealView(plugin.app.workspace, tree ? VIEW_TYPE_GOAL_TREE : VIEW_TYPE_TASKCHUTE)
  })
}

// Own the subscription for the lifetime of the view, not the header DOM.
export class ScreenNavigation {
  private count = 0
  private button?: HTMLButtonElement
  private badge?: HTMLElement
  private unsubscribe?: () => void

  constructor(private readonly plugin: TaskChutePluginLike) {}

  open(): void {
    this.unsubscribe?.()
    this.unsubscribe = this.plugin.waitingCount?.subscribe(count => {
      this.count = count
      this.update()
    })
  }

  close(): void {
    this.unsubscribe?.()
    this.unsubscribe = undefined
    this.button = undefined
    this.badge = undefined
  }

  render(parent: HTMLElement, direction: 'up' | 'down'): void {
    const nav = parent.createDiv({ cls: 'tc-screen-nav' })
    this.button = nav.createEl('button', {
      cls: 'tc-center-button', text: t('center.title', 'Command center'), attr: { type: 'button' },
    })
    this.button.addEventListener('click', () => {
      void revealView(this.plugin.app.workspace, VIEW_TYPE_COMMAND_CENTER)
    })
    this.badge = this.button.createSpan({ cls: 'tc-waiting' })
    this.update()
    screenArrow(nav, this.plugin, direction)
  }

  private update(): void {
    if (!this.button || !this.badge) return
    this.badge.hidden = this.count === 0
    this.badge.textContent = String(this.count)
    const label = t('center.waiting', 'Command center · Waiting for you ({count})', { count: String(this.count) })
    this.button.setAttribute('aria-label', label)
    this.button.title = label
  }
}
