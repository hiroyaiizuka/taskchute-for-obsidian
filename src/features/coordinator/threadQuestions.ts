import { sha256 } from '@noble/hashes/sha2'
import { bytesToHex } from '@noble/hashes/utils'
import { parseYaml, TFile, type Vault } from 'obsidian'

const items = 'TaskChute/AI/Items'
type QuestionVault = Pick<Vault, 'getAbstractFileByPath' | 'read' | 'process'>

/** Supply confirmed run ownership. The optional project in a question can predate a rename. */
export interface QuestionSource {
  readonly runId: string
  readonly taskId: string
}

export interface ThreadQuestion extends QuestionSource {
  readonly itemId: string
  readonly question: string
  readonly options: readonly string[]
  readonly recommend?: string
}

export type AnswerResult = 'saved' | 'stale' | 'invalid' | 'failed'

function ownersOf(sources: readonly QuestionSource[]): Map<string, string | null> {
  const owners = new Map<string, string | null>()
  for (const { runId, taskId } of sources) {
    if (typeof runId !== 'string' || runId.length > 128 || !/^ai-run-[a-z0-9_-]+$/u.test(runId)) continue
    const valid = typeof taskId === 'string' && taskId.length <= 255 && /^tc-task-[a-z0-9][a-z0-9_-]*$/u.test(taskId)
    if (!valid || (owners.has(runId) && owners.get(runId) !== taskId)) {
      owners.set(runId, null)
    } else {
      owners.set(runId, taskId)
    }
  }
  return owners
}

function utc(value: unknown): boolean {
  if (typeof value !== 'string') return false
  const timestamp = value.replace(/(T\d\d:\d\d:\d\d)Z$/u, '$1.000Z')
  const time = Date.parse(timestamp)
  return Number.isFinite(time) && new Date(time).toISOString() === timestamp
}

function choice(value: unknown): value is string {
  if (typeof value !== 'string' || !value.trim()) return false
  for (const ch of value) {
    const code = ch.charCodeAt(0)
    if (code < 32 || code === 127) return false
  }
  return true
}

const frontmatter = /^\uFEFF?---\r?\n((?:[^\n]*\n)*?)---(?:\r?\n|$)/u
const statusLine = /((?:^|\n)(?:status|"status"|'status'):[ \t]*)(?:needs_you|"needs_you"|'needs_you')([ \t]*(?:#[^\r\n]*)?\r?\n)/u

function pending(text: string, path: string, owners: ReadonlyMap<string, string | null>): ThreadQuestion | null {
  const yaml = frontmatter.exec(text)?.[1]
  if (!yaml || !statusLine.test(yaml)) return null
  let fields: unknown
  try {
    fields = parseYaml(yaml)
  } catch {
    return null
  }
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return null
  const data = fields as Record<string, unknown>
  const { taskId, runId, question, options, recommend } = data
  if (
    data.schemaVersion !== 1 || data.kind !== 'question' || data.status !== 'needs_you' || !utc(data.createdAt) ||
    typeof runId !== 'string' || typeof taskId !== 'string' || owners.get(runId) !== taskId ||
    !choice(question) || !Array.isArray(options) || options.length < 2 || !options.every(choice) ||
    (recommend !== undefined && (!choice(recommend) || !options.includes(recommend))) ||
    ['bot', 'to', 'operationId', 'cliOptions', 'sessionId', 'answer', 'answeredAt', 'answeredVia']
      .some((key) => Object.hasOwn(data, key))
  ) return null
  const dedupeKey = JSON.stringify(['question', 'task', taskId, runId, question])
  const itemId = `q-${bytesToHex(sha256(dedupeKey))}`
  if (data.dedupeKey !== dedupeKey || data.itemId !== itemId || path !== `${items}/${itemId}.md`) return null
  return Object.freeze({ runId, taskId, itemId, question, options: Object.freeze(options), recommend })
}

function answered(text: string, answer: string): string {
  const at = new Date().toISOString()
  return text.replace(statusLine, (_, prefix: string, suffix: string) => {
    const eol = suffix.endsWith('\r\n') ? '\r\n' : '\n'
    return `${prefix}done${suffix}answer: ${JSON.stringify(answer)}${eol}answeredVia: ui${eol}answeredAt: ${at}${eol}`
  })
}

const stale = new Error('Question changed')

export class ThreadQuestionStore {
  private readonly shown = new WeakMap<ThreadQuestion, { file: TFile; mtime: number; ctime: number; text: string }>()

  constructor(private readonly vault: QuestionVault) {}

  async read(sources: readonly QuestionSource[]): Promise<ThreadQuestion[]> {
    const owners = ownersOf(sources)
    if (!owners.size) return []
    try {
      const folder = this.vault.getAbstractFileByPath(items)
      if (!folder || folder.path !== items || !('children' in folder) || !Array.isArray(folder.children)) return []
      const questions: ThreadQuestion[] = []
      const children: readonly unknown[] = folder.children
      for (const file of [...children]) {
        if (!(file instanceof TFile) || !/^q-[0-9a-f]{64}\.md$/u.test(file.name) || file.path !== `${items}/${file.name}`) continue
        const { path, stat: { mtime, ctime } } = file
        const text = await this.vault.read(file)
        if (file.path !== path || this.vault.getAbstractFileByPath(path) !== file || mtime !== file.stat.mtime) continue
        const question = pending(text, path, owners)
        if (!question) continue
        this.shown.set(question, { file, mtime, ctime, text })
        questions.push(question)
      }
      return questions
    } catch {
      throw new Error('Could not read thread questions')
    }
  }

  async answer(
    source: QuestionSource, question: ThreadQuestion, answer: string | null, owns: () => boolean = () => true,
  ): Promise<AnswerResult> {
    const snapshot = this.shown.get(question)
    if (!snapshot || source.runId !== question.runId || source.taskId !== question.taskId) return 'stale'
    if (answer !== null && !question.options.includes(answer)) return 'invalid'
    this.shown.delete(question)
    const { file, mtime, ctime } = snapshot
    const path = `${items}/${question.itemId}.md`
    const sameFile = () => file.path === path && file.name === `${question.itemId}.md` && this.vault.getAbstractFileByPath(path) === file
    try {
      if (!sameFile()) return 'stale'
      let expected: string | undefined
      await this.vault.process(file, (current) => {
        if (!owns() || !sameFile() || file.stat.mtime !== mtime || file.stat.ctime !== ctime || current !== snapshot.text) throw stale
        const live = pending(current, path, ownersOf([source]))
        if (!live || (answer !== null && !live.options.includes(answer))) throw stale
        expected = answer === null ? current.replace(statusLine, '$1canceled$2') : answered(current, answer)
        return expected
      })
      if (!expected || !sameFile()) return 'failed'
      const saved = await this.vault.read(file)
      return sameFile() && saved === expected ? 'saved' : 'failed'
    } catch (error) {
      return error === stale ? 'stale' : 'failed'
    }
  }
}
