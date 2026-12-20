import { ItemView, setIcon, type WorkspaceLeaf } from 'obsidian'
import { t } from '@/i18n'
import { VIEW_TYPE_COMMAND_CENTER, type TaskChutePluginLike } from '@/types'
import { viewIconId } from '@/ui/viewIcons'
import { createScreenMenuButton } from '@/ui/navigation/screenMenu'
import { isAiTaskFeatureAvailable } from '@/features/ai-task/availability'
import type { AiRunRecord } from '@/features/ai-task/types'
import { screenArrow } from './navigation'
import { isLive, projectGroups } from './projects'
import { TerminalSlot } from './TerminalSlot'

export class CommandCenterView extends ItemView {
  private nav?: HTMLElement
  private message?: HTMLElement
  private slot?: TerminalSlot
  private manager?: TaskChutePluginLike['aiTaskManager']
  private unsubscribe?: () => void
  private selected?: string
  private timer?: number

  constructor(leaf: WorkspaceLeaf, private readonly plugin: TaskChutePluginLike) {
    super(leaf)
  }

  getViewType(): string { return VIEW_TYPE_COMMAND_CENTER }
  getDisplayText(): string { return t('center.title', 'Command center') }
  getIcon(): string { return viewIconId('center') }

  async onOpen(): Promise<void> {
    this.contentEl.empty()
    const root = this.contentEl.createDiv({ cls: 'tc-center' })
    const header = root.createDiv({ cls: 'tc-center-header' })
    createScreenMenuButton(header, this.plugin, 'center')
    header.createEl('h2', { text: this.getDisplayText() })
    screenArrow(header, this.plugin, 'down')
    screenArrow(header, this.plugin, 'up')
    const body = root.createDiv({ cls: 'tc-center-body' })
    this.nav = body.createEl('nav', { cls: 'tc-center-nav', attr: { 'aria-label': this.getDisplayText() } })
    const main = body.createDiv({ cls: 'tc-center-main' })
    this.message = main.createDiv({ cls: 'tc-center-message' })
    this.slot = new TerminalSlot(this.plugin, main.createDiv({ cls: 'ai-pane-container' }))
    const refresh = () => this.schedule()
    this.registerEvent(this.app.metadataCache.on('changed', refresh))
    this.registerEvent(this.app.vault.on('rename', refresh))
    this.registerEvent(this.app.vault.on('delete', refresh))
    this.registerEvent(this.app.workspace.on('active-leaf-change', leaf => {
      if (leaf === this.leaf) this.refresh()
    }))
    this.app.workspace.onLayoutReady(() => this.refresh())
    this.refresh()
    await Promise.resolve()
  }

  async onClose(): Promise<void> {
    window.clearTimeout(this.timer)
    this.timer = undefined
    this.detachManager()
    this.slot = undefined
    this.nav = undefined
    this.message = undefined
    this.contentEl.empty()
    await Promise.resolve()
  }

  onAiTaskSettingsChanged(): void {
    this.refresh()
  }

  private detachManager(): void {
    this.unsubscribe?.()
    this.unsubscribe = undefined
    this.manager = undefined
    this.selected = undefined
    this.slot?.close()
  }

  private schedule(): void {
    if (!this.nav || this.timer !== undefined) return
    this.timer = window.setTimeout(() => {
      this.timer = undefined
      this.refresh()
    }, 120)
  }

  private refresh(): void {
    const { nav, message } = this
    if (!nav || !message) return
    const manager = isAiTaskFeatureAvailable(this.plugin) ? this.plugin.aiTaskManager : undefined
    if (manager !== this.manager) {
      this.detachManager()
      this.manager = manager
      // Terminal output alone must not rebuild the list under the pointer.
      const states = new Map<string, string>()
      this.unsubscribe = manager?.onChange(run => {
        const state = JSON.stringify([run.taskPath, run.taskName, isLive(run)])
        if (states.get(run.id) === state) return
        states.set(run.id, state)
        this.schedule()
      })
    }
    const runs = manager?.getRuns() ?? []
    const selected = runs.find(run => run.id === this.selected && isLive(run))
    if (this.selected && !selected) {
      this.slot?.close()
      this.selected = undefined
    }
    const { groups, unlinked } = projectGroups(this.plugin, runs)
    const focused = nav.ownerDocument.activeElement
    const focusId = nav.contains(focused) ? focused?.getAttribute('data-run-id') : null
    const scroll = nav.scrollTop
    nav.empty()
    nav.createEl('h3', { text: t('center.bots', 'Bots') })
    nav.createDiv({ cls: 'tc-center-muted', text: t('center.noBots', 'No bots') })
    nav.createEl('h3', { text: t('center.projects', 'Projects') })
    for (const [index, group] of groups.entries()) {
      const duplicate = groups[index - 1]?.name === group.name || groups[index + 1]?.name === group.name
      this.group(nav, group.name, group.runs, duplicate ? group.path : undefined)
    }
    if (unlinked.length) this.group(nav, t('center.other', 'No linked project'), unlinked)
    nav.scrollTop = scroll
    if (focusId) nav.querySelector<HTMLElement>(`[data-run-id="${CSS.escape(focusId)}"]`)?.focus({ preventScroll: true })
    message.hidden = !!selected
    message.textContent = !manager
      ? t('center.unavailable', 'Pro is required. Turn on AI tasks in the desktop app.')
      : runs.some(isLive) ? t('center.choose', 'Select a running AI task to open its terminal.')
        : t('center.empty', 'No active AI tasks')
  }

  private group(nav: HTMLElement, name: string, runs: AiRunRecord[], path?: string): void {
    const section = nav.createEl('section', { cls: 'tc-center-group' })
    const title = section.createEl('h4')
    setIcon(title.createSpan(), 'folder')
    title.createSpan({ text: name })
    if (path) section.createDiv({ cls: 'tc-center-muted', text: path })
    for (const run of runs) {
      const button = section.createEl('button', {
        cls: 'tc-center-run',
        attr: { type: 'button', 'data-run-id': run.id, 'aria-pressed': String(this.selected === run.id) },
      })
      setIcon(button.createSpan(), 'bot')
      button.createSpan({ text: run.taskName })
      button.addEventListener('click', () => {
        this.selected = run.id
        this.refresh()
        if (this.selected === run.id) this.slot?.open(run.id)
      })
    }
  }
}
