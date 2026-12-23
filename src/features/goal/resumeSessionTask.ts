import { Notice, type TFile } from 'obsidian'
import { VIEW_TYPE_GOAL_TREE } from '@/types'
import { getAiAgent } from '@/features/ai-task/agents'
import { getEnabledAiHosts } from '@/features/ai-task/config/enabledAgents'
import { readAiTaskConfig } from '@/features/ai-task/services/AiTaskFrontmatterReader'
import type { AgentSessionHistory, AgentSessionListItem } from '@/features/ai-task/sessions/AgentSessionHistory'
import { isAgentSessionId } from '@/features/ai-task/sessions/AgentSessionTypes'
import type { AiRunRecord } from '@/features/ai-task/types'
import { t } from '@/i18n'
import { extractTaskIdFromFrontmatter } from '@/services/TaskIdManager'
import { resolveTaskProjectFile } from '@/features/project/instructions/ProjectInstructionsProvider'
import { findTaskFileByTaskId } from '@/features/task-actions/createTaskActionRunner'
import { readLinkedGoal } from './EffectiveGoal'
import { getGoalFolderPath } from './GoalConfig'
import { watchSessionProposals, type GoalSessionPlugin } from './goalSession'
import { claimSession, findSessionProposal } from './proposal/ProposalInbox'
import { proposalRetry } from './proposal/proposalRetry'
import { newestRun, notifyNotStarted, runIdsOf, sessionTaskStarter, startInView } from './sessionTask'
import { watchSessionTaskEnds } from './sessionTaskEnd'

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
  // An id the CLI cannot take is refused by the usual resume, which says so.
  const resumeArgs = isAgentSessionId(item.id) ? getAiAgent(item.host).sessions?.resumeArgs(item.id) : undefined
  const history = manager.getSessionHistory?.()?.history
  // An AI turned off in the settings resumes as before, as a terminal of its own.
  if (!resumeArgs || !getEnabledAiHosts(plugin.settings).includes(item.host)) return undefined
  if (typeof history?.firstMessageOf !== 'function') return undefined
  const found = findSessionProposal((await history.firstMessageOf(item)) ?? '')
  if (!found) return undefined
  const { app } = plugin
  const file = findTaskFileByTaskId(app, plugin.pathManager.getTaskFolderPath(), found.taskId)
  const frontmatter = file ? app.metadataCache.getFileCache(file)?.frontmatter : undefined
  if (!file || !readAiTaskConfig(frontmatter)) return undefined

  // Open already: show that run rather than start a second one.
  const active = manager.getActiveRunForTask?.(file.path)
  if (active) return active.id
  // Leave an earlier, unfinished proposal alone when reopening the conversation.
  const { adapter } = app.vault
  const release = claimSession(adapter, found.proposalPath)
  if (!release) {
    new Notice(t('goals.proposal.savingSelection'))
    return null
  }
  try {
    let previous: string | undefined
    let previousMtime: number | undefined
    try {
      if (await adapter.exists(found.proposalPath)) {
        previous = await adapter.read(found.proposalPath)
        previousMtime = (await adapter.stat?.(found.proposalPath))?.mtime
      }
    } catch {
      new Notice(t('goals.proposal.unreadable'))
      return null
    }
    const before = runIdsOf(starter)
    const outcome = await startInView(views, file, found.taskId, {
      host: item.host, modelId: '', effort: 'automatic', mode: 'brainstorm',
      session: { prompt: '', cwd: item.cwd, resumeArgs },
    })
    const runId = newestRun(starter, file.path, before)
    if (!runId) {
      // startInView without a view said so; 'not-started' is left to the start (see notifyNotStarted).
      if (outcome === 'already-running' || outcome === 'started') notifyNotStarted()
      return null
    }
    watchSessionTaskEnds(plugin)
    const target = sessionTarget(plugin, file, frontmatter)
    if (target) watchSessionProposals(plugin, manager, runId, found.proposalPath, target.note, target.kind, hostView, previous, previousMtime)
    // The next proposal replaces this file, so say now that something in it is still open.
    const left = target && previous !== undefined && await proposalRetry(adapter, found.proposalPath, previous).undecided().catch(() => true)
    if (left) new Notice(t('goals.proposal.leftover'))
    return runId
  } finally {
    release()
  }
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
