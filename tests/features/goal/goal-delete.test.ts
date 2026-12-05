import { TFile, type App } from 'obsidian'
import { listProjectTaskFiles } from '@/features/goal/GoalTreeData'
import { trashEffectText, trashIsRecoverable } from '@/features/goal/ui/trashWording'

function makeFile(path: string): TFile {
  const file = new TFile()
  file.path = path
  file.basename = path.split('/').pop()!.replace(/\.md$/, '')
  file.extension = 'md'
  return file
}

/** Notes by path, each with its frontmatter; "Tasks" is the task folder. */
function createApp(notes: Record<string, Record<string, unknown>>): App {
  const files = new Map(Object.keys(notes).map((path) => [path, makeFile(path)]))
  const tasksFolder = { path: 'Tasks', children: [...files.values()].filter((file) => file.path.startsWith('Tasks/')) }
  return {
    vault: {
      getAbstractFileByPath: (path: string) => (path === 'Tasks' ? tasksFolder : files.get(path) ?? null),
    },
    metadataCache: {
      getFileCache: (file: TFile) => ({ frontmatter: notes[file.path] }),
      getFirstLinkpathDest: (linkpath: string) =>
        [...files.values()].find((file) => file.basename === linkpath) ?? null,
    },
  } as unknown as App
}

describe('listProjectTaskFiles (deleting a project)', () => {
  test('finds every task linked to the project, whatever goal the task has', () => {
    const app = createApp({
      'Goals/A.md': {},
      'Goals/B.md': {},
      'Projects/Site.md': { goal: '[[A]]' },
      'Tasks/Same goal.md': { project: '[[Site]]' },
      'Tasks/Other goal.md': { project: '[[Site]]', goal: '[[B]]' },
      'Tasks/By path.md': { project_path: 'Projects/Site.md' },
      'Tasks/Unrelated.md': { goal: '[[A]]' },
    })
    const found = listProjectTaskFiles(app, { getTaskFolderPath: () => 'Tasks' }, 'Projects/Site.md')
    expect(found.map((file) => file.basename).sort()).toEqual(['By path', 'Other goal', 'Same goal'])
  })
})

describe('trashEffectText (the delete dialogs)', () => {
  const withTrash = (option: unknown) => ({ vault: { getConfig: () => option } }) as unknown as App

  test('says the note can be restored unless the vault deletes for good', () => {
    expect(trashIsRecoverable(withTrash('local'))).toBe(true)
    expect(trashIsRecoverable(withTrash('system'))).toBe(true)
    expect(trashIsRecoverable(withTrash('none'))).toBe(false)
    expect(trashEffectText(withTrash('local'), 'restorable')).toBe('restorable')
    expect(trashEffectText(withTrash('none'), 'restorable')).not.toBe('restorable')
  })
})
