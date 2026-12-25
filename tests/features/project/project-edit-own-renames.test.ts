/**
 * The project's "Edit" dialog saves as 3.2.0-beta.8 did: its renames go through
 * in one pass, whatever Obsidian or anyone else writes to the notes meanwhile.
 * "Brainstorm with AI" adds only the window that picks the AI. Apart from that
 * window, every expected value here is what 3.2.0-beta.8 does in the same case.
 */
import { TFile, TFolder, getFrontMatterInfo } from 'obsidian'
import { parse, stringify } from 'yaml'
import { AiTaskManager, type AiTaskManagerDeps } from '@/features/ai-task/services/AiTaskManager'
import { openProjectInstructionsEditor } from '@/features/project/instructions/openProjectInstructionsEditor'
import { ProjectEditModal } from '@/features/project/instructions/ui/ProjectEditModal'

jest.mock('obsidian', () => ({
  ...jest.requireActual('obsidian'),
  FileSystemAdapter: class {},
  Scope: class {
    escape?: () => boolean
    register(_modifiers: string[], key: string, run: () => boolean) {
      if (key === 'Escape') this.escape = run
    }
  },
}))
jest.mock('@/features/ai-task/services/detectAgentCli', () => ({
  createAgentCliDetector: () => ({ detect: async () => true }),
}))
jest.mock('@/features/goal/createWithAi', () => ({
  ...jest.requireActual('@/features/goal/createWithAi'),
  offersCreateWithAi: jest.fn(() => true),
  projectSessionUnavailableReason: jest.fn(() => null),
}))

const PROJECT = 'Projects/講座.md'
const TASK = 'Tasks/Draft.md'
const SUBTASK = 'Tasks/第1回.md'
const OTHER = 'Tasks/別件.md'
const GOAL = 'Goals/Alpha.md'
const ROOM = 'TaskChute/AI/Projects/Custom/AGENTS.md'
const PROJECT_ROOM = 'TaskChute/AI/Projects/講座/AGENTS.md'

type Fields = Record<string, unknown>
type Folder = TFolder & { children: TFile[] }

const settle = async () => {
  for (let turn = 0; turn < 6; turn += 1) await new Promise(resolve => setTimeout(resolve, 0))
}

/** Properties as Obsidian writes them. */
const yaml = (fields: Fields) => stringify(fields, { lineWidth: 0 })

/** A note: its properties, as YAML lines, above its body. */
const note = (properties: string, body: string) => (properties ? '---\n' + properties + '---\n' : '') + body

const managers: AiTaskManager[] = []

afterEach(() => {
  for (const manager of managers.splice(0)) manager.dispose()
  document.body.replaceChildren()
  jest.restoreAllMocks()
})

