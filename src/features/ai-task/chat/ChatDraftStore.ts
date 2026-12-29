import type { App } from 'obsidian'

const STORAGE_KEY = 'taskchute-plus.ai-chat-drafts.v1'
type Storage = Pick<App, 'loadLocalStorage' | 'saveLocalStorage'>

/** The text of a chat that is not sent, by the id its tab is remembered by. */
export interface SavedDraft {
  id: string
  text: string
}

function readAll(app: Storage): Record<string, unknown> {
  const saved: unknown = app.loadLocalStorage(STORAGE_KEY)
  if (saved === null || saved === undefined) return {}
  // Writing would replace what is not understood.
  if (typeof saved !== 'object' || Array.isArray(saved)) throw new Error('The saved drafts cannot be read')
  return { ...saved }
}

export function readDraft(app: Storage, id: string): SavedDraft {
  const text = readAll(app)[id]
  return { id, text: typeof text === 'string' ? text : '' }
}

/** Puts `next` in the place of `previous`, unless another pane wrote there since. */
export function writeDraft(app: Storage, next: SavedDraft, previous?: SavedDraft): void {
  const drafts = readAll(app)
  if (previous && drafts[previous.id] === previous.text) delete drafts[previous.id]
  if (next.text) drafts[next.id] = next.text
  app.saveLocalStorage(STORAGE_KEY, Object.keys(drafts).length ? drafts : null)
}
