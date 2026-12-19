import { TFile, TFolder, type App } from 'obsidian'
import {
  ProjectInstructionsStore,
  legacyToAgents,
  roomName,
} from '@/features/project/instructions/ProjectInstructionsStore'
import { ProjectInstructionsProvider } from '@/features/project/instructions/ProjectInstructionsProvider'

interface Note {
  file: TFile
  content: string
  frontmatter: Record<string, unknown>
}

function makeFile(path: string): TFile {
  const file = new TFile()
  file.path = path
  file.basename = path.split('/').pop()!.replace(/\.md$/, '')
  file.extension = 'md'
  const parent = new TFolder()
  parent.path = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '/'
  file.parent = parent
  return file
}

function parseFrontmatter(content: string): Record<string, unknown> {
  const match = /^---\n([\s\S]*?)\n---/.exec(content)
  const result: Record<string, unknown> = {}
  if (!match) return result
  for (const line of match[1].split('\n')) {
    const [key, ...rest] = line.split(':')
    result[key.trim()] = rest.join(':').trim().replace(/^"(.*)"$/, '$1')
  }
  return result
}

function createVault(initial: Record<string, string>) {
  const notes = new Map<string, Note>()
  const folders = new Map<string, TFolder>()
  const trashed: string[] = []
  const add = (path: string, content: string) => {
    notes.set(path, { file: makeFile(path), content, frontmatter: parseFrontmatter(content) })
    return notes.get(path)!.file
  }
  for (const [path, content] of Object.entries(initial)) {
    add(path, content)
    // The folders above a note exist too.
    for (let i = path.indexOf('/'); i > -1; i = path.indexOf('/', i + 1)) {
      const folder = new TFolder()
      folder.path = path.slice(0, i)
      folders.set(folder.path, folder)
    }
  }
  const parentOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')
  const byFile = (file: TFile) => [...notes.values()].find((note) => note.file === file)!
  const formatFrontmatter = (fm: Record<string, unknown>, content: string) => {
    const body = content.replace(/^---\n[\s\S]*?\n---\n?/, '')
    const lines = Object.entries(fm).map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
    return lines.length > 0 ? `---\n${lines.join('\n')}\n---\n${body}` : body
  }
  const app = {
    vault: {
      adapter: {
        exists: async (path: string) => notes.has(path) || folders.has(path),
        read: async (path: string) => {
          const note = notes.get(path)
          if (!note) throw new Error(`ENOENT: ${path}`)
          return note.content
        },
        stat: async (path: string) => {
          const note = notes.get(path)
          if (note) return { type: 'file', mtime: 0, ctime: 0, size: note.content.length }
          return folders.has(path) ? { type: 'folder', mtime: 0, ctime: 0, size: 0 } : null
        },
        list: async (path: string) => {
          const folder = path === '/' ? '' : path
          if (folder && !folders.has(folder)) throw new Error(`ENOENT: ${path}`)
          return {
            files: [...notes.keys()].filter((p) => parentOf(p) === folder),
            folders: [...folders.keys()].filter((p) => parentOf(p) === folder),
          }
        },
      },
      getAbstractFileByPath: (path: string) => notes.get(path)?.file ?? folders.get(path) ?? null,
      cachedRead: async (file: TFile) => byFile(file).content,
      read: async (file: TFile) => byFile(file).content,
      create: async (path: string, content: string) => add(path, content),
      createFolder: async (path: string) => {
        const folder = new TFolder()
        folder.path = path
        folders.set(path, folder)
        return folder
      },
      process: async (file: TFile, fn: (content: string) => string) => {
        const note = byFile(file)
        note.content = fn(note.content)
        return note.content
      },
    },
    metadataCache: {
      resolvedLinks: {},
      unresolvedLinks: {},
      getFileCache: (file: TFile) => {
        const note = byFile(file)
        const body = note.content.replace(/^---\n[\s\S]*?\n---\n?/, '').trim()
        const sections = [
          ...(note.content.startsWith('---\n') ? [{ type: 'yaml' }] : []),
          ...(body ? [{ type: 'paragraph' }] : []),
        ]
        return { frontmatter: note.frontmatter, sections }
      },
      getFirstLinkpathDest: (linkpath: string) =>
        [...notes.values()].find((note) => note.file.basename === linkpath || note.file.path === `${linkpath}.md`)
          ?.file ?? null,
    },
    fileManager: {
      processFrontMatter: async (file: TFile, fn: (fm: Record<string, unknown>) => void) => {
        const note = byFile(file)
        fn(note.frontmatter)
        note.content = formatFrontmatter(note.frontmatter, note.content)
      },
      trashFile: async (file: TFile | TFolder) => {
        trashed.push(file.path)
        notes.delete(file.path)
        folders.delete(file.path)
        for (const key of [...notes.keys()]) if (key.startsWith(`${file.path}/`)) notes.delete(key)
        for (const key of [...folders.keys()]) if (key.startsWith(`${file.path}/`)) folders.delete(key)
      },
      renameFile: async (file: TFile | TFolder, newPath: string) => move(file, newPath, true),
    },
  } as unknown as App
  // Obsidian's vault.rename moves without touching links; fileManager.renameFile updates them.
  ;(app.vault as unknown as { rename: unknown }).rename = async (file: TFile | TFolder, newPath: string) =>
    move(file, newPath, false)
  async function move(file: TFile | TFolder, newPath: string, updateLinks: boolean): Promise<void> {
        const oldPath = file.path
        if (folders.has(oldPath)) {
          // A folder: move it and everything under it, as Obsidian does.
          for (const [path, folder] of [...folders]) {
            if (path === oldPath || path.startsWith(`${oldPath}/`)) {
              folders.delete(path)
              folder.path = newPath + path.slice(oldPath.length)
              folders.set(folder.path, folder)
            }
          }
          for (const [path, note] of [...notes]) {
            if (path.startsWith(`${oldPath}/`)) {
              notes.delete(path)
              note.file.path = newPath + path.slice(oldPath.length)
              ;(note.file.parent as TFolder).path = note.file.path.slice(0, note.file.path.lastIndexOf('/'))
              notes.set(note.file.path, note)
            }
          }
          for (const note of updateLinks ? notes.values() : []) {
            for (const [key, value] of Object.entries(note.frontmatter)) {
              if (typeof value === 'string' && value.includes(oldPath)) note.frontmatter[key] = value.replace(oldPath, newPath)
            }
          }
          return
        }
        const note = byFile(file as TFile)
        notes.delete(oldPath)
        file.path = newPath
        ;(file as TFile).basename = newPath.split('/').pop()!.replace(/\.md$/, '')
        notes.set(newPath, note)
  }
  return { app, notes, folders, trashed, file: (path: string) => notes.get(path)!.file }
}