/** A vault of note texts. Its index reads the properties from the text, and a property write puts the whole block back. */
function world(notes: Record<string, string>, { goals = false, settings = {} }: { goals?: boolean; settings?: object } = {}) {
  const files = new Map<string, TFile>()
  const folders = new Map<string, Folder>()
  const texts = new Map<TFile, string>()
  const folderOf = (path: string) => path.slice(0, path.lastIndexOf('/'))
  const add = (path: string, text: string) => {
    const file = Object.assign(new TFile(), {
      path, basename: path.slice(path.lastIndexOf('/') + 1, -3), extension: 'md', stat: { mtime: 1, ctime: 1, size: 0 },
    })
    const folder = folders.get(folderOf(path)) ?? Object.assign(new TFolder(), { path: folderOf(path), children: [] as TFile[] })
    folders.set(folder.path, folder)
    folder.children.push(file)
    file.parent = folder
    files.set(path, file)
    texts.set(file, text)
    return file
  }
  for (const [path, text] of Object.entries(notes)) add(path, text)
  const text = (file: TFile) => {
    const found = texts.get(file)
    if (found === undefined) throw new Error('Not in the vault: ' + file.path)
    return found
  }
  const write = (file: TFile, next: string) => {
    texts.set(file, next)
    file.stat.mtime += 1
  }
  const properties = (file: TFile): Fields | undefined => {
    const info = getFrontMatterInfo(texts.get(file) ?? '')
    return info.exists ? (parse(info.frontmatter) as Fields | null) ?? {} : undefined
  }
  const body = (file: TFile) => text(file).slice(getFrontMatterInfo(text(file)).contentStart)
  // Like Obsidian, in any letter case and with or without `.md`: an explicit relative path,
  // then a path from the vault root, then the note of that name nearest the source.
  const resolve = (linkpath: string, source: string): TFile | null => {
    const name = linkpath.replace(/\.md$/i, '').toLowerCase()
    const at = (path: string) => [...files.values()].find(file => file.path.toLowerCase() === path + '.md')
    if (/^\.{1,2}\//.test(name)) {
      const parts = folderOf(source).toLowerCase().split('/')
      for (const part of name.split('/')) {
        if (part === '..') parts.pop()
        else if (part !== '.') parts.push(part)
      }
      return at(parts.join('/')) ?? null
    }
    const named = [...files.values()].filter(file => file.basename.toLowerCase() === name)
    return at(name) ?? named.find(file => folderOf(file.path) === folderOf(source)) ?? named[0] ?? null
  }
  const app = {
    keymap: { pushScope: jest.fn(), popScope: jest.fn() },
    workspace: { getLeavesOfType: () => [{ view: {} }] },
    vault: {
      getAbstractFileByPath: (path: string) => files.get(path) ?? folders.get(path) ?? null,
      read: jest.fn(async (file: TFile) => text(file)),
      cachedRead: jest.fn(async (file: TFile) => text(file)),
      process: jest.fn(async (file: TFile, edit: (current: string) => string) => {
        write(file, edit(text(file)))
      }),
      // Only AI rooms are moved as folders.
      rename: jest.fn(async (folder: Folder, target: string) => {
        folders.delete(folder.path)
        for (const child of folder.children) {
          files.delete(child.path)
          child.path = target + child.path.slice(folder.path.length)
          files.set(child.path, child)
        }
        folder.path = target
        folders.set(target, folder)
      }),
      adapter: { exists: async (path: string) => path.endsWith('inbox'), list: async () => ({ files: [], folders: [] }) },
    },
    metadataCache: {
      getFileCache: (file: TFile) => ({ frontmatter: properties(file) }),
      getFirstLinkpathDest: resolve,
      fileToLinktext: (file: TFile) =>
        [...files.values()].some(other => other !== file && other.basename === file.basename)
          ? file.path.replace(/\.md$/, '') : file.basename,
    },
    fileManager: {
      processFrontMatter: jest.fn(async (file: TFile, edit: (fields: Fields) => void) => {
        const fields = properties(file) ?? {}
        edit(fields)
        write(file, '---\n' + yaml(fields) + '---\n' + body(file))
      }),
      renameFile: jest.fn(async (file: TFile, target: string) => {
        files.delete(file.path)
        file.path = target
        file.basename = target.slice(target.lastIndexOf('/') + 1, -3)
        files.set(target, file)
      }),
    },
  }
  const dispatch = jest.fn<object, [request: { host: string }, callbacks: unknown]>(() =>
    ({ pid: 1, sessionId: 'fake', write: jest.fn(), stop: jest.fn(), forceKill: jest.fn() }))
  const locate = jest.fn(async () => '/fake/agy')
  const manager = new AiTaskManager({
    app, dispatchers: {}, binaryLocator: { resolve: locate },
    terminal: { isSupported: () => true, makeTempFilePath: () => '/fake/log', dispatcher: { start: dispatch }, readAndDeleteFile: async () => '' },
    logWriter: { writeRunLog: async () => '', pruneOldLogs: async () => undefined },
  } as unknown as AiTaskManagerDeps)
  managers.push(manager)
  const plugin = {
    app, aiTaskManager: manager,
    settings: {
      aiTaskEnabled: true, aiTaskEnabledHosts: ['antigravity'],
      ...(goals ? { goalFeatureEnabled: true, goalsFolder: 'Goals' } : {}), ...settings,
    },
    pathManager: {
      getTaskFolderPath: () => 'Tasks', getProjectFolderPath: () => 'Projects', getAiLogsPath: () => '', getAiLogsMonthPath: () => '',
    },
    licenseManager: { isActive: () => true },
    register: (stop: () => void) => stop(),
  }
  return {
    app, plugin, add, text, write, properties, dispatch, locate,
    file: (path: string) => files.get(path)!,
    exists: (path: string) => files.has(path),
    /** Another note takes the place of `file`, with the same text. */
    replace: (file: TFile) => {
      const copy = add(file.path, text(file))
      copy.stat.mtime = file.stat.mtime
    },
    /**
     * What Obsidian does once a note was renamed: each link to it in `source`
     * is written again, with the new path and, when its text was the note's
     * name, the new name. A link in the body changes in place; one in a
     * property goes through the YAML writer, which puts the whole block back.
     */
    follow: (source: TFile, from: string, to: string) => {
      const start = getFrontMatterInfo(text(source)).contentStart
      const fields = properties(source)
      const followed = fields && JSON.parse(JSON.stringify(fields).split(from).join(to)) as Fields
      const head = followed && JSON.stringify(followed) !== JSON.stringify(fields) ? '---\n' + yaml(followed) + '---\n' : text(source).slice(0, start)
      write(source, head + body(source).split(from).join(to))
    },
  }
}

