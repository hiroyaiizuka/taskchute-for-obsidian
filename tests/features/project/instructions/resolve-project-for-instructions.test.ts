import { TFile, TFolder } from 'obsidian'
import { resolveProjectForInstructions } from '@/features/project/instructions/openProjectInstructionsEditor'

function makeFile(path: string, extension = 'md'): TFile {
  const file = new TFile()
  file.path = path
  file.basename = path.split('/').pop()!.replace(/\.[^.]+$/, '')
  file.extension = extension
  const parent = new TFolder()
  parent.path = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '/'
  file.parent = parent
  return file
}

function setup(folder: string | null) {
  const project = makeFile('Projects/Site.md')
  const note = makeFile('Projects/Site AI instructions.md')
  const orphan = makeFile('Projects/Lost AI instructions.md')
  const frontmatter = new Map<TFile, Record<string, unknown>>([
    [project, { status: 'todo', ai_instructions: '[[Site AI instructions]]' }],
    [note, { taskchute_kind: 'project-instructions', project: '[[Site]]' }],
    [orphan, { taskchute_kind: 'project-instructions', project: '[[Gone]]' }],
  ])
  const app = {
    vault: { getAbstractFileByPath: () => null },
    metadataCache: {
      getFileCache: (file: TFile) => ({ frontmatter: frontmatter.get(file) }),
      getFirstLinkpathDest: (linkpath: string) => (linkpath === 'Site' ? project : null),
    },
  }
  const plugin = {
    app,
    pathManager: { getProjectFolderPath: () => folder },
  } as unknown as Parameters<typeof resolveProjectForInstructions>[0]
  return { plugin, project, note, orphan }
}

describe('resolveProjectForInstructions', () => {
  it('returns a project note as itself', () => {
    const { plugin, project } = setup('Projects')
    expect(resolveProjectForInstructions(plugin, project)).toBe(project)
  })

  it('returns the project an instructions note was written for', () => {
    const { plugin, project, note } = setup('Projects')
    expect(resolveProjectForInstructions(plugin, note)).toBe(project)
  })

  it('returns the project whose link points at an AI room’s AGENTS.md', () => {
    const project = makeFile('Projects/Site.md')
    const agents = makeFile('TaskChute/AI/Projects/Site/AGENTS.md')
    const folder = { path: 'Projects', children: [project] }
    const plugin = {
      app: {
        vault: { getAbstractFileByPath: (path: string) => (path === 'Projects' ? folder : null) },
        metadataCache: {
          getFileCache: (file: TFile) =>
            file === project ? { frontmatter: { ai_instructions: '[[TaskChute/AI/Projects/Site/AGENTS]]' } } : {},
          getFirstLinkpathDest: (linkpath: string) =>
            linkpath === 'TaskChute/AI/Projects/Site/AGENTS' ? agents : null,
        },
      },
      pathManager: { getProjectFolderPath: () => 'Projects', getAiProjectsPath: () => 'TaskChute/AI/Projects' },
    } as unknown as Parameters<typeof resolveProjectForInstructions>[0]
    expect(resolveProjectForInstructions(plugin, agents)).toBe(project)
    expect(resolveProjectForInstructions(plugin, makeFile('TaskChute/AI/Projects/Other/AGENTS.md'))).toBeNull()
  })

  it('returns null for an instructions note whose project is gone', () => {
    const { plugin, orphan } = setup('Projects')
    expect(resolveProjectForInstructions(plugin, orphan)).toBeNull()
  })

  it('returns null outside the projects folder, for other files, and without a folder', () => {
    const { plugin } = setup('Projects')
    expect(resolveProjectForInstructions(plugin, makeFile('Notes/Site.md'))).toBeNull()
    expect(resolveProjectForInstructions(plugin, makeFile('ProjectsArchive/Site.md'))).toBeNull()
    expect(resolveProjectForInstructions(plugin, makeFile('Projects/TaskChute Projects.base', 'base'))).toBeNull()
    expect(resolveProjectForInstructions(plugin, null)).toBeNull()
    const unset = setup(null)
    expect(resolveProjectForInstructions(unset.plugin, unset.project)).toBeNull()
  })
})
