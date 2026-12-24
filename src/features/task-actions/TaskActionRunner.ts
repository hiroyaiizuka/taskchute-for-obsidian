import type { WorkspaceLeaf } from 'obsidian'
import {
  isOpenableTaskActionUrl,
  type TaskAction,
  type TaskActionOpenIn,
} from './TaskActionsConfig'

export interface TaskActionRunnerHost {
  /**
   * Hands the URL to Obsidian or the OS, as `openIn` says; throws when it
   * cannot. `shown` is one set per run: the tabs the run has shown so far.
   */
  openUrl: (url: string, openIn: TaskActionOpenIn, shown: Set<WorkspaceLeaf>) => void | Promise<void>
  /**
   * Whether `run_ai_task` can run here at all (desktop, licensed, feature
   * on). When it cannot, the action is skipped without a notice: on a phone
   * it would otherwise nag on every start.
   */
  canRunAiTasks: () => boolean
  /** Starts the AI task with this taskId as today's run. */
  startAiTask: (taskId: string) => Promise<void>
  notifyFailure: (action: TaskAction, error: unknown) => void
}

/**
 * Runs a started task's actions top to bottom (LEV-338). Each action is
 * independent and none waits for the one before it: one failing is reported and the next still runs, and none of
 * them can undo the start that triggered them.
 */
export class TaskActionRunner {
  constructor(private readonly host: TaskActionRunnerHost) {}

  async run(actions: readonly TaskAction[]): Promise<void> {
    const shown = new Set<WorkspaceLeaf>()
    // Dispatched in order but not one after another: starting an AI task
    // awaits its preflight, and a slow one must not hold back the links
    // after it.
    await Promise.all(
      actions.map(async (action) => {
        try {
          await this.runOne(action, shown)
        } catch (error) {
          console.error('[TaskActionRunner] action failed', action.type, error)
          this.host.notifyFailure(action, error)
        }
      }),
    )
  }

  private async runOne(action: TaskAction, shown: Set<WorkspaceLeaf>): Promise<void> {
    switch (action.type) {
      case 'open_url':
        if (!isOpenableTaskActionUrl(action.url)) {
          throw new Error(`Refused to open URL: ${action.url}`)
        }
        await this.host.openUrl(action.url, action.openIn, shown)
        return
      case 'run_ai_task':
        if (!this.host.canRunAiTasks()) return
        await this.host.startAiTask(action.taskId)
        return
    }
  }
}
