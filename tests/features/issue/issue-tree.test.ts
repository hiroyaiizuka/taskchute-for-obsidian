import { effectiveLink, forestAt } from '@/features/issue/IssueLinks'
import { filterIssueTree } from '@/features/issue/IssueTreeFilter'
import { buildIssueTree, subtree, type IssueNode, type TreeIssue } from '@/features/issue/IssueTreeModel'
import { planIssueMove } from '@/features/issue/IssueTreeMove'

const question = (path: string, parentPath: string | null = null, more: Partial<TreeIssue> = {}) =>
  ({ type: 'question', status: 'open', path, title: path, parentPath, parentProblem: null, link: null, order: null, aim: null, due: null, ...more }) as TreeIssue
const hypothesis = (path: string, parentPath: string | null, more: Partial<TreeIssue> = {}) =>
  question(path, parentPath, { type: 'hypothesis', status: 'idea', result: null, ...more } as Partial<TreeIssue>)

/** `a(b, c(d))`, to see the whole shape at once. */
const draw = (nodes: readonly IssueNode[]): string =>
  nodes.map(({ issue, children }) => issue.path + (children.length > 0 ? `(${draw(children)})` : '')).join(', ')
const shape = (issues: readonly TreeIssue[]) => draw(buildIssueTree(issues).roots)

/** Every order the notes could be read in. */
function* orders<T>(items: readonly T[]): Generator<T[]> {
  if (items.length === 0) yield []
  for (const [index, first] of items.entries()) {
    for (const rest of orders(items.filter((_, at) => at !== index))) yield [first, ...rest]
  }
}

const noGoal = () => null

describe('buildIssueTree', () => {
  test('nests issues and hypotheses, in their saved order and then by title', () => {
    expect(shape([hypothesis('d', 'b'), question('c', 'a'), question('b', 'a', { order: 2 }), question('z', 'a', { order: 1 }), question('a')]))
      .toBe('a(z, b(d), c)')
  })

  test.each([
    ['gone or outside the folder', [question('a', 'nowhere')], 'a'],
    ['itself', [question('a', 'a')], 'a'],
    ['a hypothesis', [question('a'), hypothesis('h', 'a'), hypothesis('i', 'h'), question('q', 'h')], 'a(h), i, q'],
  ])('a note is at the top when its parent is %s', (_name, issues, expected) => {
    expect(shape(issues)).toBe(expected)
  })

  test.each([
    ['two', [question('a', 'b'), question('b', 'a')], 'a, b'],
    ['three', [question('a', 'b'), question('b', 'c'), question('c', 'a')], 'a, b, c'],
    ['two with notes under them', [question('a', 'b'), question('b', 'a'), question('x', 'a'), hypothesis('y', 'x')], 'a(x(y)), b'],
  ])('each note of a loop is at the top, in whatever order they are read: %s', (_name, issues, expected) => {
    for (const each of orders(issues)) expect(shape(each)).toBe(expected)
  })

  test('a hypothesis closes no loop, for nothing is under it', () => {
    for (const each of orders([question('a', 'h'), hypothesis('h', 'b'), question('b', 'a')])) expect(shape(each)).toBe('a(b(h))')
  })

  test('the same title and place twice: the path decides', () => {
    for (const each of orders([question('x/a', null, { title: 'a' }), question('y/a', null, { title: 'a' })])) {
      expect(shape(each)).toBe('x/a, y/a')
    }
  })
})

