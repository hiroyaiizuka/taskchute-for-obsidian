/**
 * The project's "Edit" dialog renames notes, and Obsidian then rewrites the
 * links to them: in any property or in the body, in whichever link format the
 * vault uses, before or after the dialog writes a renamed note's `title`. The
 * dialog takes those rewrites and its own writes for its own, and nothing else.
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
function world(notes: Record<string, string>, goals = false) {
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
      adapter: { exists: async (path: string) => path.endsWith('inbox') },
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
    settings: { aiTaskEnabled: true, aiTaskEnabledHosts: ['antigravity'], ...(goals ? { goalFeatureEnabled: true, goalsFolder: 'Goals' } : {}) },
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
  const draft = modal.contentEl.querySelector<HTMLTextAreaElement>('.project-instructions-input')!
  return {
    /** Names the row that was shown as `shown`. */
    rename: (shown: string, to: string) => { names.get(shown)!.value = to },
    renameProject: (to: string) => { modal.contentEl.querySelector<HTMLInputElement>('.project-edit-title')!.value = to },
    /** Types `text` above the instructions as the dialog shows them. */
    typeAbove: (text: string) => { draft.value = text + draft.value },
    /** "Brainstorm with AI", on the one AI this vault offers. */
    brainstorm: async () => {
      modal.contentEl.querySelector<HTMLButtonElement>('.project-edit-ai')!.click()
      await settle()
      document.querySelector<HTMLButtonElement>('[data-ai-start="antigravity"]')?.click()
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

/** Properties as a person types them. Obsidian's YAML writer puts them back another way. */
const TYPED_SUBTASK = "title: '第1回'\nproject: \"[[講座]]\"\nparent_task: \"[[Draft]]\"\ntags: [a, b]\n"
const TYPED = 'only its parent link, among properties typed by hand'

/** The ways a note can point at `Tasks/<name>.md`; `up` leads from its folder to the vault root. */
const LINKS: Record<string, (name: string, up: string) => { properties: string; body: string }> = {
  'a property': name => ({ properties: 'related: "[[' + name + ']]"\n', body: 'Notes\n' }),
  'a list property': name => ({ properties: 'related:\n  - "[[' + name + ']]"\n  - "[[別件]]"\n', body: 'Notes\n' }),
  'a wikilink': name => ({ properties: '', body: 'See [[' + name + ']] and ![[' + name + '#Intro|shown]]\n' }),
  'a shortest-path Markdown link': name => ({ properties: '', body: '[draft](' + name + '.md)\n' }),
  'a vault-path Markdown link': name => ({ properties: '', body: '[draft](Tasks/' + name + '.md#Intro)\n' }),
  'a relative Markdown link': (name, up) => ({ properties: '', body: '[draft](' + up + 'Tasks/' + name + '.md)\n' }),
  'a Markdown link in angle brackets': name => ({ properties: '', body: '[draft](<Tasks/' + name + '.md> "notes")\n' }),
  'a Markdown link named after the note': name => ({
    properties: '', body: '[' + name + '](' + name + '.md) and ![' + name + '](Tasks/' + name + '.md#Intro)\n',
  }),
  'a Markdown link named by its path': name => ({ properties: '', body: '[Tasks/' + name + '](Tasks/' + name + '.md)\n' }),
  'a wikilink with its path and name': name => ({
    properties: 'related: "[[Tasks/' + name + '|' + name + ']]"\n',
    body: '[[Tasks/' + name + '|' + name + ']] and in a table [[Tasks/' + name + '\\|shown]]\n',
  }),
  'several links': (name, up) => ({
    properties: 'related:\n  - "[[' + name + '|shown]]"\n  - "[[別件]]"\nsource: "[[' + name + ']]"\n',
    body: '[[' + name + ']] [a](' + name + '.md) [b](Tasks/' + name + '.md) [c](' + up + 'Tasks/' + name + '.md#Intro) [[別件]] [web](https://example.com/notes.md)\n',
  }),
  'only its parent link': () => ({ properties: '', body: 'Notes\n' }),
  [TYPED]: () => ({ properties: '', body: 'Notes\n' }),
}

/** Opens the dialog on a project whose `where` holds `link` to the task "Draft". */
async function linked(where: string, link: string) {
  const subject = where === 'the project' ? PROJECT : where === 'the instructions' ? ROOM : where === 'the goal' ? GOAL : SUBTASK
  const { properties, body } = LINKS[link]('Draft', '../'.repeat(subject.split('/').length - 1))
  const subtask = link === TYPED ? TYPED_SUBTASK : yaml({ title: '第1回', project: '[[講座]]', parent_task: '[[Draft]]', tags: ['a', 'b'] })
  const head = subject === SUBTASK ? subtask : subject === PROJECT ? 'status: in-progress\n' : ''
  const project = { status: 'in-progress', ai_instructions: '[[TaskChute/AI/Projects/Custom/AGENTS]]', goal: '[[Alpha]]' }
  const w = world(projectNotes({
    ...(subject === ROOM || subject === GOAL ? { [PROJECT]: note(yaml(project), 'Plan\n'), [ROOM]: 'Rules\n', [GOAL]: 'Purpose\n' } : {}),
    [subject]: note(head + properties, body),
  }), subject === GOAL)
  return { w, subject: w.file(subject), editor: await openEditor(w) }
}

describe('a link to a renamed task follows wherever it is written', () => {
  const places: [where: string, link: string][] = [
    ['the project', 'a property'], ['the project', 'a list property'], ['the project', 'a wikilink'],
    ['the project', 'a shortest-path Markdown link'], ['the project', 'a vault-path Markdown link'],
    ['the project', 'a relative Markdown link'], ['the project', 'a Markdown link in angle brackets'],
    ['the project', 'a Markdown link named after the note'], ['the project', 'a Markdown link named by its path'],
    ['the project', 'a wikilink with its path and name'], ['the project', 'several links'],
    ['the instructions', 'a property'], ['the instructions', 'a shortest-path Markdown link'],
    ['the instructions', 'a vault-path Markdown link'], ['the instructions', 'a Markdown link named after the note'],
    ['the instructions', 'several links'],
    ['the goal', 'a property'], ['the goal', 'a shortest-path Markdown link'],
    ['the goal', 'a Markdown link named after the note'], ['the goal', 'several links'],
  ]
  const both = (rows: string[][]) => rows.flatMap(row => [[...row, 'Brainstorm'], [...row, 'Save']])

  test.each(both(places))('%s with %s (%s)', async (where, link, how) => {
    const { w, subject, editor } = await linked(where, link)
    const task = w.file(TASK)
    editor.rename('Draft', 'Script')
    after(w.app.fileManager.renameFile, file => {
      if (file === task) w.follow(subject, 'Draft', 'Script')
    })
    if (how === 'Save') await editor.save()
    else await editor.brainstorm()
    expect(task.path).toBe('Tasks/Script.md')
    expect(w.properties(task)).toMatchObject({ title: 'Script' })
    expect(w.text(subject)).not.toContain('Draft')
    expect(editor.isOpen()).toBe(false)
    expect(w.dispatch).toHaveBeenCalledTimes(how === 'Save' ? 0 : 1)
    if (how !== 'Save') expect(w.dispatch.mock.calls[0][0]).toMatchObject({ host: 'antigravity' })
  })

  const kinds = [
    'only its parent link', TYPED, 'a property', 'a list property', 'a shortest-path Markdown link',
    'a vault-path Markdown link', 'a Markdown link named after the note', 'a wikilink with its path and name', 'several links',
  ]

  // The dialog writes a subtask only when that one is renamed too.
  test.each(both(kinds.map(link => [link])))('a subtask renamed after its parent, with %s (%s)', async (link, how) => {
    const { w, subject, editor } = await linked('a subtask', link)
    const task = w.file(TASK)
    editor.rename('Draft', 'Script')
    editor.rename('第1回', 'Lesson')
    after(w.app.fileManager.renameFile, file => {
      if (file === task) w.follow(subject, 'Draft', 'Script')
    })
    if (how === 'Save') await editor.save()
    else await editor.brainstorm()
    expect(subject.path).toBe('Tasks/Lesson.md')
    expect(w.properties(subject)).toMatchObject({ title: 'Lesson', project: '[[講座]]', parent_task: '[[Script]]', tags: ['a', 'b'] })
    expect(w.text(subject)).not.toContain('Draft')
    expect(w.properties(task)).toMatchObject({ title: 'Script' })
    expect(editor.isOpen()).toBe(false)
    expect(w.dispatch).toHaveBeenCalledTimes(how === 'Save' ? 0 : 1)
  })

  test.each(['Brainstorm', 'Save'])('a name with a space and parentheses in a Markdown link (%s)', async how => {
    const { w, subject, editor } = await linked('the project', 'a shortest-path Markdown link')
    const task = w.file(TASK)
    editor.rename('Draft', 'Script (2)')
    after(w.app.fileManager.renameFile, file => {
      if (file === task) w.follow(subject, 'Draft', 'Script%20(2)')
    })
    if (how === 'Save') await editor.save()
    else await editor.brainstorm()
    expect(task.path).toBe('Tasks/Script (2).md')
    expect(w.properties(task)).toMatchObject({ title: 'Script (2)' })
    expect(w.text(subject)).toContain('[draft](Script%20(2).md)')
    expect(editor.isOpen()).toBe(false)
    expect(w.dispatch).toHaveBeenCalledTimes(how === 'Save' ? 0 : 1)
  })

  // Each link as Obsidian 1.13 writes it again, with the vault set to the shortest path.
  const rewrites: [what: string, before: string, after: string][] = [
    ['links of every kind, in the vault\'s own format',
      '[draft](../Tasks/Draft.md) and [[Tasks/Draft#Intro|shown]] and [Draft](<../Tasks/Draft.md>)\n',
      '[draft](Script.md) and [[Script#Intro|shown]] and [Script](<Script.md>)\n'],
    ['a wikilink without a folder, or in a table, which keeps the old name',
      '[[Draft|Draft]] and [[Tasks/Draft\\|Draft]]\n', '[[Script|Draft]] and [[Script\\|Draft]]\n'],
    ['a name with spaces around it', '[ Draft ](Draft.md)\n', '[Script](Script.md)\n'],
    ['an empty alias', '[[Draft|]]\n', '[[Script]]\n'],
    ['a name left as it was', '[Draft](Draft.md) and [[Tasks/Draft|Draft]]\n', '[Draft](Script.md) and [[Script|Draft]]\n'],
    ['a relative path in another letter case and without `.md`', '[notes](../tasks/draft)\n', '[notes](Script.md)\n'],
    ['a title in single quotes, spaces inside the brackets, and brackets in the text',
      '[a [b] c]( Draft.md \'notes\' )\n', '[a [b] c]( Script.md \'notes\' )\n'],
  ]

  test.each(rewrites.flatMap(([what, was, now]) => [[what, 'Brainstorm', was, now], [what, 'Save', was, now]]))('%s (%s)', async (_what, how, was, now) => {
    const w = world(projectNotes({ [PROJECT]: note('status: in-progress\n', was) }))
    const editor = await openEditor(w)
    const [project, task] = [w.file(PROJECT), w.file(TASK)]
    editor.rename('Draft', 'Script')
    after(w.app.fileManager.renameFile, file => {
      if (file === task) w.write(project, note('status: in-progress\n', now))
    })
    if (how === 'Save') await editor.save()
    else await editor.brainstorm()
    expect(w.properties(task)).toMatchObject({ title: 'Script' })
    expect(w.text(project)).toBe(note('status: in-progress\n', now))
    expect(editor.isOpen()).toBe(false)
    expect(w.dispatch).toHaveBeenCalledTimes(how === 'Save' ? 0 : 1)
  })

  // Obsidian reads a link in the composed form of its letters, whichever form it was typed in.
  test.each(['Brainstorm', 'Save'])('a link typed in the decomposed form of its letters (%s)', async how => {
    const typed = note('status: in-progress\n', '[[' + 'ガイド'.normalize('NFD') + ']]\n')
    const w = world({ [PROJECT]: typed, 'Tasks/ガイド.md': note(yaml({ title: 'ガイド', project: '[[講座]]' }), 'Body\n') })
    const editor = await openEditor(w)
    const [project, task] = [w.file(PROJECT), w.file('Tasks/ガイド.md')]
    expect(w.text(project)).not.toContain('ガイド')
    editor.rename('ガイド', '案内')
    after(w.app.fileManager.renameFile, file => {
      if (file === task) w.write(project, note('status: in-progress\n', '[[案内]]\n'))
    })
    if (how === 'Save') await editor.save()
    else await editor.brainstorm()
    expect(w.properties(task)).toMatchObject({ title: '案内' })
    expect(editor.isOpen()).toBe(false)
    expect(w.dispatch).toHaveBeenCalledTimes(how === 'Save' ? 0 : 1)
  })

  test.each(['Brainstorm', 'Save'])('the links to two renamed tasks follow in one write (%s)', async how => {
    const w = world(projectNotes({
      [PROJECT]: note('status: in-progress\nrelated:\n  - "[[Draft]]"\n  - "[[第1回]]"\n', '[a](Draft.md) and [b](Tasks/第1回.md)\n'),
    }))
    const editor = await openEditor(w)
    const [project, parent, child] = [w.file(PROJECT), w.file(TASK), w.file(SUBTASK)]
    editor.rename('Draft', 'Parent')
    editor.rename('第1回', 'Child')
    after(w.app.fileManager.renameFile, file => {
      if (file === parent) w.follow(child, '[[Draft]]', '[[Parent]]')
      if (file !== child) return
      w.write(project, w.text(project).split('Draft').join('Parent').split('第1回').join('Child'))
    })
    if (how === 'Save') await editor.save()
    else await editor.brainstorm()
    expect(w.properties(project)).toMatchObject({ related: ['[[Parent]]', '[[Child]]'] })
    expect(w.text(project)).toContain('[a](Parent.md) and [b](Tasks/Child.md)')
    expect(w.properties(parent)).toMatchObject({ title: 'Parent' })
    expect(w.properties(child)).toMatchObject({ title: 'Child', parent_task: '[[Parent]]' })
    expect(editor.isOpen()).toBe(false)
    expect(w.dispatch).toHaveBeenCalledTimes(how === 'Save' ? 0 : 1)
  })
})

describe('a change that is not the link following the rename stops the save', () => {
  const changes: Record<string, (w: World, subject: TFile, task: TFile) => void> = {
    'another note of the new name': (w, subject) => {
      w.add('Projects/Script.md', 'Not the task\n')
      w.follow(subject, 'Draft', 'Script')
    },
    'a link to another note': (w, subject) => w.follow(subject, 'Draft', '別件'),
    'text added to the body': (w, subject) => w.write(subject, w.text(subject).replace('Draft', 'Script') + 'Added elsewhere\n'),
    'another property changed': (w, subject) =>
      w.write(subject, w.text(subject).replace('Draft', 'Script').replace('status: in-progress', 'status: done')),
    'a property added': (w, subject) =>
      w.write(subject, w.text(subject).replace('Draft', 'Script').replace('status: in-progress', 'status: in-progress\nreviewed: true')),
    'the properties typed another way': (w, subject) =>
      w.write(subject, w.text(subject).replace('Draft', 'Script').replace('status: in-progress', "status: 'in-progress'")),
    'the note replaced': (w, subject) => {
      w.follow(subject, 'Draft', 'Script')
      w.replace(subject)
    },
    'the renamed task replaced': (w, subject, task) => {
      w.follow(subject, 'Draft', 'Script')
      w.replace(task)
    },
  }
  const cases = Object.keys(changes)
    .flatMap(change => [[change, 'a property'], [change, 'a shortest-path Markdown link']])
    // A property that follows goes through the YAML writer, which may put the others back another way.
    .filter(([change, link]) => change !== 'the properties typed another way' || link !== 'a property')

  test.each(cases)('%s, linked by %s', async (change, link) => {
    const { w, subject, editor } = await linked('the project', link)
    const task = w.file(TASK)
    editor.rename('Draft', 'Script')
    after(w.app.fileManager.renameFile, file => {
      if (file === task) changes[change](w, subject, task)
    })
    await editor.brainstorm()
    expect(editor.isOpen()).toBe(true)
    const seen = w.text(subject)
    await editor.brainstorm()
    await editor.save()
    expect(editor.isOpen()).toBe(true)
    expect(w.dispatch).not.toHaveBeenCalled()
    expect(w.text(subject)).toBe(seen)
    expect(w.properties(task)).toMatchObject({ title: 'Draft' })
  })
})

describe('a link rewritten as Obsidian would not', () => {
  test.each([
    ['its text renamed to something else', '[Draft](Draft.md)\n', '[Other](Script.md)\n'],
    ['text that was not the name renamed', '[draft](Draft.md)\n', '[Script](Script.md)\n'],
    ['its heading changed', '[[Draft#Intro|shown]]\n', '[[Script#Outro|shown]]\n'],
    ['its tooltip changed', '[draft](Draft.md "old")\n', '[draft](Script.md "new")\n'],
    ['a name added', '[[Draft]]\n', '[[Script|Draft]]\n'],
    ['made another kind of link', '[[Draft]]\n', '[Draft](Script.md)\n'],
  ])('%s', async (_change, before, rewritten) => {
    const w = world(projectNotes({ [PROJECT]: note('status: in-progress\n', before) }))
    const editor = await openEditor(w)
    const [project, task] = [w.file(PROJECT), w.file(TASK)]
    editor.rename('Draft', 'Script')
    after(w.app.fileManager.renameFile, file => {
      if (file === task) w.write(project, note('status: in-progress\n', rewritten))
    })
    await editor.brainstorm()
    await editor.brainstorm()
    await editor.save()
    expect(editor.isOpen()).toBe(true)
    expect(w.dispatch).not.toHaveBeenCalled()
    expect(w.text(project)).toBe(note('status: in-progress\n', rewritten))
    expect(w.properties(task)).toMatchObject({ title: 'Draft' })
  })
})

describe('a subtask whose title was saved before its parent link followed', () => {
  async function renamed(rows: 2 | 3, titled = true) {
    const w = world(projectNotes({
      ...(titled ? {} : { [SUBTASK]: note(yaml({ project: '[[講座]]', parent_task: '[[Draft]]' }), 'Child body\n') }),
      ...(rows === 3 ? { [OTHER]: note(yaml({ project: '[[講座]]' }), 'Other body\n') } : {}),
    }))
    const editor = await openEditor(w)
    editor.rename('Draft', 'Parent')
    editor.rename('第1回', 'Child')
    if (rows === 3) editor.rename('別件', 'Third')
    const child = w.file(SUBTASK)
    return { w, editor, child, parent: w.file(TASK), follow: () => w.follow(child, '[[Draft]]', '[[Parent]]') }
  }

  /** The link follows while the AI is located, once everything was saved. */
  const followOnLaunch = ({ w, follow }: Awaited<ReturnType<typeof renamed>>, also?: () => void) =>
    w.locate.mockImplementationOnce(async () => {
      follow()
      also?.()
      return '/fake/agy'
    })

  test.each(['the same names', 'a correction', 'a correction saved without AI'])(
    'the link follows while the AI is located, and %s goes through', async next => {
      const h = await renamed(2)
      const { w, editor, child } = h
      followOnLaunch(h)
      await editor.brainstorm()
      expect(w.dispatch).not.toHaveBeenCalled()
      expect(editor.isOpen()).toBe(true)
      expect(child.path).toBe('Tasks/Child.md')
      expect(w.properties(child)).toMatchObject({ title: 'Child', parent_task: '[[Parent]]' })
      const name = next === 'the same names' ? 'Child' : 'Correction'
      editor.rename('第1回', name)
      if (next === 'a correction saved without AI') await editor.save()
      else await editor.brainstorm()
      expect(editor.isOpen()).toBe(false)
      expect(child.path).toBe('Tasks/' + name + '.md')
      expect(w.properties(child)).toEqual({ title: name, project: '[[講座]]', parent_task: '[[Parent]]', tags: ['a', 'b'] })
      expect(w.text(child)).toContain('Child body')
      expect(w.dispatch).toHaveBeenCalledTimes(next === 'a correction saved without AI' ? 0 : 1)
    },
  )

  test.each(['Brainstorm', 'Save'])('the link follows while the next row is prepared (%s)', async how => {
    const { w, editor, child, follow } = await renamed(3)
    let titled = false
    after(w.app.fileManager.processFrontMatter, file => {
      if (file === child) titled = true
    })
    let followed = false
    before(w.app.vault.read, file => {
      if (!titled || followed || file !== w.file(PROJECT)) return
      followed = true
      follow()
    })
    if (how === 'Save') await editor.save()
    else await editor.brainstorm()
    expect(followed).toBe(true)
    expect(editor.isOpen()).toBe(false)
    expect(w.properties(child)).toMatchObject({ title: 'Child', parent_task: '[[Parent]]' })
    expect(w.exists('Tasks/Third.md')).toBe(true)
    expect(w.dispatch).toHaveBeenCalledTimes(how === 'Save' ? 0 : 1)
  })

  test('the link follows after a later row made the dialog read the subtask again', async () => {
    const h = await renamed(3)
    const { w, editor, child } = h
    followOnLaunch(h)
    await editor.brainstorm()
    expect(w.dispatch).not.toHaveBeenCalled()
    expect(editor.isOpen()).toBe(true)
    await editor.brainstorm()
    expect(editor.isOpen()).toBe(false)
    expect(w.properties(child)).toMatchObject({ title: 'Child', parent_task: '[[Parent]]' })
    expect(w.dispatch).toHaveBeenCalledTimes(1)
  })

  test('the link follows right after the parent moved', async () => {
    const { w, editor, child, parent, follow } = await renamed(2)
    after(w.app.fileManager.renameFile, file => {
      if (file === parent) follow()
    })
    await editor.brainstorm()
    expect(editor.isOpen()).toBe(false)
    expect(w.properties(child)).toMatchObject({ title: 'Child', parent_task: '[[Parent]]' })
    expect(w.dispatch).toHaveBeenCalledTimes(1)
  })

  test('a subtask without a title follows while the AI is located, and a correction goes through', async () => {
    const h = await renamed(2, false)
    const { w, editor, child } = h
    followOnLaunch(h)
    await editor.brainstorm()
    expect(w.dispatch).not.toHaveBeenCalled()
    expect(editor.isOpen()).toBe(true)
    editor.rename('第1回', 'Correction')
    await editor.brainstorm()
    expect(editor.isOpen()).toBe(false)
    expect(child.path).toBe('Tasks/Correction.md')
    expect(w.properties(child)).toEqual({ project: '[[講座]]', parent_task: '[[Parent]]' })
    expect(w.dispatch).toHaveBeenCalledTimes(1)
  })

  const changes: Record<string, (w: World, child: TFile) => void> = {
    'its title changed elsewhere': (w, child) => w.write(child, w.text(child).replace('title: Child', 'title: Elsewhere')),
    'text added to its body': (w, child) => w.write(child, w.text(child) + 'Added elsewhere\n'),
    'another property changed': (w, child) => w.write(child, w.text(child).replace('  - b\n', '  - c\n')),
    'a property added': (w, child) => w.write(child, w.text(child).replace('---\nChild body', 'reviewed: true\n---\nChild body')),
    'its parent changed to another task': (w, child) => w.write(child, w.text(child).replace('[[Parent]]', '[[別件]]')),
    'the subtask replaced': (w, child) => w.replace(child),
    'the parent replaced': w => w.replace(w.file('Tasks/Parent.md')),
  }

  test.each(Object.keys(changes))('%s along with the link stays refused', async change => {
    const h = await renamed(2)
    const { w, editor, child } = h
    followOnLaunch(h, () => changes[change](w, child))
    await editor.brainstorm()
    const seen = w.text(child)
    expect(seen).toContain('title: ' + (change === 'its title changed elsewhere' ? 'Elsewhere' : 'Child'))
    editor.rename('第1回', 'Correction')
    await editor.brainstorm()
    await editor.save()
    expect(editor.isOpen()).toBe(true)
    expect(w.dispatch).not.toHaveBeenCalled()
    expect(child.path).toBe('Tasks/Child.md')
    expect(w.text(child)).toBe(seen)
  })
})

describe('a project whose title was saved before a link in it followed', () => {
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
    // The tasks' own links to the project follow at once. The project's link to the task is late.
    after(w.app.fileManager.renameFile, file => {
      if (file !== project) return
      for (const path of ['Tasks/Script.md', SUBTASK]) w.follow(w.file(path), '[[講座]]', '[[New]]')
    })
    let titled = false
    after(w.app.fileManager.processFrontMatter, file => {
      if (file === project) titled = true
    })
    const late = { followed: false }
    const follow = (also?: () => void) => {
      late.followed = true
      w.follow(project, '[[Draft]]', '[[Script]]')
      also?.()
    }
    return {
      w, editor, project, late,
      /** The link follows while the dialog reads a task again. */
      onTaskRead: (also?: () => void) => before(w.app.vault.read, file => {
        if (titled && !late.followed && file !== project) follow(also)
      }),
      /** The link follows right before the dialog links the project to its renamed AI room. */
      onRoomLink: (also?: () => void) => before(w.app.fileManager.processFrontMatter, file => {
        if (titled && !late.followed && file === project) follow(also)
      }),
    }
  }
  const rooms = ['without an AI room', 'with an AI room']

  test.each(rooms.flatMap(room => [[room, 'Brainstorm'], [room, 'Save']]))(
    'the link follows while a task is read again, %s (%s)', async (room, how) => {
      const h = await renamed(room === 'with an AI room')
      const { w, editor, project } = h
      h.onTaskRead()
      if (how === 'Save') await editor.save()
      else await editor.brainstorm()
      expect(h.late.followed).toBe(true)
      expect(editor.isOpen()).toBe(false)
      expect(project.path).toBe('Projects/New.md')
      expect(w.properties(project)).toMatchObject({
        title: 'New', ...(room === 'with an AI room' ? { ai_instructions: '[[TaskChute/AI/Projects/New/AGENTS]]' } : {}),
      })
      expect(w.text(project)).toContain('See [[Script]]')
      expect(w.properties(w.file(SUBTASK))).toMatchObject({ project: '[[New]]' })
      expect(w.dispatch).toHaveBeenCalledTimes(how === 'Save' ? 0 : 1)
    },
  )

  test.each(['Brainstorm', 'Save'])(
    'the link follows right before the AI room is linked, and the next try goes through (%s)', async how => {
      const h = await renamed(true)
      const { w, editor, project } = h
      h.onRoomLink()
      await editor.brainstorm()
      expect(h.late.followed).toBe(true)
      expect(w.dispatch).not.toHaveBeenCalled()
      expect(editor.isOpen()).toBe(true)
      expect(w.properties(project)).toMatchObject({ title: 'New', ai_instructions: '[[TaskChute/AI/Projects/講座/AGENTS]]' })
      expect(w.text(project)).toContain('See [[Script]]')
      if (how === 'Save') await editor.save()
      else await editor.brainstorm()
      expect(editor.isOpen()).toBe(false)
      expect(w.properties(project)).toMatchObject({ title: 'New', ai_instructions: '[[TaskChute/AI/Projects/New/AGENTS]]' })
      expect(w.exists('TaskChute/AI/Projects/New/AGENTS.md')).toBe(true)
      expect(w.dispatch).toHaveBeenCalledTimes(how === 'Save' ? 0 : 1)
    },
  )

  const changes: Record<string, (w: World, project: TFile) => void> = {
    'its title changed elsewhere': (w, project) => w.write(project, w.text(project).replace('title: New', 'title: Elsewhere')),
    'text added to its body': (w, project) => w.write(project, w.text(project) + 'Added elsewhere\n'),
    'another property changed': (w, project) => w.write(project, w.text(project).replace('status: in-progress', 'status: done')),
    'its AI room link changed': (w, project) =>
      w.write(project, w.text(project).replace(/Projects\/[^/]+\/AGENTS/, 'Projects/Other/AGENTS')),
    'the project replaced': (w, project) => w.replace(project),
  }
  const moments = ['right before the AI room is linked', 'while a task is read again']

  test.each(Object.keys(changes).flatMap(change => moments.map(moment => [change, moment])))(
    '%s along with the link, %s, stays refused', async (change, moment) => {
      const h = await renamed(true)
      const { w, editor, project } = h
      const also = () => changes[change](w, project)
      if (moment === 'while a task is read again') h.onTaskRead(also)
      else h.onRoomLink(also)
      await editor.brainstorm()
      expect(h.late.followed).toBe(true)
      const seen = w.text(project)
      await editor.brainstorm()
      await editor.save()
      expect(editor.isOpen()).toBe(true)
      expect(w.dispatch).not.toHaveBeenCalled()
      expect(w.text(project)).toBe(seen)
    },
  )
})

