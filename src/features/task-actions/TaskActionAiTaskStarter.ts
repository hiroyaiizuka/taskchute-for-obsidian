import type { AiLaunchChoice } from '@/features/ai-task/config/aiLaunchChoice'
import type { TFile } from 'obsidian'
import type { TaskInstance } from '@/types'
import { readAiTaskConfig } from '@/features/ai-task/services/AiTaskFrontmatterReader'
import { extractTaskIdFromFrontmatter } from '@/services/TaskIdManager'

export interface PickedTaskTarget {
  readonly file: TFile
  readonly path: string
  /** Includes the live vault identity, task ID and availability of the selected agent. */
  current(): boolean
}

export interface TaskActionAiTaskStarterHost {
  /** The rows of the day on screen. */
  getVisibleInstances: () => readonly TaskInstance[]
  /** Instances loaded for the day but kept off the list (not due today). */
  getCandidateInstances: () => readonly TaskInstance[]
  findTaskFileByTaskId: (taskId: string) => TFile | null
  /**
   * Whether the AI already runs this note, from any TaskChute view: the AI
   * manager is the plugin's, while the instances above are this view's.
   */
  isAiRunActive: (taskPath: string) => boolean
  /** Whether the AI of another note with this taskId is at work or about to be. */
  isHeldByAnotherNote?: (taskId: string, taskPath: string) => boolean
  /** Loads the note as a hidden candidate for the day on screen. */
  loadCandidate: (file: TFile) => Promise<TaskInstance | null>
  hasExecutionHistory: (taskPath: string) => Promise<boolean>
  /**
   * Gives a not-started, non-routine candidate this day as its date. Resolves
   * with the note's mtime right after that write, so a later edit shows.
   */
  moveCandidateToDay: (candidate: TaskInstance, current?: () => boolean) => Promise<number | undefined>
  /** Forgets a candidate this class loaded, once it has been used. */
  dropCandidate: (candidate: TaskInstance) => void
  /**
   * Starts the AI task the way an `obsidian_sync` link does: in place when it
   * is a visible, not-started row, otherwise as a duplicate on the day.
   * Resolves with the row that runs, or null when it did not start.
   * 'held-by-another-note': the AI of another note with its taskId got there first.
   */
  startAiTask: (
    target: TaskInstance,
    choice?: AiLaunchChoice,
  ) => Promise<TaskInstance | 'held-by-another-note' | null>
}

/** What start() did. 'not-started': refused or failed; a pick no longer current ends without a notice. */
export type AiTaskStartOutcome = 'started' | 'already-running' | 'not-started'

export class TaskActionTargetNotFoundError extends Error {
  constructor(readonly taskId: string) {
    super(`AI task not found: ${taskId}`)
    this.name = 'TaskActionTargetNotFoundError'
  }
}

/**
 * Starts the AI task a `run_ai_task` action points at, as today's run
 * (LEV-338). Only starts it: nothing here couples the AI task to the human
 * task that triggered it, so stopping or finishing that task leaves the AI
 * running.
 *
 * - Already running (for instance because an `obsidian_sync` link on the
 *   same AI task started it a moment ago, or another TaskChute view did):
 *   nothing happens.
 * - Not started today: started; a non-routine task from another day is
 *   moved to today first.
 * - Already done: a duplicate is started today.
 */
export class TaskActionAiTaskStarter {
  constructor(private readonly host: TaskActionAiTaskStarterHost) {}

  start(taskId: string): Promise<AiTaskStartOutcome>
  start(taskId: string, choice: AiLaunchChoice, selected: PickedTaskTarget): Promise<AiTaskStartOutcome>
  async start(taskId: string, choice?: AiLaunchChoice, selected?: PickedTaskTarget): Promise<AiTaskStartOutcome> {
    if (choice && !selected) return 'not-started'
    if (selected && !selected.current()) return 'not-started'
    const matches = (inst: TaskInstance) => isAiTaskWithId(inst, taskId) &&
      (!selected || (inst.task.file === selected.file && inst.task.path === selected.path))
    const launch = (target: TaskInstance) => {
      if (selected && (!selected.current() || !matches(target))) return null
      return choice ? this.host.startAiTask(target, choice) : this.host.startAiTask(target)
    }
    const visible = this.host.getVisibleInstances()
    const candidates = this.host.getCandidateInstances()
    const known = [...visible, ...candidates].filter(matches)
    if (known.some((inst) => inst.state === 'running')) return 'already-running'
    if (known.some((inst) => this.host.isAiRunActive(inst.task.path))) {
      return 'already-running'
    }

    const onList = known.filter((inst) => visible.includes(inst))
    const loaded =
      onList.find((inst) => inst.state === 'idle') ??
      onList.find((inst) => inst.state === 'done') ??
      known.find((inst) => candidates.includes(inst))
    if (loaded) return outcomeOf(await launch(loaded))

    const file = selected ? selected.file : this.host.findTaskFileByTaskId(taskId)
    if (!file) throw new TaskActionTargetNotFoundError(taskId)
    // Before the date write below: a refused start must not move the note.
    if (this.host.isAiRunActive(file.path) || this.host.isHeldByAnotherNote?.(taskId, file.path)) {
      return 'already-running'
    }
    // The note must still be the revision the user saw until our own date write.
    const version = selected?.file.stat?.mtime
    const candidate = await this.host.loadCandidate(file)
    if (!candidate) throw new TaskActionTargetNotFoundError(taskId)
    try {
      if (selected && (!selected.current() || !matches(candidate))) return 'not-started'
      if (!readAiTaskConfig(candidate.task.frontmatter)) {
        throw new TaskActionTargetNotFoundError(taskId)
      }
      const isRoutine =
        candidate.task.isRoutine === true ||
        candidate.task.frontmatter['isRoutine'] === true
      const moveToToday = !isRoutine && !(await this.host.hasExecutionHistory(candidate.task.path))
      if (selected && file.stat?.mtime !== version) return 'not-started'
      let revision = version
      if (moveToToday) {
        if (selected) {
          const current = () => selected.current() && matches(candidate)
          if (!current()) return 'not-started'
          revision = await this.host.moveCandidateToDay(candidate, current)
        } else await this.host.moveCandidateToDay(candidate)
      }
      // Only our own date write may change the note between the pick and the
      // launch. The launch takes the note's mtime as its baseline in this tick.
      if (selected && file.stat?.mtime !== revision) return 'not-started'
      return outcomeOf(await launch(candidate))
    } finally {
      this.host.dropCandidate(candidate)
    }
  }
}

function outcomeOf(started: TaskInstance | 'held-by-another-note' | null): AiTaskStartOutcome {
  if (started === 'held-by-another-note') return 'already-running'
  return started ? 'started' : 'not-started'
}

function isAiTaskWithId(inst: TaskInstance, taskId: string): boolean {
  const id = inst.task.taskId ?? extractTaskIdFromFrontmatter(inst.task.frontmatter)
  return id === taskId && readAiTaskConfig(inst.task.frontmatter) !== null
}
