import type { AiRunRecord, AiRunStatus } from '@/features/ai-task/types'

/**
 * LEV-434: the left list as a tree — each project, the AIs working for it
 * under it, and "No project" at the bottom for the AIs that belong to none.
 * Pure, so the grouping and the order are tested without a DOM.
 */
export interface NavProjectInput {
  path: string
  name: string
  hasInstructions: boolean
  /** in-progress first, then to-do; done projects only appear while an AI works for them. */
  status: 'todo' | 'in-progress' | 'done'
  order?: number | null
}

export interface NavGroup {
  /** null for "No project". */
  project: NavProjectInput | null
  runs: AiRunRecord[]
}

export type RunDot = 'active' | 'ended' | 'failed'

const ACTIVE: ReadonlySet<AiRunStatus> = new Set(['starting', 'running', 'stopping'])

export function runDot(status: AiRunStatus): RunDot {
  if (ACTIVE.has(status)) return 'active'
  return status === 'failed' || status === 'interrupted' ? 'failed' : 'ended'
}

/** The runs that get a row: AI tasks and sessions, not terminals opened beside one. */
export function listedRuns(runs: readonly AiRunRecord[]): AiRunRecord[] {
  return runs.filter((run) => run.parentRunId === undefined && run.viewClosed !== true)
}

export function buildNavGroups(projects: readonly NavProjectInput[], runs: readonly AiRunRecord[]): NavGroup[] {
  const byProject = new Map<string, AiRunRecord[]>()
  const loose: AiRunRecord[] = []
  // Newest first inside a project, active before ended.
  const sorted = listedRuns(runs).sort((a, b) => {
    const activeA = ACTIVE.has(a.status) ? 0 : 1
    const activeB = ACTIVE.has(b.status) ? 0 : 1
    return activeA - activeB || b.startedAt - a.startedAt
  })
  for (const run of sorted) {
    if (run.projectPath) {
      const list = byProject.get(run.projectPath) ?? []
      list.push(run)
      byProject.set(run.projectPath, list)
    } else {
      loose.push(run)
    }
  }

  const known = new Map(projects.map((p) => [p.path, p]))
  // A project an AI works for but not in the list (done, or outside the folder) still shows.
  for (const [path, list] of byProject) {
    if (!known.has(path)) {
      known.set(path, {
        path,
        name: list[0]?.projectName ?? path.replace(/^.*\//u, '').replace(/\.md$/u, ''),
        hasInstructions: false,
        status: 'done',
      })
    }
  }
  const rank = { 'in-progress': 0, todo: 1, done: 2 } as const
  const ordered = [...known.values()]
    .filter((p) => p.status !== 'done' || byProject.has(p.path))
    .sort((a, b) => {
      // Projects with AIs at work come first, then by status, order and name.
      const busyA = byProject.get(a.path)?.some((r) => ACTIVE.has(r.status)) ? 0 : 1
      const busyB = byProject.get(b.path)?.some((r) => ACTIVE.has(r.status)) ? 0 : 1
      return (
        busyA - busyB ||
        rank[a.status] - rank[b.status] ||
        (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER) ||
        a.name.localeCompare(b.name)
      )
    })

  const groups: NavGroup[] = ordered.map((project) => ({ project, runs: byProject.get(project.path) ?? [] }))
  if (loose.length > 0) groups.push({ project: null, runs: loose })
  return groups
}

/** A run's name in the command center: an agent session keeps the name it was started with. */
export function runLabel(run: Pick<AiRunRecord, 'host' | 'agentHost' | 'terminalLabel' | 'taskName'>): string {
  if (run.host === 'shell' && !run.agentHost) return run.terminalLabel?.trim() || run.taskName
  return run.taskName
}