describe('links', () => {
  const goal = { kind: 'goal' as const, path: 'g' }

  test('one note of a loop does not take the link of another', () => {
    const { byPath } = buildIssueTree([question('a', 'b', { link: goal }), question('b', 'a'), hypothesis('h', 'b')])
    expect(effectiveLink(byPath.get('b')!, noGoal)).toBeNull()
    expect(effectiveLink(byPath.get('h')!, noGoal)).toBeNull()
  })

  test('a note below one that shows elsewhere is at the top of its own place', () => {
    const other = { kind: 'project' as const, path: 'p' }
    const tree = buildIssueTree([question('a', null, { link: goal }), question('b', 'a', { link: other }), question('c', 'b', { link: goal })])
    expect(draw(forestAt(tree, goal, noGoal))).toBe('a, c')
    expect(draw(forestAt(tree, other, noGoal))).toBe('b')
  })

  test('a project without a goal has a place, but no goal', () => {
    const { byPath } = buildIssueTree([question('a', null, { link: { kind: 'project', path: 'p' } })])
    expect(effectiveLink(byPath.get('a')!, noGoal)).toMatchObject({ place: { kind: 'project', path: 'p' }, goalPath: null })
  })
})

describe('filterIssueTree', () => {
  const tree = buildIssueTree([
    question('a', null, { link: { kind: 'goal', path: 'g' } }),
    hypothesis('a1', 'a', { status: 'prototype' }),
    hypothesis('a2', 'a', { status: 'testing' }),
    question('b'),
    hypothesis('b1', 'b', { status: 'prototype' }),
  ])
  const visible = (filter: Partial<Parameters<typeof filterIssueTree>[1]>) =>
    [...filterIssueTree(tree, { statuses: [], link: 'all', hideAnswered: false, ...filter }, noGoal).visible].sort()

  test('by prototype, and by several statuses', () => {
    expect(visible({ statuses: ['prototype'] })).toEqual(['a', 'a1', 'b', 'b1'])
    expect(visible({ statuses: ['testing', 'won'] })).toEqual(['a', 'a2'])
  })

  test('by whether a note has a link, its own or from above; with a status, both have to match', () => {
    expect(visible({ link: 'linked' })).toEqual(['a', 'a1', 'a2'])
    expect(visible({ link: 'unlinked' })).toEqual(['b', 'b1'])
    expect(visible({ link: 'unlinked', statuses: ['prototype'] })).toEqual(['b', 'b1'])
    expect(visible({ link: 'unlinked', statuses: ['testing'] })).toEqual([])
  })
})

describe('planIssueMove', () => {
  test('says which note moves, from where, where to, and the order there', () => {
    const tree = buildIssueTree([question('a'), question('b', 'a'), question('c', 'a'), question('d')])
    expect(planIssueMove(tree, 'd', 'b', 'after')).toEqual({ path: 'd', fromParentPath: null, parentPath: 'a', siblingPaths: ['b', 'd', 'c'] })
    expect(planIssueMove(tree, 'c', 'd', 'before')).toEqual({ path: 'c', fromParentPath: 'a', parentPath: null, siblingPaths: ['a', 'c', 'd'] })
    expect(planIssueMove(tree, 'b', 'a', 'inside')).toEqual({ path: 'b', fromParentPath: 'a', parentPath: 'a', siblingPaths: ['c', 'b'] })
    expect(planIssueMove(tree, 'a', 'a', 'after')).toBeNull()
    expect(planIssueMove(tree, 'gone', 'a', 'inside')).toBeNull()
  })

  test('a note of a loop leaves it for the top, but cannot go back into it', () => {
    const tree = buildIssueTree([question('a', 'b'), question('b', 'a'), question('under b', 'b'), question('other')])
    // Drawn side by side, but b still names a as its parent.
    expect(planIssueMove(tree, 'a', 'b', 'inside')).toBeNull()
    expect(planIssueMove(tree, 'a', 'under b', 'before')).toBeNull()
    expect(planIssueMove(tree, 'a', 'other', 'before')).toMatchObject({ fromParentPath: null, parentPath: null })
    expect(planIssueMove(tree, 'a', 'other', 'inside')).toMatchObject({ parentPath: 'other' })
  })
})

test('subtree is a note with all that is under it', () => {
  const { byPath } = buildIssueTree([question('a'), question('b', 'a'), hypothesis('c', 'b'), question('d')])
  expect(subtree(byPath.get('a')!).map(({ issue }) => issue.path)).toEqual(['a', 'b', 'c'])
})
