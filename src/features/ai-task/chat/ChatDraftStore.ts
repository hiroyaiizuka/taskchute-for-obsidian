import type { App } from 'obsidian'

const STORAGE_KEY = 'taskchute-plus.ai-chat-drafts.v1'
/** SharedChat.id is the original run id, independent of project renames and resumed runs. */
export const threadDraftKey = (id: string) => 'project-thread:' + id
export const threadAnswerKey = (id: string) => 'project-answer:' + id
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

/** `all` without `mine`, which another pane may have written before or after. */
function without(all: string, mine: string): string {
  if (all === mine) return ''
  if (all.endsWith(`\n${mine}`)) return all.slice(0, -mine.length - 1)
  return all.startsWith(`${mine}\n`) ? all.slice(mine.length + 1) : all
}

/** Puts `next` in the place of `previous`. What another pane wrote for the same chat stays beside it. */
export function writeDraft(app: Storage, next: SavedDraft, previous?: SavedDraft): void {
  const drafts = readAll(app)
  const of = (id: string) => { const text = drafts[id]; return typeof text === 'string' ? text : '' }
  const put = (id: string, text: string) => { if (text) drafts[id] = text; else delete drafts[id] }
  if (previous?.text) put(previous.id, without(of(previous.id), previous.text))
  // Two panes may have got the same words from one chat.
  if (next.text && without(of(next.id), next.text) === of(next.id)) put(next.id, [of(next.id), next.text].filter(Boolean).join('\n'))
  app.saveLocalStorage(STORAGE_KEY, Object.keys(drafts).length ? drafts : null)
}
