import type { DayComment, TaskChutePluginLike } from '@/types'
import { DayStateStoreService } from '@/services/DayStateStoreService'
import type { RunningCommentChange } from '@/features/comments/CommentsController'
import { readSyncedDays } from './readSyncedDays'
import type { CardRun } from './taskBoardModel'

type CommentsPlugin = Pick<TaskChutePluginLike, 'dayStateService'> & Partial<Pick<TaskChutePluginLike, 'pathManager'>>

function parseDay(key: string): Date {
  const [year, month, day] = key.split('-').map(Number)
  return new Date(year, month - 1, day)
}

/** A fresh store for each operation so it sees what today's list saved since the last one. */
function openStore(plugin: CommentsPlugin, date: string, getLogDataPath?: () => string): DayStateStoreService {
  return new DayStateStoreService({
    dayStateService: plugin.dayStateService,
    getLogDataPath,
    getCurrentDateString: () => date,
    parseDateString: parseDay,
  })
}

/** The comments written while each run went on, oldest first, by its instance id. */
export async function readRunComments(
  plugin: CommentsPlugin,
  runs: readonly Pick<CardRun, 'instanceId' | 'date'>[],
): Promise<Map<string, DayComment[]>> {
  const comments = new Map<string, DayComment[]>()
  if (runs.length === 0) return comments
  const store = openStore(plugin, runs[0].date)
  await readSyncedDays(plugin, runs.map((run) => run.date))
  for (const { instanceId, date } of runs) {
    try {
      await store.ensure(date)
      comments.set(instanceId, store.getComments({ instanceId, dateKey: date }).reverse())
    } catch (error) {
      console.warn('[ProjectScreen] Could not read the comments of', date, error)
    }
  }
  return comments
}

/** Whose comments: a run's, or without one those of the day itself. */
type CommentsOwner = Pick<CardRun, 'date'> & Partial<Pick<CardRun, 'instanceId'>>

/** Adds, deletes and brings back the comments of one run or day. `onChanged` is told of each once it is saved. */
export class TaskRunComments {
  private readonly pending = new Map<string, DayComment>()

  constructor(
    private readonly plugin: CommentsPlugin,
    private readonly run: CommentsOwner,
    private readonly onChanged: (change: RunningCommentChange) => Promise<void> | void,
  ) {}

  async list(): Promise<DayComment[]> {
    const { instanceId, date } = this.run
    return (await this.load()).getComments({ instanceId, dateKey: date }).reverse()
  }

  async add(text: string, pending = this.pending): Promise<void> {
    if (!text.trim()) return
    const { instanceId, date } = this.run
    const store = await this.load()
    const comment = await store.addCommentAndPersist({ text, instanceId }, date, pending)
    if (!comment) throw new Error('The comment was not saved')
    await this.onChanged({ type: 'add', dateKey: date, comment })
  }

  async update(comment: DayComment, text: string): Promise<void> {
    if (comment.text === text.trim()) return
    if (!text.trim()) return this.remove(comment)
    const updated = await this.change(comment, text)
    await this.onChanged({ type: 'update', dateKey: this.run.date, previous: comment, comment: updated })
  }

  async remove(comment: DayComment): Promise<void> {
    await this.change(comment, null)
    await this.onChanged({ type: 'delete', dateKey: this.run.date, comment })
  }

  private async change(comment: DayComment, text: string | null): Promise<DayComment> {
    const store = await this.load()
    const { date, instanceId } = this.run
    if (comment.instanceId !== instanceId) throw new Error('The comment belongs to another run')
    const updated = await store.saveCommentEdit(date, store.folderOf(date), comment, text, this.pending)
    if (!updated) throw new Error('The comment was not saved')
    return updated
  }

  async restore(comment: DayComment): Promise<void> {
    const store = await this.load()
    const restored = store.restoreComment(comment.id, this.run.date)
    if (!restored) return
    if (!await store.wasKept(restored)) throw new Error('The comment was not saved')
    await this.onChanged({ type: 'add', dateKey: this.run.date, comment: restored })
  }

  private async load(): Promise<DayStateStoreService> {
    await readSyncedDays(this.plugin, [this.run.date])
    const store = openStore(this.plugin, this.run.date, () => this.plugin.pathManager?.getLogDataPath() ?? '')
    await store.ensure(this.run.date)
    return store
  }
}