type World = ReturnType<typeof world>

/** Runs `then` each time the mocked vault call has finished. */
function after<M extends jest.Mock<Promise<unknown>>>(call: M, then: (...args: Parameters<M>) => void) {
  const real = call.getMockImplementation()!
  call.mockImplementation(async (...args: Parameters<M>) => {
    const result = await real(...args)
    then(...args)
    return result
  })
}

/** Runs `first` each time the mocked vault call begins. */
function before<M extends jest.Mock<Promise<unknown>>>(call: M, first: (...args: Parameters<M>) => void) {
  const real = call.getMockImplementation()!
  call.mockImplementation(async (...args: Parameters<M>) => {
    first(...args)
    return real(...args)
  })
}

async function openEditor(w: World) {
  const opened = jest.spyOn(ProjectEditModal.prototype, 'openWithFocus')
  await openProjectInstructionsEditor(w.plugin as never, w.file(PROJECT))
  const modal = opened.mock.instances[0] as unknown as ProjectEditModal
  const rows = Array.from(modal.contentEl.querySelectorAll<HTMLInputElement>('.project-edit-tasks__name'))
  const names = new Map(rows.map(row => [row.value, row]))
  const title = modal.contentEl.querySelector<HTMLInputElement>('.project-edit-title')!
  const draft = modal.contentEl.querySelector<HTMLTextAreaElement>('.project-instructions-input')!
  const click = (selector: string) => document.querySelector<HTMLButtonElement>(selector)?.click()
  const openPicker = async () => {
    modal.contentEl.querySelector<HTMLButtonElement>('.project-edit-ai')!.click()
    await settle()
  }
  return {
    title, draft, openPicker,
    /** The row that was shown as `shown`. */
    name: (shown: string) => names.get(shown)!,
    rename: (shown: string, to: string) => { names.get(shown)!.value = to },
    /** Takes the task shown as `shown` out of the project. */
    remove: (shown: string) => {
      names.get(shown)!.closest('.project-edit-tasks__item')!.querySelector<HTMLElement>('.project-edit-tasks__remove')!.click()
    },
    renameProject: (to: string) => { title.value = to },
    /** Types `text` above the instructions as the dialog shows them. */
    typeAbove: (text: string) => { draft.value = text + draft.value },
    /**
     * "Brainstorm with AI", on the one AI this vault offers. 3.2.0-beta.8 saved
     * right away, without the window: the same cases run there with no row to click.
     */
    brainstorm: async (effort?: string) => {
      await openPicker()
      if (effort) {
        click('[data-ai-effort="antigravity"]')
        click('[data-effort="' + effort + '"]')
      }
      click('[data-ai-start="antigravity"]')
      await settle()
    },
    save: async () => {
      modal.contentEl.querySelector<HTMLButtonElement>('.modal-button-container .create')!.click()
      await settle()
    },
    isOpen: () => draft.isConnected,
  }
}

/** A project with a task, a subtask of it, and a task outside the project. */
function projectNotes(extra: Record<string, string> = {}): Record<string, string> {
  return {
    [PROJECT]: note(yaml({ title: '講座', status: 'in-progress' }), 'Plan\n'),
    [TASK]: note(yaml({ title: 'Draft', project: '[[講座]]' }), 'Draft body\n'),
    [SUBTASK]: note(yaml({ title: '第1回', project: '[[講座]]', parent_task: '[[Draft]]', tags: ['a', 'b'] }), 'Child body\n'),
    [OTHER]: 'Other body\n',
    ...extra,
  }
}