describe('a renamed note that links to itself', () => {
  test.each(['Brainstorm', 'Save'])('a task whose link follows before its title is written (%s)', async how => {
    const w = world(projectNotes({ [TASK]: note(yaml({ title: 'Draft', project: '[[講座]]' }), 'Steps in [[Draft#Steps]]\n') }))
    const editor = await openEditor(w)
    const task = w.file(TASK)
    editor.rename('Draft', 'Script')
    let followed = false
    before(w.app.fileManager.processFrontMatter, file => {
      if (followed || file !== task) return
      followed = true
      w.follow(task, '[[Draft', '[[Script')
    })
    await editor.brainstorm()
    expect(followed).toBe(true)
    expect(editor.isOpen()).toBe(true)
    expect(task.path).toBe('Tasks/Script.md')
    expect(w.properties(task)).toMatchObject({ title: 'Draft' })
    if (how === 'Save') await editor.save()
    else await editor.brainstorm()
    expect(editor.isOpen()).toBe(false)
    expect(w.properties(task)).toMatchObject({ title: 'Script' })
    expect(w.text(task)).toContain('Steps in [[Script#Steps]]')
    expect(w.dispatch).toHaveBeenCalledTimes(how === 'Save' ? 0 : 1)
  })

  test.each(['Brainstorm', 'Save'])('a project whose link follows before its title is written (%s)', async how => {
    const w = world(projectNotes({ [PROJECT]: note(yaml({ title: '講座', status: 'in-progress' }), 'Top of [[講座#Plan]]\n') }))
    const editor = await openEditor(w)
    const project = w.file(PROJECT)
    editor.renameProject('New')
    after(w.app.fileManager.renameFile, file => {
      if (file === project) for (const path of [TASK, SUBTASK]) w.follow(w.file(path), '[[講座]]', '[[New]]')
    })
    let followed = false
    before(w.app.fileManager.processFrontMatter, file => {
      if (followed || file !== project) return
      followed = true
      w.follow(project, '[[講座', '[[New')
    })
    await editor.brainstorm()
    expect(followed).toBe(true)
    expect(editor.isOpen()).toBe(true)
    expect(project.path).toBe('Projects/New.md')
    expect(w.properties(project)).toMatchObject({ title: '講座' })
    if (how === 'Save') await editor.save()
    else await editor.brainstorm()
    expect(editor.isOpen()).toBe(false)
    expect(w.properties(project)).toMatchObject({ title: 'New' })
    expect(w.text(project)).toContain('Top of [[New#Plan]]')
    expect(w.dispatch).toHaveBeenCalledTimes(how === 'Save' ? 0 : 1)
  })
})

