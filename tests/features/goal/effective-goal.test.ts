import { TFile, type App } from 'obsidian'
import { pickEffectiveGoal, resolveTaskGoal } from '@/features/goal/EffectiveGoal'

function makeFile(path: string): TFile {
  const file = new TFile()
  file.path = path
  file.basename = path.split('/').pop()!.replace(/\.[^.]+$/, '')
  file.extension = path.split('.').pop()!
  return file
}

/** Notes by path, each with its frontmatter. */
function createApp(notes: Record<string, Record<string, unknown>>): App {
  const files = new Map(Object.keys(notes).map((path) => [path, makeFile(path)]))
  return {
    vault: { getAbstractFileByPath: (path: string) => files.get(path) ?? null },
    metadataCache: {
      getFileCache: (file: TFile) => ({ frontmatter: notes[file.path] }),
      getFirstLinkpathDest: (linkpath: string) =>
        [...files.values()].find((file) => file.basename === linkpath || file.path === linkpath || file.path === `${linkpath}.md`) ?? null,
    },
  } as unknown as App
}

const NOTES = {
  'Goals/講座ローンチ.md': {},
  'Goals/集客する.md': { parent_goal: '[[講座ローンチ]]' },
  'Projects/講座サイト.md': { goal: '[[講座ローンチ]]' },
  'Projects/ブログ.md': {},
  'Notes/ただのノート.md': {},
  'Goals/plan.pdf': {},
}

describe('pickEffectiveGoal', () => {
  test('the task wins, then the project, then none', () => {
    expect(pickEffectiveGoal('t', 'p')).toEqual({ goal: 't', source: 'task' })
    expect(pickEffectiveGoal(null, 'p')).toEqual({ goal: 'p', source: 'project' })
    expect(pickEffectiveGoal('t', null)).toEqual({ goal: 't', source: 'task' })
    expect(pickEffectiveGoal(null, null)).toBeNull()
  })
})

describe('resolveTaskGoal', () => {
  const app = createApp(NOTES)
  const resolve = (frontmatter: Record<string, unknown>) =>
    resolveTaskGoal(app, 'Tasks/Write.md', frontmatter, 'Goals')

  test('only the task has a goal', () => {
    expect(resolve({ goal: '[[集客する]]' })).toMatchObject({ source: 'task', goal: { basename: '集客する' } })
  })

  test('only the project has a goal: the task inherits it', () => {
    expect(resolve({ project: '[[講座サイト]]' })).toMatchObject({
      source: 'project',
      goal: { basename: '講座ローンチ' },
      project: { basename: '講座サイト' },
    })
  })

  test("both: the task's own goal wins", () => {
    expect(resolve({ project: '[[講座サイト]]', goal: '[[集客する]]' })).toMatchObject({
      source: 'task',
      goal: { basename: '集客する' },
    })
  })

  test('neither has one', () => {
    expect(resolve({ project: '[[ブログ]]' })).toBeNull()
    expect(resolve({})).toBeNull()
  })

  test("a link that leads nowhere counts as not set, so the project's goal applies", () => {
    expect(resolve({ project: '[[講座サイト]]', goal: '[[消えたゴール]]' })).toMatchObject({
      source: 'project',
      goal: { basename: '講座ローンチ' },
    })
    expect(resolve({ goal: '[[消えたゴール]]' })).toBeNull()
  })

  test("an attachment in the goal folder is no goal, so the project's goal applies", () => {
    expect(resolve({ project: '[[講座サイト]]', goal: '[[Goals/plan.pdf]]' })).toMatchObject({
      source: 'project',
      goal: { basename: '講座ローンチ' },
    })
  })

  test('a note outside the goal folder is no goal', () => {
    expect(resolve({ goal: '[[ただのノート]]' })).toBeNull()
  })
})
