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
  constructor(
    private readonly plugin: CommentsPlugin,
    private readonly run: CommentsOwner,
    private readonly onChanged: (change: RunningCommentChange) => Promise<void> | void,
  ) {}

  async list(): Promise<DayComment[]> {
    const { instanceId, date } = this.run
    return (await this.load()).getComments({ instanceId, dateKey: date }).reverse()
  }

  async add(text: string): Promise<void> {
    if (!text.trim()) return
    const { instanceId, date } = this.run
    const store = await this.load(() => this.plugin.pathManager?.getLogDataPath() ?? '')
    const comment = await store.addCommentAndPersist({ text, instanceId }, date)
    if (!comment) throw new Error('The comment was not saved')
    await this.onChanged({ type: 'add', dateKey: date, comment })
  }

  async update(comment: DayComment, text: string): Promise<void> {
    const store = await this.load()
    const updated = store.updateComment(comment.id, text, this.run.date)
    if (!updated) return
    await store.persist(this.run.date)
    await this.onChanged({ type: 'update', dateKey: this.run.date, previous: comment, comment: updated })
  }

  async remove(comment: DayComment): Promise<void> {
    await this.write('delete', (store) => store.deleteComment(comment.id, this.run.date))
  }

  async restore(comment: DayComment): Promise<void> {
    await this.write('add', (store) => store.restoreComment(comment.id, this.run.date))
  }

  private async write(type: 'add' | 'delete', change: (store: DayStateStoreService) => DayComment | null): Promise<void> {
    const store = await this.load()
    const comment = change(store)
    if (!comment) return
    await store.persist(this.run.date)
    await this.onChanged({ type, dateKey: this.run.date, comment })
  }

  private async load(getLogDataPath?: () => string): Promise<DayStateStoreService> {
    await readSyncedDays(this.plugin, [this.run.date])
    const store = openStore(this.plugin, this.run.date, getLogDataPath)
    await store.ensure(this.run.date)
    return store
  }
}
