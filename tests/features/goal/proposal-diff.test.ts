import { TFile, type Vault } from 'obsidian'
import {
  computeLineDiff, renderDiffPreview, extractNoteBody, extractGoalSection,
  captureFileSnapshot, verifyFileSnapshot, StaleTargetError,
} from '@/features/goal/proposal/proposalDiff'

test('line diff keeps context, removes before adding and handles empty notes', () => {
  expect(computeLineDiff('A\nB\nA\nD', 'A\nC\nA\nD')).toEqual([
    { kind: 'same', text: 'A' }, { kind: 'remove', text: 'B' }, { kind: 'add', text: 'C' },
    { kind: 'same', text: 'A' }, { kind: 'same', text: 'D' },
  ])
  expect(computeLineDiff('', 'x')).toEqual([{ kind: 'add', text: 'x' }])
  expect(computeLineDiff('x', '')).toEqual([{ kind: 'remove', text: 'x' }])
  expect(computeLineDiff('', '')).toEqual([])
})

test('mixed CRLF and LF do not turn unchanged lines into edits', () => {
  expect(computeLineDiff('A\r\nB\nC\r\n', 'A\nD\r\nC\n')).toEqual([
    { kind: 'same', text: 'A' }, { kind: 'remove', text: 'B' }, { kind: 'add', text: 'D' },
    { kind: 'same', text: 'C' }, { kind: 'same', text: '' },
  ])
})

test('a middle larger than one million LCS cells preserves both versions and the common ends', () => {
  const old = Array.from({ length: 1000 }, (_, i) => 'old ' + i)
  const next = Array.from({ length: 1000 }, (_, i) => 'new ' + i)
  const note = (lines: string[]) => ['start', ...lines, 'end'].join('\n')
  const diff = computeLineDiff(note(old), note(next))
  expect(diff).toEqual([
    { kind: 'same', text: 'start' },
    ...old.map(text => ({ kind: 'remove', text })),
    ...next.map(text => ({ kind: 'add', text })),
    { kind: 'same', text: 'end' },
  ])
})

test('preview renders note text literally, with accessible insert and delete elements', () => {
  const el = document.createElement('div')
  const labels = { empty: 'Empty', unchanged: 'No changes' }
  renderDiffPreview(el, 'old', '<button>new</button>', labels)
  expect(el.querySelector('button')).toBeNull()
  expect(el.querySelector('ins')?.textContent).toBe('<button>new</button>')
  expect(el.querySelector('del')?.textContent).toBe('old')
  renderDiffPreview(el, '', '', labels)
  renderDiffPreview(el, 'x', 'x', labels)
  expect(el.textContent).toContain('Empty')
  expect(el.textContent).toContain('No changes')
})

test('body and section previews respect YAML, indentation and section boundaries', () => {
  const raw = '---\r\nstatus: todo\r\n---\r\n\r\n## Purpose\r\n\r\nLearn\r\n### How\r\nTry\r\n## Notes\r\nKeep'
  expect(extractNoteBody(raw)).toMatch(/^## Purpose/)
  expect(extractNoteBody('  indented\n')).toBe('  indented')
  expect(extractGoalSection(raw, ['目的', 'purpose'])).toBe('Learn\n### How\nTry')
  expect(extractGoalSection(raw, ['missing'])).toBe('')
})

test('fenced headings neither start nor end the selected goal section', () => {
  const body = 'Learn\n```md\n# Notes\n```\nTry'
  const raw = '```md\n# Purpose\nExample\n```\n## Purpose\n' + body + '\n## Notes\nKeep'
  expect(extractGoalSection(raw, ['Purpose'])).toBe(body)
})

test('snapshot checks raw text, including frontmatter, and distinguishes absent from unreadable', async () => {
  const file = Object.assign(new TFile(), { path: 'P.md' })
  const read = jest.fn().mockResolvedValue('---\na: 1\n---\ntext')
  const adapter = { exists: jest.fn().mockResolvedValue(false), read: jest.fn() }
  const vault = { read, getAbstractFileByPath: (p: string) => p === file.path ? file : null, adapter } as unknown as Vault
  const snapshot = await captureFileSnapshot(vault, file)
  await verifyFileSnapshot(vault, snapshot)
  read.mockResolvedValue('---\na: 2\n---\ntext')
  await expect(verifyFileSnapshot(vault, snapshot)).rejects.toThrow(StaleTargetError)
  const missing = await captureFileSnapshot(vault, 'AGENTS.md')
  expect(missing.raw).toBeNull()
  adapter.exists.mockResolvedValue(true)
  adapter.read.mockResolvedValue('')
  await expect(verifyFileSnapshot(vault, missing)).rejects.toThrow(StaleTargetError)
  adapter.read.mockRejectedValue(new Error('Read failed'))
  await expect(captureFileSnapshot(vault, 'AGENTS.md')).rejects.toThrow('Read failed')
})
