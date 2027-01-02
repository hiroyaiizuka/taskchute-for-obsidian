import { IssueMoveError } from '@/features/issue/IssueMove'
import { IssueRepository } from '@/features/issue/IssueRepository'
import { planIssueMove, type IssueDropPosition } from '@/features/issue/IssueTreeMove'
import { IssueVault } from './issueVault'

/** The mark of each note is its name, to read easily: a mark can be anything. */
const NOTES = {
  'Issues/a.md': '---\nnote_id: a\norder: 1\n---\n本文\n',
  'Issues/b.md': '---\nnote_id: b\norder: 2\n---\n',
  'Issues/a1.md': '---\nnote_id: a1\nparent_issue: "[[a]]"\nparent_issue_id: a\norder: 1\n---\n',
  'Issues/a2.md': '---\nparent_issue: "[[a]]"\nparent_issue_id: a\norder: 2\n---\n',
  'Issues/h.md': '---\nissue_type: hypothesis\nparent_issue: "[[b]]"\nparent_issue_id: b\nmeasure: 日数\n---\n学び\n',
}

function open(notes: Record<string, string> = NOTES) {
  const vault = new IssueVault(notes)
  const issues = new IssueRepository(vault.app, 'Issues')
  const plan = (source: string, target: string, position: IssueDropPosition) =>
    planIssueMove(issues.readTree(), `Issues/${source}.md`, `Issues/${target}.md`, position)!
  return { vault, issues, plan }
}

