import type { Vault } from 'obsidian'
import { currentRunId } from '@/features/ai-task/services/aiRunTurns'
import { groupOf, projectThreads, type ThreadFacts, type ThreadGroup } from './projectThreads'
import { ThreadMarkStore } from './threadMarks'
import { ThreadQuestionStore, type ThreadQuestion } from './threadQuestions'
import { readThreadReport } from './threadReport'
import { threadSources, type ThreadInput, type ThreadSource } from './threadSources'

export interface ThreadRow extends Readonly<ThreadFacts> {
  readonly summary?: string
  readonly pendingQuestions: readonly ThreadQuestion[]
}

export interface ThreadList {
  readonly waiting: number
  readonly groups: Readonly<Record<ThreadGroup, readonly ThreadRow[]>>
}

type Change =
  | { kind: 'pin'; at: number | null }
  | { kind: 'confirmed-close'; at: number }
  | { kind: 'confirmed-send'; at: number }

export type ThreadSaveResult =
  | { kind: 'not-saved' }
  | { kind: 'saved'; list: ThreadList }
  | { kind: 'saved-needs-refresh'; error?: unknown }

interface Paths {
  getAiPath(): string
  getAiLogsPath(): string
  ensureFolderExists(path: string): Promise<void>
}

/** One reader per list. Replace the input snapshot on project, run or evidence changes. */
export class ThreadListStore {
  readonly marks: ThreadMarkStore
  readonly questions: ThreadQuestionStore
  private revision = 0
  private shown?: { current: () => boolean; rows: ReadonlyMap<ThreadRow, ThreadSource> }

  constructor(
    private readonly vault: Vault,
    private readonly paths: Paths,
    private readonly snapshot: () => ThreadInput,
  ) {
    this.marks = new ThreadMarkStore(vault, () => `${paths.getAiPath()}/Chats`, path => paths.ensureFolderExists(path))
    this.questions = new ThreadQuestionStore(vault)
  }

  /** A superseded read returns null. A failed read rejects, so it cannot clear a waiting count. */
  async read(): Promise<ThreadList | null> {
    const revision = ++this.revision
    this.shown = undefined
    const input = this.snapshot()
    const { project } = input
    const folder = this.paths.getAiPath()
    const logs = this.paths.getAiLogsPath()
    const turns = input.runs.map(({ record, live }) => {
      const runId = currentRunId(record)
      const { sessionId } = record
      const liveSession = live?.sessionId
      return () => currentRunId(record) === runId && record.sessionId === sessionId &&
        live?.sessionId === liveSession
    })
    const current = () => revision === this.revision && input === this.snapshot() && project === input.project &&
      folder === this.paths.getAiPath() && logs === this.paths.getAiLogsPath() &&
      input.runs.length === turns.length && turns.every(unchanged => unchanged())
    try {
      const sources = threadSources(input)
      const pending = await this.questions.read(sources.flatMap(source => source.questions))
      if (!current()) return null
      const byRun = new Map<string, ThreadQuestion[]>()
      for (const question of pending) {
        const list = byRun.get(question.runId) ?? []
        list.push(question)
        byRun.set(question.runId, list)
      }
      const rows = await Promise.all(sources.map(async ({ chat, activity, completion, live, questions, report, summary }) => {
        const pendingQuestions = questions.flatMap(({ runId }) => byRun.get(runId) ?? [])
        const marks = await this.marks.read(chat.id)
        const text = report && await readThreadReport(this.vault, () => logs, report)
        const row = { chat: Object.freeze(chat), activity, completion, ...marks,
          markedChatId: marks.closedAt === undefined ? undefined : chat.id, summary: text ?? summary,
          questions: pendingQuestions.length, pendingQuestions: Object.freeze(pendingQuestions) }
        // Connecting to check settings has not submitted a reply.
        if (live?.phase.kind === 'opening' && groupOf({ ...row, activity: 'idle' }) === 'closed') row.activity = 'idle'
        return Object.freeze(row)
      }))
      if (!current()) return null
      this.shown = { current, rows: new Map(rows.map((row, index) => [row, sources[index]])) }
      // projectThreads partitions the original rows without copying them.
      return projectThreads(input.project, rows) as ThreadList
    } catch (error) {
      if (!current()) return null
      throw error
    }
  }

  sources(): ReadonlyMap<ThreadRow, ThreadSource> | undefined {
    return this.shown?.current() ? this.shown.rows : undefined
  }

  /** On refusal, recheck the fresh row and retry only the mark with the original time. Write errors reject. */
  async save(row: ThreadRow, change: Change): Promise<ThreadSaveResult> {
    const shown = this.shown
    if (!shown?.current() || !shown.rows.has(row)) return { kind: 'not-saved' }
    const { id, task, host, startedAt } = row.chat
    const latest = threadSources(this.snapshot()).find(source => source.chat.id === id)
    if (!latest || latest.chat.host !== host || latest.chat.startedAt !== startedAt || latest.chat.task !== task) {
      return { kind: 'not-saved' }
    }
    if (change.kind === 'pin') await this.marks.setPinned(id, change.at)
    else {
      const completedAt = latest.completion?.endedAt
      if (task !== undefined && (completedAt === undefined || completedAt !== row.completion?.endedAt)) {
        return { kind: 'not-saved' }
      }
      if (change.kind === 'confirmed-close') await this.marks.close(id, change.at)
      else await this.marks.reopenAfterSend(id, change.at,
        completedAt === undefined ? { kind: 'chat' } : { kind: 'task', completedAt })
    }
    try {
      const list = shown.current() ? await this.read() : null
      return list ? { kind: 'saved', list } : { kind: 'saved-needs-refresh' }
    } catch (error) {
      return { kind: 'saved-needs-refresh', error }
    }
  }
}
