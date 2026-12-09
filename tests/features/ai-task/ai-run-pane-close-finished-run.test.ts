/**
 * AiRunPaneController.closeFinishedRun: the × of a finished run's tab, asked
 * from outside the pane (obsidian://taskchute close-ai-tabs, LEV-459). No
 * dialog, and never a stop.
 */
import { AiRunPaneController } from '@/features/ai-task/ui/AiRunPaneController'
import type { AiRunPaneControllerHost } from '@/features/ai-task/ui/AiRunPaneController'
import type { AiRunChangeType } from '@/features/ai-task/services/AiTaskManager'
import type { TerminalViewAdapterLike } from '@/features/ai-task/ui/TerminalViewAdapter'
import type { AiRunRecord } from '@/features/ai-task/types'

type ChangeListener = (record: AiRunRecord, changeType?: AiRunChangeType) => void

class FakeTerminalAdapter implements TerminalViewAdapterLike {
  disposed = false
  open(): void {}
  write(): void {}
  focus(): void {}
  snapshotText(): string {
    return ''
  }
  onData(): () => void {
    return () => undefined
  }
  dispose(): void {
    this.disposed = true
  }
}

class FakeManager {
  readonly listeners = new Set<ChangeListener>()
  readonly records: AiRunRecord[] = []
  readonly stopRun = jest.fn()
  readonly followUp = jest.fn(() => Promise.resolve())
  readonly sendTerminalInput = jest.fn()
  readonly releaseRun = jest.fn((runId: string) => {
    const index = this.records.findIndex((record) => record.id === runId)
    if (index >= 0) this.records.splice(index, 1)
  })

  getRuns(): AiRunRecord[] {
    return [...this.records]
  }
  getRun(runId: string): AiRunRecord | undefined {
    return this.records.find((record) => record.id === runId)
  }
  getActiveRunForTask(): AiRunRecord | undefined {
    return undefined
  }
  onChange(listener: ChangeListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
  onTerminalData(): () => void {
    return () => undefined
  }
  emit(record: AiRunRecord, changeType: AiRunChangeType = 'update'): void {
    if (!this.records.includes(record)) this.records.push(record)
    for (const listener of Array.from(this.listeners)) listener(record, changeType)
  }
}

function createRun(overrides: Partial<AiRunRecord> = {}): AiRunRecord {
  return {
    id: 'run-1',
    taskPath: 'TASKS/ai-sample.md',
    taskName: 'AI sample',
    host: 'claude',
    mode: 'terminal',
    status: 'running',
    cols: 100,
    rows: 25,
    startedAt: Date.now(),
    events: [],
    ...overrides,
  }
}

describe('AiRunPaneController.closeFinishedRun', () => {
  let container: HTMLElement
  let manager: FakeManager
  let confirm: jest.Mock
  let controller: AiRunPaneController

  const rowIds = (): string[] =>
    Array.from(container.querySelectorAll<HTMLElement>('.ai-run-pane__run')).map(
      (row) => row.dataset.runId ?? '',
    )

  beforeEach(() => {
    document.body.replaceChildren()
    container = document.body.createDiv({ cls: 'ai-pane-container' })
    manager = new FakeManager()
    confirm = jest.fn(async () => true)
    const host: AiRunPaneControllerHost = {
      tv: (_key, fallback) => fallback,
      manager,
      createTerminalAdapter: () => new FakeTerminalAdapter(),
      registerManagedDisposer: () => undefined,
      confirm,
    }
    controller = new AiRunPaneController(host)
    controller.mount(container)
  })

  test('closes a finished run’s tab without asking', () => {
    const run = createRun()
    manager.emit(run)
    run.status = 'succeeded'
    manager.emit(run)
    manager.emit(run, 'persisted')

    expect(controller.closeFinishedRun('run-1')).toBe(true)

    expect(rowIds()).toEqual([])
    expect(confirm).not.toHaveBeenCalled()
    expect(manager.releaseRun).toHaveBeenCalledWith('run-1')
  })

  test('leaves a running run alone: it closes, it never stops', () => {
    manager.emit(createRun())

    expect(controller.closeFinishedRun('run-1')).toBe(true)

    expect(rowIds()).toEqual(['run-1'])
    expect(manager.stopRun).not.toHaveBeenCalled()
    expect(manager.releaseRun).not.toHaveBeenCalled()
  })

  test('a finished run whose log is still being written closes once it is', () => {
    const run = createRun()
    manager.emit(run)
    run.status = 'failed'
    manager.emit(run)

    controller.closeFinishedRun('run-1')
    expect(rowIds()).toEqual(['run-1'])

    manager.emit(run, 'persisted')
    expect(rowIds()).toEqual([])
  })

  test('says false for a run it does not show', () => {
    expect(controller.closeFinishedRun('run-unknown')).toBe(false)
  })
})
