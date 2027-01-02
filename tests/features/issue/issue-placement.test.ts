/** Parents written by hand, as a link with no mark: what is offered, and what of it is written. */
import { IssueRepository } from '@/features/issue/IssueRepository'
import { IssueVault } from './issueVault'

const Q = 'Issues/Issue - q.md'
const R = 'Issues/Issue - r.md'
const ONE = 'Issues/Issue - one.md'
const TWO = 'Issues/Issue - two.md'
const named = (link: string) => `---\nparent_issue: ${link}\n---\n本文\n`

/** Two notes that name q by hand, which has no mark, and one that names r, which has one. */
const NOTES = {
  [Q]: '問い\n',
  [R]: '---\nnote_id: r\n---\n',
  [ONE]: named('"[[Issue - q|上]]"'),
  [TWO]: named('Issue - q'),
  'Issues/Hypothesis - h.md': '---\nissue_type: hypothesis\nparent_issue: "[[Issue - r]]"\n---\n',
}
const H = 'Issues/Hypothesis - h.md'

function open(notes: Record<string, string> = NOTES) {
  const vault = new IssueVault(notes)
  const issues = new IssueRepository(vault.app, 'Issues')
  return {
    vault,
    issues,
    offered: () => issues.listPlacements().map(({ path, parentPath }) => [path, parentPath]),
    parentOf: (path: string) => issues.readTree().byPath.get(path)?.parent?.issue.path ?? null,
  }
}

describe('IssueRepository.listPlacements', () => {
  test('each note and the one issue it can mean, with nothing written', () => {
    const { vault, issues } = open()
    expect(issues.listPlacements()).toEqual([
      { path: H, link: 'Issue - r', parentPath: R, parentFile: vault.file(R), parentId: 'r' },
      { path: ONE, link: 'Issue - q', parentPath: Q, parentFile: vault.file(Q), parentId: null },
      { path: TWO, link: 'Issue - q', parentPath: Q, parentFile: vault.file(Q), parentId: null },
    ])
    expect(vault.snapshot()).toEqual(NOTES)
  })

  test.each([
    ['two notes have the name', { [Q]: '', 'Issues/下/issue - Q.md': '', [ONE]: named('"[[Issue - q]]"') }],
    ['no note has it', { [ONE]: named('"[[Issue - q]]"') }],
    ['the link leads to another note of that name, outside the folder', { [Q]: '', 'Archive/Issue - q.md': '', [ONE]: named('"[[Archive/Issue - q]]"') }],
    ['it is a hypothesis', { [H]: '---\nissue_type: hypothesis\n---\n', [ONE]: named('"[[Hypothesis - h]]"') }],
    ['it is the note itself', { [ONE]: named('"[[Issue - one]]"') }],
    ['the two name each other', { [ONE]: named('"[[Issue - two]]"'), [TWO]: named('"[[Issue - one]]"') }],
    ['it is under the note already', { [ONE]: '---\nnote_id: 1\nparent_issue: "[[Issue - two]]"\n---\n', [TWO]: '---\nparent_issue: "[[Issue - one]]"\nparent_issue_id: 1\n---\n' }],
    ['the field is no link', { [Q]: '', [ONE]: named('[[Issue - q]]') }],
    ['there is a mark, of a note that is gone', { [Q]: '', [ONE]: '---\nparent_issue: "[[Issue - q]]"\nparent_issue_id: gone\n---\n' }],
  ])('not when %s', (_name, notes) => {
    expect(open(notes).offered()).toEqual([])
  })
})

