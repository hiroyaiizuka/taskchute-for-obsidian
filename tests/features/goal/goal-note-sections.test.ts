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

  test('fenced code in a section is read whole and written back as it was', () => {
    const notes = 'before\n```sh\n#!/bin/sh\n## example\n```\nafter'
    const note = `## 目的\n\n受講生を増やす\n\n## メモ\n\n${notes}\n`
    expect(readGoalSections(note).notes).toBe(notes)
    const next = writeGoalSection(note, 'notes', `${notes}\n- added`, 'メモ')
    expect(next).toContain('#!/bin/sh\n## example')
    expect(readGoalSections(next).notes).toBe(`${notes}\n- added`)
    expect(readGoalSections(next).purpose).toBe('受講生を増やす')
  })
})

describe('code in goal sections', () => {
  const inline = '```npm run dev```'
  const block = '```sh\n# example\n```'
  const fields = { purpose: 'Build', successLine: 'One demo', notes: 'Friday' }
  const headings = { purpose: 'Purpose', successLine: 'Success line', notes: 'Notes' }
  function note({ purpose, successLine, notes }: typeof fields): string {
    return [
      '---', 'status: todo', '---',
      '## Purpose', '', purpose, '',
      '## Success line', '', successLine, '',
      '## Notes', '', notes, '',
      '## References', '', 'Guide', '',
    ].join('\n')
  }

  const withCode = { ...fields, purpose: 'Build\n' + inline }
  test.each([
    ['edit a sentence', withCode, 'purpose', 'Preview\n' + inline],
    ['replace the purpose', withCode, 'purpose', 'Preview'],
    ['clear the purpose', withCode, 'purpose', ''],
    ['update the success line in place', withCode, 'successLine', 'Two demos'],
    ['keep notes after the success line', { ...fields, successLine: inline }, 'successLine', 'Two demos'],
    ['keep references after notes', { ...fields, notes: inline }, 'notes', 'Saturday'],
    ['insert inline code followed by a block', fields, 'purpose', inline + '\n' + block],
  ] as const)('%s', (_, before, key, value) => {
    const next = writeGoalSection(note(before), key, value, headings[key])
    const expected = { ...before, [key]: value }
    expect(next).toBe(note(expected))
    expect(readGoalSections(next)).toEqual(expected)
    expect(readGoalSections(note(before))).toEqual(before)
  })

  test.each([
    ['trailing text', inline + ' then preview'],
    ['four backticks', '`' + inline + '`'],
    ['one space', ' ' + inline],
    ['two spaces', '  ' + inline],
    ['three spaces', '   ' + inline],
    ['plain text', 'Preview'],
    ['single backticks', '`npm run dev`'],
    ['a fenced heading', block],
    ['inline code inside a fence', '```md\n' + inline + '\n# example\n```'],
    ['a tilde fence with backticks in its info string', '~~~`md`\n# example\n~~~'],
  ])('keeps the next section after %s', (_, code) => {
    const before = { ...fields, purpose: 'Build\n' + code }
    const expected = { ...before, purpose: 'Preview\n' + code }
    const next = writeGoalSection(note(before), 'purpose', expected.purpose, 'Purpose')
    expect(next).toBe(note(expected))
    expect(readGoalSections(next)).toEqual(expected)
    expect(readGoalSections(note(before))).toEqual(before)
  })

  test.each(['```sh', '~~~npm run dev~~~'])('an unclosed %s runs to the end', (marker) => {
    const purpose = marker + '\n## Success line\n\nExample'
    const before = '## Purpose\n\n' + purpose + '\n'
    expect(readGoalSections(before)).toEqual({ purpose, successLine: '', notes: '' })
    const next = writeGoalSection(before, 'purpose', 'Preview', 'Purpose')
    expect(next).toBe('## Purpose\n\nPreview\n')
    expect(readGoalSections(next)).toEqual({ purpose: 'Preview', successLine: '', notes: '' })
  })
})
