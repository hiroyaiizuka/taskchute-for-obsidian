/**
 * The checks of the sketch the issue tree was designed with, by their number
 * there. 9 to 12 and 15 (templates) and 14 (tasks from a hypothesis) belong
 * to features that are not made yet.
 */
import { TFile } from 'obsidian'
import { effectiveLink, forestAt, forestOfGoal, type OwnLink } from '@/features/issue/IssueLinks'
import { IssueParentError, IssueRepository, type CreateIssueInput } from '@/features/issue/IssueRepository'
import { filterIssueTree, type IssueTreeFilter } from '@/features/issue/IssueTreeFilter'
import { subtree, type IssueNode } from '@/features/issue/IssueTreeModel'
import { planIssueMove, type IssueDropPosition } from '@/features/issue/IssueTreeMove'
import { SEED_ISSUES, SEED_PLACES, seedId, seedPath, seedVault } from './issueSeed'

jest.mock('obsidian', () => ({
  ...jest.requireActual<Record<string, unknown>>('obsidian'),
  stringifyYaml: (value: unknown) => jest.requireActual<{ stringify: (value: unknown) => string }>('yaml').stringify(value),
}))

const PLACES: { id: string; place: OwnLink }[] = [
  ...SEED_PLACES.goals.map((id) => ({ id, place: { kind: 'goal' as const, path: seedPath(id) } })),
  ...SEED_PLACES.projects.map((id) => ({ id, place: { kind: 'project' as const, path: seedPath(id) } })),
]

function open() {
  const vault = seedVault()
  const issues = new IssueRepository(vault.app, 'Issues')
  const file = (id: string) => vault.file(seedPath(id))
  const node = (id: string) => issues.readTree().byPath.get(seedPath(id))!
  const goalOf = (project: string) => {
    const link = vault.fields(project)?.goal as string | undefined
    const goal = link ? vault.app.metadataCache.getFirstLinkpathDest(link.slice(2, -2), project) : null
    return goal instanceof TFile ? goal.path : null
  }
  const link = (id: string) => {
    const found = effectiveLink(node(id), goalOf)
    return found && { place: seedId(found.place.path), goal: found.goalPath && seedId(found.goalPath), from: seedId(found.from.issue.path) }
  }
  const plan = (source: string, target: string, position: IssueDropPosition) =>
    planIssueMove(issues.readTree(), seedPath(source), seedPath(target), position)
  const filter = (chosen: Partial<IssueTreeFilter>) => {
    const { visible, hidden } = filterIssueTree(issues.readTree(), { statuses: [], link: 'all', hideAnswered: false, ...chosen }, goalOf)
    return { visible: [...visible].map(seedId).sort(), hidden }
  }
  return { vault, issues, file, node, goalOf, link, plan, filter }
}

const ids = (nodes: readonly IssueNode[]) => nodes.map(({ issue }) => seedId(issue.path))

