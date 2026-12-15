/**
 * The goal path an AI task is given (LEV-425): from the task's effective
 * goal up through its parents, at most GOAL_PATH_MAX_DEPTH goals, written
 * top-down. Each goal brings its name, purpose and success line — read from
 * the "Purpose" / "Success line" sections of its note — and where the note
 * is, so the AI can read the rest itself.
 */
import { TFile, type App } from 'obsidian'
import { GoalRepository } from './GoalRepository'
import { goalName } from './GoalConfig'
import { resolveTaskGoal, type EffectiveGoalSource } from './EffectiveGoal'
import { headingLines } from './MarkdownHeadings'

export const GOAL_PATH_MAX_DEPTH = 3

/** Heading names of the template's sections, in every language the plugin writes. */
export const PURPOSE_HEADINGS = ['目的', 'purpose']
export const SUCCESS_LINE_HEADINGS = ['達成ライン', 'success line']

export interface GoalPathEntry {
  name: string
  purpose: string
  successLine: string
  /** Vault-relative path of the goal note. */
  notePath: string
}

export interface GoalPath {
  /** Top-level goal first, the task's own goal last. */
  entries: GoalPathEntry[]
  source: EffectiveGoalSource
  /** The project the goal was inherited from, when it was. */
  projectNotePath: string | null
}

type GoalPathApp = Pick<App, 'vault' | 'metadataCache' | 'fileManager'>

/** `goal`, then its parent, grandparent, … — stops at a loop or after `max`. */
export function collectGoalChain(
  goal: TFile,
  parentOf: (goal: TFile) => TFile | null,
  max = GOAL_PATH_MAX_DEPTH,
): TFile[] {
  const chain: TFile[] = []
  let current: TFile | null = goal
  while (current && chain.length < max && !chain.includes(current)) {
    chain.push(current)
    current = parentOf(current)
  }
  return chain
}

/**
 * The text under the first heading named one of `names` (any level, case
 * ignored), up to the next heading of the same or a higher level; a heading
 * inside fenced code is part of the text. '' when there is no such section.
 */
export function extractSection(content: string, names: readonly string[]): string {
  const lines = content.split(/\r?\n/)
  const wanted = names.map((name) => name.toLowerCase())
  const headings = headingLines(lines)
  const start = headings.find((heading) => wanted.includes(heading.text.toLowerCase()))
  if (!start) return ''
  const end = headings.find((heading) => heading.index > start.index && heading.level <= start.level)
  return lines.slice(start.index + 1, end?.index ?? lines.length).join('\n').trim()
}

/**
 * The goal path of `goal` itself: it and its parents (at most
 * GOAL_PATH_MAX_DEPTH), top-down, each read from its note.
 */
export async function readGoalPathEntries(
  app: Pick<App, 'vault' | 'metadataCache' | 'fileManager'>,
  goal: TFile,
  goalFolder: string,
): Promise<GoalPathEntry[]> {
  const repository = new GoalRepository(app, goalFolder)
  const chain = collectGoalChain(goal, (note) => repository.read(note).parent)
  const entries: GoalPathEntry[] = []
  for (const note of chain.reverse()) {
    const content = await app.vault.cachedRead(note)
    entries.push({
      name: goalName(note.basename),
      purpose: extractSection(content, PURPOSE_HEADINGS),
      successLine: extractSection(content, SUCCESS_LINE_HEADINGS),
      notePath: note.path,
    })
  }
  return entries
}

/** A task's goal path, or null when goals are off or the task has no goal. */
export async function buildTaskGoalPath(
  app: GoalPathApp,
  taskPath: string,
  frontmatter: Record<string, unknown> | undefined,
  goalFolder: string,
): Promise<GoalPath | null> {
  const resolved = resolveTaskGoal(app, taskPath, frontmatter, goalFolder)
  if (!resolved) return null
  return {
    entries: await readGoalPathEntries(app, resolved.goal, goalFolder),
    source: resolved.source,
    projectNotePath: resolved.source === 'project' ? resolved.project?.path ?? null : null,
  }
}

/** The names along a task's goal path, top-down, without reading any note body. */
export function describeTaskGoalPath(
  app: GoalPathApp,
  taskPath: string,
  frontmatter: Record<string, unknown> | undefined,
  goalFolder: string,
): string[] | null {
  const resolved = resolveTaskGoal(app, taskPath, frontmatter, goalFolder)
  if (!resolved) return null
  const repository = new GoalRepository(app, goalFolder)
  return collectGoalChain(resolved.goal, (goal) => repository.read(goal).parent)
    .reverse()
    .map((goal) => goalName(goal.basename))
}
