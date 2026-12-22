import type { App, WorkspaceLeaf } from 'obsidian'
import { VIEW_TYPE_AI_CHAT } from '@/types'
import type { ChatView } from './ChatView'

/** Brings the chats up in the right sidebar; null when they could not be opened. */
export async function showAiChats(app: App): Promise<ChatView | null> {
  const { workspace } = app
  let leaf: WorkspaceLeaf | null = workspace.getLeavesOfType(VIEW_TYPE_AI_CHAT)[0] ?? null
  if (!leaf) {
    leaf = workspace.getRightLeaf(false)
    await leaf?.setViewState({ type: VIEW_TYPE_AI_CHAT })
  }
  if (!leaf) return null
  // Also loads a tab that was not looked at since Obsidian started. The screen the user is on stays the current one.
  await workspace.revealLeaf(leaf)
  return leaf.view.getViewType() === VIEW_TYPE_AI_CHAT ? (leaf.view as ChatView) : null
}

/** Starts a chat about a project in the right sidebar; one that nothing was sent to yet is opened again. */
export async function startProjectChat(app: App, project: string): Promise<void> {
  try {
    ;(await showAiChats(app))?.openNew({ project })
  } catch (error) {
    console.error('[ChatView] Could not start a chat about the project', error)
  }
}

/** Opens a chat of the vault's projects in the right sidebar, by its id. */
export async function openSharedChat(app: App, id: string): Promise<void> {
  try {
    await (await showAiChats(app))?.openShared(id)
  } catch (error) {
    console.error('[ChatView] Could not open the chat', error)
  }
}

/** Shows the chat of a run in the right sidebar. */
export async function showAiChatRun(app: App, runId: string): Promise<void> {
  try {
    ;(await showAiChats(app))?.openRun(runId)
  } catch (error) {
    console.error('[ChatView] Could not show the chat', error)
  }
}
