import type { App } from 'obsidian'
import type { ChatModelSelection } from './ChatConversation'
import { moveOrigin } from './ChatThreadStore'

const RIGHT_TABS = 'taskchute-plus.right-chat-tabs.v1'
const STORAGE_KEY = 'taskchute-plus.bot-chat-tabs.v1'

export interface BlankChat {
  independent?: true
  project?: string
  bot?: string
  selection?: ChatModelSelection
}

interface OpenTabs {
  blanks?: Record<string, BlankChat>
  ids: string[]
  active: string
}

/** A new chat that no AI was started for yet. */
export const NEW_CHAT = ''

/** Which chats of a Bot are open as tabs, and the one on screen, kept on this device. */
export class OpenChatTabs {
  private tabs: OpenTabs | null

  constructor(
    private readonly app: Pick<App, 'loadLocalStorage' | 'saveLocalStorage'>,
    /** Without a Bot id, the right sidebar. */
    private readonly owner?: string,
  ) {
    this.tabs = owner === undefined ? readTabs(app.loadLocalStorage(RIGHT_TABS), true) : readTabs(this.all()[owner], false)
  }

  /** Keep the selected ordinary chat on upgrade. An empty start screen becomes the home. */
  pinHome(id: string): void {
    const ids = [id, ...this.ids.filter(other => other !== NEW_CHAT && other !== id)]
    this.remember(ids, this.active || id, this.tabs?.blanks)
  }

  /** Nothing was opened or closed here yet. */
  get isUntouched(): boolean {
    return this.tabs === null
  }

  get ids(): readonly string[] {
    return this.tabs?.ids ?? [NEW_CHAT]
  }

  get active(): string {
    return this.tabs?.active ?? NEW_CHAT
  }

  /** Brings a chat to the front: in place of the new one that nothing was asked in, or last. */
  show(id: string): void {
    const ids = this.ids.includes(id) ? this.ids.filter((other) => other === id || other !== NEW_CHAT) : [...this.ids]
    if (!ids.includes(id)) {
      const at = ids.indexOf(NEW_CHAT)
      if (at < 0) ids.push(id)
      else ids[at] = id
    }
    if (id === this.active && ids.length === this.ids.length && !this.isUntouched) return
    this.set({ ids, active: id })
  }

  /** Keep a blank's position when it gets a run or changes agent. */
  replace(before: string, after: string): void {
    if (!this.ids.includes(before) || before === after) return
    const ids = this.ids.filter(id => id !== after).map(id => id === before ? after : id)
    this.set({ ids, active: this.active === before ? after : this.active })
  }

  /** The one beside it comes to the front when it was there; after the last one there is a new one. */
  close(id: string): void {
    const at = this.ids.indexOf(id)
    if (at < 0) return
    const ids = this.ids.filter((other) => other !== id)
    if (ids.length === 0) ids.push(NEW_CHAT)
    this.set({ ids, active: this.active === id ? ids[Math.min(at, ids.length - 1)] : this.active })
  }

  blank(id: string): BlankChat | undefined {
    return this.tabs?.blanks?.[id]
  }

  /** A sidebar input has no thread to follow the rename until the first send. */
  renameRight(oldPath: string, path: string, save: boolean): void {
    const tabs = this.tabs
    if (this.owner !== undefined || !tabs?.blanks) return
    if (save && JSON.stringify(readTabs(this.app.loadLocalStorage(RIGHT_TABS), true)) !==
        JSON.stringify(readTabs(tabs, true))) return
    const next = { ...tabs, blanks: { ...tabs.blanks } }
    let changed = false
    for (const [id, source] of Object.entries(tabs.blanks)) {
      const blank = next.blanks[id] = { ...source }
      if (moveOrigin(blank, oldPath, path)) changed = true
    }
    if (!changed) return
    if (save) this.set(next)
    else this.tabs = next
  }

  /** The sidebar also has terminals, which are kept separately. */
  remember(ids: string[], active: string, blanks?: Record<string, BlankChat>): void {
    if (this.active === active && this.ids.length === ids.length && this.ids.every((id, index) => id === ids[index]) &&
      JSON.stringify(this.tabs?.blanks) === JSON.stringify(blanks)) return
    this.set({ ids, active, blanks })
  }

  private set(tabs: OpenTabs): void {
    if (this.owner === undefined) {
      this.app.saveLocalStorage(RIGHT_TABS, tabs)
      this.tabs = tabs
      return
    }
    // Each pane has its own selection. Only apply membership changes to the latest list.
    const all = this.all()
    const latest = readTabs(all[this.owner], false)
    if (latest) {
      const removed = this.ids.filter(id => !tabs.ids.includes(id))
      const added = tabs.ids.filter(id => !this.ids.includes(id) && id !== NEW_CHAT)
      const at = latest.ids.findIndex(id => removed.includes(id))
      const ids = latest.ids.filter(id => id !== NEW_CHAT && !removed.includes(id) && !added.includes(id))
      ids.splice(at < 0 ? ids.length : at, 0, ...added)
      if (!ids.length) ids.push(NEW_CHAT)
      const active = this.active !== tabs.active && ids.includes(tabs.active) ? tabs.active :
        ids.includes(latest.active) ? latest.active : ids[Math.max(0, Math.min(at, ids.length - 1))]
      const blanks = latest.blanks
      if (blanks) for (const id of removed) delete blanks[id]
      all[this.owner] = { ids, active, blanks }
    } else all[this.owner] = tabs
    this.app.saveLocalStorage(STORAGE_KEY, all)
    this.tabs = tabs
  }

  private all(): Record<string, unknown> {
    const saved: unknown = this.app.loadLocalStorage(STORAGE_KEY)
    return typeof saved === 'object' && saved !== null ? (saved as Record<string, unknown>) : {}
  }
}

function readSource(value: unknown): ChatModelSelection['modelSource'] {
  return value === 'explicit' || value === 'current' || value === 'saved' || value === 'task' ? value : undefined
}

function readTabs(value: unknown, sidebar: boolean): OpenTabs | null {
  if (typeof value !== 'object' || value === null) return null
  const { ids, active, blanks } = value as Record<string, unknown>
  if (!Array.isArray(ids)) return null
  const read = [...new Set(ids.filter((id): id is string => typeof id === 'string'))]
  if (read.length === 0) return null
  const saved: Record<string, BlankChat> = {}
  if (blanks && typeof blanks === 'object') {
    for (const id of read) {
      if (!id.includes(':')) continue
      const blank = (blanks as Record<string, BlankChat>)[id]
      if (!blank || typeof blank !== 'object') continue
      const { project, bot, selection } = blank
      saved[id] = {
        project: typeof project === 'string' ? project : undefined,
        bot: typeof bot === 'string' ? bot : undefined,
        selection: selection && typeof selection === 'object' ? {
          model: typeof selection.model === 'string' ? selection.model : undefined,
          modelSource: readSource(selection.modelSource),
          thought_level: typeof selection.thought_level === 'string' ? selection.thought_level : undefined,
          effortSource: readSource(selection.effortSource),
        } : undefined,
      }
      if (sidebar && id.startsWith('new:') && blank.independent === true) saved[id].independent = true
    }
  }
  return { blanks: Object.keys(saved).length ? saved : undefined, ids: read, active: typeof active === 'string' && read.includes(active) ? active : read[0] }
}