const ROOT = 'TaskChute/AI/Projects'
const LEGACY = '---\ntaskchute_kind: project-instructions\nproject: "[[Site]]"\n---\n\nOld rule.\n'

describe('ProjectInstructionsStore', () => {
  test('the first save makes the AI room and links its AGENTS.md', async () => {
    const vault = createVault({ 'Projects/Site.md': '---\nstatus: todo\n---\n' })
    const store = new ProjectInstructionsStore(vault.app, ROOT)
    const project = vault.file('Projects/Site.md')
    const note = await store.save(project, '日本語で書く。')
    expect(note?.path).toBe(`${ROOT}/Site/AGENTS.md`)
    expect(vault.notes.get(`${ROOT}/Site/AGENTS.md`)!.content).toBe('日本語で書く。\n')
    expect(vault.notes.get(`${ROOT}/Site/CLAUDE.md`)!.content).toBe('@AGENTS.md\n')
    expect(vault.folders.has(`${ROOT}/Site/sources`)).toBe(true)
    expect(vault.notes.get('Projects/Site.md')!.frontmatter.ai_instructions).toBe(`[[${ROOT}/Site/AGENTS]]`)
    expect(await store.read(project)).toBe('日本語で書く。')
    expect(store.isRoomNote(note!)).toBe(true)
  })

  test('a taken room name gets " 2"', async () => {
    const vault = createVault({
      'Projects/Site.md': '---\nstatus: todo\n---\n',
      [`${ROOT}/Site/AGENTS.md`]: 'another project’s rules',
    })
    const note = await new ProjectInstructionsStore(vault.app, ROOT).save(vault.file('Projects/Site.md'), 'Rule.')
    expect(note?.path).toBe(`${ROOT}/Site 2/AGENTS.md`)
    expect(vault.notes.get(`${ROOT}/Site/AGENTS.md`)!.content).toBe('another project’s rules')
  })

  test('characters a folder can’t hold become spaces', () => {
    expect(roomName('A/B: C?')).toBe('A B C')
    expect(roomName('///')).toBe('Project')
  })

  test('saving again rewrites AGENTS.md; editing the file shows in read', async () => {
    const vault = createVault({ 'Projects/Site.md': '---\nstatus: todo\n---\n' })
    const store = new ProjectInstructionsStore(vault.app, ROOT)
    const project = vault.file('Projects/Site.md')
    await store.save(project, 'First.')
    await store.save(project, 'Second.')
    const note = vault.notes.get(`${ROOT}/Site/AGENTS.md`)!
    expect(note.content).toBe('Second.\n')
    note.content = 'Edited in the file.\n'
    expect(await store.read(project)).toBe('Edited in the file.')
  })

  test('empty text makes no room', async () => {
    const vault = createVault({ 'Projects/Site.md': '---\nstatus: todo\n---\n' })
    expect(await new ProjectInstructionsStore(vault.app, ROOT).save(vault.file('Projects/Site.md'), '  ')).toBeNull()
    expect(vault.notes.size).toBe(1)
    expect([...vault.folders.keys()]).toEqual(['Projects'])
  })

  test('the room follows a project rename; a room renamed by hand stays', async () => {
    const vault = createVault({ 'Projects/Site.md': '---\nstatus: todo\n---\n' })
    const store = new ProjectInstructionsStore(vault.app, ROOT)
    const project = vault.file('Projects/Site.md')
    await store.save(project, 'Rule.')
    project.path = 'Projects/New site.md'
    project.basename = 'New site'
    await store.followProjectRename(project, 'Site')
    expect(vault.notes.has(`${ROOT}/New site/AGENTS.md`)).toBe(true)
    expect(vault.notes.has(`${ROOT}/New site/CLAUDE.md`)).toBe(true)
    expect(await store.read(project)).toBe('Rule.')

    project.path = 'Projects/Other.md'
    project.basename = 'Other'
    await store.followProjectRename(project, 'Unrelated')
    expect(vault.notes.has(`${ROOT}/New site/AGENTS.md`)).toBe(true)
  })

  test('an old instructions note moves into a room and goes to the trash', async () => {
    const vault = createVault({
      'Projects/Site.md': '---\nai_instructions: "[[Site の指示]]"\n---\n',
      'Projects/Site の指示.md': LEGACY,
    })
    const store = new ProjectInstructionsStore(vault.app, ROOT)
    const project = vault.file('Projects/Site.md')
    expect(store.needsMigration(project)).toBe(true)
    expect(await store.read(project)).toBe('Old rule.')
    const note = await store.migrate(project)
    expect(note?.path).toBe(`${ROOT}/Site/AGENTS.md`)
    expect(vault.notes.get(`${ROOT}/Site/AGENTS.md`)!.content).toBe('Old rule.\n')
    expect(vault.trashed).toEqual(['Projects/Site の指示.md'])
    expect(store.needsMigration(project)).toBe(false)
    expect(await store.read(project)).toBe('Old rule.')
  })

  test('when the old note cannot go to the trash, it stays the instructions and the move is tried again', async () => {
    const vault = createVault({
      'Projects/Site.md': '---\nai_instructions: "[[Site の指示]]"\n---\n',
      'Projects/Site の指示.md': LEGACY,
    })
    const store = new ProjectInstructionsStore(vault.app, ROOT)
    const project = vault.file('Projects/Site.md')
    const fileManager = vault.app.fileManager as unknown as { trashFile: (file: TFile) => Promise<void> }
    const trash = fileManager.trashFile
    const removed: string[] = []
    fileManager.trashFile = async (file: TFile) => {
      if (file.path === 'Projects/Site の指示.md') throw new Error('locked')
      removed.push(file.path)
    }
    await expect(store.migrate(project)).rejects.toThrow('locked')
    expect(store.findNote(project)?.path).toBe('Projects/Site の指示.md')
    expect(store.needsMigration(project)).toBe(true)
    expect(removed).toEqual([`${ROOT}/Site`])
    fileManager.trashFile = trash
  })

  test('the startup move and an edit at the same time make one room', async () => {
    const vault = createVault({
      'Projects/Site.md': '---\nai_instructions: "[[Site の指示]]"\n---\n',
      'Projects/Site の指示.md': LEGACY,
    })
    const store = new ProjectInstructionsStore(vault.app, ROOT)
    const project = vault.file('Projects/Site.md')
    await Promise.all([store.migrate(project), store.save(project, 'New rule.')])
    expect(store.findNote(project)?.path).toBe(`${ROOT}/Site/AGENTS.md`)
    expect(vault.notes.get(`${ROOT}/Site/AGENTS.md`)!.content).toBe('New rule.\n')
    expect(vault.folders.has(`${ROOT}/Site 2`)).toBe(false)
    expect(vault.trashed).toEqual(['Projects/Site の指示.md'])
  })

  test('a room that fails half-way is removed, and the project keeps no link to it', async () => {
    const vault = createVault({ 'Projects/Site.md': '---\nstatus: todo\n---\n' })
    const store = new ProjectInstructionsStore(vault.app, ROOT)
    const project = vault.file('Projects/Site.md')
    const appVault = vault.app.vault as unknown as { create: (path: string, content: string) => Promise<TFile> }
    const create = appVault.create
    appVault.create = async (path, content) => {
      if (path.endsWith('/CLAUDE.md')) throw new Error('disk full')
      return create(path, content)
    }
    await expect(store.save(project, 'Rule.')).rejects.toThrow('disk full')
    expect(vault.trashed).toEqual([`${ROOT}/Site`])
    expect(store.findNote(project)).toBeNull()
    appVault.create = create
  })

  test('a room renamed by hand to "<name> backup" stays', async () => {
    const vault = createVault({ 'Projects/Site.md': '---\nstatus: todo\n---\n' })
    const store = new ProjectInstructionsStore(vault.app, ROOT)
    const project = vault.file('Projects/Site.md')
    const agents = (await store.save(project, 'Rule.'))!
    await vault.app.vault.rename(agents.parent!, `${ROOT}/Site backup`)
    project.path = 'Projects/New site.md'
    project.basename = 'New site'
    await store.followProjectRename(project, 'Site', agents)
    expect(vault.notes.has(`${ROOT}/Site backup/AGENTS.md`)).toBe(true)
  })

  test('saving a project that still has an old note moves it first', async () => {
    const vault = createVault({
      'Projects/Site.md': '---\nai_instructions: "[[Site の指示]]"\n---\n',
      'Projects/Site の指示.md': LEGACY,
    })
    const store = new ProjectInstructionsStore(vault.app, ROOT)
    await store.save(vault.file('Projects/Site.md'), 'New rule.')
    expect(vault.notes.get(`${ROOT}/Site/AGENTS.md`)!.content).toBe('New rule.\n')
    expect(vault.notes.has('Projects/Site の指示.md')).toBe(false)
  })

  test('a note the person linked by hand (not an old instructions note) is written in place', async () => {
    const vault = createVault({
      'Projects/Site.md': '---\nai_instructions: "[[My rules]]"\n---\n',
      'Notes/My rules.md': 'Mine.\n',
    })
    const store = new ProjectInstructionsStore(vault.app, ROOT)
    const project = vault.file('Projects/Site.md')
    expect(store.needsMigration(project)).toBe(false)
    await store.save(project, 'Changed.')
    expect(vault.notes.get('Notes/My rules.md')!.content).toBe('Changed.\n')
    expect([...vault.folders.keys()].some((path) => path.startsWith(ROOT))).toBe(false)
  })
})