const ways = ['Brainstorm', 'Save'] as const
type Way = typeof ways[number]
type Editor = Awaited<ReturnType<typeof openEditor>>

const finish = (editor: Editor, how: Way) => (how === 'Save' ? editor.save() : editor.brainstorm())
const sent = (how: Way) => (how === 'Save' ? 0 : 1)

describe('a subtask taken out of the project keeps a link to its parent, renamed along with the project', () => {
  const kept: Record<string, { fields: Fields; body: string }> = {
    'in its body': { fields: {}, body: 'See [[Draft]]\n' },
    'in a list property': { fields: { related: ['[[Draft]]'] }, body: 'Notes\n' },
  }
  const moments = ['once the parent has moved', 'once the parent has its title']
  const cases = Object.keys(kept).flatMap(where => moments.flatMap(when => ways.map(how => [where, when, how] as const)))

  test.each(cases)('the link %s follows %s (%s)', async (where, when, how) => {
    const { fields, body } = kept[where]
    const w = world(projectNotes({
      [SUBTASK]: note(yaml({ title: '第1回', project: '[[講座]]', parent_task: '[[Draft]]', ...fields }), body),
    }))
    const editor = await openEditor(w)
    const [project, parent, child] = [w.file(PROJECT), w.file(TASK), w.file(SUBTASK)]
    editor.remove('第1回')
    editor.rename('Draft', 'Parent')
    editor.renameProject('New')
    const follow = () => w.follow(child, '[[Draft]]', '[[Parent]]')
    after(w.app.fileManager.renameFile, file => {
      if (file === parent && when === 'once the parent has moved') follow()
      if (file === project) w.follow(parent, '[[講座]]', '[[New]]')
    })
    after(w.app.fileManager.processFrontMatter, file => {
      if (file === parent && when === 'once the parent has its title') follow()
    })
    await finish(editor, how)
    expect(editor.isOpen()).toBe(false)
    expect(project.path).toBe('Projects/New.md')
    expect(w.properties(project)).toEqual({ title: 'New', status: 'in-progress' })
    expect(parent.path).toBe('Tasks/Parent.md')
    expect(w.properties(parent)).toEqual({ title: 'Parent', project: '[[New]]' })
    expect(child.path).toBe(SUBTASK)
    expect(w.properties(child)).toEqual({ title: '第1回', ...(where === 'in a list property' ? { related: ['[[Parent]]'] } : {}) })
    expect(w.text(child)).toContain('[[Parent]]')
    expect(w.dispatch).toHaveBeenCalledTimes(sent(how))
  })
})

describe('a link to a renamed task that Obsidian writes again', () => {
  const rewrites: [what: string, name: string, was: string, now: string][] = [
    ['a property', 'Script', 'related: "[[Draft]]"\n---\nNotes\n', 'related: "[[Script]]"\n---\nNotes\n'],
    ['a Markdown link', 'Script', '---\n[draft](Draft.md)\n', '---\n[draft](Script.md)\n'],
    ['a Markdown link to a name with a space and parentheses', 'Script (2)', '---\n[draft](Draft.md)\n', '---\n[draft](Script%20(2).md)\n'],
    ['a Markdown link to a name with parentheses inside parentheses', 'Script(Part(1))',
      '---\n[notes](Draft.md)\n', '---\n[notes](Script(Part(1)).md)\n'],
  ]

  test.each(rewrites.flatMap(([what, name, was, now]) => ways.map(how => [what, name, how, was, now] as const)))(
    '%s, renamed to "%s" (%s)', async (_what, name, how, was, now) => {
      const w = world(projectNotes({ [PROJECT]: '---\nstatus: in-progress\n' + was }))
      const editor = await openEditor(w)
      const [project, task] = [w.file(PROJECT), w.file(TASK)]
      editor.rename('Draft', name)
      after(w.app.fileManager.renameFile, file => {
        if (file === task) w.write(project, '---\nstatus: in-progress\n' + now)
      })
      await finish(editor, how)
      expect(editor.isOpen()).toBe(false)
      expect(task.path).toBe('Tasks/' + name + '.md')
      expect(w.properties(task)).toEqual({ title: name, project: '[[講座]]' })
      expect(w.text(project)).toBe('---\nstatus: in-progress\n' + now)
      expect(w.dispatch).toHaveBeenCalledTimes(sent(how))
    },
  )
})

