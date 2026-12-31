import { Notice, type App, type WorkspaceLeaf } from 'obsidian'
import { t } from '@/i18n'
import type { ChatConversation } from '@/features/ai-task/chat/ChatConversation'
import type { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import type { AiRunRecord } from '@/features/ai-task/types'
import { holdsTask } from '@/features/ai-task/services/taskRunOwner'
import { VIEW_TYPE_AI_CHAT } from '@/types'
import { ChatView } from './ChatView'

type Hold = 'working' | 'asking' | 'unsent'

function hold(chat?: ChatConversation): Hold | undefined {
  if (!chat) return
  const phase = chat.phase.kind
  if (phase !== 'interrupted' && chat.needsUser) return 'asking'
  if (phase === 'working' || phase === 'opening') return 'working'
  // What may have arrived is not waiting to be sent.
  if (chat.undelivered) return 'unsent'
}

/** Check all panes and runs before closing any. A resumed chat can outlive its pane. */
export function allowPlayWithPastChats(
  app: App, manager: AiTaskManager, name: string,
  { close, earlier }: { close?: boolean; earlier?: string },
  belongs: (host: string, sessionId?: string, record?: AiRunRecord) => boolean,
): boolean {
  const refuse = (reason: Hold) => {
    new Notice(t(`taskChuteView.aiTask.notices.pastChatNeeded.${reason}`, undefined, { name }), 10_000)
    return false
  }
  const tabs = []
  for (const leaf of app.workspace.getLeavesOfType?.(VIEW_TYPE_AI_CHAT) ?? []) {
    const view = leaf.view as ChatView
    for (const tab of view.openChatTabs?.() ?? []) {
      const { record, draft } = tab
      if (record?.taskPath && holdsTask(record) && !manager.isResumedChat(record.id)) continue
      if (!belongs(tab.host, tab.sessionId, record)) continue
      const unsent = draft && (draft.text.trim() || draft.attachments.length)
      // LEV-726 handles the run and its timer. Only the pane knows about drafts.
      const reason = tab.resuming ? 'working' : unsent ? 'unsent' :
        earlier && record?.id === earlier ? undefined : hold(tab.conversation)
      if (reason) {
        void app.workspace.revealLeaf(leaf).then(tab.show).catch((error: unknown) => {
          console.error('[ChatView] Could not show the past chat', error)
        })
        return refuse(reason)
      }
      tabs.push(tab)
    }
  }
  for (const tab of ChatView.resumingAfterClose(app, manager)) {
    if (!belongs(tab.host, tab.sessionId, tab.record)) continue
    void tab.show().catch((error: unknown) => console.error('[ChatView] Could not show the past chat', error))
    return refuse('working')
  }
  const runs = manager.getRuns().filter((run) => run.id !== earlier && holdsTask(run) && manager.isResumedChat(run.id) &&
    belongs(run.host, run.sessionId, run))
  for (const run of runs) {
    const reason = hold(manager.getConversation(run.id))
    if (reason) {
      void showAiChatRun(app, run.id)
      return refuse(reason)
    }
  }
  if (close) {
    for (const run of runs) if (!run.taskPath) manager.stopRun(run.id)
    for (const tab of tabs) tab.close()
  }
  return true
}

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
