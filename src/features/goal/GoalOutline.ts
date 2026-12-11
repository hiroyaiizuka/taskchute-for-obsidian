import type { TFile } from 'obsidian'
import type { GoalNote } from './GoalRepository'

export interface GoalOutlineRow {
  goal: GoalNote
  /** 0 for a top-level goal, 1 for its children, … */
  depth: number
}

/**
 * The goals as the goal screen's list shows them (LEV-504): each top-level
 * goal, then the goals under it, indented, in the order of `goals` (already
 * sorted by compareGoals). A goal caught in a parent loop someone wrote by
 * hand has no top to hang from: it is listed at the top level, once.
 */
export function buildGoalOutline(goals: readonly GoalNote[]): GoalOutlineRow[] {
  const known = new Set(goals.map((goal) => goal.file))
  const childrenOf = new Map<TFile | null, GoalNote[]>()
  for (const goal of goals) {
    const parent = goal.parent && known.has(goal.parent) ? goal.parent : null
    const siblings = childrenOf.get(parent) ?? []
    siblings.push(goal)
    childrenOf.set(parent, siblings)
  }
  const rows: GoalOutlineRow[] = []
  const placed = new Set<TFile>()
  const visit = (goal: GoalNote, depth: number) => {
    if (placed.has(goal.file)) return
    placed.add(goal.file)
    rows.push({ goal, depth })
    for (const child of childrenOf.get(goal.file) ?? []) visit(child, depth + 1)
  }
  for (const goal of childrenOf.get(null) ?? []) visit(goal, 0)
  for (const goal of goals) visit(goal, 0)
  return rows
}
