import { Notice } from 'obsidian'
import { isStillHeld, type EarlierChatHold } from '@/features/goal/endEarlierDayRuns'
import { t } from '@/i18n'
import type { TaskChutePluginLike } from '@/types'
import type { TaskChuteViewController } from '@/app/taskchute/TaskChuteViewController'
import { isAiTaskFeatureAvailable } from './availability'
import {
  findAiTaskAmbientCandidates,
  type AiTaskAmbientCandidate,
} from './services/AiTaskAmbientCandidateFinder'
import { AiTaskAmbientScheduler } from './services/AiTaskAmbientScheduler'
import { getSharedAiTaskAmbientScheduleStateStore } from './services/AiTaskAmbientScheduleStateStore'

/**
 * Wire the plugin-owned scheduler to vault discovery and the existing
 * TaskChuteView execution pipeline. Keeping this composition outside main.ts
 * leaves the plugin entry point responsible only for lifecycle start/stop.
 */
export function createAiTaskAmbientScheduler(
  plugin: TaskChutePluginLike,
  viewController: TaskChuteViewController,
): AiTaskAmbientScheduler {
  const stateStore = getSharedAiTaskAmbientScheduleStateStore(plugin.app)
  /** What holds back a task, by its identity, and the day that was told. */
  const waiting = new Map<string, EarlierChatHold>()
  const toldOn = new Map<string, string>()
  const notices: Array<{ identity: string; runId: string; notice: Notice }> = []

  return new AiTaskAmbientScheduler({
    stateStore,
    findCandidates: (now) => {
      if (!isAiTaskFeatureAvailable(plugin)) return []
      return findAiTaskAmbientCandidates(
        plugin.app,
        plugin.pathManager.getTaskFolderPath(),
        now,
      ).filter(({ identity, dateKey }) => {
        const hold = waiting.get(identity)
        return !hold || toldOn.get(identity) !== dateKey || !plugin.aiTaskManager || !isStillHeld(hold, plugin.aiTaskManager)
      })
    },
    isWaiting: ({ identity }) => waiting.has(identity),
    executeCandidates: async (candidates, now) => {
      for (const { identity } of candidates) waiting.delete(identity)
      if (!plugin.aiTaskManager || candidates.length === 0) {
        return []
      }
      const session = await viewController.createBackgroundView([
        'runDueAmbientAiTasks',
      ])
      if (!session || !plugin.aiTaskManager) {
        session?.close()
        return []
      }

      try {
        const result = await session.view.runDueAmbientAiTasks(
          candidates.map((candidate) => candidate.path),
          now,
        )
        const satisfiedPaths = new Set(result.satisfiedPaths)
        for (const hold of result.waiting ?? []) {
          for (const { identity, dateKey } of candidates.filter(({ path }) => path === hold.path)) {
            waiting.set(identity, hold)
            if (toldOn.get(identity) === dateKey) continue
            toldOn.set(identity, dateKey)
            const text = t(`taskChuteView.aiTask.notices.todayHeld.${hold.reason}`, undefined, { name: hold.name, human: hold.human ?? '' })
            notices.push({ identity, runId: hold.runId, notice: new Notice(text, 0) })
          }
        }
        for (const { identity, runId, notice } of notices) {
          const path = candidates.find((candidate) => candidate.identity === identity)?.path
          const run = path === undefined ? undefined : plugin.aiTaskManager?.getActiveRunForTask(path)
          // With today's row deleted, the chat that held it back may be the one still open.
          if (run && run.id !== runId) notice.hide()
        }

        // All finder candidates currently belong to local "today", but group
        // by date key defensively so this composition remains correct if a
        // future catch-up finder returns more than one day.
        const dateKeyByPath = new Map(
          candidates.map((candidate) => [candidate.path, candidate.dateKey]),
        )
        const startedRunsByDate = new Map<
          string,
          typeof result.startedRuns
        >()
        for (const startedRun of result.startedRuns) {
          const dateKey = dateKeyByPath.get(startedRun.path)
          if (!dateKey) continue
          const runs = startedRunsByDate.get(dateKey) ?? []
          runs.push(startedRun)
          startedRunsByDate.set(dateKey, runs)
        }
        for (const [dateKey, startedRuns] of startedRunsByDate) {
          viewController.syncAmbientAiTaskRuns(
            session.view,
            startedRuns,
            dateKey,
          )
        }

        return candidates
          .filter((candidate) => satisfiedPaths.has(candidate.path))
          .map((candidate: AiTaskAmbientCandidate) => candidate.identity)
      } finally {
        session.close()
      }
    },
    focusTarget:
      typeof activeWindow === 'undefined' ? undefined : activeWindow,
    visibilityTarget:
      typeof activeDocument === 'undefined' ? undefined : activeDocument,
    isDocumentVisible: () =>
      typeof activeDocument === 'undefined' ||
      activeDocument.visibilityState !== 'hidden',
    log: (level, ...args) => plugin._log?.(level, ...args),
  })
}