describe('legacyToAgents', () => {
  test('drops the keys TaskChute wrote and keeps the person’s own', () => {
    expect(legacyToAgents(LEGACY)).toBe('Old rule.\n')
    expect(legacyToAgents('---\ntaskchute_kind: project-instructions\ntags: [ai]\nproject: "[[Site]]"\n---\nRule.\n')).toBe(
      '---\ntags: [ai]\n---\n\nRule.\n',
    )
    expect(legacyToAgents('No frontmatter.')).toBe('No frontmatter.\n')
  })

  test('an emptied note does not count as instructions', async () => {
    const vault = createVault({ 'Projects/Site.md': '---\nstatus: todo\n---\n' })
    const store = new ProjectInstructionsStore(vault.app)
    const project = vault.file('Projects/Site.md')
    await store.save(project, 'Rule.')
    expect(store.hasInstructions(project)).toBe(true)
    const provider = new ProjectInstructionsProvider(vault.app)
    expect(provider.describe('Tasks/a.md', { project: '[[Site]]' })).toEqual({ projectName: 'Site' })
    await store.save(project, '')
    expect(store.findNote(project)).not.toBeNull()
    expect(store.hasInstructions(project)).toBe(false)
    expect(provider.describe('Tasks/a.md', { project: '[[Site]]' })).toBeNull()
  })

  test('the project is named without the "Project - " part, as everywhere else', async () => {
    const vault = createVault({ 'Projects/Project - Site.md': '---\nstatus: todo\n---\n' })
    const project = vault.file('Projects/Project - Site.md')
    await new ProjectInstructionsStore(vault.app).save(project, 'Rule.')
    const provider = new ProjectInstructionsProvider(vault.app, () => 'Project - ')
    const link = { project: '[[Project - Site]]' }
    expect(provider.describe('Tasks/a.md', link)).toEqual({ projectName: 'Site' })
    expect((await provider.getInstructions(makeFile('Tasks/a.md'), link))?.projectName).toBe('Site')
  })
})

