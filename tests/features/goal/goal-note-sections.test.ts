import { readGoalSections, writeGoalSection } from '@/features/goal/GoalNoteSections'

const NOTE = ['---', 'status: todo', '---', '## 目的', '', '受講生を増やす', '', '## 達成ライン', '', '30人', '', '## メモ', '', '- 12/1 話した', ''].join('\n')

describe('goal note sections (LEV-504)', () => {
  test('reads the purpose, success line and notes', () => {
    expect(readGoalSections(NOTE)).toEqual({ purpose: '受講生を増やす', successLine: '30人', notes: '- 12/1 話した' })
  })

  test('replaces one section and leaves the others and the frontmatter alone', () => {
    const next = writeGoalSection(NOTE, 'successLine', '50人\n継続率 8割', '達成ライン')
    expect(readGoalSections(next)).toEqual({
      purpose: '受講生を増やす',
      successLine: '50人\n継続率 8割',
      notes: '- 12/1 話した',
    })
    expect(next.startsWith('---\nstatus: todo\n---\n')).toBe(true)
  })

  test('adds the section under the given heading when the note has none, and reads English headings', () => {
    const next = writeGoalSection('## Purpose\n\nGrow\n', 'notes', 'a memo', 'Notes')
    expect(next).toContain('## Notes\n\na memo')
    expect(readGoalSections(next)).toEqual({ purpose: 'Grow', successLine: '', notes: 'a memo' })
  })

  test('a line that would read as a heading stays inside the section', () => {
    const next = writeGoalSection(NOTE, 'purpose', '# not a heading', '目的')
    expect(readGoalSections(next).successLine).toBe('30人')
  })
})
