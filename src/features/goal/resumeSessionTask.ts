import { Notice, type TFile } from 'obsidian'
import { VIEW_TYPE_GOAL_TREE } from '@/types'
import { getEnabledAiHosts } from '@/features/ai-task/config/enabledAgents'
import { readAiTaskConfig } from '@/features/ai-task/services/AiTaskFrontmatterReader'
import type { AgentSessionHistory, AgentSessionListItem } from '@/features/ai-task/sessions/AgentSessionHistory'
import { whileStarting } from '@/features/ai-task/services/taskRunOwner'
import { isAgentSessionId } from '@/features/ai-task/sessions/AgentSessionTypes'
import type { ChatToResume } from '@/features/ai-task/ui/chat/ChatView'
import type { AiRunRecord } from '@/features/ai-task/types'
import { t } from '@/i18n'
import { extractTaskIdFromFrontmatter, TaskIdManager } from '@/services/TaskIdManager'
import { resolveTaskProjectFile } from '@/features/project/instructions/ProjectInstructionsProvider'
import { findTaskFileByTaskId } from '@/features/task-actions/createTaskActionRunner'
import { readLinkedGoal } from './EffectiveGoal'
import { getGoalFolderPath } from './GoalConfig'
import { watchSessionProposals, type GoalSessionPlugin } from './goalSession'
import { claimSession, findSessionProposal } from './proposal/ProposalInbox'
import { proposalRetry } from './proposal/proposalRetry'
import { indexedTaskId, newestRun, notifyNotStarted, runIdsOf, sessionTaskStarter, startInView, type SessionTaskManager, type SessionTaskViews } from './sessionTask'
import { watchSessionTaskEnds } from './sessionTaskEnd'
import { isSessionTaskNote } from './sessionTaskNote'

interface ResumingManager {
  getSessionHistory?():
    | { history: Pick<AgentSessionHistory, 'firstMessageOf'> & Partial<Pick<AgentSessionHistory, 'findStartedWith'>>; folder?: string }
    | undefined
  getActiveRunForTask?(taskPath: string): AiRunRecord | undefined
  getRun(runId: string): AiRunRecord | undefined
}

/**
 * Opens a past conversation again as its task's next run (LEV-607), when it
 * is a goal or project session: the message it was started with names the
 * task through the proposal file it was told to write. Only that message
 * counts, so a conversation that came across the name later (reading a log,
 * listing the inbox) is resumed as itself. The same task runs again today with a
 * new run id, and what the AI proposes is written as before. Resolves with
 * the run id; null when it was a session's task but did not start (a notice
 * said so, once); undefined when it is not one, to be resumed as before.
 */
export async function resumeSessionTask(
  plugin: GoalSessionPlugin,
  item: AgentSessionListItem,
  hostView: string = VIEW_TYPE_GOAL_TREE,
): Promise<string | null | undefined> {
  const manager = plugin.aiTaskManager as (ResumingManager & object) | undefined
  const starter = sessionTaskStarter(plugin, manager)
  const views = plugin.taskChuteViews
  if (!manager || !starter || !views) return undefined
  const history = manager.getSessionHistory?.()?.history
  // An AI turned off in the settings goes on by itself.
  if (!isAgentSessionId(item.id) || !getEnabledAiHosts(plugin.settings).includes(item.host)) return undefined
  if (typeof history?.firstMessageOf !== 'function') return undefined
  const found = findSessionProposal((await history.firstMessageOf(item)) ?? '')
  if (!found) return undefined
  const { app } = plugin
  const file = findTaskFileByTaskId(app, plugin.pathManager.getTaskFolderPath(), found.taskId)
  const frontmatter = file ? app.metadataCache.getFileCache(file)?.frontmatter : undefined
  if (!file || !readAiTaskConfig(frontmatter)) return undefined

  const active = manager.getActiveRunForTask?.(file.path)
  if (active) return sameConversation(active, item)
  return startConversation(plugin, { manager, starter, views }, { file, taskId: found.taskId, proposalPath: found.proposalPath }, item, hostView)
}