describe('ProjectInstructionsProvider', () => {
  const task = makeFile('Tasks/Write.md')

  test('no project, no instructions', async () => {
    const vault = createVault({})
    expect(await new ProjectInstructionsProvider(vault.app).getInstructions(task, {})).toBeNull()
  })

  test('a project without an instructions note gives none', async () => {
    const vault = createVault({ 'Projects/Site.md': '---\nstatus: todo\n---\n' })
    expect(
      await new ProjectInstructionsProvider(vault.app).getInstructions(task, { project: '[[Site]]' }),
    ).toBeNull()
  })

  test('a link to a missing instructions note gives none', async () => {
    const vault = createVault({ 'Projects/Site.md': '---\nai_instructions: "[[Gone]]"\n---\n' })
    expect(
      await new ProjectInstructionsProvider(vault.app).getInstructions(task, { project: '[[Site]]' }),
    ).toBeNull()
  })

  test('the project instructions come back with the note path', async () => {
    const vault = createVault({ 'Projects/Site.md': '---\nstatus: todo\n---\n' })
    await new ProjectInstructionsStore(vault.app, ROOT).save(vault.file('Projects/Site.md'), 'Rule.')
    expect(
      await new ProjectInstructionsProvider(vault.app).getInstructions(task, { project: '[[Site]]' }),
    ).toEqual({ projectName: 'Site', text: 'Rule.', notePath: `${ROOT}/Site/AGENTS.md` })
  })
})
