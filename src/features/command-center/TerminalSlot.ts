import { isAiTaskFeatureAvailable } from '@/features/ai-task/availability'
import { AiRunPaneController, type AiRunPaneManagerLike } from '@/features/ai-task/ui/AiRunPaneController'
import { createTerminalViewAdapter } from '@/features/ai-task/ui/TerminalViewAdapter'
import type { TaskChutePluginLike } from '@/types'
import { t } from '@/i18n'
import { isLive } from './projects'

/** Only the chosen session is attached. Today retains ownership of the
 * process, task timer, exit snapshot and all launch/stop actions. */
export class TerminalSlot {
  private pane?: AiRunPaneController
  private readonly disposers = new Set<() => void>()
  private selected?: string

  constructor(private readonly plugin: TaskChutePluginLike, private readonly container: HTMLElement) {}

  open(id: string): void {
    const manager = this.plugin.aiTaskManager
    const current = () => {
      const run = manager?.getRun(id)
      return run && manager === this.plugin.aiTaskManager && isAiTaskFeatureAvailable(this.plugin) && isLive(run)
        ? run : undefined
    }
    const run = current()
    if (!manager || !run || this.selected === id) return
    this.close()
    this.selected = id
    const session: AiRunPaneManagerLike = {
      getRuns: () => [run],
      getRun: key => key === id ? current() : undefined,
      getActiveRunForTask: path => path === run.taskPath ? current() : undefined,
      onChange: listener => manager.onChange((record, type) => {
        if (record.id === id && current()) listener(record, type)
      }),
      onTerminalData: (_, listener) => manager.onTerminalData(id, listener),
      sendTerminalInput: (_, data) => { if (current()) manager.sendTerminalInput(id, data) },
      resizeTerminal: (_, cols, rows) => { if (current()) manager.resizeTerminal(id, cols, rows) },
      supportsShellSessions: () => false,
      stopRun: () => undefined,
      followUp: () => Promise.resolve(),
    }
    this.pane = new AiRunPaneController({
      tv: (key, fallback, vars) => t(`taskChuteView.${key}`, fallback, vars),
      manager: session,
      createTerminalAdapter: () => createTerminalViewAdapter({ windowsPty: manager.getTerminalWindowsPty?.() }),
      registerManagedDisposer: cleanup => {
        this.disposers.add(cleanup)
        return () => { this.disposers.delete(cleanup) }
      },
    })
    this.pane.mount(this.container)
    this.pane.openRun(id)
  }

  close(): void {
    this.pane?.unmount()
    this.pane = undefined
    this.selected = undefined
    for (const dispose of this.disposers) dispose()
    this.disposers.clear()
    this.container.empty()
  }
}
