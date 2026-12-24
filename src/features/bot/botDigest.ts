import type { App, TFile } from 'obsidian'
import { RunningTasksService } from '@/features/core/services/RunningTasksService'
import { goalFolderForUi } from '@/features/goal/GoalLinks'
import { readGoalSections } from '@/features/goal/GoalNoteSections'
import { GoalRepository, type GoalNote } from '@/features/goal/GoalRepository'
import { readLinkedGoal } from '@/features/goal/EffectiveGoal'
import type { TreeTaskNode } from '@/features/goal/GoalTreeModel'
import type { ExecutionLogService } from '@/features/log/services/ExecutionLogService'
import { readTaskCardFacts, readTaskCards } from '@/features/project/board/readTaskCards'
import { columnOf, lastRun, type TaskCard, type TaskCardFacts } from '@/features/project/board/taskBoardModel'
import { projectDisplayName } from '@/features/project/instructions/openProjectInstructionsEditor'
import { extractTaskIdFromFrontmatter } from '@/services/TaskIdManager'
import type { TaskChutePluginLike } from '@/types'
import { formatDate } from '@/utils/date'
import { projectsOf } from './botScope'
import type { Bot } from './botTypes'

const MAX_PROJECTS = 30
const MAX_TASKS = 40
const MAX_DONE_TASKS = 10
const NOTE_LENGTH = 600
const DAY_MS = 86_400_000

/** What a question or a suggestion can be about. */
export interface DigestTarget {
  kind: 'goal' | 'project' | 'task'
  /** What its key names it by: a task's id, or the note's path. */
  key: string
  /** The project a task is of, or the project itself. */
  project: string | null
  /** Of a task: its day can be set, as it neither runs nor repeats nor is done. */
  hasDay?: boolean
}

export interface BotDigest {
  text: string
  /** By the short names the text has for them, such as "T3". */
  targets: ReadonlyMap<string, DigestTarget>
}

/** Everything a Bot is told of its projects, read by the plugin: the agent reads nothing itself. */
export async function readBotDigest(
  plugin: TaskChutePluginLike,
  logs: ExecutionLogService,
  bot: Pick<Bot, 'projects'>,
  now: Date,
): Promise<BotDigest> {
  const targets = new Map<string, DigestTarget>()
  const count = { goal: 0, project: 0, task: 0 }
  const name = (target: DigestTarget): string => {
    const short = `${target.kind[0].toUpperCase()}${(count[target.kind] += 1)}`
    targets.set(short, target)
    return short
  }
  const { app } = plugin
  const runs = await logs.loggedRuns()
  const timers = new Map((await new RunningTasksService(plugin).loadAll()).map((record) => [record.taskPath, record.startTime]))
  const subtaskCard = (task: TreeTaskNode): DigestCard => {
    const facts = readTaskCardFacts(app, task, timers.get(task.path) ?? null, runs)
    return { ...facts, task, column: columnOf(facts, formatDate(now)) }
  }
  const projects = projectsOf(plugin, bot).slice(0, MAX_PROJECTS)
  const folder = goalFolderForUi(plugin.settings)
  const goals = folder ? new GoalRepository(app, folder).list() : []
  const goalOf = (file: TFile): GoalNote | undefined => {
    const linked = folder ? readLinkedGoal(app, file.path, app.metadataCache.getFileCache(file)?.frontmatter, folder) : null
    return linked ? goals.find((goal) => goal.file.path === linked.path) : undefined
  }

  const lines: string[] = [`Now: ${formatDate(now)} ${now.toTimeString().slice(0, 5)}`, '', '## Goals']
  const goalNames = new Map<string, string>()
  for (const goal of chainOf(projects.flatMap((project) => goalOf(project) ?? []), goals)) {
    const short = name({ kind: 'goal', key: goal.file.path, project: null })
    goalNames.set(goal.file.path, short)
    const { purpose, successLine } = readGoalSections(await app.vault.cachedRead(goal.file))
    const parent = goal.parent && goalNames.get(goal.parent.path)
    lines.push(
      `- ${short} ${quoted(goal.name)} status=${goal.status} due=${goal.due ?? 'none'}${parent ? ` under=${parent}` : ''}`,
      `  purpose: ${oneLine(purpose)}`,
      `  success line: ${oneLine(successLine)}`,
    )
  }
  if (goalNames.size === 0) lines.push('(none)')

  lines.push('', '## Projects and their tasks')
  if (projects.length === 0) lines.push('(none)')
  for (const file of projects) {
    const goal = goalOf(file)
    const status: unknown = app.metadataCache.getFileCache(file)?.frontmatter?.['status']
    lines.push(
      `- ${name({ kind: 'project', key: file.path, project: file.path })} ${quoted(projectDisplayName(plugin, file))}` +
        ` status=${typeof status === 'string' ? status : 'none'} goal=${goal ? goalNames.get(goal.file.path) : 'none'}`,
      `  note: ${oneLine(bodyOf(await app.vault.cachedRead(file)))}`,
    )
    const tell = (card: DigestTask, depth: number): void => {
      const { path } = card.task
      const id = extractTaskIdFromFrontmatter(app.metadataCache.getCache(path)?.frontmatter)
      lines.push(`${'  '.repeat(depth)}- ${name({ kind: 'task', key: id ?? path, project: file.path, hasDay: card.column !== 'running' && card.column !== 'done' && !card.isRoutine })} ${taskLine(card, touchedAt(app, card), now)}`)
      card.subtasks.forEach((subtask) => tell(subtask, depth + 1))
    }
    for (const card of tasksToTell(await readTaskCards(plugin, logs, file.path, now))) tell(withSubtasks(card, subtaskCard), 1)
  }
  return { text: lines.join('\n'), targets }
}

