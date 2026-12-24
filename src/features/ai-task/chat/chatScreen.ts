import type { App, WorkspaceLeaf } from 'obsidian'
import type { ChatOrigin } from './ChatThreadStore'

/** The chats a TaskChute screen is about: the list beside it shows these first. */
export interface ChatScope {
  has(origin: ChatOrigin): boolean
  /** What the screen is called above its chats; left out when every chat is its own. */
  title?: string
  /** A new chat started beside the screen is of this project. */
  project?: string
}

export interface ChatScreen {
  chatScope(): ChatScope
}

const SCREEN_CHANGED = 'taskchute:chat-screen-changed'

/** The screen is about something else now, such as another project. */
export function chatScreenChanged(app: App): void {
  app.workspace?.trigger?.(SCREEN_CHANGED)
}

/** The TaskChute screen the user is on, or was on before a note or the chats. */
export class CurrentChatScreen {
  private leaf: WorkspaceLeaf | null = null

  constructor(private readonly app: App) {}

  /** Calls back when another screen is looked at, or the screen changes. Returns how to stop. */
  watch(onChange: () => void): () => void {
    const { workspace } = this.app
    const refs = [
      workspace.on('active-leaf-change', () => onChange()),
      workspace.on('layout-change', () => onChange()),
      workspace.on(SCREEN_CHANGED as 'layout-change', () => onChange()),
    ]
    return () => refs.forEach((ref) => workspace.offref(ref))
  }

  scope(): ChatScope | null {
    const { workspace } = this.app
    const recent = workspace.getMostRecentLeaf()
    if (recent && screenOf(recent)) this.leaf = recent
    // Closed since, or never looked at: any that is open.
    const open: WorkspaceLeaf[] = []
    // Also those in windows of their own.
    workspace.iterateAllLeaves((leaf) => {
      if (screenOf(leaf)) open.push(leaf)
    })
    if (!this.leaf || !open.includes(this.leaf)) this.leaf = open[0] ?? null
    return this.leaf ? (screenOf(this.leaf)?.chatScope() ?? null) : null
  }
}

function screenOf(leaf: WorkspaceLeaf): ChatScreen | null {
  const view = leaf.view as Partial<ChatScreen> | null
  return typeof view?.chatScope === 'function' ? (view as ChatScreen) : null
}
