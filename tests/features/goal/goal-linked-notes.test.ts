import { TFile, type App } from 'obsidian'
import { goalNotesToUnlink, notesLinkedToGoal } from '@/features/goal/GoalLinks'

function note(path: string): TFile {
  const basename = path.split('/').pop()!.replace(/\.md$/, '')
  return Object.assign(new TFile(), { path, basename, extension: 'md' })
}

describe('notesLinkedToGoal', () => {
  const goal = note('Goals/講座を出す.md')
  const other = note('Goals/別のゴール.md')
  const files = [
    goal,
    other,
    note('Tasks/LP を作る.md'),
    note('Archive/古いタスク.md'),
    note('Projects/告知.md'),
    note('Tasks/別のタスク.md'),
    note('Tasks/ゴールなし.md'),
  ]
  const frontmatter: Record<string, Record<string, unknown>> = {
    'Tasks/LP を作る.md': { goal: '[[講座を出す]]' },
    'Archive/古いタスク.md': { goal: '[[Goals/講座を出す]]' },
    'Projects/告知.md': { goal: '[[講座を出す]]' },
    'Tasks/別のタスク.md': { goal: '[[別のゴール]]' },
  }
  // A body link counts in the index too; only the frontmatter `goal` decides.
  const resolvedLinks: Record<string, Record<string, number>> = {
    'Tasks/LP を作る.md': { 'Goals/講座を出す.md': 1 },
    'Archive/古いタスク.md': { 'Goals/講座を出す.md': 1 },
    'Projects/告知.md': { 'Goals/講座を出す.md': 1 },
    'Tasks/別のタスク.md': { 'Goals/別のゴール.md': 1, 'Goals/講座を出す.md': 1 },
    'Tasks/ゴールなし.md': {},
  }
  const app = {
    vault: { getAbstractFileByPath: (path: string) => files.find((file) => file.path === path) ?? null },
    metadataCache: {
      resolvedLinks,
      getFileCache: (file: TFile) => ({ frontmatter: frontmatter[file.path] }),
      getFirstLinkpathDest: (linkpath: string) =>
        files.find((file) => file.path === `${linkpath}.md` || file.basename === linkpath) ?? null,
    },
  } as unknown as App

  test('finds every note whose own goal is this goal, in any folder', () => {
    expect(notesLinkedToGoal(app, goal, 'Goals').map((file) => file.path)).toEqual([
      'Tasks/LP を作る.md',
      'Archive/古いタスク.md',
      'Projects/告知.md',
    ])
  })

  test('also unlinks a task whose goal is a bare path, which the index misses', () => {
    // `goal: Goals/講座を出す` (no [[ ]]) is read by the tree but not in resolvedLinks.
    const bare = 'Tasks/素のパス.md'
    const indexed = notesLinkedToGoal(app, goal, 'Goals')
    expect(indexed.map((file) => file.path)).not.toContain(bare)

    const treeTaskPaths = [bare, 'Tasks/LP を作る.md']
    expect(goalNotesToUnlink(indexed, treeTaskPaths, new Set(['Projects/告知.md']))).toEqual([
      'Tasks/LP を作る.md',
      'Archive/古いタスク.md',
      bare,
    ])
  })
})
