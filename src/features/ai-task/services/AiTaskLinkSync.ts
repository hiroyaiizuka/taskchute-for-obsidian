import type { TFile } from 'obsidian'
import type { TaskInstance } from '@/types'
import { resolveTaskDisplayTitle } from '@/utils/taskDisplayTitle'
import type { AiRunRecord } from '../types'
import type { AiTaskManager } from './AiTaskManager'
import { readAiTaskConfig } from './AiTaskFrontmatterReader'
import { isTimerTakenOver } from './taskRunOwner'
import {
  matchesObsidianTaskTitle,
  readObsidianTaskLinkConfig,
} from './ObsidianTaskLinkConfig'

export interface AiTaskLinkSyncHost {
  /** Every instance the view knows for its date, linked AI candidates included. */
  getTaskInstances: () => readonly TaskInstance[]
  startInstance: (inst: TaskInstance) => Promise<void>
  stopInstance: (inst: TaskInstance) => Promise<void>
  resetToIdle: (inst: TaskInstance) => Promise<void>
  deleteInstance: (inst: TaskInstance) => Promise<void>
  /** Moves without its own notice or reload; resolves whether it moved. */
  moveToDate: (inst: TaskInstance, dateStr: string) => Promise<boolean>
  /** A manager kept from before an update has no linkTimer. */
  getAiManager?: () => (Pick<AiTaskManager, 'getRuns'> & Partial<Pick<AiTaskManager, 'linkTimer'>>) | undefined
}

type InstanceState = TaskInstance['state']

/**
 * Keeps a human task and its linked AI routine in step (#183).
 *
 * An AI routine is linked to a human task by its `obsidian_sync` title
 * match. The pair is one-to-one, so the partner is found again from that
 * match every time instead of being stored, except while a pair whose human
 * task was renamed is at work (linkedInstanceId). Whatever happens to one side —
 * start, stop, reset to idle, delete, move to another date — is applied to
 * the other.
 *
 * Starting the AI routine from the human task stays with
 * AiTaskObsidianLinkCoordinator, which already handles duplicates and
 * racing starts; this class covers every other direction.
 *
 * Applying an operation to the partner raises the same event for the
 * partner. Both ids are marked while that runs, so the echo is ignored.
 */
export class AiTaskLinkSync {
  private readonly syncing = new Set<string>()

  /** Renamed human timers, and the note of their AI: it may not be at work yet. */
  private readonly renamedTimers = new Map<string, TFile>()

  constructor(private readonly host: AiTaskLinkSyncHost) {}

  /** The linked partner of `inst` in the view, or undefined when it has none. */
  partnerOf(
    inst: TaskInstance,
    preferredState: InstanceState = inst.state,
  ): TaskInstance | undefined {
    const rows = this.host.getTaskInstances()
    // A pair of another day keeps its AI at work there, and says nothing about the rows here.
    const pairs = this.renamedPairs().filter((run) => rows.some((row) => row.instanceId === run.linkedInstanceId))
    const pairOf = (side: TaskInstance) =>
      pairs.find((run) => isSideOf(run, side) || (run.endedAt === undefined && run.taskPath === side.task?.path))
    const renamed = pairOf(inst)
    const instances = rows.filter((candidate) => pairOf(candidate) === renamed)
    const aiLink = isAiTask(inst) ? readLinkedRoutineConfig(inst) : null
    let candidates: TaskInstance[]
    if (renamed) {
      candidates = instances.filter((candidate) => isAiTask(candidate) !== isAiTask(inst))
    } else if (aiLink) {
      candidates = instances.filter((candidate) => {
        if (candidate === inst || isAiTask(candidate)) return false
        const title = resolveTitle(candidate)
        return title.length > 0 && matchesObsidianTaskTitle(title, aiLink)
      })
    } else if (!isAiTask(inst)) {
      const title = resolveTitle(inst)
      if (!title) return undefined
      candidates = instances.filter((candidate) => {
        if (candidate === inst || !isAiTask(candidate)) return false
        const link = readLinkedRoutineConfig(candidate)
        return link ? matchesObsidianTaskTitle(title, link) : false
      })
    } else {
      return undefined
    }
    // A routine can show several instances of the same note (duplicates);
    // the one in the same state is the one that moved with this side.
    return (
      candidates.find((candidate) => candidate.state === preferredState) ??
      candidates[0]
    )
  }