describe('the checks of the sketch', () => {
  test('1: a link comes from the issue above, and the goal from the project', () => {
    const { link } = open()
    expect(link('n3')).toEqual({ place: 'p1', goal: 'g2', from: 'n2' })
    expect(link('n14')).toBeNull()
  })

  test('2: a note shows in one place only, and every linked one does', () => {
    const { issues, goalOf, link } = open()
    const shown = PLACES.flatMap(({ place }) => forestAt(issues.readTree(), place, goalOf).flatMap(subtree))
    expect(ids(shown).sort()).toEqual(SEED_ISSUES.filter((id) => link(id)).sort())
  })

  test('3: a note without a link shows nowhere; linked, it shows with what is under it', async () => {
    const { issues, file, goalOf } = open()
    const at = () => PLACES.flatMap(({ id, place }) => forestAt(issues.readTree(), place, goalOf).map((node) => [id, ids(subtree(node))]))
    expect(at().flat(2)).not.toContain('n14')
    await issues.link(file('n14'), { kind: 'goal', file: file('g4') }, goalOf)
    expect(at()).toContainEqual(['g4', ['n14', 'n15']])
  })

  test('4: another goal takes the project away; the goal of the project does not', async () => {
    const { vault, issues, file, goalOf, link } = open()
    const before = vault.snapshot()
    await issues.link(file('n11'), { kind: 'goal', file: file('g3') }, goalOf)
    expect(vault.snapshot()).toEqual(before)
    await issues.link(file('n11'), { kind: 'goal', file: file('g4') }, goalOf)
    expect(vault.fields(seedPath('n11'))).not.toHaveProperty('project')
    expect(link('n11')).toMatchObject({ place: 'g4' })
  })

  test('5: nothing goes under a hypothesis, no hypothesis goes to the top, and no issue under itself', async () => {
    const { vault, issues, file, plan } = open()
    const before = vault.snapshot()
    const headings = { background: '背景', answer: '答え', reason: '', plan: '', learning: '' }
    for (const input of [
      { type: 'question', title: 'x', parent: issues.read(file('n3')), headings },
      { type: 'hypothesis', title: 'x', parent: null, headings },
    ] as CreateIssueInput[]) {
      await expect(issues.create(input)).rejects.toBeInstanceOf(IssueParentError)
    }
    expect(vault.snapshot()).toEqual(before)
    expect(plan('n4', 'n3', 'inside')).toBeNull()
    expect(plan('n4', 'n1', 'before')).toBeNull()
    expect(plan('n1', 'n2', 'inside')).toBeNull()
  })

  test('6: moves beside a note and under another one', async () => {
    const { issues, node, plan } = open()
    await issues.move(plan('n4', 'n3', 'before')!)
    expect(ids(node('n2').children)).toEqual(['n4', 'n3'])
    await issues.move(plan('n4', 'n9', 'inside')!)
    expect(ids(node('n9').children)).toEqual(['n10', 'n4'])
    expect(ids(node('n2').children)).toEqual(['n3'])
  })

  test('7: by status, the hypotheses with it stay, and the issues above them', () => {
    expect(open().filter({ statuses: ['won'] })).toEqual({ visible: ['n1', 'n5', 'n6'], hidden: 12 })
  })

  test('8: everything shows without a filter; an answered issue hides with what is under it', async () => {
    const { issues, file, filter } = open()
    expect(filter({}).hidden).toBe(0)
    await issues.update(file('n1'), { status: 'answered' })
    expect(filter({ hideAnswered: true })).toEqual({ visible: ['n11', 'n12', 'n13', 'n14', 'n15'], hidden: 10 })
  })

  test('13: what is under a note goes with it; its tasks stay, and say that it is gone', async () => {
    const { vault, issues, file, node } = open()
    const before = vault.snapshot()
    const gone = ids(subtree(node('n2')))
    expect(gone.sort()).toEqual(['n2', 'n3', 'n4'])
    await issues.trash(gone.map(file), 'Tasks')
    expect(ids([...issues.readTree().byPath.values()])).toHaveLength(12)
    expect(issues.readTaskIssue(file('t2'))).toMatchObject({ file: null, problem: { reason: 'missing' } })
    expect(issues.readTaskIssue(file('t5'))).toMatchObject({ file: file('n6'), problem: null })
    expect({ ...before, ...vault.snapshot() }).toEqual(before)
  })

  test('16: on the goal screen, issues of its projects are nested as in the tree', () => {
    const { issues, goalOf } = open()
    const forest = forestOfGoal(issues.readTree(), seedPath('g2'), goalOf)
    expect(ids(forest)).toEqual(['n1'])
    expect(ids(forest[0].children)).toEqual(['n2', 'n5', 'n9'])
  })
})

test('a task made from a hypothesis would get its project: the link comes from above', () => {
  expect(open().link('n4')).toMatchObject({ place: 'p1' })
})
