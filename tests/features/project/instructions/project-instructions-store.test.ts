import { TFile, TFolder, type App } from 'obsidian'
import { ProjectInstructionsStore } from '@/features/project/instructions/ProjectInstructionsStore'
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
  const add = (path: string, content: string) => {
    notes.set(path, { file: makeFile(path), content, frontmatter: parseFrontmatter(content) })
    return notes.get(path)!.file
  }
  for (const [path, content] of Object.entries(initial)) add(path, content)
  const byFile = (file: TFile) => [...notes.values()].find((note) => note.file === file)!
  const app = {
    vault: {
      getAbstractFileByPath: (path: string) => notes.get(path)?.file ?? null,
      cachedRead: async (file: TFile) => byFile(file).content,
      create: async (path: string, content: string) => add(path, content),
      process: async (file: TFile, fn: (content: string) => string) => {
        const note = byFile(file)
        note.content = fn(note.content)
        return note.content
      },
    },
    metadataCache: {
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
        fn(byFile(file).frontmatter)
      },
      renameFile: async (file: TFile, newPath: string) => {
        const note = byFile(file)
        notes.delete(file.path)
        file.path = newPath
        file.basename = newPath.split('/').pop()!.replace(/\.md$/, '')
        notes.set(newPath, note)
      },
    },
  } as unknown as App
  // Obsidian's vault.rename moves a note without touching links.
  ;(app.vault as unknown as { rename: unknown }).rename = (app.fileManager as unknown as { renameFile: unknown }).renameFile
  return { app, notes, file: (path: string) => notes.get(path)!.file }
}

describe('ProjectInstructionsStore', () => {
  test('the first save creates the note beside the project and links it', async () => {
    const vault = createVault({ 'Projects/Site.md': '---\nstatus: todo\n---\n' })
    const store = new ProjectInstructionsStore(vault.app)
    const project = vault.file('Projects/Site.md')
    const note = await store.save(project, '日本語で書く。')
    expect(note?.path).toBe('Projects/Site AI instructions.md')
    expect(vault.notes.get('Projects/Site.md')!.frontmatter.ai_instructions).toBe('[[Site AI instructions]]')
    const content = vault.notes.get('Projects/Site AI instructions.md')!.content
    expect(content).toContain('taskchute_kind: project-instructions')
    expect(content).toContain('project: "[[Site]]"')
    expect(await store.read(project)).toBe('日本語で書く。')
  })

  test('a taken name gets " 2"', async () => {
    const vault = createVault({
      'Projects/Site.md': '---\nstatus: todo\n---\n',
      'Projects/Site AI instructions.md': 'someone else’s note',
    })
    const note = await new ProjectInstructionsStore(vault.app).save(vault.file('Projects/Site.md'), 'Rule.')
    expect(note?.path).toBe('Projects/Site AI instructions 2.md')
    expect(vault.notes.get('Projects/Site AI instructions.md')!.content).toBe('someone else’s note')
  })

  test('saving again writes the same note, keeping its frontmatter; editing the note shows in read', async () => {
    const vault = createVault({ 'Projects/Site.md': '---\nstatus: todo\n---\n' })
    const store = new ProjectInstructionsStore(vault.app)
    const project = vault.file('Projects/Site.md')
    await store.save(project, 'First.')
    await store.save(project, 'Second.')
    const note = vault.notes.get('Projects/Site AI instructions.md')!
    expect(note.content).toContain('taskchute_kind: project-instructions')
    expect(note.content.endsWith('Second.\n')).toBe(true)
    note.content = note.content.replace('Second.', 'Edited in the note.')
    expect(await store.read(project)).toBe('Edited in the note.')
  })

  test('empty text creates nothing', async () => {
    const vault = createVault({ 'Projects/Site.md': '---\nstatus: todo\n---\n' })
    expect(await new ProjectInstructionsStore(vault.app).save(vault.file('Projects/Site.md'), '  ')).toBeNull()
    expect(vault.notes.size).toBe(1)
  })

  test('the note follows a project rename', async () => {
    const vault = createVault({ 'Projects/Site.md': '---\nstatus: todo\n---\n' })
    const store = new ProjectInstructionsStore(vault.app)
    const project = vault.file('Projects/Site.md')
    await store.save(project, 'Rule.')
    project.path = 'Projects/New site.md'
    project.basename = 'New site'
    await store.followProjectRename(project, 'Site')
    expect(vault.notes.has('Projects/New site AI instructions.md')).toBe(true)
  })

  test('a note renamed by hand keeps its name; one with a number added still follows', async () => {
    const vault = createVault({
      'Projects/Site.md': '---\nstatus: todo\n---\n',
      'Projects/Blog.md': '---\nstatus: todo\n---\n',
    })
    const store = new ProjectInstructionsStore(vault.app)
    const site = vault.file('Projects/Site.md')
    const siteNote = (await store.save(site, 'Rule.'))!
    await vault.app.vault.rename(siteNote, 'Projects/Site AI instructions backup.md')
    site.path = 'Projects/New site.md'
    site.basename = 'New site'
    await store.followProjectRename(site, 'Site', siteNote)
    expect(vault.notes.has('Projects/Site AI instructions backup.md')).toBe(true)

    const blog = vault.file('Projects/Blog.md')
    const blogNote = (await store.save(blog, 'Rule.'))!
    await vault.app.vault.rename(blogNote, 'Projects/Blog AI instructions 2.md')
    blog.path = 'Projects/New blog.md'
    blog.basename = 'New blog'
    await store.followProjectRename(blog, 'Blog', blogNote)
    expect(vault.notes.has('Projects/New blog AI instructions.md')).toBe(true)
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
    await new ProjectInstructionsStore(vault.app).save(vault.file('Projects/Site.md'), 'Rule.')
    expect(
      await new ProjectInstructionsProvider(vault.app).getInstructions(task, { project: '[[Site]]' }),
    ).toEqual({ projectName: 'Site', text: 'Rule.', notePath: 'Projects/Site AI instructions.md' })
  })
})