describe('IssueRepository.move', () => {
  test('writes the note that moves, and the siblings whose place changes, and nothing else', async () => {
    const { vault, issues, plan } = open()
    await issues.move(plan('h', 'a2', 'before'))
    expect(vault.snapshot()).toEqual({
      ...NOTES,
      'Issues/h.md': '---\nissue_type: hypothesis\nparent_issue: "[[a]]"\nparent_issue_id: a\nmeasure: 日数\norder: 2\n---\n学び\n',
      'Issues/a2.md': '---\nparent_issue: "[[a]]"\nparent_issue_id: a\norder: 3\n---\n',
    })
  })

  test('to the top: no parent is left in the note', async () => {
    const { vault, issues, plan } = open()
    await issues.move(plan('a2', 'a', 'before'))
    expect(vault.fields('Issues/a2.md')).toEqual({ order: 1 })
    expect(vault.fields('Issues/a.md')).toEqual({ note_id: 'a', order: 2 })
  })

  test.each([
    ['is not there yet', '[[parent]]', {}],
    ['is outside the folder', '[[memo]]', { 'memo.md': '---\nnote_id: memo\n---\n' }],
    ['is a hypothesis', '[[h]]', { 'Issues/h.md': '---\nissue_type: hypothesis\nnote_id: h\norder: 9\n---\n' }],
    ['is the note itself', '[[child]]', {}],
  ])('a note at the top whose parent %s keeps what it says about it when its place changes', async (_name, parent, more) => {
    const id = parent.slice(2, -2)
    const { vault, issues, plan } = open({
      ...more,
      'Issues/root.md': '---\norder: 1\n---\n',
      'Issues/child.md': `---\nnote_id: child\nparent_issue: "${parent}"\nparent_issue_id: ${id}\norder: 2\n---\n`,
    })
    await issues.move(plan('child', 'root', 'before'))
    expect(vault.fields('Issues/child.md')).toEqual({ note_id: 'child', parent_issue: parent, parent_issue_id: id, order: 1 })
    expect(vault.fields('Issues/root.md')).toEqual({ order: 2 })
  })

  test('a parent that arrives after its note was moved at the top has it under it', async () => {
    const { vault, issues, plan } = open({
      'Issues/root.md': '---\norder: 1\n---\n',
      'Issues/child.md': '---\nparent_issue: "[[parent]]"\nparent_issue_id: parent\norder: 2\n---\n',
    })
    await issues.move(plan('child', 'root', 'before'))
    vault.add('Issues/parent.md', '---\nnote_id: parent\n---\n')
    expect(issues.readTree().byPath.get('Issues/child.md')?.parent?.issue.path).toBe('Issues/parent.md')
  })

  test('taken out to the top, a note stays there though its parent was gone for a moment when it was written', async () => {
    const { vault, issues, plan } = open()
    const planned = plan('a2', 'b', 'before')
    vault.remove('Issues/a.md')
    await issues.move(planned)
    expect(vault.fields('Issues/a2.md')).toEqual({ order: 1 })
    const once = vault.snapshot()
    await issues.move(planned)
    expect(vault.snapshot()).toEqual(once)
    vault.add('Issues/a.md', NOTES['Issues/a.md'])
    expect(issues.readTree().byPath.get('Issues/a2.md')?.parent).toBeNull()
  })

  test('given another place at the top, a note keeps its parent though that arrived before it was written', async () => {
    const { vault, issues, plan } = open({
      'Issues/root.md': '---\norder: 1\n---\n',
      'Issues/child.md': '---\nparent_issue: "[[parent]]"\nparent_issue_id: parent\norder: 2\n---\n',
    })
    const planned = plan('child', 'root', 'before')
    vault.add('Issues/parent.md', '---\nnote_id: parent\n---\n')
    await issues.move(planned)
    expect(vault.fields('Issues/child.md')).toEqual({ parent_issue: '[[parent]]', parent_issue_id: 'parent', order: 1 })
    const once = vault.snapshot()
    await issues.move(planned)
    expect(vault.snapshot()).toEqual(once)
  })

  test('a note of a loop keeps its parent at the top, and opens the loop when it goes under an issue outside it', async () => {
    const { vault, issues, plan } = open({
      'Issues/a.md': '---\nnote_id: a\nparent_issue: "[[b]]"\nparent_issue_id: b\n---\n',
      'Issues/b.md': '---\nnote_id: b\nparent_issue: "[[a]]"\nparent_issue_id: a\n---\n',
      'Issues/c.md': '',
    })
    await issues.move(plan('b', 'a', 'before'))
    expect(vault.fields('Issues/b.md')).toEqual({ note_id: 'b', parent_issue: '[[a]]', parent_issue_id: 'a', order: 1 })
    expect(vault.fields('Issues/a.md')).toEqual({ note_id: 'a', parent_issue: '[[b]]', parent_issue_id: 'b', order: 2 })
    await issues.move(plan('b', 'c', 'inside'))
    // The issue it goes under had no mark yet.
    const id = vault.fields('Issues/c.md')?.note_id
    expect(id).toEqual(expect.stringMatching(/^[0-9a-f-]{36}$/))
    expect(vault.fields('Issues/b.md')).toEqual({ note_id: 'b', parent_issue: '[[c]]', parent_issue_id: id, order: 1 })
    const { byPath } = issues.readTree()
    expect(byPath.get('Issues/a.md')?.parent?.issue.path).toBe('Issues/b.md')
    expect(byPath.get('Issues/b.md')?.parent?.issue.path).toBe('Issues/c.md')
  })

  test.each([
    ['became a hypothesis', 'Issues/b.md', '---\nissue_type: hypothesis\nnote_id: b\n---\n'],
    ['went under the note that moves', 'Issues/b.md', '---\nparent_issue: "[[a1]]"\nparent_issue_id: a1\n---\n'],
    ['is gone', 'Issues/b.md', null],
    ['is there, but the note that moves is gone', 'Issues/a1.md', null],
  ])('is refused with nothing written when the parent %s since', async (_name, path, text) => {
    const { vault, issues, plan } = open()
    const planned = plan('a1', 'b', 'inside')
    // The cache does not know yet.
    vault.indexing = false
    if (text === null) vault.remove(path)
    else vault.write(path, text)
    const before = vault.snapshot()
    await expect(issues.move(planned)).rejects.toBeInstanceOf(IssueMoveError)
    expect(vault.snapshot()).toEqual(before)
  })

  test('siblings that are gone or went elsewhere since are left out', async () => {
    const { vault, issues, plan } = open()
    const planned = plan('h', 'a2', 'after')
    vault.remove('Issues/a1.md')
    vault.write('Issues/a2.md', '---\nparent_issue: "[[b]]"\nparent_issue_id: b\norder: 9\n---\n')
    await issues.move(planned)
    expect(vault.has('Issues/a1.md')).toBe(false)
    expect(vault.fields('Issues/a2.md')).toEqual({ parent_issue: '[[b]]', parent_issue_id: 'b', order: 9 })
    expect(vault.fields('Issues/h.md')).toMatchObject({ parent_issue: '[[a]]', parent_issue_id: 'a', order: 1 })
  })

  test('stopped partway, the same plan ends in the order planned', async () => {
    const { vault, issues, plan } = open()
    const planned = plan('h', 'a1', 'before')
    vault.failOnce('processFrontMatter', 'Issues/a2.md')
    await expect(issues.move(planned)).rejects.toThrow('processFrontMatter failed')
    // The note that moves goes first, so it is never without a parent.
    expect(vault.fields('Issues/h.md')).toMatchObject({ parent_issue: '[[a]]', parent_issue_id: 'a', order: 1 })
    await issues.move(planned)
    const again = vault.snapshot()
    const { byPath } = issues.readTree()
    expect(byPath.get('Issues/a.md')?.children.map(({ issue }) => issue.path)).toEqual(['Issues/h.md', 'Issues/a1.md', 'Issues/a2.md'])
    await issues.move(planned)
    expect(vault.snapshot()).toEqual(again)
  })

  test('waits for a trash that is under way, and then finds the parent gone', async () => {
    const { vault, issues, plan } = open()
    const planned = plan('a1', 'b', 'inside')
    const trashing = issues.trash([vault.file('Issues/b.md'), vault.file('Issues/h.md')], 'Tasks')
    await expect(issues.move(planned)).rejects.toBeInstanceOf(IssueMoveError)
    await trashing
    expect(vault.text('Issues/a1.md')).toBe(NOTES['Issues/a1.md'])
  })
})