/** The task's run when it is this conversation, open already; null, said so, when the task is busy with another one. */
function sameConversation(active: AiRunRecord, { host, id }: Pick<AgentSessionListItem, 'host'> & { id?: string }): string | null {
  if (id !== undefined && active.host === host && active.sessionId === id) return active.id
  new Notice(t('taskChuteView.aiTask.notices.alreadyRunning', 'An AI run is already in progress for this task.'))
  return null
}

/**
 * Runs the task again with its past conversation, or without an id anew: with
 * `prompt`, or else with what its note says. Null when it did not start,
 * which was said. What the AI proposes from now on at `proposalPath` is
 * written, as in its first run.
 */
async function startConversation(
  plugin: GoalSessionPlugin,
  { manager, starter, views }: { manager: ResumingManager; starter: SessionTaskManager; views: SessionTaskViews },
  { file, taskId, proposalPath }: { file: TFile; taskId: string; proposalPath?: string },
  { host, id, cwd, prompt, cutOffRunId, holdsRequest }: Pick<AgentSessionListItem, 'host' | 'cwd'> & { id?: string; prompt?: string; cutOffRunId?: string; holdsRequest?: boolean },
  hostView: string,
): Promise<string | null> {
  const { adapter } = plugin.app.vault
  // Leave an earlier, unfinished proposal alone when reopening the conversation.
  const release = proposalPath === undefined ? () => undefined : claimSession(adapter, proposalPath)
  if (!release) {
    new Notice(t('goals.proposal.savingSelection'))
    return null
  }
  try {
    let previous: string | undefined
    let previousMtime: number | undefined
    try {
      if (proposalPath !== undefined && (await adapter.exists(proposalPath))) {
        previous = await adapter.read(proposalPath)
        previousMtime = (await adapter.stat?.(proposalPath))?.mtime
      }
    } catch {
      new Notice(t('goals.proposal.unreadable'))
      return null
    }
    const before = runIdsOf(starter)
    const session = id !== undefined ? { prompt: '', cwd, resumeSessionId: id } : prompt === undefined ? undefined : { prompt, cwd }
    const outcome = await startInView(views, file, taskId, {
      host, modelId: '', effort: 'automatic', mode: session ? 'brainstorm' : 'advance', ...(session ? { session } : {}), ...(id === undefined ? { cutOffRunId, holdsRequest } : {}),
    })
    const runId = newestRun(starter, file.path, before)
    if (!runId) {
      // startInView without a view said so; 'not-started' is left to the start (see notifyNotStarted).
      if (outcome === 'already-running' || outcome === 'started') notifyNotStarted()
      return null
    }
    if (proposalPath === undefined) return runId
    watchSessionTaskEnds(plugin)
    const target = sessionTarget(plugin, file, plugin.app.metadataCache.getFileCache(file)?.frontmatter)
    if (target) watchSessionProposals(plugin, manager, runId, proposalPath, target.note, target.kind, hostView, previous, previousMtime)
    // The next proposal replaces this file, so say now that something in it is still open.
    const left = target && previous !== undefined && await proposalRetry(adapter, proposalPath, previous).undecided().catch(() => true)
    if (left) new Notice(t('goals.proposal.leftover'))
    return runId
  } finally {
    release()
  }
}

/**
 * Goes on with a past chat as the next run of its task, timer included: one
 * whose run is still known, or a goal or project session (see above).
 * Undefined when it is of no task, and goes on by itself.
 */
export function resumeChatTask(plugin: GoalSessionPlugin, chat: ChatToResume): Promise<string | null | undefined> {
  return whileStarting(() => goOnWithTaskOf(plugin, chat))
}

