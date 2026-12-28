import type { App } from 'obsidian'

const RIGHT_TABS = 'taskchute-plus.right-chat-tabs.v1'
const STORAGE_KEY = 'taskchute-plus.bot-chat-tabs.v1'

interface OpenTabs {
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
    this.tabs = readTabs(owner === undefined ? app.loadLocalStorage(RIGHT_TABS) : this.all()[owner])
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

  /** The one beside it comes to the front when it was there; after the last one there is a new one. */
  close(id: string): void {
    const at = this.ids.indexOf(id)
    if (at < 0) return
    const ids = this.ids.filter((other) => other !== id)
    if (ids.length === 0) ids.push(NEW_CHAT)
    this.set({ ids, active: this.active === id ? ids[Math.min(at, ids.length - 1)] : this.active })
  }

  /** The sidebar also has terminals, which are kept separately. */
  remember(ids: string[], active: string): void {
    if (this.active === active && this.ids.length === ids.length && this.ids.every((id, index) => id === ids[index])) return
    this.set({ ids, active })
  }

  private set(tabs: OpenTabs): void {
    this.tabs = tabs
    if (this.owner === undefined) return this.app.saveLocalStorage(RIGHT_TABS, tabs)
    this.app.saveLocalStorage(STORAGE_KEY, { ...this.all(), [this.owner]: tabs })
  }

  private all(): Record<string, unknown> {
    const saved: unknown = this.app.loadLocalStorage(STORAGE_KEY)
    return typeof saved === 'object' && saved !== null ? (saved as Record<string, unknown>) : {}
  }
}

function readTabs(value: unknown): OpenTabs | null {
  if (typeof value !== 'object' || value === null) return null
  const { ids, active } = value as Record<string, unknown>
  if (!Array.isArray(ids)) return null
  const read = [...new Set(ids.filter((id): id is string => typeof id === 'string'))]
  if (read.length === 0) return null
  return { ids: read, active: typeof active === 'string' && read.includes(active) ? active : read[0] }
}