describe('a subtask renamed along with its parent, whose parent link Obsidian writes again', () => {
  async function renamed(rows: 2 | 3) {
    const w = world(projectNotes(rows === 3 ? { [OTHER]: note(yaml({ project: '[[講座]]' }), 'Other body\n') } : {}))
    const editor = await openEditor(w)
    editor.rename('Draft', 'Parent')
    editor.rename('第1回', 'Child')
    if (rows === 3) editor.rename('別件', 'Third')
    const child = w.file(SUBTASK)
    let followed = false
    const follow = () => {
      if (followed) return
      followed = true
      w.follow(child, '[[Draft]]', '[[Parent]]')
    }
    return { w, editor, child, parent: w.file(TASK), follow, followed: () => followed }
  }
  const saved = { title: 'Child', project: '[[講座]]', parent_task: '[[Parent]]', tags: ['a', 'b'] }

  test.each(ways)('right after the parent moved (%s)', async how => {
    const { w, editor, child, parent, follow } = await renamed(2)
    after(w.app.fileManager.renameFile, file => {
      if (file === parent) follow()
    })
    await finish(editor, how)
    expect(editor.isOpen()).toBe(false)
    expect(child.path).toBe('Tasks/Child.md')
    expect(w.properties(child)).toEqual(saved)
    expect(w.dispatch).toHaveBeenCalledTimes(sent(how))
  })

  test.each(ways)('right before the subtask\'s title is written (%s)', async how => {
    const { w, editor, child, follow, followed } = await renamed(2)
    before(w.app.fileManager.processFrontMatter, file => {
      if (file === child) follow()
    })
    await finish(editor, how)
    expect(followed()).toBe(true)
    expect(editor.isOpen()).toBe(false)
    expect(child.path).toBe('Tasks/Child.md')
    expect(w.properties(child)).toEqual(saved)
    expect(w.properties(w.file('Tasks/Parent.md'))).toEqual({ title: 'Parent', project: '[[講座]]' })
    expect(w.dispatch).toHaveBeenCalledTimes(sent(how))
  })

  test.each(ways)('once the subtask has its title, while the next row is renamed (%s)', async how => {
    const { w, editor, child, follow, followed } = await renamed(3)
    const third = w.file(OTHER)
    before(w.app.fileManager.renameFile, file => {
      if (file === third) follow()
    })
    await finish(editor, how)
    expect(followed()).toBe(true)
    expect(editor.isOpen()).toBe(false)
    expect(w.properties(child)).toEqual(saved)
    expect(third.path).toBe('Tasks/Third.md')
    expect(w.dispatch).toHaveBeenCalledTimes(sent(how))
  })

  test('while the AI is located, once everything was saved', async () => {
    const { w, editor, child, follow } = await renamed(2)
    w.locate.mockImplementationOnce(async () => {
      follow()
      return '/fake/agy'
    })
    await editor.brainstorm()
    expect(editor.isOpen()).toBe(false)
    expect(child.path).toBe('Tasks/Child.md')
    expect(w.properties(child)).toEqual(saved)
    expect(w.dispatch).toHaveBeenCalledTimes(1)
  })
})

