import type { TFile, WorkspaceLeaf } from 'obsidian'
import { IssuesView } from '@/features/issue/ui/IssuesView'
import { registerIssueDrafts } from '@/features/issue/ui/movedDrafts'
import type { TaskChutePluginLike, TaskChuteSettings } from '@/types'
import type { IssueVault } from './issueVault'

/**
 * The issue screen over a vault in memory, driven as a person does: by what is
 * on it. A suite that uses it mocks `obsidian` with {@link FakeMenu} as `Menu`.
 */
export class IssueScreen {
  readonly openFile = jest.fn()
  readonly saveSettings = jest.fn(async () => undefined)
  readonly settings: TaskChuteSettings
  readonly plugin: TaskChutePluginLike
  private readonly listeners = new Set<() => void>()
  /** What listens from the start of the plugin, with no screen open. */
  private readonly pluginListeners: (() => void)[]
  private cleanups: (() => void)[] = []
  private view: IssuesView | null = null

  constructor(
    readonly vault: IssueVault,
    settings: Partial<TaskChuteSettings> = {},
  ) {
    const on = (_name: string, run: () => void) => {
      this.listeners.add(run)
      return () => this.listeners.delete(run)
    }
    const { app } = vault
    Object.assign(app.vault, { on })
    Object.assign(app.metadataCache, { on })
    Object.assign(app, { workspace: { getLeaf: () => ({ openFile: this.openFile }), getLeavesOfType: () => [] } })
    this.settings = { issueFeatureEnabled: true, issuesFolder: 'Issues', goalsFolder: 'Goals', ...settings } as TaskChuteSettings
    this.plugin = {
      app,
      settings: this.settings,
      saveSettings: this.saveSettings,
      pathManager: { getTaskFolderPath: () => 'Tasks' },
    } as unknown as TaskChutePluginLike
    registerIssueDrafts({ ...this.plugin, register: () => undefined, registerEvent: () => undefined })
    this.pluginListeners = [...this.listeners]
    this.listeners.clear()
  }

  async open(): Promise<void> {
    await this.openNow()
    await this.settle()
  }

  /** Obsidian tells of no change meanwhile. */
  async openNow(): Promise<void> {
    const view = new IssuesView({} as WorkspaceLeaf, this.plugin)
    const root = document.body.createDiv()
    Object.assign(view, {
      app: this.vault.app,
      containerEl: root,
      contentEl: root.createDiv({ cls: 'view-content' }),
      registerEvent: (off: () => void) => this.cleanups.push(off),
      registerDomEvent: (el: HTMLElement | Document, name: string, run: EventListener) => {
        el.addEventListener(name, run)
        this.cleanups.push(() => el.removeEventListener(name, run))
      },
    })
    this.view = view
    await IssuesView.prototype.onOpen.call(view)
  }

  async close(): Promise<void> {
    if (!this.view) return
    await this.closeNow()
    await this.settle()
  }

  /** With nothing done yet of what the screen leaves behind. */
  async closeNow(): Promise<void> {
    if (!this.view) return
    const view = this.view
    this.view = null
    await IssuesView.prototype.onClose.call(view)
    // As Obsidian does for what a view registered.
    this.cleanups.forEach((clean) => clean())
    this.cleanups = []
    view.containerEl.remove()
  }

  /** How many of Obsidian's events the screen listens to. */
  get listening(): number {
    return this.listeners.size
  }

  show(path: string): Promise<void> {
    this.showNow(path)
    return this.settle()
  }

  /** As a command does, with nothing of it done yet. */
  showNow(path: string): void {
    this.view?.showIssue(path)
  }

  /** Obsidian tells of a change; what comes of it takes its time. */
  tell(): void {
    for (const run of [...this.pluginListeners, ...this.listeners]) run()
  }

  /** What was started is done, and Obsidian has told of it. */
  async settle(): Promise<void> {
    for (let round = 0; round < 3; round += 1) {
      await jest.advanceTimersByTimeAsync(0)
      this.tell()
      await jest.advanceTimersByTimeAsync(300)
    }
  }

  row(title: string): HTMLElement {
    const row = this.rows().find((each) => titleOf(each) === title)
    if (!row) throw new Error(`No row "${title}" among ${this.titles().join(' / ')}`)
    return row
  }

  titles(): string[] {
    return this.rows().map(titleOf)
  }

  async pick(title: string): Promise<void> {
    this.row(title).click()
    await this.settle()
  }

  field(name: string): HTMLTextAreaElement | HTMLInputElement {
    const field = document.querySelector<HTMLTextAreaElement | HTMLInputElement>(`[data-field="${name}"]`)
    if (!field) throw new Error(`No field ${name}`)
    return field
  }

  /** Types, with the cursor left in the field. */
  type(field: HTMLInputElement | HTMLTextAreaElement, text: string): void {
    field.focus()
    field.value = text
    field.dispatchEvent(new Event('input', { bubbles: true }))
  }

  async write(name: string, text: string): Promise<void> {
    this.type(this.field(name), text)
    this.field(name).blur()
    await this.settle()
  }

  get addInput(): HTMLInputElement | null {
    return document.querySelector<HTMLInputElement>('.issue-add__input')
  }

  async press(el: HTMLElement, key: string, more: KeyboardEventInit = {}): Promise<void> {
    el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more }))
    await this.settle()
  }

  button(text: string): HTMLButtonElement {
    const found = Array.from(document.querySelectorAll('button')).find((each) => each.textContent?.trim() === text)
    if (!found) throw new Error(`No button "${text}"`)
    return found
  }

  async click(text: string): Promise<void> {
    this.button(text).click()
    await this.settle()
  }

  /** The names in the ⋯ of a row, those of its submenus too. */
  menuOf(title: string): string[] {
    this.row(title).querySelector<HTMLElement>('.goal-tree__more')?.click()
    const names = Array.from(document.querySelectorAll('.menu-item-title')).map((each) => each.textContent ?? '')
    document.querySelectorAll('.menu').forEach((menu) => menu.remove())
    return names
  }

  async choose(title: string, item: string, button = '.goal-tree__more'): Promise<void> {
    this.row(title).querySelector<HTMLElement>(button)?.click()
    const found = Array.from(document.querySelectorAll<HTMLElement>('.menu-item')).find(
      (each) => each.querySelector(':scope > .menu-item-title')?.textContent === item,
    )
    if (!found) throw new Error(`No "${item}" in the menu`)
    found.click()
    document.querySelectorAll('.menu').forEach((menu) => menu.remove())
    await this.settle()
  }

  private rows(): HTMLElement[] {
    return Array.from(document.querySelectorAll<HTMLElement>('.issue-row'))
  }
}

function titleOf(row: HTMLElement): string {
  return row.querySelector('.issue-row__name')?.lastElementChild?.textContent ?? ''
}

/** Another app puts another note where `file` was. */
export function replaceNote(vault: IssueVault, file: TFile, text: string): void {
  const { path } = file
  vault.remove(path)
  vault.add(path, text)
}
