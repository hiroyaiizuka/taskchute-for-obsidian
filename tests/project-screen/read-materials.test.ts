import { TFile, TFolder } from 'obsidian'
import { readMaterials, setPinned } from '@/features/project/materials/readMaterials'
import type { TaskChutePluginLike } from '@/types'

interface Note {
  links?: string[]
  embeds?: string[]
  properties?: Record<string, string>
  frontmatter?: Record<string, unknown>
}

/** A vault of these files, newest last; a link is the path it leads to. */
function vault(notes: Record<string, Note>) {
  const root = Object.assign(new TFolder(), { path: '/', children: [] as unknown[] })
  const folders = new Map<string, TFolder>([['/', root]])
  const folderOf = (path: string): TFolder => {
    const known = folders.get(path)
    if (known) return known
    const made = Object.assign(new TFolder(), { path, children: [] as unknown[] })
    folders.set(path, made)
    ;(parentOf(path).children as unknown[]).push(made)
    return made
  }
  const parentOf = (path: string) => folderOf(path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '/')
  const files = new Map<string, TFile>()
  Object.keys(notes).forEach((path, index) => {
    const name = path.split('/').pop() ?? path
    const extension = name.split('.').pop() ?? ''
    const parent = parentOf(path)
    const file = Object.assign(new TFile(), {
      path, name, extension, basename: name.slice(0, -extension.length - 1), parent, stat: { mtime: index, ctime: 0, size: 0 },
    })
    files.set(path, file)
    ;(parent.children as unknown[]).push(file)
  })
  const cached = (link: string) => ({ link })
  const plugin = {
    settings: { goalFeatureEnabled: true, goalsFolder: 'Goals' },
    pathManager: {
      getTaskFolderPath: () => 'Tasks',
      getLogDataPath: () => 'Logs',
      getReviewDataPath: () => 'Reviews',
      getAiProjectsPath: () => 'Rooms',
    },
    app: {
      vault: { getAbstractFileByPath: (path: string) => files.get(path) ?? folders.get(path) ?? null },
      metadataCache: {
        getFileCache: (file: TFile) => {
          const note = notes[file.path]
          return {
            frontmatter: note?.frontmatter,
            links: note?.links?.map(cached),
            embeds: note?.embeds?.map(cached),
            frontmatterLinks: Object.entries(note?.properties ?? {}).map(([key, link]) => ({ key, link })),
          }
        },
        getFirstLinkpathDest: (link: string) => files.get(link) ?? null,
        resolvedLinks: Object.fromEntries(
          Object.entries(notes).map(([path, note]) => [path, Object.fromEntries((note.links ?? []).map((link) => [link, 1]))]),
        ),
      },
    },
  } as unknown as TaskChutePluginLike
  return { plugin, file: (path: string) => files.get(path) as TFile }
}

const P = 'Projects/P.md'
const T = 'Tasks/T.md'

function read(notes: Record<string, Note>) {
  const { plugin, file } = vault({ [P]: {}, [T]: {}, ...notes })
  return readMaterials(plugin, file(P), [T]).map(({ file: { path }, relation, from, pinned }) =>
    [path, relation, from?.path, pinned ? 'pinned' : undefined].filter(Boolean).join(' '),
  )
}

test('files in, linked from and linking to the project and its tasks, newest first', () => {
  expect(
    read({
      [P]: { links: ['a.md#Part'], embeds: ['b.png'] },
      [T]: { links: ['a.md'], properties: { 'source.0': 'c.pdf' } },
      'a.md': {},
      'b.png': {},
      'c.pdf': {},
      'd.md': { links: [T] },
      'other.md': { links: ['a.md'] },
    }),
  ).toEqual([`d.md backlink ${T}`, `c.pdf property ${T}`, `b.png embed ${P}`, `a.md link ${P}`])
})

