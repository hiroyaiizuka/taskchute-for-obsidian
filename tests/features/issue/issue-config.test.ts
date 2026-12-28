import { getIssueFolderPath, isIssueFeatureEnabled, readIssueFields } from '@/features/issue/IssueConfig'
import { DEFAULT_SETTINGS } from '@/settings'
import { PathService } from '@/services/PathService'

describe('readIssueFields', () => {
  test('reads a hypothesis', () => {
    expect(
      readIssueFields({
        issue_type: 'hypothesis',
        status: 'testing',
        parent_issue: '[[Issue - なぜ続かない？]]',
        goal: '[[Goals/Goal - 講座|講座]]',
        order: 2,
        aim: 30,
        result: '12人',
        due: '2026-12-31',
      }),
    ).toEqual({
      type: 'hypothesis',
      status: 'testing',
      parentLink: 'Issue - なぜ続かない？',
      target: { kind: 'goal', link: 'Goals/Goal - 講座' },
      order: 2,
      aim: 30,
      result: '12人',
      due: '2026-12-31',
    })
  })

  test('an issue has an aim and a due date, but no result', () => {
    const fields = readIssueFields({ status: 'answered', aim: '3割が続く', due: '2026-12-31', result: 5 })
    expect(fields).toEqual({
      type: 'question',
      status: 'answered',
      parentLink: null,
      target: null,
      order: null,
      aim: '3割が続く',
      due: '2026-12-31',
    })
  })

  test('the project is used when a goal is written too', () => {
    expect(readIssueFields({ goal: '[[A]]', project: '[[B]]' }).target).toEqual({ kind: 'project', link: 'B' })
    // Not a link at all: as if there were no project.
    expect(readIssueFields({ goal: '[[A]]', project: 3 }).target).toEqual({ kind: 'goal', link: 'A' })
  })

  test('a status of the other type, or an unknown one, is the first one', () => {
    expect(readIssueFields({ status: 'won' }).status).toBe('open')
    expect(readIssueFields({ status: 'blocked' }).status).toBe('open')
    expect(readIssueFields({ issue_type: 'hypothesis', status: 'answered' }).status).toBe('idea')
    expect(readIssueFields({ issue_type: 'hypothesis' }).status).toBe('idea')
  })

  test.each([
    ['nothing', undefined],
    ['null', null],
    ['links that are no links', { parent_issue: [['A']], goal: {}, project: [], issue_type: 1 }],
    ['values of the wrong shape', { status: ['open'], order: 'first', aim: true, due: '2026-02-31' }],
    ['empty text and no number', { status: null, aim: '  ', order: '', due: 20261231, issue_type: 'other' }],
    ['numbers that are none', { aim: Number.NaN, order: Infinity }],
  ])('reads as "not set", field by field: %s', (_name, frontmatter) => {
    expect(readIssueFields(frontmatter as Record<string, unknown>)).toEqual({
      type: 'question',
      status: 'open',
      parentLink: null,
      target: null,
      order: null,
      aim: null,
      due: null,
    })
  })

  test('one malformed field leaves the others readable', () => {
    const fields = readIssueFields({ issue_type: 'hypothesis', status: 'lost', aim: [1], result: 0, due: 'soon' })
    expect(fields).toMatchObject({ type: 'hypothesis', status: 'lost', aim: null, result: 0, due: null })
  })
})

describe('issue settings', () => {
  test('off, with no folder, until someone turns them on; the defaults do not name them', () => {
    expect(isIssueFeatureEnabled({})).toBe(false)
    expect(isIssueFeatureEnabled({ issueFeatureEnabled: true })).toBe(true)
    expect(getIssueFolderPath({})).toBeNull()
    expect(getIssueFolderPath({ issuesFolder: '  ' })).toBeNull()
    expect(getIssueFolderPath({ issuesFolder: ' Work/Issues ' })).toBe('Work/Issues')
    // Written into every existing data.json otherwise.
    expect(DEFAULT_SETTINGS).not.toHaveProperty('issueFeatureEnabled')
    expect(DEFAULT_SETTINGS).not.toHaveProperty('issuesFolder')
  })

  test('the usual folder is TaskChute/Issues', () => {
    const plugin = { app: { vault: { getAbstractFileByPath: () => null } }, settings: {} }
    const paths = new PathService(plugin as unknown as ConstructorParameters<typeof PathService>[0])
    expect(paths.getGroupFolderPath('issue')).toBe('TaskChute/Issues')
  })
})