/** A task on its card, or under one. */
type DigestCard = TaskCardFacts & Pick<TaskCard, 'task' | 'column'>
type DigestTask = DigestCard & { subtasks: readonly DigestTask[] }

function withSubtasks(card: DigestCard, cardOf: (task: TreeTaskNode) => DigestCard): DigestTask {
  return { ...card, subtasks: card.task.subtasks.map((task) => withSubtasks(cardOf(task), cardOf)) }
}

/** When something last happened to a task, or to one under it. */
function touchedAt(app: App, card: DigestTask): number {
  const last = lastRun(card)
  return Math.max(
    last ? new Date(`${last.date}T00:00:00`).getTime() : 0,
    app.vault.getFileByPath(card.task.path)?.stat.mtime ?? 0,
    ...card.subtasks.map((subtask) => touchedAt(app, subtask)),
  )
}

/** These goals with those above them, the highest first. */
function chainOf(found: readonly GoalNote[], goals: readonly GoalNote[]): GoalNote[] {
  const wanted = new Set<GoalNote>()
  for (const goal of found) {
    const chain: GoalNote[] = []
    for (let at: GoalNote | undefined = goal; at && !chain.includes(at); ) {
      chain.unshift(at)
      const parent: string | undefined = at.parent?.path
      at = parent === undefined ? undefined : goals.find(({ file }) => file.path === parent)
    }
    chain.forEach((each) => wanted.add(each))
  }
  return [...wanted]
}

/** What is open, then what was finished last. */
function tasksToTell(cards: readonly TaskCard[]): TaskCard[] {
  const open = cards.filter((card) => card.column !== 'done')
  const done = cards
    .filter((card) => card.column === 'done' && lastRun(card) !== null)
    .sort((a, b) => (lastRun(b)?.date ?? '').localeCompare(lastRun(a)?.date ?? ''))
  return [...open.slice(0, MAX_TASKS), ...done.slice(0, MAX_DONE_TASKS)]
}

function taskLine(card: DigestTask, touched: number, now: Date): string {
  const last = lastRun(card)
  const idle = Math.max(0, Math.floor((now.getTime() - touched) / DAY_MS))
  return [
    quoted(card.task.name),
    `state=${card.column}`,
    ...(card.isRoutine ? ['routine'] : []),
    `planned=${card.targetDate ?? 'none'}`,
    `last_done=${last?.date ?? 'never'}`,
    `days_untouched=${idle}`,
    ...(card.runningSince ? [`running_since=${card.runningSince}`] : []),
    ...(last?.comment ? [`last_comment=${quoted(oneLine(last.comment))}`] : []),
  ].join(' ')
}

function bodyOf(text: string): string {
  return text.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '')
}

function oneLine(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim()
  if (!line) return '(empty)'
  return line.length > NOTE_LENGTH ? `${line.slice(0, NOTE_LENGTH)}…` : line
}

function quoted(text: string): string {
  return JSON.stringify(text)
}