test('a file a chat of the project wrote says which one wrote it last', () => {
  const { plugin, file } = vault({ [P]: { links: ['a.md'] }, [T]: {}, 'a.md': {}, 'b.png': {} })
  const chat = (id: string, project: string, outputs: { path: string; at: number }[]) => ({ id, host: 'claude', name: id, startedAt: 1, updatedAt: 1, project, outputs })
  const chats = [
    chat('later', P, [{ path: 'a.md', at: 5 }]),
    chat('earlier', P, [{ path: 'a.md', at: 2 }, { path: 'b.png', at: 2 }, { path: 'gone.md', at: 2 }, { path: T, at: 2 }]),
    chat('other', 'Projects/Other.md', [{ path: 'b.png', at: 9 }]),
  ]
  const read = (active: boolean) => {
    Object.assign(plugin, { licenseManager: { isActive: () => active }, sharedChats: { list: () => chats } })
    plugin.settings.aiTaskEnabled = true
    return readMaterials(plugin, file(P), [T]).map(({ file: { path }, writer, relation }) => [path, writer?.name ?? relation])
  }

  expect(read(true)).toEqual([['b.png', 'earlier'], ['a.md', 'later']])
  expect(read(false)).toEqual([['a.md', 'link']])
})

test("TaskChute's own notes and the days of the project's log are not materials", () => {
  expect(
    read({
      [P]: { links: ['2026-01-05', 'Goals/g.md', T], properties: { goal: 'Goals/g.md', ai_instructions: 'note.md' } },
      '2026-01-05': {},
      'Goals/g.md': { links: [P] },
      'Tasks/other.md': { links: [P] },
      'Logs/run.md': { links: [T] },
      'note.md': {},
    }),
  ).toEqual([])
})

test("what is in the project's folder, but not what the AI is given with it", () => {
  const link = { frontmatter: { ai_instructions: '[[Rooms/P/AGENTS.md]]' } }
  expect(
    read({
      [P]: link,
      'Rooms/P/AGENTS.md': {},
      'Rooms/P/MEMORY.md': { links: [T] },
      'Rooms/P/memory.json': {},
      'Rooms/P/draft.md': {},
      'Rooms/P/site/index.html': {},
      'Rooms/Q/draft.md': {},
    }),
  ).toEqual(['Rooms/P/site/index.html folder', 'Rooms/P/draft.md folder'])
})

test('a pinned file is there also when nothing else leads to it', () => {
  expect(
    read({ [P]: { links: ['a.md'], frontmatter: { pinned: ['[[a.md]]', '[[b.md]]', '[[gone.md]]'] } }, 'a.md': {}, 'b.md': {} }),
  ).toEqual(['b.md pinned', `a.md link ${P} pinned`])
})

test('pinning keeps the other pins, and the last one takes the property with it', async () => {
  const { plugin, file } = vault({ [P]: {}, 'a.md': {}, 'b.md': {}, 'site/report #1.html': {} })
  const frontmatter: Record<string, unknown> = { pinned: '[[a.md]]' }
  const app = {
    ...plugin.app,
    fileManager: { processFrontMatter: (_: TFile, change: (note: typeof frontmatter) => void) => Promise.resolve().then(() => change(frontmatter)) },
  } as unknown as TaskChutePluginLike['app']
  await setPinned(app, file(P), file('b.md'), true)
  expect(frontmatter).toEqual({ pinned: ['[[a.md]]', '[[b]]'] })
  // A name a link cannot hold is still found again.
  await setPinned(app, file(P), file('site/report #1.html'), true)
  await setPinned(app, file(P), file('site/report #1.html'), true)
  expect(frontmatter).toEqual({ pinned: ['[[a.md]]', '[[b]]', '[[site/report #1.html]]'] })
  await setPinned(app, file(P), file('site/report #1.html'), false)
  await setPinned(app, file(P), file('a.md'), false)
  await setPinned(app, file(P), file('b.md'), false)
  expect(frontmatter).toEqual({})
  // Another plugin's "pinned: true" is left alone.
  frontmatter.pinned = true
  await expect(setPinned(app, file(P), file('a.md'), true)).rejects.toThrow()
  expect(frontmatter).toEqual({ pinned: true })
})