describe('IssueRepository.place', () => {
  test('writes what it is given and no more: link and mark, and the mark of an issue that had none', async () => {
    const { vault, issues, parentOf } = open()
    const [, one, two] = issues.listPlacements()
    expect(await issues.place([one, two])).toEqual({ placed: [one, two], left: [] })
    const id = vault.fields(Q)?.note_id
    expect(id).toEqual(expect.stringMatching(/^[0-9a-f-]{36}$/))
    // An alias stays; a plain path, which Obsidian does not update, is a link now.
    expect(vault.fields(ONE)).toEqual({ parent_issue: '[[Issue - q|上]]', parent_issue_id: id })
    expect(vault.fields(TWO)).toEqual({ parent_issue: '[[Issue - q]]', parent_issue_id: id })
    expect([Q, ONE, TWO].map((path) => vault.text(path).split('---\n').pop())).toEqual(['問い\n', '本文\n', '本文\n'])
    expect(vault.text(H)).toBe(NOTES[H])
    expect([ONE, TWO, H].map(parentOf)).toEqual([Q, Q, null])
    expect(issues.listPlacements().map(({ path }) => path)).toEqual([H])
  })

  test.each<[string, (vault: IssueVault) => unknown]>([
    ['its issue has another name', (vault) => vault.app.fileManager.renameFile(vault.file(Q), 'Issues/Issue - new.md')],
    ['its issue has another mark', (vault) => vault.write(Q, '---\nnote_id: other\n---\n問い\n')],
    ['another note has the name too', (vault) => vault.add('Issues/下/Issue - q.md', '')],
    ['its issue is a hypothesis', (vault) => vault.write(Q, '---\nissue_type: hypothesis\n---\n')],
    ['its issue is under the note', (vault) => {
      vault.write(ONE, NOTES[ONE].replace('---\n', '---\nnote_id: 1\n'))
      vault.write(Q, '---\nparent_issue: "[[Issue - one]]"\nparent_issue_id: 1\n---\n')
    }],
    ['its issue is gone', (vault) => vault.remove(Q)],
    ['its issue, which had no mark, is another note', (vault) => {
      vault.remove(Q)
      vault.add(Q, NOTES[Q])
    }],
    ['another one is named', (vault) => vault.write(ONE, named('"[[Issue - r]]"'))],
    ['it was placed', (vault) => vault.write(ONE, '---\nparent_issue: "[[Issue - q]]"\nparent_issue_id: x\n---\n')],
    ['the note itself has another name', (vault) => vault.app.fileManager.renameFile(vault.file(ONE), 'Issues/Issue - 1.md')],
  ])('leaves a note when, since it was shown, %s; the others are written', async (_name, change) => {
    const { vault, issues, parentOf } = open()
    const [h, one] = issues.listPlacements()
    vault.updatesLinks = false
    // The cache does not know yet.
    vault.indexing = false
    await change(vault)
    const before = vault.snapshot()
    expect(await issues.place([one, h])).toEqual({ placed: [h], left: [{ placement: one, reason: 'changed' }] })
    expect({ ...vault.snapshot(), [H]: '' }).toEqual({ ...before, [H]: '' })
    vault.indexing = true
    vault.write(H, vault.text(H))
    expect(parentOf(H)).toBe(R)
  })

  test('a sync that changed only the text of an issue, or wrote one with a mark anew, leaves it the one that was shown', async () => {
    const { vault, issues, parentOf } = open()
    const placements = issues.listPlacements()
    vault.write(Q, '問い\n\n同期\n')
    vault.remove(R)
    vault.add(R, `${NOTES[R]}同期\n`)
    expect(await issues.place(placements)).toEqual({ placed: placements, left: [] })
    expect([H, ONE, TWO].map(parentOf)).toEqual([R, Q, Q])
  })

  test('an issue with no mark, replaced while the notes are read, gets none, though its name keeps the link from leading to it', async () => {
    const C_SHARP = 'Issues/Issue - C# x.md'
    const LAST = 'Issues/Issue - z.md'
    const { vault, issues } = open({ [C_SHARP]: '', [ONE]: named('"[[Issue - C# x]]"'), [LAST]: '' })
    const placements = issues.listPlacements()
    expect(placements).toMatchObject([{ path: ONE, parentPath: C_SHARP }])
    vault.beforeOnce('read', LAST, () => {
      vault.remove(C_SHARP)
      vault.add(C_SHARP, 'another one\n')
    })
    expect(await issues.place(placements)).toEqual({ placed: [], left: [{ placement: placements[0], reason: 'changed' }] })
    expect([C_SHARP, ONE].map((path) => vault.text(path))).toEqual(['another one\n', named('"[[Issue - C# x]]"')])
  })

  test('a note that is changed just before it is written is left', async () => {
    const { vault, issues } = open()
    const [, one] = issues.listPlacements()
    const byHand = named('"[[Issue - r]]"')
    vault.beforeOnce('processFrontMatter', ONE, () => vault.write(ONE, byHand))
    expect(await issues.place([one])).toEqual({ placed: [], left: [{ placement: one, reason: 'changed' }] })
    expect(vault.fields(ONE)).toEqual({ parent_issue: '[[Issue - r]]' })
  })

  test('one that fails does not stop the others, and can be placed again from a new list', async () => {
    const { vault, issues, parentOf } = open()
    const [h, one, two] = issues.listPlacements()
    vault.failOnce('processFrontMatter', ONE)
    const { placed, left } = await issues.place([one, two, h])
    expect(placed).toEqual([two, h])
    expect(left).toEqual([{ placement: one, reason: 'failed', error: new Error('processFrontMatter failed') }])
    expect(vault.text(ONE)).toBe(NOTES[ONE])
    const [again] = issues.listPlacements()
    expect(await issues.place([again])).toMatchObject({ placed: [{ path: ONE }], left: [] })
    expect([ONE, TWO, H].map(parentOf)).toEqual([Q, Q, R])
  })

  test('a whole branch written by hand is placed, and waits for a trash that is under way', async () => {
    const { vault, issues, parentOf } = open({ [Q]: '', [ONE]: named('"[[Issue - q]]"'), [TWO]: named('"[[Issue - one]]"'), [R]: named('"[[Issue - q]]"') })
    const placements = issues.listPlacements()
    const trashing = issues.trash([vault.file(R)], 'Tasks')
    const { placed, left } = await issues.place(placements)
    await trashing
    expect(placed.map(({ path }) => path)).toEqual([ONE, TWO])
    expect(left).toMatchObject([{ placement: { path: R }, reason: 'changed' }])
    expect([ONE, TWO].map(parentOf)).toEqual([Q, ONE])
  })
})
