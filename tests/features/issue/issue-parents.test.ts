/**
 * A note is under its own issue, or under none: never under another one that
 * took its name. Every way to write the link, with and without the mark,
 * after every series of things that can happen to the issue.
 *
 * Five events, 91,440 scenes in all, take two minutes:
 *   ISSUE_PARENT_DEPTH=5 npx jest tests/features/issue/issue-parents.test.ts
 */
import type { TFile } from 'obsidian'
import { IssueRepository } from '@/features/issue/IssueRepository'
import type { IssueTrashBackup } from '@/features/issue/IssueTrash'
import { IssueVault } from './issueVault'

jest.mock('obsidian', () => ({
  ...jest.requireActual<Record<string, unknown>>('obsidian'),
  stringifyYaml: (value: unknown) => jest.requireActual<{ stringify: (value: unknown) => string }>('yaml').stringify(value),
}))

const DEPTH = Number(process.env.ISSUE_PARENT_DEPTH ?? 3)
/** For each way to write the link, by the number of events. */
const SCENES: Record<number, number> = { 3: 540, 5: 10_160 }

const A = 'Issues/Issue - A.md'
const B = 'Issues/Issue - B.md'
const C = 'Issues/Issue - C.md'
const DEEP_A = 'Issues/下/Issue - A.md'
const COPY = 'Issues/Issue - A 1.md'

const LINKS = ['[[Issue - A]]', 'Issue - A', '[[Issue - A|別名]]', '[[Issues/Issue - A]]', 'Issues/Issue - A', '[[Issue - A.md]]', 'Issue - A.md', '[[Issue - A#見出し]]', '[[issue - a]]']

interface World {
  vault: IssueVault
  issues: IssueRepository
  /** The issue that B was put under, whatever it is called. */
  own: TFile | null
  /** Duplicated in Obsidian, so with its mark too. */
  copies: TFile[]
  trashed: IssueTrashBackup | null
}

function start(link: string, hasMark: boolean): World {
  const vault = new IssueVault({
    [A]: '---\nnote_id: a\n---\n',
    [B]: `---\nparent_issue: "${link}"\n${hasMark ? 'parent_issue_id: a\n' : ''}---\n`,
  })
  return { vault, issues: new IssueRepository(vault.app, 'Issues'), own: vault.file(A), copies: [], trashed: null }
}

const isFree = ({ vault }: World, path: string) => !vault.has(path)
const headings = { background: '背景', answer: '答え' }

async function rename({ vault }: World, file: TFile, path: string, updatesLinks = true): Promise<void> {
  vault.updatesLinks = updatesLinks
  await vault.app.fileManager.renameFile(file, path)
}

/** Each says with false that it cannot happen now. */
const EVENTS: Record<string, (world: World) => Promise<unknown> | false> = {
  renamed: (world) => world.own !== null && isFree(world, C) && rename(world, world.own, C),
  'renamed without its links': (world) => world.own !== null && isFree(world, C) && rename(world, world.own, C, false),
  moved: (world) => world.own !== null && isFree(world, DEEP_A) && rename(world, world.own, DEEP_A),
  trashed: ({ own, ...world }) => own !== null && trashOwn(world, own).then((trashed) => ({ own: null, trashed })),
  restored: ({ trashed, issues }) => trashed !== null && issues.restore(trashed).then(({ files }) => ({ own: files[0], trashed: null })),
  'one made with its title': (world) => isFree(world, A) && world.issues.create({ type: 'question', title: 'A', parent: null, headings }).then(() => null),
  'one made by hand with its title': (world) => isFree(world, A) && Promise.resolve(world.vault.add(A, '')).then(() => null),
  'one made by hand in another folder': (world) => isFree(world, DEEP_A) && Promise.resolve(world.vault.add(DEEP_A, '')).then(() => null),
  duplicated: (world) =>
    world.own !== null && isFree(world, COPY) && Promise.resolve(world.vault.add(COPY, world.vault.text(world.own.path))).then((copy) => ({ copies: [...world.copies, copy] })),
  'the duplicate given its name': (world) => world.copies.length > 0 && isFree(world, A) && rename(world, world.copies[0], A),
  'made a hypothesis': ({ own, issues, vault }) =>
    own !== null &&
    issues.read(own).type === 'question' &&
    vault.app.fileManager.processFrontMatter(own, (fields: Record<string, unknown>) => {
      fields.issue_type = 'hypothesis'
    }),
}
/** What can happen to an issue that is still one, without leaving Obsidian or making its duplicate look like it. */
const USUAL = Object.keys(EVENTS).filter((name) => !['renamed without its links', 'the duplicate given its name', 'made a hypothesis'].includes(name))

/** B stays, as when its issue is deleted by hand, though the plugin trashes them together only. */
async function trashOwn({ vault, issues }: Pick<World, 'vault' | 'issues'>, own: TFile): Promise<IssueTrashBackup> {
  const child = await issues.trash([vault.file(B)], 'Tasks')
  const trashed = await issues.trash([own], 'Tasks')
  await issues.restore(child)
  return trashed
}

/** The world after these events, or null when the last of them cannot happen. */
async function play(link: string, hasMark: boolean, events: readonly string[]): Promise<World | null> {
  const world = start(link, hasMark)
  for (const event of events) {
    const happened = EVENTS[event](world)
    if (happened === false) return null
    Object.assign(world, await happened)
  }
  return world
}

async function everyScene(link: string, hasMark: boolean, events: readonly string[], see: (world: World, trail: readonly string[]) => void): Promise<void> {
  const walk = async (trail: readonly string[]): Promise<void> => {
    const world = await play(link, hasMark, trail)
    if (!world) return
    see(world, trail)
    if (trail.length < DEPTH) for (const event of events) await walk([...trail, event])
  }
  await walk([])
}

const parentOf = ({ issues }: World) => issues.readTree().byPath.get(B)?.parent?.issue.path ?? null

test.each(LINKS)('whatever happens to an issue, a note that names it as %s is never under another one', async (link) => {
  const count = { scenes: 0, 'under its own': 0, 'under the duplicate': 0, 'under none': 0 }
  for (const hasMark of [true, false]) {
    await everyScene(link, hasMark, Object.keys(EVENTS), (world, trail) => {
      const parent = parentOf(world)
      const { own, copies } = world
      count.scenes += 1
      if (parent === null) count['under none'] += 1
      else if (!hasMark) throw new Error(`under ${parent} without a mark: ${trail.join(', ')}`)
      else if (parent === own?.path) count['under its own'] += 1
      else if (copies.some(({ path }) => path === parent)) count['under the duplicate'] += 1
      else throw new Error(`under ${parent}: ${trail.join(', ')}`)
    })
  }
  // Under none each time would pass the above too.
  expect(count).toMatchObject({ scenes: SCENES[DEPTH] })
  expect(count['under its own']).toBeGreaterThan(count.scenes / 50)
}, 120_000)

test('written by the plugin, its note is under it after all that usually happens in Obsidian', async () => {
  let scenes = 0
  await everyScene('[[Issue - A]]', true, USUAL, (world, trail) => {
    if (!world.own) return
    scenes += 1
    if (parentOf(world) !== world.own.path) throw new Error(`under ${parentOf(world)}: ${trail.join(', ')}`)
  })
  expect(scenes).toBeGreaterThan(50)
}, 120_000)