async function goOnWithTaskOf(plugin: GoalSessionPlugin, chat: ChatToResume): Promise<string | null | undefined> {
  const manager = plugin.aiTaskManager as (ResumingManager & object) | undefined
  const starter = sessionTaskStarter(plugin, manager)
  const views = plugin.taskChuteViews
  if (!manager || !starter || !views) return undefined
  const candidates = chat.sessionId === undefined || (chat.record?.taskId !== undefined && chat.taskPath) ? [] :
    starter.getRuns().filter(record => record.host === chat.host && record.sessionId === chat.sessionId &&
      record.taskPath !== '' && (!chat.taskPath || record.taskPath === chat.taskPath))
  // Later runs may be chat-only or already belong to a replacement at the same path.
  const prior = candidates.filter(run => run.taskId !== undefined).sort((a, b) => a.startedAt - b.startedAt)[0] ?? candidates[0]
  const taskPath = chat.taskPath ?? prior?.taskPath
  const file = taskPath ? plugin.app.vault.getFileByPath(taskPath) : null
  const frontmatter = file ? plugin.app.metadataCache.getFileCache(file)?.frontmatter : undefined
  // A session identifies the chat, not a replacement task at the same path.
  const noteId = extractTaskIdFromFrontmatter(frontmatter)
  const originalId = chat.record?.taskId ?? prior?.taskId
  const isOther = originalId !== undefined && (chat.sessionId === undefined || noteId !== undefined) && originalId !== noteId
  if (file && !isOther && readAiTaskConfig(frontmatter) && getEnabledAiHosts(plugin.settings).includes(chat.host)) {
    const item = { host: chat.host, id: chat.sessionId, cwd: chat.cwd, prompt: isSessionTaskNote(frontmatter) ? chat.firstMessage : undefined, cutOffRunId: chat.record?.id, holdsRequest: chat.holdsRequest }
    const active = manager.getActiveRunForTask?.(file.path)
    if (active) return sameConversation(active, item)
    // A note written by hand has no taskId yet, and the start finds the task by it.
    await new TaskIdManager(plugin).ensureTaskIdForFile(file)
    const taskId = await indexedTaskId(plugin.app, file)
    if (!taskId) {
      notifyNotStarted()
      return null
    }
    const proposal = findSessionProposal(chat.firstMessage ?? '')
    const proposalPath = proposal?.taskId === taskId ? proposal.proposalPath : undefined
    return startConversation(plugin, { manager, starter, views }, { file, taskId, proposalPath }, item, VIEW_TYPE_GOAL_TREE)
  }
  return chat.item ? resumeSessionTask(plugin, chat.item) : undefined
}

/** The goal or project the session's task links to. */
function sessionTarget(
  plugin: GoalSessionPlugin,
  task: TFile,
  frontmatter: Record<string, unknown> | undefined,
): { kind: 'goal' | 'project'; note: TFile } | null {
  const project = resolveTaskProjectFile(plugin.app, task.path, frontmatter)
  if (project) return { kind: 'project', note: project }
  const folder = getGoalFolderPath(plugin.settings)
  const goal = folder ? readLinkedGoal(plugin.app, task.path, frontmatter, folder) : null
  return goal ? { kind: 'goal', note: goal } : null
}

/**
 * ▶ or ☑️ on a goal or project session's task (LEV-607): its last
 * conversation opened again as the task's next run, as from the history.
 * Its note holds only the session's name, so it is never started as an
 * ordinary AI task. Says so when no conversation of it is left on this
 * device. Resolves with the run id, or null when it did not start.
 */
export async function resumeSessionOfTask(
  plugin: GoalSessionPlugin,
  task: TFile,
  hostView: string = VIEW_TYPE_GOAL_TREE,
): Promise<string | null> {
  const manager = plugin.aiTaskManager as (ResumingManager & object) | undefined
  const session = manager?.getSessionHistory?.()
  const taskId = extractTaskIdFromFrontmatter(plugin.app.metadataCache.getFileCache(task)?.frontmatter)
  const item =
    taskId && session?.folder && typeof session.history.findStartedWith === 'function'
      ? await session.history.findStartedWith(session.folder, `proposal-${taskId}-`)
      : null
  if (!item) {
    new Notice(t('goals.session.noConversation', 'The conversation of this task is not on this device, so it could not be opened again.'))
    return null
  }
  return (await resumeSessionTask(plugin, item, hostView)) ?? null
}
