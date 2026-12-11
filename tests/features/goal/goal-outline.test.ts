import { TFile } from 'obsidian'
import { buildGoalOutline } from '@/features/goal/GoalOutline'
import type { GoalNote } from '@/features/goal/GoalRepository'

function goals(spec: Record<string, string | null>): GoalNote[] {
  const files = new Map<string, TFile>()
  for (const name of Object.keys(spec)) {
    const file = new TFile()
    file.path = `Goals/${name}.md`
    file.basename = name
    files.set(name, file)
  }
  return Object.entries(spec).map(([name, parent]) => ({
    file: files.get(name)!,
    name,
    parent: parent ? files.get(parent) ?? null : null,
    status: 'todo',
    due: null,
    order: null,
  }))
}

const outline = (spec: Record<string, string | null>) =>
  buildGoalOutline(goals(spec)).map((row) => `${'  '.repeat(row.depth)}${row.goal.name}`)

describe('buildGoalOutline (LEV-504)', () => {
  test('each top-level goal, then the goals under it, indented, in the given order', () => {
    expect(outline({ 講座: null, 教材: '講座', 第1回: '教材', 集客: '講座', ブログ: null })).toEqual([
      '講座',
      '  教材',
      '    第1回',
      '  集客',
      'ブログ',
    ])
  })

  test('goals in a parent loop are listed once, at the top level', () => {
    expect(outline({ A: 'B', B: 'A', C: null })).toEqual(['C', 'A', '  B'])
  })
})
