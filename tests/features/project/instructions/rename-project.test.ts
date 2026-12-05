import { TFile, TFolder, type App } from 'obsidian'
import {
  ProjectRenameError,
  planProjectRename,
  projectBasenameFor,
  renameProject,
} from '@/features/project/instructions/renameProject'

function makeFile(path: string): TFile {
  const file = new TFile()
  file.path = path
  file.basename = path.split('/').pop()!.replace(/\.md$/, '')
  file.extension = 'md'
  const parent = new TFolder()
  parent.path = path.slice(0, path.lastIndexOf('/'))
  file.parent = parent
  return file
}

function makeApp(files: TFile[], frontmatter: Record<string, unknown> = {}) {
  const renameFile = jest.fn((file: TFile, target: string) => {
    file.path = target
    file.basename = target.split('/').pop()!.replace(/\.md$/, '')
    return Promise.resolve()
  })
  const processFrontMatter = jest.fn((_file: TFile, fn: (fm: Record<string, unknown>) => void) => {
    fn(frontmatter)
    return Promise.resolve()
  })
  const app = {
    vault: { getAbstractFileByPath: (path: string) => files.find((f) => f.path === path) ?? null },
    metadataCache: { getFileCache: () => ({ frontmatter }) },
    fileManager: { renameFile, processFrontMatter },
  } as unknown as App
  return { app, renameFile, processFrontMatter }
}

describe('projectBasenameFor', () => {
  it('keeps the title prefix when the note has it', () => {
    expect(projectBasenameFor('LP 制作', 'Project - ', 'Project - 講座サイト')).toBe('Project - LP 制作')
  })

  it('does not add the prefix to a note without it', () => {
    expect(projectBasenameFor('LP 制作', 'Project - ', '講座サイト')).toBe('LP 制作')
  })

  it('drops characters a file name cannot have', () => {
    expect(projectBasenameFor('A/B: C?', '', 'Old')).toBe('AB C')
  })
})

describe('planProjectRename', () => {
  it('is null when the name is unchanged', () => {
    const project = makeFile('Projects/講座サイト.md')
    const { app } = makeApp([project])
    expect(planProjectRename(app, '', project, ' 講座サイト ')).toBeNull()
  })

  it('moves the note within its folder', () => {
    const project = makeFile('Projects/講座サイト.md')
    const { app } = makeApp([project])
    expect(planProjectRename(app, '', project, 'LP 制作')).toBe('Projects/LP 制作.md')
  })

  it('refuses an empty name', () => {
    const project = makeFile('Projects/講座サイト.md')
    const { app } = makeApp([project])
    expect(() => planProjectRename(app, '', project, '  ')).toThrow(ProjectRenameError)
  })

  it('refuses a name another note already has', () => {
    const project = makeFile('Projects/講座サイト.md')
    const other = makeFile('Projects/広告.md')
    const { app } = makeApp([project, other])
    expect(() => planProjectRename(app, '', project, '広告')).toThrow(
      expect.objectContaining({ reason: 'taken' }) as Error,
    )
  })
})

describe('renameProject', () => {
  it('renames through the file manager, so links follow', async () => {
    const project = makeFile('Projects/講座サイト.md')
    const { app, renameFile, processFrontMatter } = makeApp([project])
    await renameProject(app, project, 'Projects/LP 制作.md')
    expect(renameFile).toHaveBeenCalledWith(project, 'Projects/LP 制作.md')
    expect(processFrontMatter).not.toHaveBeenCalled()
  })

  it('changes a title in the frontmatter with it', async () => {
    const project = makeFile('Projects/Project - 講座サイト.md')
    const frontmatter: Record<string, unknown> = { title: 'Project - 講座サイト' }
    const { app } = makeApp([project], frontmatter)
    await renameProject(app, project, 'Projects/Project - LP 制作.md')
    expect(frontmatter.title).toBe('Project - LP 制作')
  })
})