  private renamedPairs(): AiRunRecord[] {
    return (this.host.getAiManager?.()?.getRuns?.() ?? []).filter((run) => run.linkedInstanceId)
  }

  /** Before a human task at work gets a title its linked AI does not know. */
  rememberPair(inst: TaskInstance): void {
    const partner = inst.state === 'running' ? this.partnerOf(inst) : undefined
    if (!partner?.task.file) return
    this.renamedTimers.set(inst.instanceId, partner.task.file)
    this.linkRun(inst, partner)
  }

  /** Obsidian may have ended the AI of `partner`, and left its timer. */
  private linkRun(human: TaskInstance, partner?: TaskInstance): void {
    const aiNote = this.renamedTimers.get(human.instanceId)
    if (!aiNote) return
    const manager = this.host.getAiManager?.()
    const runs = (manager?.getRuns() ?? []).filter((run) => run.taskPath === aiNote.path)
    const run =
      runs.find((run) => partner && run.status === 'interrupted' && run.instanceId === partner.instanceId && !isTimerTakenOver(run, runs)) ??
      runs.find((run) => run.endedAt === undefined)
    if (run) manager?.linkTimer?.(run.id, human.instanceId)
  }

  /** A side that ends, or starts anew, is no longer in the pair its rename kept. */
  forgetPair(...sides: Array<TaskInstance | undefined>): void {
    for (const side of sides) if (side) this.renamedTimers.delete(side.instanceId)
    for (const run of this.renamedPairs()) {
      if (sides.some((side) => side && isSideOf(run, side))) this.host.getAiManager?.()?.linkTimer?.(run.id, undefined)
    }
  }

  isSyncing(inst: TaskInstance): boolean {
    return this.syncing.has(inst.instanceId)
  }

  /** The AI side started: start its human task too. The human side has started its AI by now. */
  async afterStarted(inst: TaskInstance): Promise<void> {
    this.linkRun(inst)
    if (!isAiTask(inst) || this.isSyncing(inst)) return
    const partner = this.partnerOf(inst, 'idle')
    if (!partner || partner.state === 'running') return
    const partnerInitialState = partner.state
    const partnerInitialStart = partner.startTime?.getTime()
    let pending: Promise<void>
    this.syncing.add(partner.instanceId)
    try {
      pending = this.host.startInstance(partner)
    } catch (error) {
      console.error('[AiTaskLinkSync] Failed to keep the linked task in step', error)
      return
    } finally {
      this.syncing.delete(partner.instanceId)
    }
    try {
      await pending
    } catch (error) {
      console.error('[AiTaskLinkSync] Failed to keep the linked task in step', error)
      return
    }
    const rows = this.host.getTaskInstances()
    const sourceNow = rows.find((row) => row.instanceId === inst.instanceId) ?? inst
    const partnerNow = rows.find((row) => row.instanceId === partner.instanceId) ?? partner
    if (sourceNow.state === 'done' && partnerNow.state === 'running' && this.partnerOf(sourceNow, 'running') === partnerNow) {
      await this.applyToPartner(sourceNow, partnerNow, () => this.host.stopInstance(partnerNow))
    } else if (inst.state === 'idle' && partnerNow.state === 'running' && this.partnerOf(sourceNow, 'running') === partnerNow) {
      await this.applyToPartner(sourceNow, partnerNow, () => this.host.resetToIdle(partnerNow))
    } else if (
      partnerNow.state === 'done' &&
      (partnerInitialState === 'idle' || partnerNow.startTime?.getTime() !== partnerInitialStart) &&
      sourceNow.state === 'running' &&
      this.partnerOf(partnerNow, 'running') === sourceNow
    ) {
      await this.applyToPartner(partnerNow, sourceNow, () => this.host.stopInstance(sourceNow))
    }
  }