describe('a project renamed along with a task, whose link to the task Obsidian writes again', () => {
  async function renamed(withRoom: boolean) {
    const room = withRoom ? { ai_instructions: '[[TaskChute/AI/Projects/講座/AGENTS]]' } : {}
    const w = world(projectNotes({
      [PROJECT]: note(yaml({ title: '講座', status: 'in-progress', ...room }), 'See [[Draft]]\n'),
      ...(withRoom ? { [PROJECT_ROOM]: 'Rules\n' } : {}),
    }))
    const editor = await openEditor(w)
    editor.rename('Draft', 'Script')
    editor.renameProject('New')
    const project = w.file(PROJECT)
    after(w.app.fileManager.renameFile, file => {
      if (file !== project) return
      for (const path of ['Tasks/Script.md', SUBTASK]) w.follow(w.file(path), '[[講座]]', '[[New]]')
    })
    return { w, editor, project }
  }
  const rooms = ['without an AI room', 'with an AI room']

  test.each(rooms.flatMap(room => ways.map(how => [room, how] as const)))(
    'right before the project\'s next property is written, %s (%s)', async (room, how) => {
      const { w, editor, project } = await renamed(room === 'with an AI room')
      let moved = false
      after(w.app.fileManager.renameFile, file => {
        if (file === project) moved = true
      })
      let followed = false
      before(w.app.fileManager.processFrontMatter, file => {
        if (!moved || followed || file !== project) return
        followed = true
        w.follow(project, '[[Draft]]', '[[Script]]')
      })
      await finish(editor, how)
      expect(followed).toBe(true)
      expect(editor.isOpen()).toBe(false)
      expect(project.path).toBe('Projects/New.md')
      expect(w.properties(project)).toEqual({
        title: 'New', status: 'in-progress',
        ...(room === 'with an AI room' ? { ai_instructions: '[[TaskChute/AI/Projects/New/AGENTS]]' } : {}),
      })
      expect(w.text(project)).toContain('See [[Script]]')
      expect(w.exists('TaskChute/AI/Projects/New/AGENTS.md')).toBe(room === 'with an AI room')
      expect(w.properties(w.file(SUBTASK))).toMatchObject({ project: '[[New]]' })
      expect(w.dispatch).toHaveBeenCalledTimes(sent(how))
    },
  )
})

// LEV-514 held a save to the notes as the dialog read them, and was taken out of this
// dialog again. These are 3.2.0-beta.8's own results, kept for whoever builds that check anew.
describe('what someone else writes during the save does not stop it', () => {
  const changes: Record<string, (w: World, project: TFile, task: TFile) => void> = {
    'the link pointed at another note': (w, project) => w.follow(project, 'Draft', '別件'),
    'text added to the project': (w, project) => w.write(project, w.text(project).replace('Draft', 'Script') + 'Added elsewhere\n'),
    'a property of the project changed': (w, project) =>
      w.write(project, w.text(project).replace('Draft', 'Script').replace('status: in-progress', 'status: done')),
    'text added to the renamed task': (w, _project, task) => w.write(task, w.text(task) + 'Added elsewhere\n'),
  }

  test.each(Object.keys(changes).flatMap(change => ways.map(how => [change, how] as const)))('%s (%s)', async (change, how) => {
    const w = world(projectNotes({ [PROJECT]: note('status: in-progress\n', 'See [[Draft]]\n') }))
    const editor = await openEditor(w)
    const [project, task] = [w.file(PROJECT), w.file(TASK)]
    editor.rename('Draft', 'Script')
    let seen = ''
    after(w.app.fileManager.renameFile, file => {
      if (file !== task) return
      changes[change](w, project, task)
      seen = w.text(project)
    })
    await finish(editor, how)
    expect(editor.isOpen()).toBe(false)
    expect(task.path).toBe('Tasks/Script.md')
    expect(w.properties(task)).toEqual({ title: 'Script', project: '[[講座]]' })
    expect(w.text(task).includes('Added elsewhere')).toBe(change === 'text added to the renamed task')
    expect(w.text(project)).toBe(seen)
    expect(w.dispatch).toHaveBeenCalledTimes(sent(how))
  })

  test.each(ways)('a title given to the renamed task elsewhere, before the move returned, is written over (%s)', async how => {
    const w = world(projectNotes())
    const editor = await openEditor(w)
    const task = w.file(TASK)
    editor.rename('Draft', 'Parent')
    after(w.app.fileManager.renameFile, file => {
      if (file === task) w.write(task, w.text(task).replace('title: Draft', 'title: External'))
    })
    await finish(editor, how)
    expect(editor.isOpen()).toBe(false)
    expect(w.properties(task)).toEqual({ title: 'Parent', project: '[[講座]]' })
    expect(w.dispatch).toHaveBeenCalledTimes(sent(how))
  })

  test.each(['the project', 'the instructions', 'the goal', 'a renamed task'])(
    '%s changed while the AI is located, and the brainstorm starts on it as it is', async where => {
      const project = { status: 'todo', ai_instructions: '[[TaskChute/AI/Projects/Custom/AGENTS]]', goal: '[[Alpha]]' }
      const w = world(projectNotes({ [PROJECT]: note(yaml(project), 'Plan\n'), [ROOM]: 'Rules\n', [GOAL]: 'Purpose\n' }), { goals: true })
      const editor = await openEditor(w)
      editor.rename('Draft', 'Script')
      const changed = () =>
        w.file(where === 'the project' ? PROJECT : where === 'the instructions' ? ROOM : where === 'the goal' ? GOAL : 'Tasks/Script.md')
      w.locate.mockImplementationOnce(async () => {
        w.write(changed(), w.text(changed()) + 'Added elsewhere\n')
        return '/fake/agy'
      })
      await editor.brainstorm()
      expect(editor.isOpen()).toBe(false)
      expect(w.locate).toHaveBeenCalledTimes(1)
      expect(w.dispatch).toHaveBeenCalledTimes(1)
      expect(w.text(changed())).toContain('Added elsewhere\n')
      // A project not started yet is marked in progress once its brainstorm has begun.
      expect(w.properties(w.file(PROJECT))).toMatchObject({ status: 'in-progress' })
    },
  )
})