describe('instructions edited in the dialog, not saved yet', () => {
  test.each(['Brainstorm', 'Save'])('follow a link named after the renamed task, under text typed above it (%s)', async how => {
    const project = { status: 'in-progress', ai_instructions: '[[TaskChute/AI/Projects/Custom/AGENTS]]' }
    const w = world(projectNotes({ [PROJECT]: note(yaml(project), 'Plan\n'), [ROOM]: '[Draft](Draft.md)\n' }))
    const editor = await openEditor(w)
    const room = w.file(ROOM)
    editor.rename('Draft', 'Script')
    w.locate.mockImplementationOnce(async () => {
      w.follow(room, 'Draft', 'Script')
      return '/fake/agy'
    })
    await editor.brainstorm()
    expect(w.dispatch).not.toHaveBeenCalled()
    expect(editor.isOpen()).toBe(true)
    editor.typeAbove('Typed first. ')
    if (how === 'Save') await editor.save()
    else await editor.brainstorm()
    expect(editor.isOpen()).toBe(false)
    expect(w.text(room)).toContain('Typed first. [Script](Script.md)')
    expect(w.text(room)).not.toContain('Draft')
    expect(w.dispatch).toHaveBeenCalledTimes(how === 'Save' ? 0 : 1)
  })
})

describe('nothing is sent once a saved note changed while the AI is located', () => {
  async function changedOnLaunch(where: string) {
    const project = { status: 'in-progress', ai_instructions: '[[TaskChute/AI/Projects/Custom/AGENTS]]', goal: '[[Alpha]]' }
    const w = world(projectNotes({ [PROJECT]: note(yaml(project), 'Plan\n'), [ROOM]: 'Rules\n', [GOAL]: 'Purpose\n' }), true)
    const editor = await openEditor(w)
    editor.rename('Draft', 'Script')
    const changed = () =>
      w.file(where === 'the project' ? PROJECT : where === 'the instructions' ? ROOM : where === 'the goal' ? GOAL : 'Tasks/Script.md')
    w.locate.mockImplementationOnce(async () => {
      w.write(changed(), w.text(changed()) + 'Added elsewhere\n')
      return '/fake/agy'
    })
    await editor.brainstorm()
    return { w, editor, changed }
  }

  test.each(['the instructions', 'the goal', 'a renamed task'])('%s', async where => {
    const { w, editor, changed } = await changedOnLaunch(where)
    expect(w.locate).toHaveBeenCalledTimes(1)
    expect(w.dispatch).not.toHaveBeenCalled()
    expect(editor.isOpen()).toBe(true)
    await editor.brainstorm()
    expect(w.locate).toHaveBeenCalledTimes(1)
    expect(w.dispatch).not.toHaveBeenCalled()
    expect(editor.isOpen()).toBe(true)
    expect(w.text(changed())).toMatch(/Added elsewhere\n$/)
  })

  test('the project', async () => {
    const { w, changed } = await changedOnLaunch('the project')
    expect(w.locate).toHaveBeenCalledTimes(1)
    expect(w.dispatch).not.toHaveBeenCalled()
    expect(w.text(changed())).toMatch(/Added elsewhere\n$/)
  })
})
