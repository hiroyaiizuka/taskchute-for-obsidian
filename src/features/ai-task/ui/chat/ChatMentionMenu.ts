import { TFile, TFolder, type App, type TAbstractFile } from 'obsidian'
import { t } from '@/i18n'
import type { ChatAttachment } from '@/features/ai-task/chat/ChatTranscript'
import { ChatInputMenu, type ChatMenuRow, type ChatMenuSection } from './ChatInputMenu'

const MAX_RECENT = 10
const MAX_ROWS = 50

export interface ChatMentionMenuHost {
  app: App
  /** Where TaskChute writes what it recorded, which the user does not open. */
  recordsFolder(): string
  /** Puts the text in the place of what is from there to the cursor. */
  write(from: number, text: string): void
  attach(file: ChatAttachment & { kind: 'note' }): void
}

/**
 * The list over the input while a file is named with "@", anywhere in the
 * message: the page that is open, the ones opened last, and what is in the
 * folder that was typed. The vault's files are not all listed (see
 * no-vault-enumeration).
 */
export class ChatMentionMenu extends ChatInputMenu {
  /** Where the "@" is, and what follows it. */
  private typed: { at: number; query: string } | null = null
  /** The "@" that is done with: a file was picked for it, or the list was closed with Escape. */
  private dismissedAt: number | null = null

  constructor(
    parent: HTMLElement,
    private readonly host: ChatMentionMenuHost,
  ) {
    super(parent)
  }

  get isOpen(): boolean {
    return this.typed !== null
  }

  /** `before` is the text up to the cursor. */
  update(before: string): void {
    // Not the "@" of an e-mail address. Japanese has no space before it, and may type it wide.
    const match = /(?:^|[^\w.+-])([@＠])([^@＠\n]*)$/u.exec(before)
    const at = match ? before.length - match[2].length - 1 : null
    if (at !== this.dismissedAt || match?.[2] === '') this.dismissedAt = null
    if (!match || at === null || this.dismissedAt !== null) {
      this.hide()
      return
    }
    const query = match[2]
    if (query !== this.typed?.query) this.selected = 0
    this.typed = { at, query }
    const sections = this.sections()
    // The text goes on after a name, or is about something else.
    if (sections.length === 0) this.hide()
    else this.render(sections)
  }

  close(): void {
    this.dismissedAt = null
    this.hide()
  }

  protected dismiss(): void {
    this.dismissedAt = this.typed?.at ?? null
    this.hide()
  }

  private hide(): void {
    this.typed = null
    super.close()
  }

  protected sections(): ChatMenuSection[] {
    const { vault, workspace } = this.host.app
    const query = this.typed?.query ?? ''
    if (/^\s/u.test(query)) return []
    const slash = query.lastIndexOf('/')
    const folder = slash < 0 ? vault.getRoot() : vault.getFolderByPath(query.slice(0, slash))
    const name = query.slice(slash + 1).toLowerCase()
    const inside = (folder?.children ?? [])
      .filter((file) => !file.name.startsWith('.') && file.name.toLowerCase().includes(name))
      .sort((left, right) => left.name.localeCompare(right.name, undefined, { numeric: true }))
    // Also a note in another folder, once its name is typed in full.
    const named = slash < 0 && query ? this.host.app.metadataCache.getFirstLinkpathDest(query, '') : null
    const sections: ChatMenuSection[] = []
    const listed = new Set<string>()
    const add = (title: string, files: readonly TAbstractFile[]): void => {
      const rows = files.filter(({ path }) => !listed.has(path)).slice(0, MAX_ROWS)
      for (const { path } of rows) listed.add(path)
      if (rows.length > 0) sections.push({ title, rows: rows.map((file) => this.row(file, slash >= 0)) })
    }
    if (slash < 0) {
      const matches = (file: TAbstractFile | null): file is TFile =>
        file instanceof TFile && file.name.toLowerCase().includes(name)
      add(t('aiChat.openPage', 'Open page'), [workspace.getActiveFile()].filter(matches))
      const records = `${this.host.recordsFolder()}/`
      const opened = workspace.getLastOpenFiles().filter((path) => !path.startsWith(records))
      const recent = opened.map((path) => vault.getAbstractFileByPath(path)).filter(matches)
      add(t('aiChat.recentFiles', 'Recent'), recent.slice(0, MAX_RECENT))
    }
    add(t('aiChat.folders', 'Folders'), inside.filter((file) => file instanceof TFolder))
    add(t('aiChat.files', 'Files'), [...(named ? [named] : []), ...inside.filter((file) => file instanceof TFile)])
    return sections
  }

  private row(file: TAbstractFile, inFolder: boolean): ChatMenuRow {
    const isFolder = file instanceof TFolder
    const name = file instanceof TFile && file.extension === 'md' ? file.basename : file.name
    const parent = file.parent?.path
    return {
      title: name,
      detail: !inFolder && parent && parent !== '/' ? parent : undefined,
      icon: isFolder ? 'folder' : 'file-text',
      open: isFolder ? () => this.write(`@${file.path}/`, true) : undefined,
      pick: () => {
        this.write(`@${name} `, false)
        this.host.attach({ kind: 'note', path: file.path, name, ...(isFolder && { folder: true as const }) })
      },
    }
  }

  private write(text: string, goesOn: boolean): void {
    if (!this.typed) return
    const { at } = this.typed
    this.host.write(at, text)
    if (goesOn) this.update(' '.repeat(at) + text)
    else this.dismiss()
  }
}