  /** Either side stopped (finished): finish the other. */
  async afterStopped(
    inst: TaskInstance,
    stopPartner = (partner: TaskInstance) => this.host.stopInstance(partner),
  ): Promise<void> {
    if (this.isSyncing(inst)) return
    const partner = this.partnerOf(inst, 'running')
    this.forgetPair(inst, partner)
    if (!partner || partner.state !== 'running') return
    await this.applyToPartner(inst, partner, () => stopPartner(partner))
  }

  /** Either side went back to idle: reset the other as well. */
  async afterResetToIdle(
    inst: TaskInstance,
    previousState: InstanceState,
  ): Promise<void> {
    if (this.isSyncing(inst)) return
    const partner = this.partnerOf(inst, previousState)
    this.forgetPair(inst, partner)
    if (!partner || partner.state === 'idle') return
    await this.applyToPartner(inst, partner, () =>
      this.host.resetToIdle(partner),
    )
  }

  /**
   * Whether deleting `inst` takes its partner along when nobody says otherwise.
   * Undefined when the partner has no part in it, so there is nothing to ask.
   */
  deletionTakesPartner(inst: TaskInstance, partner: TaskInstance): boolean | undefined {
    // A row that never started has no part in what its partner does or did, nor in the pair it is in.
    if (partner.state !== 'idle' && inst.state === 'idle') return undefined
    // A human task that is not a routine loses its note with its row, so only its own deletion takes it.
    return !(isAiTask(inst) && !partner.task.isRoutine)
  }

  /**
   * Either side was deleted: delete the other, as `takePartner` says or by the
   * rule above. The partner has to be found before the deletion removes `inst`
   * from the view, so callers pass it.
   */
  async afterDeleted(
    inst: TaskInstance,
    partner: TaskInstance | undefined,
    takePartner?: boolean,
  ): Promise<void> {
    const takenByDefault = partner && this.deletionTakesPartner(inst, partner)
    if (partner && takenByDefault === undefined) return
    this.forgetPair(inst, partner)
    if (!partner || !(takePartner ?? takenByDefault) || this.isSyncing(inst)) return
    await this.applyToPartner(inst, partner, () =>
      this.host.deleteInstance(partner),
    )
  }

  /**
   * Either side moved to another date: move the other to the same date.
   * Resolves how many tasks moved along (0 or 1) for the move notice.
   */
  async afterMoved(inst: TaskInstance, dateStr: string): Promise<number> {
    if (this.isSyncing(inst)) return 0
    const partner = this.partnerOf(inst)
    if (!partner || (partner.state !== 'idle' && inst.state === 'idle')) return 0
    const moved = await this.applyToPartner(inst, partner, () =>
      this.host.moveToDate(partner, dateStr),
    )
    return moved ? 1 : 0
  }

  private async applyToPartner<T>(
    inst: TaskInstance,
    partner: TaskInstance,
    apply: () => Promise<T>,
  ): Promise<T | undefined> {
    const ids = [inst.instanceId, partner.instanceId].filter(Boolean)
    for (const id of ids) this.syncing.add(id)
    try {
      return await apply()
    } catch (error) {
      console.error('[AiTaskLinkSync] Failed to keep the linked task in step', error)
      return undefined
    } finally {
      for (const id of ids) this.syncing.delete(id)
    }
  }
}

function isSideOf(run: AiRunRecord, { instanceId }: TaskInstance): boolean {
  return instanceId === run.linkedInstanceId || instanceId === run.instanceId
}

function isAiTask(inst: TaskInstance): boolean {
  return readAiTaskConfig(inst.task?.frontmatter) !== null
}

/** The link of an enabled AI routine, matching the coordinator's candidates. */
function readLinkedRoutineConfig(inst: TaskInstance) {
  const task = inst.task
  if (!task || !isAiTask(inst)) return null
  if (task.isRoutine !== true && task.frontmatter?.['isRoutine'] !== true) {
    return null
  }
  if (
    task.routine_enabled === false ||
    task.frontmatter?.['routine_enabled'] === false
  ) {
    return null
  }
  return readObsidianTaskLinkConfig(task.frontmatter)
}

function resolveTitle(inst: TaskInstance): string {
  return (
    resolveTaskDisplayTitle(
      inst.task?.frontmatter,
      inst.task?.displayTitle,
      inst.task?.file?.basename,
      inst.task?.name,
    ) ?? ''
  )
}