describe('the window that picks the AI', () => {
  const neon = { aiTaskAgentDefaults: { antigravity: { modelId: 'gemini-4-neon', effort: 'high' } } }

  test('the brainstorm starts on the AI and model picked, with the effort picked for this run only', async () => {
    const w = world(projectNotes(), { settings: neon })
    const editor = await openEditor(w)
    editor.rename('Draft', 'Script')
    await editor.brainstorm('low')
    expect(editor.isOpen()).toBe(false)
    expect(w.file('Tasks/Script.md')).toBeDefined()
    expect(w.dispatch).toHaveBeenCalledTimes(1)
    expect(w.dispatch.mock.calls[0][0]).toMatchObject({
      host: 'antigravity', extraArgs: ['--mode', 'auto', '--model=gemini-4-neon', '--effort', 'low'],
    })
    expect(w.plugin.settings).toMatchObject(neon)
  })

  test.each(['Escape', 'a click outside it'])('%s closes the window alone: nothing is saved, and what was typed stays', async route => {
    const project = { title: '講座', status: 'in-progress', ai_instructions: '[[TaskChute/AI/Projects/Custom/AGENTS]]' }
    const w = world(projectNotes({ [PROJECT]: note(yaml(project), 'Plan\n'), [ROOM]: 'Rules\n' }))
    const editor = await openEditor(w)
    const notes = [PROJECT, TASK, SUBTASK, ROOM].map(path => w.file(path))
    const before = notes.map(w.text)
    editor.rename('Draft', 'Script')
    editor.renameProject('New')
    editor.typeAbove('Typed first. ')
    await editor.openPicker()
    expect(document.querySelector('.ai-launch-picker')).not.toBeNull()
    if (route === 'Escape') document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    else {
      const shield = document.querySelector<HTMLElement>('.ai-launch-picker-shield')!
      for (const type of ['mousedown', 'click']) shield.dispatchEvent(new MouseEvent(type, { bubbles: true }))
    }
    await settle()
    expect(document.querySelector('.ai-launch-picker')).toBeNull()
    expect(editor.isOpen()).toBe(true)
    expect(editor.title.value).toBe('New')
    expect(editor.draft.value).toBe('Typed first. Rules')
    expect(editor.name('Draft').value).toBe('Script')
    expect(notes.map(w.text)).toEqual(before)
    expect(w.app.fileManager.renameFile).not.toHaveBeenCalled()
    expect(w.app.fileManager.processFrontMatter).not.toHaveBeenCalled()
    expect(w.app.vault.process).not.toHaveBeenCalled()
    expect(w.dispatch).not.toHaveBeenCalled()
    await editor.brainstorm()
    expect(editor.isOpen()).toBe(false)
    expect(w.file('Projects/New.md')).toBeDefined()
    expect(w.file('Tasks/Script.md')).toBeDefined()
    expect(w.text(w.file(ROOM))).toBe('Typed first. Rules\n')
    expect(w.dispatch).toHaveBeenCalledTimes(1)
  })
})
