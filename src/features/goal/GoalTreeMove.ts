/**
 * Where a goal lands when it is dropped on another one in the goal tree
 * (LEV-426). Pure: it reads the tree as drawn and says which parent the goal
 * gets and the order of that parent's children afterwards.
 *
 *   before / after — beside the target, under the target's parent
 *   inside         — the target's last child
 */
import type { GoalTreeNode } from './GoalTreeModel'

export type GoalDropPosition = 'before' | 'after' | 'inside'

export interface GoalMovePlan {
  /** The new parent's path, or null for the top level. */
  parentPath: string | null
  /** The new parent's children in their new order, the moved goal included. */
  siblingPaths: string[]
}

export function planGoalMove(
  roots: readonly GoalTreeNode[],
  sourcePath: string,
  targetPath: string,
  position: GoalDropPosition,
): GoalMovePlan | null {
  if (!canDropGoal(roots, sourcePath, targetPath)) return null
  const target = findNode(roots, targetPath)
  if (!target) return null

  if (position === 'inside') {
    const children = target.node.children.map((child) => child.goal.path).filter((path) => path !== sourcePath)
    return { parentPath: targetPath, siblingPaths: [...children, sourcePath] }
  }
  const siblings = (target.parent ? target.parent.children : roots)
    .map((node) => node.goal.path)
    .filter((path) => path !== sourcePath)
  const at = siblings.indexOf(targetPath) + (position === 'after' ? 1 : 0)
  siblings.splice(at, 0, sourcePath)
  return { parentPath: target.parent?.goal.path ?? null, siblingPaths: siblings }
}

/** A goal cannot be dropped on itself or on a goal below it. */
export function canDropGoal(roots: readonly GoalTreeNode[], sourcePath: string, targetPath: string): boolean {
  if (sourcePath === targetPath) return false
  const source = findNode(roots, sourcePath)
  if (!source) return false
  return !findNode(source.node.children, targetPath)
}

function findNode(
  nodes: readonly GoalTreeNode[],
  path: string,
  parent: GoalTreeNode | null = null,
): { node: GoalTreeNode; parent: GoalTreeNode | null } | null {
  for (const node of nodes) {
    if (node.goal.path === path) return { node, parent }
    const found = findNode(node.children, path, node)
    if (found) return found
  }
  return null
}
