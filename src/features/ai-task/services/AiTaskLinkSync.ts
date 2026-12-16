import type { TFile } from 'obsidian'
import type { TaskInstance } from '@/types'
import { resolveTaskDisplayTitle } from '@/utils/taskDisplayTitle'
import type { AiRunRecord } from '../types'
import type { AiTaskManager } from './AiTaskManager'
import { readAiTaskConfig } from './AiTaskFrontmatterReader'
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

  /** Human timers renamed before their AI was at work, and the note of that AI. */
  private readonly renamedEarly = new Map<string, TFile>()

  constructor(private readonly host: AiTaskLinkSyncHost) {}

  /** The linked partner of `inst` in the view, or undefined when it has none. */
  partnerOf(
    inst: TaskInstance,
    preferredState: InstanceState = inst.state,
  ): TaskInstance | undefined {
    const pairs = this.renamedPairs()
    const pairOf = (side: TaskInstance) =>
      pairs.find((run) => isSideOf(run, side) || (run.endedAt === undefined && run.taskPath === side.task?.path))
    const renamed = pairOf(inst)
    const instances = this.host.getTaskInstances().filter((candidate) => pairOf(candidate) === renamed)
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
    if (!partner?.task.file || this.linkRun(inst, partner.task.file)) return
    // Its AI may still be getting ready: afterStarted links the two.
    if (!this.renamedEarly.has(inst.instanceId)) this.renamedEarly.set(inst.instanceId, partner.task.file)
  }

  private linkRun(human: TaskInstance, aiNote: TFile): boolean {
    const manager = this.host.getAiManager?.()
    const run = manager?.getRuns().find((run) => run.endedAt === undefined && run.taskPath === aiNote.path)
    if (run) manager?.linkTimer?.(run.id, human.instanceId)
    return run !== undefined
  }

  /** A side that ends, or starts anew, is no longer in the pair its rename kept. */
  forgetPair(...sides: Array<TaskInstance | undefined>): void {
    for (const side of sides) if (side) this.renamedEarly.delete(side.instanceId)
    for (const run of this.renamedPairs()) {
      if (sides.some((side) => side && isSideOf(run, side))) this.host.getAiManager?.()?.linkTimer?.(run.id, undefined)
    }
  }

  isSyncing(inst: TaskInstance): boolean {
    return this.syncing.has(inst.instanceId)
  }

  /** The AI side started: start its human task too. The human side has started its AI by now. */
  async afterStarted(inst: TaskInstance): Promise<void> {
    const aiNote = this.renamedEarly.get(inst.instanceId)
    if (aiNote) this.linkRun(inst, aiNote)
    if (!isAiTask(inst) || this.isSyncing(inst)) return
    const partner = this.partnerOf(inst, 'idle')
    if (!partner || partner.state === 'running') return
    await this.applyToPartner(inst, partner, () =>
      this.host.startInstance(partner),
    )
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
   * Either side was deleted: delete the other. The partner has to be found
   * before the deletion removes `inst` from the view, so callers pass it.
   */
  async afterDeleted(
    inst: TaskInstance,
    partner: TaskInstance | undefined,
  ): Promise<void> {
    this.forgetPair(inst, partner)
    if (!partner || this.isSyncing(inst)) return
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
    if (!partner) return 0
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
