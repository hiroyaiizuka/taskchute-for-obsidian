import { setObsidianLanguage } from '@tests/utils/locale'
import type { TerminalRunHandle, TerminalRunRequest } from '@/features/ai-task/services/dispatchers/TerminalDispatcher'
import { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import { TaskChuteView } from '@/features/core/views/TaskChuteView'
import type { TaskInstance } from '@/types'
import { TaskActionAiTaskStarter } from '@/features/task-actions/TaskActionAiTaskStarter'
import { RecipeService } from '@/features/recipe/services/RecipeService'
import { RecipeContextProvider } from '@/features/recipe/services/RecipeContextProvider'
import { RecipeDocumentCodec } from '@/features/recipe/services/RecipeDocumentCodec'
import { buildTerminalArgs } from '@/features/ai-task/services/TerminalArguments'
import { GoalTreeView } from '@/features/goal/ui/GoalTreeView'
import ProjectBoardView from '@/ui/project/ProjectBoardView'
import * as sessions from '@/features/goal/goalSession'
import { GoalsView } from '@/features/goal/ui/GoalsView'
import { pickedTaskConfig } from '@/features/ai-task/config/aiLaunchChoice'
import { Notice, Platform, TFile, TFolder } from 'obsidian'
import { pickAiLaunch } from '@/features/goal/ui/AiLaunchPicker'
import { aiRow, effortRows, pickEffort } from '@tests/support/obsidianMenu'
import { AiModelCatalog } from '@/features/ai-task/models/AiModelCatalog'

jest.mock('obsidian', () => ({
  ...jest.requireActual('obsidian'),
  FileSystemAdapter: class {},
  Menu: jest.requireActual('@tests/support/obsidianMenu').FakeMenu,
}))

const mockDetect = jest.fn(async (host: string) => host !== 'cursor')
jest.mock('@/features/ai-task/services/detectAgentCli', () => ({
  createAgentCliDetector: () => ({ detect: mockDetect }),
}))

const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!
const anchor = document.createElement('button')
const catalog = new AiModelCatalog({})
const settings = {
  aiTaskEnabled: true,
  aiTaskEnabledHosts: ['claude', 'antigravity', 'cursor'],
  aiTaskDefaultHost: 'antigravity',
  aiTaskAgentDefaults: {
    antigravity: { modelId: 'gemini-4-neon', effort: 'high' },
    claude: { modelId: 'haiku', effort: 'high' },
  },
}
const plugin = {
  app: {}, settings, licenseManager: { isActive: () => true },
  pathManager: { getAiLogsPath: () => '', getAiLogsMonthPath: () => '' },
  aiTaskManager: { startAgentSession: jest.fn(), preparePickedRun: jest.fn(), startPickedAgentSession: jest.fn(), getModelCatalog: () => catalog },
}
const open = (fixed = false) => pickAiLaunch(anchor, plugin as never, 'goal', fixed)
const tick = async () => { await Promise.resolve(); await Promise.resolve() }
beforeEach(() => { document.body.appendChild(anchor) })
afterEach(() => {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  document.body.replaceChildren()
  jest.restoreAllMocks()
})

const menu = () => document.querySelector('body > .menu')
const effortShown = () => document.querySelector('.menu-item[data-icon="brain"] > .menu-item-title')?.textContent
const isOff = (row: HTMLElement) => row.classList.contains('is-disabled')
const rowsOf = (list: Element) => Array.from(list.children).filter(row => row.classList.contains('menu-item'))
const names = (rows: Iterable<Element>) => Array.from(rows, (row) => {
  const title = row.querySelector('.menu-item-title')!.cloneNode(true) as HTMLElement
  title.querySelector('.is-blank')?.remove()
  return title.textContent
})

test('one menu: Advance and Brainstorm list the AIs, the default ticked, a missing one off, the effort for this start only', async () => {
  const before = JSON.stringify(settings)
  const result = open()
  await tick()
  expect(document.querySelectorAll('body > .menu')).toHaveLength(1)
  expect(names(rowsOf(menu()!))).toEqual(['Ask AI about this goal', 'Advance', 'Brainstorm'])
  const ais = aiRow('antigravity').parentElement!
  expect(names(rowsOf(ais))).toEqual(['Antigravity', 'Claude Code', 'CursorNot detected', 'EffortDefault'])
  expect(Array.from(ais.querySelectorAll('.mod-checked'))).toEqual([aiRow('antigravity')])
  expect([isOff(aiRow('antigravity')), isOff(aiRow('claude')), isOff(aiRow('cursor'))]).toEqual([false, false, true])
  pickEffort('Automatic')
  expect(menu()).not.toBeNull()
  expect(effortShown()).toBe('EffortAutomatic')
  const start = aiRow('antigravity', 'brainstorm')
  start.click()
  start.click()
  await expect(result).resolves.toEqual({
    host: 'antigravity', modelId: 'gemini-4-neon', effort: 'automatic', mode: 'brainstorm',
  })
  expect(menu()).toBeNull()
  expect(JSON.stringify(settings)).toBe(before)
  const reopened = open(true)
  await tick()
  expect(names(rowsOf(menu()!)))
    .toEqual(['Ask AI about this goal', 'Antigravity', 'Claude Code', 'CursorNot detected', 'EffortDefault'])
  aiRow('antigravity').click()
  await expect(reopened).resolves.toEqual({
    host: 'antigravity', modelId: 'gemini-4-neon', effort: 'high', mode: 'brainstorm',
  })
})

test('one AI: only the efforts it offers; a click elsewhere closes, a second menu replaces the first', async () => {
  jest.spyOn(catalog, 'find').mockReturnValue({ id: 'gemini-4-neon', label: 'Neon', reasoningLevels: ['low', 'high'] })
  const first = open()
  const current = pickAiLaunch(anchor, { ...plugin, settings: { ...settings, aiTaskEnabledHosts: ['antigravity'] } } as never, 'task')
  await tick()
  expect(document.querySelectorAll('body > .menu')).toHaveLength(1)
  expect(names(effortRows().filter(row => !isOff(row)))).toEqual(['Default', 'Automatic', 'Low', 'High'])
  expect(anchor.getAttribute('aria-expanded')).toBe('true')
  document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
  expect(menu()).toBeNull()
  expect(anchor.getAttribute('aria-expanded')).toBe('false')
  await expect(first).resolves.toBeNull()
  await expect(current).resolves.toBeNull()
})

test('an AI that is not there stays unpressable, and one without the chosen effort waits for another', async () => {
  const result = open(true)
  await tick()
  aiRow('cursor').click()
  expect(menu()).not.toBeNull()
  pickEffort('Low')
  expect([isOff(aiRow('antigravity')), isOff(aiRow('claude'))]).toEqual([false, true])
  aiRow('claude').click()
  expect(menu()).not.toBeNull()
  pickEffort('Default')
  aiRow('claude').click()
  await expect(result).resolves.toEqual({ host: 'claude', modelId: 'haiku', effort: 'automatic', mode: 'brainstorm' })
})

test('without a model to set it for, no effort is offered', async () => {
  const result = pickAiLaunch(anchor, { ...plugin, settings: { aiTaskEnabled: true, aiTaskEnabledHosts: ['claude'] } } as never, 'goal')
  await tick()
  expect(effortRows()).toEqual([])
  expect(effortShown()).toBeUndefined()
  aiRow('claude').click()
  await expect(result).resolves.toMatchObject({ host: 'claude', modelId: '', effort: 'automatic' })
})

test('an AI without a model of its own cannot take an effort, not even Automatic', async () => {
  const host = { ...plugin, settings: { ...settings, aiTaskEnabledHosts: ['claude', 'antigravity', 'codex'] } }
  const result = pickAiLaunch(anchor, host as never, 'task')
  await tick()
  pickEffort('Automatic')
  expect([isOff(aiRow('antigravity')), isOff(aiRow('codex'))]).toEqual([false, true])
  pickEffort('Default')
  expect(isOff(aiRow('codex'))).toBe(false)
  aiRow('codex').click()
  await expect(result).resolves.toMatchObject({ host: 'codex', modelId: '' })
})

test('the same AI on its own defaults leaves a task note as it is', async () => {
  const host = { ...plugin, settings: { aiTaskEnabled: true, aiTaskEnabledHosts: ['claude', 'codex'] } }
  const result = pickAiLaunch(anchor, host as never, 'task')
  await tick()
  aiRow('claude').click()
  const note = { host: 'claude' as const, args: ['--model=opus', '--effort=high'] }
  expect(pickedTaskConfig(note, (await result)!)).toEqual(note)
})

test('the open menu follows a catalog refresh without changing the settings', async () => {
  let levels = ['low', 'high']
  const live = new AiModelCatalog({}, async () => [
    { id: 'gemini-4-neon', label: 'Neon', reasoningLevels: levels },
  ])
  await live.refresh('antigravity')
  const before = JSON.stringify(settings)
  const host = { ...plugin, aiTaskManager: { ...plugin.aiTaskManager, getModelCatalog: () => live } }
  const result = pickAiLaunch(anchor, host as never, 'goal')
  await tick()
  pickEffort('High')
  expect(effortShown()).toBe('EffortHigh')
  levels = ['low']
  await live.refresh('antigravity')
  expect(effortShown()).toBe('EffortDefault')
  expect(isOff(effortRows().find(row => row.textContent === 'High')!)).toBe(true)
  levels = ['low', 'medium']
  await live.refresh('antigravity')
  pickEffort('Medium')
  aiRow('antigravity', 'brainstorm').click()
  await expect(result).resolves.toEqual({
    host: 'antigravity', modelId: 'gemini-4-neon', effort: 'medium', mode: 'brainstorm',
  })
  expect(JSON.stringify(settings)).toBe(before)
})

test('an effort the model lost at the last moment starts nothing', async () => {
  const result = open()
  await tick()
  pickEffort('Low')
  jest.spyOn(catalog, 'find').mockReturnValue({ id: 'gemini-4-neon', label: 'Neon', reasoningLevels: ['high'] })
  aiRow('antigravity').click()
  await expect(result).resolves.toBeNull()
  expect(Notice).toHaveBeenCalledWith(expect.stringMatching(/choose again/i))
})

test('in a dialog, the click that closes the menu does not reach the dialog', async () => {
  const modal = document.body.createDiv({ cls: 'modal-container' })
  const inside = modal.createEl('button')
  const reached = jest.fn()
  modal.addEventListener('click', reached)
  const selection = pickAiLaunch(inside, plugin as never, 'project', true)
  await tick()
  const shield = modal.querySelector<HTMLElement>('.ai-launch-menu-shield')!
  shield.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
  await expect(selection).resolves.toBeNull()
  shield.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  shield.click()
  expect(reached).not.toHaveBeenCalled()
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(shield.isConnected).toBe(false)
  // The other buttons make no click to wait for.
  const right = pickAiLaunch(inside, plugin as never, 'project', true)
  await tick()
  modal.querySelector('.ai-launch-menu-shield')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 2 }))
  await expect(right).resolves.toBeNull()
  expect(modal.querySelector('.ai-launch-menu-shield')).toBeNull()
  const again = pickAiLaunch(inside, plugin as never, 'project', true)
  await tick()
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await expect(again).resolves.toBeNull()
  expect(modal.querySelector('.ai-launch-menu-shield')).toBeNull()
})

function goalHost() {
  const note = (basename: string) => Object.assign(new TFile(), { path: 'Goals/' + basename + '.md', basename, extension: 'md' })
  const file = note('Draft')
  const folder = Object.assign(new TFolder(), { path: 'Goals', children: [file] })
  let changed!: (file: TFile) => void
  const app = {
    vault: {
      getAbstractFileByPath: (path: string) => path === 'Goals' ? folder : folder.children.find(child => child.path === path) ?? null,
      cachedRead: async () => '', on: jest.fn(),
      process: jest.fn(async () => { changed(file) }),
    },
    metadataCache: {
      getFileCache: () => ({ frontmatter: {} }),
      on: (_event: string, callback: typeof changed) => { changed = callback },
    },
    workspace: { onLayoutReady: jest.fn(), on: jest.fn() },
  }
  const host = {
    ...plugin, app, settings: { ...settings, goalsFolder: 'Goals', goalFeatureEnabled: true },
    aiTaskManager: { ...plugin.aiTaskManager, onChange: jest.fn() },
    pathManager: { ...plugin.pathManager, getTaskFolderPath: () => 'Tasks', getProjectFolderPath: () => 'Projects' },
  }
  const root = document.body.createDiv()
  const mount = async (view: GoalsView | GoalTreeView) => {
    Object.assign(view, {
      app, containerEl: root, contentEl: root.createDiv(), registerEvent: jest.fn(),
      registerDomEvent: (el: HTMLElement | Document, name: string, listener: EventListener) => {
        if (el !== document) el.addEventListener(name, listener)
      },
    })
    if (view instanceof GoalsView) await GoalsView.prototype.onOpen.call(view)
    else await GoalTreeView.prototype.onOpen.call(view)
    await tick()
  }
  return { app, host, file, folder, note, mount, changed: (target: TFile) => changed(target) }
}

test.each(['escape', 'outside', 'launch'])('a background tree refresh waits for %s and redraws the right row', async route => {
  jest.useFakeTimers()
  try {
    const { app, host, mount, file, note, folder, changed } = goalHost()
    const start = jest.spyOn(sessions, 'startGoalSession').mockResolvedValue(null)
    const view = new GoalTreeView({ app } as never, host as never)
    await mount(view)
    const selector = '[data-goal-path="Goals/Draft.md"] .goal-tree__ai'
    const origin = button(selector)
    origin.click()
    await tick()
    const another = note('Another')
    folder.children.push(another)
    changed(another)
    jest.advanceTimersByTime(251)
    await tick()
    expect(origin.isConnected).toBe(true)
    expect(aiRow('antigravity')).not.toBeNull()
    if (route === 'escape') document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    if (route === 'outside') {
      anchor.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      anchor.focus()
    }
    if (route === 'launch') aiRow('antigravity').click()
    await tick()
    jest.advanceTimersByTime(251)
    await tick()
    // After a click elsewhere the rows wait for it to be over, then as long as for any change.
    if (route === 'outside') jest.advanceTimersByTime(251)
    expect(document.querySelectorAll('.goal-tree__ai')).toHaveLength(2)
    expect(origin.isConnected).toBe(false)
    if (route === 'escape') expect(document.activeElement).toBe(button(selector))
    if (route === 'outside') expect(document.activeElement).toBe(anchor)
    if (route === 'launch') expect(start).toHaveBeenCalledWith(host, file, 'advance', expect.anything())
    else expect(start).not.toHaveBeenCalled()
  } finally {
    jest.useRealTimers()
  }
})

test.each(['goal', 'project', 'task'] as const)('a stale %s button cannot pick a replacement during a deferred redraw', async kind => {
  jest.useFakeTimers()
  try {
    const { app, host, mount, note, file, folder, changed } = goalHost()
    const root = kind === 'goal' ? 'Goals' : kind === 'project' ? 'Projects' : 'Tasks'
    const make = () => Object.assign(note('Other'), { path: root + '/Other.md', stat: { mtime: 1 } })
    const old = make()
    const parent = kind === 'goal' ? folder : Object.assign(new TFolder(), { path: root, children: [] as TFile[] })
    parent.children.push(old)
    const lookup = app.vault.getAbstractFileByPath
    Object.assign(app.vault, { getAbstractFileByPath: (path: string) => path === root ? parent
      : parent.children.find(child => child.path === path) ?? lookup(path) })
    Object.assign(app.metadataCache, {
      getFileCache: (target: TFile) => ({ frontmatter: target === file ? {} : {
        taskId: 'tc-shared', title: target === old ? 'Previous' : 'Updated', goal: '[[Draft]]', ai_task: true, ai_task_host: 'claude',
      } }),
      getFirstLinkpathDest: () => file,
    })
    const goal = jest.spyOn(sessions, 'startGoalSession').mockResolvedValue(null)
    const project = jest.spyOn(sessions, 'startProjectSession').mockResolvedValue(null)
    const view = new GoalTreeView({ app } as never, host as never)
    const task = jest.fn()
    Object.assign(view, { loadTaskStates: jest.fn(), startTaskSession: task })
    await mount(view)
    const selector = kind === 'goal' ? '[data-goal-path="Goals/Other.md"] .goal-tree__ai'
      : '.goal-tree__row--' + kind + ' .goal-tree__ai'
    const previous = button(selector)
    expect(previous).not.toBeNull()
    button('[data-goal-path="Goals/Draft.md"] .goal-tree__ai').click()
    await tick()
    const replacement = make()
    parent.children[parent.children.indexOf(old)] = replacement
    changed(replacement)
    jest.advanceTimersByTime(600)
    await tick()
    expect(previous.isConnected).toBe(true)
    previous.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    await tick()
    previous.focus()
    previous.click()
    await tick()
    jest.advanceTimersByTime(600)
    await tick()
    aiRow('antigravity')?.click()
    await tick()
    expect(goal).not.toHaveBeenCalled()
    expect(project).not.toHaveBeenCalled()
    expect(task).not.toHaveBeenCalled()
    expect(previous.isConnected).toBe(false)
    expect(Notice).toHaveBeenCalledWith(expect.stringMatching(/choose again/i))
    button(selector).click()
    await tick()
    aiRow('antigravity').click()
    await tick()
    const launch = kind === 'task' ? task : kind === 'goal' ? goal : project
    expect(launch).toHaveBeenCalledTimes(1)
    expect(launch.mock.calls[0]).toContain(replacement)
  } finally {
    jest.useRealTimers()
  }
})

test('a newer revision of the same file also requires a fresh tree row', async () => {
  const { app, host, mount, file } = goalHost()
  Object.assign(file, { stat: { mtime: 1 } })
  await mount(new GoalTreeView({ app } as never, host as never))
  const previous = button('.goal-tree__ai')
  file.stat.mtime++
  previous.click()
  await tick()
  expect(menu()).toBeNull()
  expect(previous.isConnected).toBe(false)
  expect(Notice).toHaveBeenCalledWith(expect.stringMatching(/choose again/i))
})

function projectFixture() {
  const fixture = goalHost()
  const { app, note, folder } = fixture
  const nextGoal = note('Next')
  folder.children.push(nextGoal)
  const project = Object.assign(note('Plan'), { path: 'Projects/Plan.md', stat: { mtime: 1 } })
  const projects = Object.assign(new TFolder(), { path: 'Projects', children: [project] })
  const tasks = Object.assign(new TFolder(), { path: 'Tasks', children: [] as TFile[] })
  const lookup = app.vault.getAbstractFileByPath
  Object.assign(app.vault, {
    getAbstractFileByPath: (path: string) => [projects, tasks, project, ...tasks.children].find(f => f.path === path) ?? lookup(path),
  })
  const disk = { title: 'Old', goal: '[[Draft]]', status: 'todo' }
  const index = { ...disk }
  const links = new Map<TFile, Record<string, unknown>>()
  Object.assign(app.metadataCache, {
    getFileCache: (file: TFile) => ({ frontmatter: file === project ? index : links.get(file) ?? {} }),
    getCache: () => ({ frontmatter: index }),
    getFirstLinkpathDest: (name: string) => folder.children.find(child => child instanceof TFile && child.basename === name),
  })
  return { ...fixture, project, tasks, nextGoal, index, disk, links }
}

test.each(['advance', 'brainstorm'])('the project tree reads membership at confirmation for %s', async mode => {
  jest.useFakeTimers()
  try {
    const { app, host, mount, note, tasks, project, links, changed } = projectFixture()
    const a = Object.assign(note('A'), { path: 'Tasks/A.md' })
    const b = Object.assign(note('B'), { path: 'Tasks/B.md' })
    tasks.children.push(a, b)
    links.set(a, { project_path: project.path })
    const start = jest.spyOn(sessions, 'startProjectSession').mockResolvedValue(null)
    const view = new GoalTreeView({ app } as never, host as never)
    Object.assign(view, { loadTaskStates: jest.fn() })
    await mount(view)
    const origin = button('.goal-tree__row--project .goal-tree__ai')
    origin.click()
    await tick()
    links.delete(a)
    links.set(b, { project_path: project.path, title: 'New member' })
    changed(a)
    changed(b)
    jest.advanceTimersByTime(600)
    await tick()
    expect(origin.isConnected).toBe(true)
    aiRow('antigravity', mode as 'advance' | 'brainstorm').click()
    await tick()
    expect(start).toHaveBeenCalledTimes(1)
    expect(start.mock.calls[0][1]).toBe(project)
    expect(start.mock.calls[0][2]).toMatchObject({ mode, existingTasks: ['New member'] })
  } finally {
    jest.useRealTimers()
  }
})

async function mountedBoard() {
  const fixture = projectFixture()
  const { app, host, disk, index, project } = fixture
  const listeners = new Set<(file: TFile) => void>()
  const publish = () => {
    Object.assign(index, disk)
    for (const listener of [...listeners]) listener(project)
  }
  Object.assign(app.metadataCache, {
    on: (_event: string, listener: (file: TFile) => void) => { listeners.add(listener); return listener },
    offref: (listener: (file: TFile) => void) => listeners.delete(listener),
  })
  const write = jest.fn(async (file: TFile, edit: (fm: Record<string, unknown>) => void) => {
    edit(disk)
    file.stat.mtime++
  })
  Object.assign(app, { fileManager: { processFrontMatter: write } })
  const start = jest.spyOn(sessions, 'startProjectSession').mockResolvedValue('run')
  const view = new ProjectBoardView({ app } as never, host as never)
  Object.assign(view, { app, containerEl: document.body.createDiv(), registerEvent: jest.fn() })
  await ProjectBoardView.prototype.onOpen.call(view)
  return { ...fixture, view, start, publish, write }
}

test.each([
  ['goal', 'open'], ['instructions', 'open'], ['goal', 'lookup'], ['instructions', 'lookup'],
  ['goal', 'edited'], ['instructions', 'edited'], ['goal', 'linked'], ['instructions', 'linked'],
  ['goal', 'unchanged'],
])('a board pick keeps the same %s through launch (%s)', async (kind, stage) => {
  const { app, host, start, folder, file, index, note, write } = await mountedBoard()
  start.mockRestore()
  const path = 'Rooms/Plan/AGENTS.md'
  let instructions = Object.assign(note('AGENTS'), { path })
  Object.assign(index, { ai_instructions: '[[Rooms/Plan/AGENTS]]' })
  if (stage === 'linked') {
    if (kind === 'goal') folder.children.shift()
    else Object.assign(index, { ai_instructions: '' })
  }
  const lookup = app.vault.getAbstractFileByPath
  Object.assign(app.vault, {
    adapter: { exists: async (key: string) => key.endsWith('inbox') },
    getAbstractFileByPath: (key: string) => key === path ? instructions : lookup(key),
    cachedRead: async (target: TFile) => '## Purpose\n' + (target === file ? 'Original purpose' : 'Replacement purpose'),
  })
  Object.assign(app.metadataCache, {
    getFirstLinkpathDest: (name: string) => name + '.md' === path ? instructions : lookup('Goals/' + name + '.md'),
  })
  Object.assign(app.workspace, { getLeavesOfType: () => [{ view: {} }] })
  Object.assign(host, { register: (dispose: () => void) => dispose() })
  const change = () => {
    if (stage === 'edited') Object.assign(kind === 'goal' ? file : instructions, { stat: { mtime: 2 } })
    else if (stage === 'linked' && kind === 'goal') folder.children.unshift(file)
    else if (stage === 'linked') Object.assign(index, { ai_instructions: '[[Rooms/Plan/AGENTS]]' })
    else if (kind === 'goal') folder.children[0] = note('Draft')
    else instructions = Object.assign(note('AGENTS'), { path })
  }
  const dispatch = jest.fn(() => ({ pid: 1, sessionId: 'fake', write: jest.fn(), stop: jest.fn(), forceKill: jest.fn() }))
  const resolve = jest.fn(async () => {
    if (stage === 'lookup' || stage === 'edited') change()
    return '/fake/agy'
  })
  const manager = new AiTaskManager({
    app, modelCatalog: catalog, dispatchers: {} as never, binaryLocator: { resolve },
    terminal: { isSupported: () => true, makeTempFilePath: () => '/fake/log', dispatcher: { start: dispatch }, readAndDeleteFile: async () => '' },
    logWriter: { writeRunLog: async () => '', pruneOldLogs: async () => undefined },
  })
  Object.assign(host, { aiTaskManager: manager })
  jest.mocked(Notice).mockClear()
  try {
    button('.project-board-card__ai').click()
    await tick()
    if (stage === 'open' || stage === 'linked') change()
    aiRow('antigravity').click()
    for (let i = 0; i < 35; i++) await tick()
    if (stage === 'unchanged') {
      expect(dispatch).toHaveBeenCalledTimes(1)
      expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
        host: 'antigravity', prompt: expect.stringContaining('Original purpose'),
      }), expect.anything())
      expect(write).toHaveBeenCalledTimes(1)
      return
    }
    expect(dispatch).not.toHaveBeenCalled()
    expect(manager.getRuns()).toEqual([])
    expect(write).not.toHaveBeenCalled()
    expect(resolve).toHaveBeenCalledTimes(stage === 'open' || stage === 'linked' ? 0 : 1)
    expect(Notice).toHaveBeenCalledWith(expect.stringMatching(/choose again/i))
  } finally {
    manager.dispose()
  }
})

test.each([
  ['goals', 'parent'], ['goals', 'lookup'], ['goals', 'valid'],
  ['goal', 'parent'], ['goal', 'grandparent'], ['goal', 'new parent'], ['goal', 'outside chain'],
  ['project', 'parent'], ['project', 'goal'], ['project', 'instructions'], ['project', 'lookup'], ['project', 'valid'],
  ['board', 'parent'], ['board', 'lookup'], ['board', 'valid'],
  ['task', 'parent'], ['task', 'project'], ['task', 'instructions'], ['task', 'valid'],
  ['human', 'parent'], ['human', 'project'], ['human', 'valid'],
])('the %s picker pins the references actually included in the prompt (%s)', async (kind, stage) => {
  jest.useFakeTimers()
  const board = kind === 'board' ? await mountedBoard() : null
  board?.start.mockRestore()
  const fixture = board ?? projectFixture()
  const { app, host, mount, folder, file, nextGoal, links, index, tasks, project, note, changed } = fixture
  const grandparent = note('Root')
  const beyond = note('Beyond')
  folder.children.push(grandparent, beyond)
  links.set(file, { parent_goal: '[[Next]]' })
  links.set(nextGoal, { parent_goal: '[[Root]]' })
  links.set(grandparent, { parent_goal: '[[Beyond]]' })
  if (stage === 'new parent') links.delete(file)
  const task = Object.assign(note('Task'), { path: 'Tasks/Task.md' })
  tasks.children.push(task)
  links.set(task, { taskId: 'tc-task', ai_task: kind === 'task', ai_task_host: 'claude', project_path: project.path })
  const room = Object.assign(note('AGENTS'), { path: 'Rooms/Plan/AGENTS.md' })
  Object.assign(index, { ai_instructions: '[[Rooms/Plan/AGENTS]]' })
  const lookup = app.vault.getAbstractFileByPath
  const replaced = new Map<string, TFile>([[room.path, room]])
  Object.assign(app.vault, {
    adapter: { exists: async (key: string) => key.endsWith('inbox') },
    getAbstractFileByPath: (path: string) => replaced.get(path) ?? lookup(path),
    cachedRead: async (target: TFile) => '## Purpose\n' + (target === nextGoal ? 'Original parent' : target === file ? 'Current' : 'Other'),
  })
  Object.assign(app.metadataCache, {
    getFirstLinkpathDest: (name: string) => replaced.get(name + '.md') ?? lookup('Goals/' + name + '.md'),
  })
  Object.assign(app.workspace, { getLeavesOfType: () => [{ view: {} }] })
  Object.assign(host, { register: (dispose: () => void) => dispose() })
  if (kind !== 'board') Object.assign(app, { fileManager: { processFrontMatter: jest.fn() } })
  const change = () => {
    if (stage === 'new parent') links.set(file, { parent_goal: '[[Next]]' })
    else if (stage === 'outside chain') Object.assign(beyond, { stat: { mtime: 2 } })
    else if (stage === 'grandparent') Object.assign(grandparent, { stat: { mtime: 2 } })
    else {
      const old = stage === 'goal' ? file : stage === 'instructions' ? room : stage === 'project' ? project : nextGoal
      const replacement = Object.assign(note(old.basename), { path: old.path })
      replaced.set(old.path, replacement)
      if (folder.children.includes(old)) folder.children[folder.children.indexOf(old)] = replacement
    }
    if (kind !== 'board') changed(nextGoal)
  }
  const dispatch = jest.fn(() => ({ pid: 1, sessionId: 'fake', write: jest.fn(), stop: jest.fn(), forceKill: jest.fn() }))
  const resolve = jest.fn(async () => {
    if (stage === 'lookup') change()
    return '/fake/agy'
  })
  const manager = new AiTaskManager({
    app, modelCatalog: catalog, dispatchers: {} as never, binaryLocator: { resolve },
    terminal: { isSupported: () => true, makeTempFilePath: () => '/fake/log', dispatcher: { start: dispatch }, readAndDeleteFile: async () => '' },
    logWriter: { writeRunLog: async () => '', pruneOldLogs: async () => undefined },
  })
  Object.assign(host, { aiTaskManager: manager })
  const startTask = jest.fn()
  try {
    if (kind === 'goals') {
      const view = new GoalsView({ app } as never, host as never)
      await mount(view)
      view.select(file.path)
    } else if (kind !== 'board') {
      const view = new GoalTreeView({ app } as never, host as never)
      Object.assign(view, { expanded: new Set([...folder.children.map(f => f.path), 'project:' + project.path]),
        loadTaskStates: jest.fn(), startTaskSession: startTask })
      await mount(view)
    }
    for (let i = 0; i < 8; i++) await tick()
    const isTask = kind === 'task' || kind === 'human'
    const selector = kind === 'board' ? '.project-board-card__ai' : kind === 'goals' ? '.goals-view__brainstorm'
      : kind === 'goal' ? '[data-goal-path="Goals/Draft.md"] .goal-tree__ai'
        : '.goal-tree__row--' + (isTask ? 'task' : 'project') + ' .goal-tree__ai'
    button(selector).click()
    await tick()
    jest.mocked(Notice).mockClear()
    if (stage !== 'lookup' && stage !== 'valid') change()
    jest.advanceTimersByTime(550)
    await tick()
    aiRow('antigravity').click()
    for (let i = 0; i < 40; i++) await tick()
    const valid = stage === 'valid' || stage === 'outside chain'
    expect(startTask).toHaveBeenCalledTimes(valid && isTask ? 1 : 0)
    expect(dispatch).toHaveBeenCalledTimes(valid && !isTask ? 1 : 0)
    if (valid && !isTask) {
      expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
        host: 'antigravity', prompt: expect.stringContaining('Original parent'),
      }), expect.anything())
    } else if (!valid) {
      expect(manager.getRuns()).toEqual([])
      expect(Notice).toHaveBeenCalledWith(expect.stringMatching(/choose again/i))
      expect(resolve).toHaveBeenCalledTimes(stage === 'lookup' ? 1 : 0)
    }
  } finally {
    manager.dispose()
    jest.useRealTimers()
  }
})

test.each(['replace', 'brainstorm', 'edit', 'appeared', 'deleted', 'lookup', 'dispatch', 'disabled', 'outside', 'valid', 'custom'])(
  'a selected task sends only its original enabled recipe (%s)', async stage => {
    jest.useFakeTimers()
    const { app, host, file, note, tasks, links, mount, changed } = projectFixture()
    const task = Object.assign(note('Task'), { path: 'Tasks/Task.md', stat: { mtime: 1 } })
    tasks.children.push(task)
    const folder = stage === 'custom' ? 'Notes/Recipes' : 'TaskChute/Recipes'
    const path = (stage === 'outside' ? folder + '-Archive' : folder) + '/Plan.md'
    const original = Object.assign(note('Plan'), { path, stat: { mtime: 1 } })
    let recipe: TFile | null = stage === 'appeared' ? null : original
    const fm = { taskId: 'tc-task', ai_task: true, ai_task_host: 'claude', goal: '[[Draft]]',
      recipe: '[[' + path.replace(/\.md$/, '') + '|Plan]]' }
    links.set(task, fm)
    const replace = () => {
      original.path = folder + '/Backup.md'
      recipe = Object.assign(note('Plan'), { path, stat: { mtime: 1 } })
    }
    const lookup = app.vault.getAbstractFileByPath
    const read = jest.fn(async (source: TFile) => new RecipeDocumentCodec().stringify(undefined, {
      title: 'Plan', goal: source === original && source.stat.mtime === 1 ? 'Original recipe' : 'Other recipe',
      steps: [{ id: 'step-one', text: 'Read' }], qualityChecks: [], constraints: [],
    }))
    Object.assign(app.vault, {
      getAbstractFileByPath: (key: string) => key === path ? recipe : lookup(key),
      read, cachedRead: async () => '## Prompt\n\nRead task\n', adapter: { getBasePath: () => '/fake' },
    })
    const enabled = stage !== 'disabled'
    Object.assign(host.settings, { aiTaskDefaultHost: 'claude', recipeFeatureEnabled: enabled })
    if (stage === 'custom') Object.assign(host.pathManager, { getRecipeFolderPath: () => folder })
    const service = new RecipeService(host as never)
    const recipeContextProvider = new RecipeContextProvider({
      isFeatureEnabled: () => enabled, getRecipeFolderPath: () => service.getRecipeFolderPath(),
      loadRecipe: key => service.loadRecipe(key), sha256: async () => 'fake',
    })
    const dispatch = jest.fn<TerminalRunHandle, [TerminalRunRequest]>(() => ({
      pid: 1, sessionId: 'fake', write: jest.fn(), stop: jest.fn(), forceKill: jest.fn(),
    }))
    const manager = new AiTaskManager({
      app, modelCatalog: catalog, dispatchers: {} as never, recipeContextProvider, getRunMode: () => 'terminal',
      binaryLocator: { resolve: async () => { if (stage === 'lookup') replace(); return '/fake/program' } },
      terminal: { isSupported: () => true, makeTempFilePath: () => '/fake/log', dispatcher: { start: dispatch }, readAndDeleteFile: async () => '' },
      logWriter: { writeRunLog: async () => '', pruneOldLogs: async () => undefined },
    })
    if (stage === 'dispatch') {
      const start = manager.startPreparedRun.bind(manager)
      jest.spyOn(manager, 'startPreparedRun').mockImplementation((...args) => {
        replace()
        return start(...args)
      })
    }
    Object.assign(host, { aiTaskManager: manager })
    const rows = [{ instanceId: 'one', state: 'idle', slotKey: 'none',
      task: { file: task, name: 'Task', frontmatter: fm, path: task.path, taskId: fm.taskId } }] as unknown as TaskInstance[]
    const view = Object.create(TaskChuteView.prototype) as {
      startLinkedAiTask: (row: TaskInstance, choice: unknown) => Promise<TaskInstance | null>
    }
    const starter = new TaskActionAiTaskStarter({
      getVisibleInstances: () => rows, getCandidateInstances: () => [], isAiRunActive: key => manager.hasTaskRunLifecycle(key),
      startAiTask: (row, choice) => view.startLinkedAiTask(row, choice), findTaskFileByTaskId: jest.fn(),
      loadCandidate: jest.fn(), hasExecutionHistory: jest.fn(), moveCandidateToDay: jest.fn(), dropCandidate: jest.fn(),
    })
    const timer = jest.fn(async (row: TaskInstance) => { row.state = 'running'; return true })
    Object.assign(view, {
      app, plugin: host, aiTaskStarter: starter, taskInstances: rows, linkedAiTaskCandidates: [], aiStartGenerations: new WeakMap(), taskReloadCoordinator: { settled: async () => undefined },
      currentDate: new Date(),
      taskExecutionService: { startInstance: timer }, renderTaskList: jest.fn(), notifyAiRunArgs: jest.fn(), notifyAiRunError: jest.fn(),
      saveRunningTasksState: jest.fn(), removeRunningTaskRecord: jest.fn(),
    })
    Object.assign(app.workspace, { getLeavesOfType: () => [{ view }] })
    try {
      const tree = new GoalTreeView({ app } as never, host as never)
      Object.assign(tree, { loadTaskStates: jest.fn(), expanded: new Set([file.path]) })
      await mount(tree)
      button('.goal-tree__row--task .goal-tree__ai').click()
      await tick()
      if (stage === 'edit') original.stat.mtime++
      if (stage === 'deleted') recipe = null
      if (['replace', 'brainstorm', 'appeared', 'disabled'].includes(stage)) replace()
      changed(recipe ?? original)
      jest.advanceTimersByTime(550)
      await tick()
      aiRow('antigravity', stage === 'brainstorm' ? 'brainstorm' : 'advance').click()
      for (let i = 0; i < 80; i++) await tick()
      const runs = ['valid', 'disabled', 'custom'].includes(stage) ? 1 : 0
      expect(dispatch).toHaveBeenCalledTimes(runs)
      expect(timer).toHaveBeenCalledTimes(stage === 'dispatch' ? 1 : runs)
      if (!runs) expect(rows[0].state).toBe('idle')
      expect(manager.getRuns()).toHaveLength(runs)
      if (runs) {
        const [request] = dispatch.mock.calls[0]
        expect(request.host).toBe('antigravity')
        const args = buildTerminalArgs(request.extraArgs, request.prompt, request.host).join(' ')
        expect(args).not.toContain('Other recipe')
        expect(args.includes('Original recipe')).toBe(enabled)
      }
      if (!runs) expect(manager.hasTaskRunLifecycle(task.path)).toBe(false)
      if (!enabled || stage === 'outside' || (!runs && stage !== 'lookup' && stage !== 'dispatch')) expect(read).not.toHaveBeenCalled()
    } finally {
      manager.dispose()
      jest.useRealTimers()
    }
  },
)

test.each(['before', 'redraw', 'open', 'delivery', 'index'])('a revised board project needs a fresh pick (%s)', async phase => {
  const { project, nextGoal, view, start, publish, disk, write } = await mountedBoard()
  const select = () => button('.project-board-card__ai').click()
  const confirm = () => aiRow('antigravity')?.click()
  jest.mocked(Notice).mockClear()
  if (phase === 'open' || phase === 'delivery') {
    select()
    await tick()
    if (phase === 'delivery') confirm()
  }
  disk.title = 'Revised'
  disk.goal = '[[Next]]'
  if (phase !== 'index') project.stat.mtime++
  publish()
  if (phase === 'redraw') view.onGoalFeatureSettingsChanged()
  expect(button('.project-board-card__title').textContent).toBe('Old')
  if (phase !== 'open' && phase !== 'delivery') select()
  await tick()
  if (phase !== 'delivery') confirm()
  for (let i = 0; i < 5; i++) await tick()
  expect(start).not.toHaveBeenCalled()
  expect(write).not.toHaveBeenCalled()
  expect(Notice).toHaveBeenCalledTimes(1)
  expect(Notice).toHaveBeenCalledWith(expect.stringMatching(/choose again/i))
  expect(button('.project-board-card__title').textContent).toBe('Revised')
  select()
  await tick()
  confirm()
  for (let i = 0; i < 5; i++) await tick()
  expect(start).toHaveBeenCalledTimes(1)
  expect(start.mock.calls[0][2].goal).toBe(nextGoal)
  expect(start.mock.calls[0][2].choice?.host).toBe('antigravity')
  publish()
})

test.each(['delayed', 'before index', 'immediate', 'completed', 'failed'])(
  'a board reorder cannot undo the status after a brainstorm (%s)', async route => {
    const { view, start, publish, project, disk, write } = await mountedBoard()
    if (route === 'failed') start.mockResolvedValueOnce(null)
    if (route === 'immediate' || route === 'completed') {
      const original = write.getMockImplementation()!
      write.mockImplementationOnce(async (file, edit) => {
        if (route === 'completed') disk.status = 'done'
        await original(file, edit)
        if (route === 'immediate') publish()
      })
    }
    button('.project-board-card__ai').click()
    await tick()
    aiRow('antigravity').click()
    for (let i = 0; i < 6; i++) await tick()
    const expected = route === 'failed' ? 'todo' : route === 'completed' ? 'done' : 'in-progress'
    expect(start).toHaveBeenCalledTimes(1)
    expect(write).toHaveBeenCalledTimes(route === 'failed' ? 0 : 1)
    expect(disk.status).toBe(expected)
    if (route !== 'before index') publish()
    await tick()
    const state = view as unknown as {
      items: { status: string; frontmatter: Record<string, unknown> }[]
      handleStatusChange(path: string, status: string): Promise<void>
    }
    const column = button('.project-board-card').dataset.status!
    const beforeReorder = state.items[0].status
    await state.handleStatusChange(project.path, column)
    expect(disk.status).toBe(expected)
    expect(column).toBe(expected)
    expect(beforeReorder).toBe(expected)
    publish()
    await tick()
    expect(button('.project-board-card').dataset.status).toBe(expected)
    expect(state.items[0]).toMatchObject({ status: expected, frontmatter: { status: expected } })
  },
)

async function openBoard({ app, host, file }: ReturnType<typeof goalHost>) {
  const boardService = { loadProjectItems: () => [{ file, path: file.path, displayTitle: 'Draft', status: 'todo' }] }
  const view = new ProjectBoardView({ app } as never, host as never, { boardService: boardService as never })
  Object.assign(view, { app, containerEl: document.body.createDiv() })
  await ProjectBoardView.prototype.onOpen.call(view)
  button('.project-board-card__ai').click()
  await tick()
  return view
}

test.each(['moved', 'replaced', 'during choice'])('a stale board card reloads before a fresh pick (%s)', async route => {
  const { app, host, note } = goalHost()
  const path = 'Projects/Draft.md'
  const old = Object.assign(note('Draft'), { path })
  const files = [old]
  const projects = Object.assign(new TFolder(), { path: 'Projects', children: files })
  const lookup = app.vault.getAbstractFileByPath
  Object.assign(app.vault, { getAbstractFileByPath: (key: string) =>
    key === projects.path ? projects : files.find(file => file.path === key) ?? lookup(key) })
  const write = jest.fn(async (_file: TFile, edit: (fm: Record<string, unknown>) => void) => { edit({}) })
  Object.assign(app, { fileManager: { processFrontMatter: write } })
  const start = jest.spyOn(sessions, 'startProjectSession').mockResolvedValue('run')
  const loadProjectItems = jest.fn(() => files.filter(file => file.path.startsWith('Projects/'))
    .map(file => ({ file, path: file.path, displayTitle: file.basename, status: 'todo' })))
  const view = new ProjectBoardView({ app } as never, host as never, { boardService: { loadProjectItems } as never })
  Object.assign(view, { app, containerEl: document.body.createDiv() })
  await ProjectBoardView.prototype.onOpen.call(view)
  const stale = button('.project-board-card__ai')
  if (route === 'during choice') {
    stale.click()
    await tick()
  }
  if (route === 'replaced') files.pop()
  else Object.assign(old, { path: 'Archive/Other.md', basename: 'Other' })
  const replacement = Object.assign(note('Draft'), { path })
  files.push(replacement)
  jest.mocked(Notice).mockClear()
  expect(button('.project-board-card').dataset.path).toBe(path)
  if (route !== 'during choice') stale.click()
  await tick()
  aiRow('antigravity')?.click()
  await tick()
  await tick()
  expect(start).not.toHaveBeenCalled()
  expect(write).not.toHaveBeenCalled()
  expect(Notice).toHaveBeenCalledTimes(1)
  expect(Notice).toHaveBeenCalledWith(expect.stringMatching(/choose again/i))
  expect(stale.isConnected).toBe(false)
  expect(loadProjectItems).toHaveBeenCalledTimes(2)
  button('.project-board-card__ai').click()
  await tick()
  aiRow('antigravity').click()
  await tick()
  await tick()
  expect(start).toHaveBeenCalledTimes(1)
  expect(start.mock.calls[0][1]).toBe(replacement)
  expect(write).toHaveBeenCalledTimes(1)
  expect(write.mock.calls[0][0]).toBe(replacement)
})

test('board updates wait for the chooser, then restore its button on Escape', async () => {
  const view = await openBoard(goalHost())
  const original = button('.project-board-card__ai')
  view.onGoalFeatureSettingsChanged()
  await tick()
  expect(aiRow('antigravity')).not.toBeNull()
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await tick()
  expect(original.isConnected).toBe(false)
  expect(document.activeElement).toBe(button('.project-board-card__ai'))
})

test.each(['tree', 'goals', 'board'])('a replacement at the same path cannot receive a stale %s request', async kind => {
  const fixture = goalHost()
  const { app, host, mount, note, folder } = fixture
  const goalStart = jest.spyOn(sessions, 'startGoalSession').mockResolvedValue(null)
  const projectStart = jest.spyOn(sessions, 'startProjectSession').mockResolvedValue(null)
  if (kind === 'board') {
    await openBoard(fixture)
  } else {
    if (kind === 'tree') await mount(new GoalTreeView({ app } as never, host as never))
    else await mount(new GoalsView({ app } as never, host as never))
    button(kind === 'tree' ? '.goal-tree__ai' : '.goals-view__brainstorm').click()
  }
  await tick()
  folder.children[0] = note('Draft')
  jest.mocked(Notice).mockClear()
  aiRow('antigravity').click()
  await tick()
  expect(goalStart).not.toHaveBeenCalled()
  expect(projectStart).not.toHaveBeenCalled()
  expect(Notice).toHaveBeenCalledTimes(1)
  expect(Notice).toHaveBeenCalledWith(expect.stringMatching(/choose again/i))
})

test('a tree target removed during a pending refresh closes the picker and drops stale rows', async () => {
  const { app, host, mount, folder } = goalHost()
  const view = new GoalTreeView({ app } as never, host as never)
  await mount(view)
  button('.goal-tree__ai').click()
  await tick()
  folder.children.length = 0
  view.refresh()
  await tick()
  expect(menu()).toBeNull()
  expect(button('.goal-tree__ai')).toBeNull()
})

test('choosing another goal during delivery never launches or refocuses the previous one', async () => {
  const { app, host, mount, note, folder } = goalHost()
  const next = note('Next')
  folder.children.push(next)
  const start = jest.spyOn(sessions, 'startGoalSession').mockResolvedValue(null)
  const view = new GoalsView({ app } as never, host as never)
  await mount(view)
  button('.goals-view__brainstorm').click()
  await tick()
  aiRow('antigravity').click()
  view.select(next.path)
  anchor.focus()
  await tick()
  expect(start).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(anchor)
})

test('closing the tree before a confirmed choice is delivered cancels its launch', async () => {
  const { app, host, mount } = goalHost()
  const view = new GoalTreeView({ app } as never, host as never)
  const start = jest.spyOn(sessions, 'startGoalSession').mockResolvedValue(null)
  await mount(view)
  button('.goal-tree__ai').click()
  await tick()
  aiRow('antigravity').click()
  await GoalTreeView.prototype.onClose.call(view)
  expect(start).not.toHaveBeenCalled()
})

const unfinishedList = '## 目的\n\n- 手順\n  ```sh\n  npm run dev\n\n## 達成ライン\n\n30人\n\n## メモ\n\n```sh\nnpm test\n```'
const repairedList = unfinishedList.replace('npm run dev', 'npm run dev\n  ```')

async function sectionEditor(initial = unfinishedList) {
  const { app, host, mount, file, folder, note, changed } = goalHost()
  const other = note('Other')
  folder.children.push(other)
  let body = initial
  let gate: Promise<void> | undefined
  const process = jest.fn(async (target: TFile, edit: (content: string) => string) => {
    expect(target).toBe(file)
    if (gate) await gate
    body = edit(body)
    changed(file)
  })
  const cachedRead = jest.fn(async (target: TFile) => target === file ? body : '## Purpose\n\nSeparate')
  Object.assign(app.vault, { cachedRead, process })
  const view = new GoalsView({ app } as never, host as never)
  await mount(view)
  const flush = async () => { for (let i = 0; i < 10; i++) await tick() }
  const area = (key: string) => view.contentEl.querySelector<HTMLTextAreaElement>('[data-section="' + key + '"]')!
  const latest = (key: string) => area(key).parentElement!.querySelector<HTMLButtonElement>('.taskchute-show-latest')
  const select = async (target: TFile) => { view.select(target.path); await flush() }
  await select(file)
  jest.mocked(Notice).mockClear()
  return {
    area, latest, file, other, select, flush, process, cachedRead,
    text: () => body,
    sync: (value: string) => { body = value },
    delay: () => {
      let finish!: () => void
      gate = new Promise<void>(resolve => { finish = resolve })
      return async () => { finish(); await flush() }
    },
    edit: async (key: string, text: string) => {
      const input = area(key)
      input.focus()
      input.value = text
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.blur()
      await flush()
    },
    close: () => GoalsView.prototype.onClose.call(view),
  }
}

describe('a goal edit that could change another section', () => {
  beforeEach(() => setObsidianLanguage('en'))

  test.each(['purpose', 'successLine'] as const)('keeps the draft across goals when a fenced example blocks %s', async key => {
    const example = '## Purpose\n\nDraft\n\n```md\n## Success line\n\nTen\n```\n'
    const before = key === 'purpose' ? example + '\n## Success line\n\nThirty\n' : example
    const s = await sectionEditor(before)
    await s.edit(key, 'Preview')
    expect(s.text()).toBe(before)
    expect(s.area(key).value).toBe('Preview')
    expect(Notice).toHaveBeenCalledWith(expect.stringContaining('Open the note'), 15000)
    await s.select(s.other)
    expect(s.area(key).value).not.toBe('Preview')
    await s.select(s.file)
    expect(s.area(key).value).toBe('Preview')
    expect(s.latest(key)).toBeTruthy()
    expect(s.text()).toBe(before)
    expect(Notice).toHaveBeenCalledTimes(1)
    await s.close()
  })

  test('checks a fenced example synced just before appending a missing section', async () => {
    const s = await sectionEditor('## Purpose\n\nDraft\n')
    const finish = s.delay()
    await s.edit('successLine', 'Two')
    const synced = '## Purpose\n\nDraft\n\n```md\n## SuCcEsS LiNe\nOne\n```\n'
    s.sync(synced)
    await finish()
    expect(s.text()).toBe(synced)
    expect(s.area('successLine').value).toBe('Two')
    expect(s.latest('successLine')).toBeTruthy()
    expect(Notice).toHaveBeenCalledTimes(1)
    expect(Notice).toHaveBeenCalledWith(expect.stringContaining('Open the note'), 15000)
    await s.close()
  })

  test.each([
    ['unclosed list', unfinishedList, 'purpose', 'Preview'],
    ['one sentence', unfinishedList, 'purpose', unfinishedList.slice('## 目的\n\n'.length).replace('手順', '更新')],
    ['hidden success line', unfinishedList, 'successLine', 'Two'],
    ['hidden notes', unfinishedList, 'notes', 'Saturday'],
    ['nested names', '- ```\n  ```\n# Purpose\n- ```\n  ```\n### Purpose\n\nBuild\n\n## Notes\n\nFriday\n', 'purpose', 'Preview'],
    ['nested names without code', '# Purpose\nx\n### Purpose\nBuild\n## Notes\nFriday', 'purpose', 'Preview'],
    ['deeper notes', '# 目的\r\nBuild\r\n## メモ\r\nFriday', 'purpose', ''],
    ['mixed levels', '## Notes\n```\n```x```\n# Purpose\nBuild\n```', 'notes', 'Preview'],
    ['empty success line', '---\nstatus: todo\n---\n### Success line\n```npm run dev\nplain\n``` `end`\n# メモ\n```\n* ```\n  #tag\n  ```', 'successLine', ''],
    ['mixed lengths', '## Purpose\n\n````a```b````\n\n## Success line\n\n```npm run dev```\n```\nrun\n``` ここまで\n\n## Notes\n\nFriday', 'successLine', 'Two'],
  ])('keeps the original note and the typed value for %s', async (_, before, key, value) => {
    const s = await sectionEditor(before)
    await s.edit(key, value)
    expect(s.text()).toBe(before)
    expect(Notice).toHaveBeenCalledTimes(1)
    expect(Notice).toHaveBeenCalledWith(expect.stringContaining('Open the note'), 15000)
    expect(s.area(key).value).toBe(value)
    expect(s.latest(key)?.textContent).toBe('Discard my text and show the latest')
    await s.close()
  })

  test.each([true, false])('returns before the delayed save completes: %s', async early => {
    const s = await sectionEditor()
    const finish = s.delay()
    await s.edit('purpose', 'Preview')
    expect(s.process).toHaveBeenCalledTimes(1)
    await s.select(s.other)
    expect(s.area('purpose').value).toBe('Separate')
    if (!early) await finish()
    await s.select(s.file)
    expect(s.area('purpose').value).toBe('Preview')
    if (early) await finish()
    expect(s.area('purpose').value).toBe('Preview')
    expect(s.latest('purpose')).toBeTruthy()
    expect(s.area('successLine').value).toBe('')
    expect(s.text()).toBe(unfinishedList)
    expect(Notice).toHaveBeenCalledTimes(1)
    await s.close()
  })

  test('keeps two refused fields separate across selection and rename', async () => {
    const s = await sectionEditor()
    const finish = s.delay()
    await s.edit('purpose', 'Preview')
    await s.edit('successLine', 'Two')
    await finish()
    expect(Notice).toHaveBeenCalledTimes(2)
    await s.select(s.other)
    expect(s.area('purpose').value).toBe('Separate')
    expect(s.area('successLine').value).toBe('')
    Object.assign(s.file, { path: 'Goals/Atlas.md', basename: 'Atlas' })
    await s.select(s.file)
    expect(s.area('purpose').value).toBe('Preview')
    expect(s.area('successLine').value).toBe('Two')
    s.latest('successLine')!.click()
    await s.flush()
    expect(s.area('successLine').value).toBe('')
    expect(s.area('purpose').value).toBe('Preview')
    expect(s.text()).toBe(unfinishedList)
    await s.close()
  })

  test('does not write or warn again when the original value is restored', async () => {
    const s = await sectionEditor()
    const shown = s.area('purpose').value
    await s.edit('purpose', 'Preview')
    expect(s.latest('purpose')).toBeTruthy()
    await s.edit('purpose', shown)
    expect(s.process).toHaveBeenCalledTimes(1)
    expect(Notice).toHaveBeenCalledTimes(1)
    expect(s.latest('purpose')).toBeNull()
    await s.select(s.other)
    await s.select(s.file)
    expect(s.area('purpose').value).toBe(shown)
    expect(s.text()).toBe(unfinishedList)
    await s.close()
  })

  test.each([false, true])('takes back a conflicting edit without writing (read fails: %s)', async failRead => {
    const before = '## Purpose\n\nBuild\n\n## Success line\n\n30 students\n'
    const synced = before.replace('30 students', '40 students')
    const s = await sectionEditor(before)
    const success = s.area('successLine')
    success.focus()
    success.value = '50 students'
    s.sync(synced)
    s.area('purpose').focus()
    await s.flush()
    expect(success.value).toBe('50 students')
    expect(s.latest('successLine')).toBeTruthy()
    const failure = new Error('Read failed')
    const log = jest.spyOn(console, 'error')
    if (failRead) s.cachedRead.mockRejectedValueOnce(failure)
    success.focus()
    success.value = '30 students'
    s.area('purpose').focus()
    await s.flush()
    expect(s.process).toHaveBeenCalledTimes(1)
    expect(s.text()).toBe(synced)
    expect(s.area('purpose').value).toBe('Build')
    const expected = failRead ? '30 students' : '40 students'
    expect(s.area('successLine').value).toBe(expected)
    expect(!!s.latest('successLine')).toBe(failRead)
    expect(Notice).toHaveBeenCalledTimes(failRead ? 2 : 1)
    await s.select(s.other)
    await s.select(s.file)
    expect(s.area('successLine').value).toBe(expected)
    expect(!!s.latest('successLine')).toBe(failRead)
    if (failRead) {
      expect(Notice).toHaveBeenLastCalledWith('Could not save the goal.')
      expect(log).toHaveBeenCalledWith('[Goals] Could not save the goal', failure)
      s.latest('successLine')!.click()
      await s.flush()
      expect(s.area('successLine').value).toBe('40 students')
      expect(s.latest('successLine')).toBeNull()
      expect(s.text()).toBe(synced)
    }
    await s.close()
  })

  test.each([true, false])('a failed write keeps the latest input and button across goals only with a prior draft (%s)', async draft => {
    const s = await sectionEditor()
    const shown = s.area('purpose').value
    if (draft) await s.edit('purpose', 'Preview')
    const failure = new Error('Write failed')
    const log = jest.spyOn(console, 'error')
    s.process.mockRejectedValueOnce(failure)
    await s.edit('purpose', 'Preview 2')
    expect(log).toHaveBeenCalledWith('[Goals] Could not save the goal', failure)
    expect(Notice).toHaveBeenCalledTimes(draft ? 2 : 1)
    expect(Notice).toHaveBeenLastCalledWith('Could not save the goal.')
    expect(s.text()).toBe(unfinishedList)
    expect(s.area('purpose').value).toBe(draft ? 'Preview 2' : shown)
    expect(!!s.latest('purpose')).toBe(draft)
    await s.select(s.other)
    await s.select(s.file)
    expect(s.area('purpose').value).toBe(draft ? 'Preview 2' : shown)
    expect(!!s.latest('purpose')).toBe(draft)
    await s.close()
  })

  test('discard also cancels a second edit queued on the old panel', async () => {
    const s = await sectionEditor()
    const shown = s.area('purpose').value
    await s.edit('purpose', 'Preview')
    const finish = s.delay()
    await s.edit('purpose', 'Retry')
    await s.edit('purpose', 'Queued')
    expect(s.process).toHaveBeenCalledTimes(2)
    s.latest('purpose')!.click()
    await finish()
    await s.select(s.other)
    await s.select(s.file)
    expect(s.area('purpose').value).toBe(shown)
    expect(s.latest('purpose')).toBeNull()
    expect(Notice).toHaveBeenCalledTimes(1)
    expect(s.text()).toBe(unfinishedList)
    await s.close()
  })

  test('a successful save clears the draft after returning before it finishes', async () => {
    jest.useFakeTimers()
    try {
      const s = await sectionEditor('## Purpose\n\nBuild\n')
      const finish = s.delay()
      await s.edit('purpose', 'Preview')
      await s.select(s.other)
      await s.select(s.file)
      expect(s.area('purpose').value).toBe('Preview')
      await finish()
      await jest.advanceTimersByTimeAsync(300)
      expect(s.text()).toBe('## Purpose\n\nPreview\n')
      expect(s.area('purpose').value).toBe('Preview')
      expect(s.latest('purpose')).toBeNull()
      expect(Notice).not.toHaveBeenCalled()
      await s.close()
    } finally {
      jest.useRealTimers()
    }
  })

  test('does not resurrect discarded text after a delayed retry', async () => {
    const s = await sectionEditor()
    await s.edit('purpose', 'Preview')
    const finish = s.delay()
    await s.edit('purpose', 'Retry')
    await s.select(s.other)
    await s.select(s.file)
    expect(s.latest('purpose')).toBeTruthy()
    s.latest('purpose')!.click()
    await finish()
    await s.select(s.other)
    await s.select(s.file)
    expect(s.latest('purpose')).toBeNull()
    expect(s.area('purpose').value).toBe(unfinishedList.slice('## 目的\n\n'.length))
    expect(s.text()).toBe(unfinishedList)
    await s.close()
  })

  test('protects a synced repair until the user discards and re-enters the edit', async () => {
    const s = await sectionEditor()
    await s.edit('purpose', 'Preview')
    s.sync(repairedList)
    await s.select(s.other)
    await s.select(s.file)
    await s.edit('purpose', 'Retry')
    expect(s.text()).toBe(repairedList)
    expect(s.area('purpose').value).toBe('Retry')
    expect(Notice).toHaveBeenLastCalledWith(expect.stringContaining('changed elsewhere'))
    s.latest('purpose')!.click()
    await s.flush()
    await s.select(s.other)
    await s.select(s.file)
    expect(s.latest('purpose')).toBeNull()
    expect(s.area('purpose').value).toBe('- 手順\n  ```sh\n  npm run dev\n  ```')
    await s.edit('purpose', 'Preview')
    expect(s.text()).toBe('## 目的\n\nPreview\n\n## 達成ライン\n\n30人\n\n## メモ\n\n```sh\nnpm test\n```')
    await s.select(s.other)
    await s.select(s.file)
    expect(['purpose', 'successLine', 'notes'].map(key => s.area(key).value)).toEqual(['Preview', '30人', '```sh\nnpm test\n```'])
    await s.close()
  })
})

const budgetNote = '### 目的\n1. ```md\n   ```\n  ~~~npm run dev~~~\n   `````\n## Budget\n  ~~~'
test.each([
  ['purpose', '- build\n  ```sh\n\tnpm ci\n\n\tnpm run build\n  ```', 'One demo', 'Friday', true],
  ['purpose', '- run\n  ```sh\nnpm ci\n\n# build\nnpm run build\n  ```', 'One demo', 'Friday', true],
  ['purpose', budgetNote, '', '', false],
  ['purpose', 'Build\n- ```sh\n  npm run dev\n  ```', 'One demo', 'Friday', true],
  ['purpose', '- run\n  ```sh\nnpm run dev\n  ```', 'One demo', 'Friday', true],
  ['purpose', '- ```sh\n  make\n  ```\n\n```md\n## c\n```', 'One demo', 'Friday', false],
  ['purpose', '```\nrun\n``` ここまで', 'One demo', 'Friday', false],
  ['purpose', '```\n```x```\n## c\n```', 'One demo', 'Friday', false],
  ['purpose', '```x```\n```\n# c\n```', 'One demo', '```', true],
  ['successLine', '```npm run dev```', '```\nrun\n``` ここまで', 'Friday', false],
] as const)('blurring %s with purpose "%s" (success line: %s)', async (key, purpose, successLine, notes, saved) => {
  const { app, host, mount } = goalHost()
  const note = (text: string) => ['## Purpose', '', text, '', '## Success line', '', successLine, '', '## Notes', '', notes, ''].join('\n')
  const before = purpose === budgetNote ? budgetNote : note(purpose)
  let body = before
  Object.assign(app.vault, {
    cachedRead: async () => body,
    process: async (_file: TFile, edit: (text: string) => string) => { body = edit(body) },
  })
  const view = new GoalsView({ app } as never, host as never)
  await mount(view)
  jest.mocked(Notice).mockClear()
  const area = view.contentEl.querySelector<HTMLTextAreaElement>(`[data-section="${key}"]`)!
  area.focus()
  area.value = 'Preview'
  area.dispatchEvent(new Event('input', { bubbles: true }))
  area.blur()
  for (let i = 0; i < 6; i++) await tick()
  expect(Notice).toHaveBeenCalledTimes(saved ? 0 : 1)
  if (!saved) expect(Notice).toHaveBeenCalledWith(expect.stringContaining('Open the note'), 15000)
  expect(body).toBe(saved ? note('Preview') : before)
  expect(area.value).toBe('Preview')
  await GoalsView.prototype.onClose.call(view)
  if (saved) {
    const reopened = new GoalsView({ app } as never, host as never)
    await mount(reopened)
    const fields = reopened.contentEl.querySelectorAll<HTMLTextAreaElement>('textarea[data-section]')
    expect(Array.from(fields, field => field.value)).toEqual(['Preview', successLine, notes])
    await GoalsView.prototype.onClose.call(reopened)
  }
})

test.each(['same panel', 'after returning', 'return only', 'two open panels'])('brainstorm waits for queued purpose edits: %s', async route => {
  jest.useFakeTimers()
  try {
    const { app, host, mount, file, folder, note, changed } = goalHost()
    const other = note('Other')
    folder.children.push(other)
    Object.assign(file, { stat: { mtime: 1 } })
    let body = '## Purpose\n\nOriginal\n'
    const writes: Array<() => void> = []
    Object.assign(app.vault, {
      cachedRead: async (target: TFile) => target === file ? body : '## Purpose\n\nOther\n',
      process: async (_file: TFile, edit: (text: string) => string) => {
        await new Promise<void>(resolve => { writes.push(resolve) })
        const next = edit(body)
        if (body !== next) {
          body = next
          file.stat.mtime++
          changed(file)
        }
      },
    })
    const started: string[] = []
    jest.spyOn(sessions, 'startGoalSession').mockImplementation(async () => { started.push(body); return null })
    const view = new GoalsView({ app } as never, host as never)
    await mount(view)
    const first = route === 'two open panels' ? new GoalsView({ app } as never, host as never) : view
    if (first !== view) await mount(first)
    const flush = () => jest.advanceTimersByTimeAsync(0)
    const edit = async (value: string, panel = view) => {
      const area = panel.contentEl.querySelector<HTMLTextAreaElement>('[data-section="purpose"]')!
      area.focus()
      area.value = value
      button('.goals-view__brainstorm').focus()
      await flush()
    }
    jest.mocked(Notice).mockClear()
    await edit('A', first)
    if (route === 'after returning' || route === 'return only') {
      view.select(other.path)
      await flush()
      view.select(file.path)
      await flush()
    }
    const latest = route === 'return only' ? 'A' : route === 'same panel' ? 'B' : 'C'
    if (route !== 'return only') await edit(latest)
    button('.goals-view__brainstorm').click()
    await flush()
    aiRow('antigravity').click()
    await flush()
    expect(started).toEqual([])
    while (writes.length) {
      writes.shift()!()
      await flush()
    }
    expect(body).toBe('## Purpose\n\n' + latest + '\n')
    if (route === 'return only') {
      expect(started).toEqual([])
      expect(Notice).toHaveBeenCalledTimes(1)
    } else {
      expect(started).toEqual([body])
      expect(Notice).not.toHaveBeenCalled()
    }
    if (first !== view) await GoalsView.prototype.onClose.call(first)
    await GoalsView.prototype.onClose.call(view)
  } finally {
    jest.useRealTimers()
  }
})

test.each(['open', 'delivery', 'local', 'pending', 'after save', 'verification'])(
  'a goal brainstorm only follows the displayed revision and its own edits (%s)', async route => {
    jest.useFakeTimers()
    try {
      const { app, host, mount, file, changed } = goalHost()
      Object.assign(file, { stat: { mtime: 1 } })
      let body = '## Purpose\n\nOriginal\n'
      let failRead = route === 'verification'
      let finish!: () => void
      Object.assign(app.vault, {
        cachedRead: async () => {
          if (failRead && body.includes('Local')) {
            failRead = false
            throw new Error('unavailable')
          }
          return body
        },
        process: async (_file: TFile, edit: (text: string) => string) => {
          if (route === 'pending') await new Promise<void>(resolve => { finish = resolve })
          body = edit(body)
          file.stat.mtime++
          changed(file)
        },
      })
      const start = jest.spyOn(sessions, 'startGoalSession').mockResolvedValue(null)
      const view = new GoalsView({ app } as never, host as never)
      await mount(view)
      const area = () => view.contentEl.querySelector<HTMLTextAreaElement>('[data-section="purpose"]')!
      expect(area().value).toBe('Original')
      if (route === 'local' || route === 'pending' || route === 'after save' || route === 'verification') {
        area().focus()
        area().value = 'Local'
        button('.goals-view__brainstorm').focus()
      }
      button('.goals-view__brainstorm').click()
      for (let i = 0; i < 5; i++) await tick()
      const choice = aiRow('antigravity')
      if (route === 'delivery' || route === 'pending') choice.click()
      if (route === 'pending') {
        await tick()
        expect(start).not.toHaveBeenCalled()
        finish()
        for (let i = 0; i < 6; i++) await tick()
      } else if (route === 'verification') {
        expect(area().value).toBe('Local')
      } else if (route !== 'local') {
        body = '## Purpose\n\nExternal\n'
        file.stat.mtime++
        changed(file)
      }
      jest.advanceTimersByTime(600)
      await tick()
      if (route !== 'delivery' && route !== 'pending') choice.click()
      for (let i = 0; i < 5; i++) await tick()
      if (route === 'local' || route === 'pending') {
        expect(body).toContain('Local')
        expect(start).toHaveBeenCalledTimes(1)
      } else {
        expect(start).not.toHaveBeenCalled()
        jest.advanceTimersByTime(600)
        await tick()
        expect(area().value).toBe(route === 'verification' ? 'Local' : 'External')
        button('.goals-view__brainstorm').click()
        await tick()
        aiRow('antigravity').click()
        await tick()
        expect(start).toHaveBeenCalledTimes(1)
      }
    } finally {
      jest.useRealTimers()
    }
  },
)

test.each(['late', 'concurrent'])('board status survives %s indexing and an order-only drag', async route => {
  jest.useFakeTimers()
  try {
    const { view, publish, project, disk, write } = await mountedBoard()
    button('.project-board-card__ai').click()
    await tick()
    aiRow('antigravity').click()
    for (let i = 0; i < 6; i++) await tick()
    expect(disk.status).toBe('in-progress')
    jest.advanceTimersByTime(3100)
    await tick()
    const before = button('.project-board-card').dataset.status
    publish()
    await tick()
    const column = button('.project-board-card').dataset.status!
    const original = write.getMockImplementation()!
    write.mockImplementationOnce(async (file, edit) => {
      if (route === 'concurrent') Object.assign(disk, { status: 'done', completed: '2026-01-01' })
      await original(file, edit)
    })
    await (view as unknown as { handleStatusChange(path: string, status: string): Promise<void> })
      .handleStatusChange(project.path, column)
    expect(disk.status).toBe(route === 'late' ? 'in-progress' : 'done')
    if (route === 'concurrent') expect(disk).toHaveProperty('completed', '2026-01-01')
    expect(disk).toHaveProperty('order', 0)
    expect(before).toBe('in-progress')
    expect(column).toBe('in-progress')
    publish()
    await tick()
    expect(button('.project-board-card').dataset.status).toBe(disk.status)
  } finally {
    jest.useRealTimers()
  }
})

test.each(['escape', 'outside', 'moved'])('saving goal notes defers a redraw and respects focus after %s', async route => {
  jest.useFakeTimers()
  try {
    const { app, host, mount } = goalHost()
    const view = new GoalsView({ app } as never, host as never)
    await mount(view)
    const area = view.contentEl.querySelector<HTMLTextAreaElement>('.goals-view__text--notes')!
    area.focus()
    area.value = 'Updated'
    const brainstorm = button('.goals-view__brainstorm')
    brainstorm.focus()
    brainstorm.click()
    await tick()
    expect(app.vault.process).toHaveBeenCalledTimes(1)
    jest.advanceTimersByTime(251)
    await tick()
    expect(aiRow('antigravity')).not.toBeNull()
    expect(brainstorm.isConnected).toBe(true)
    if (route === 'outside') {
      anchor.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      anchor.focus()
    } else {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      if (route === 'moved') {
        await Promise.resolve()
        anchor.focus()
      }
    }
    await tick()
    jest.advanceTimersByTime(251)
    await tick()
    if (route === 'outside') {
      jest.advanceTimersByTime(251)
      await tick()
    }
    expect(brainstorm.isConnected).toBe(false)
    expect(button('.goals-view__brainstorm')).not.toBeNull()
    expect(document.activeElement).toBe(route === 'escape' ? button('.goals-view__brainstorm') : anchor)
  } finally {
    jest.useRealTimers()
  }
})

test.each(['escape', 'launch', 'external'])('goal rename while choosing respects the initiating editor (%s)', async route => {
  jest.useFakeTimers()
  try {
    const { app, host, mount, file } = goalHost()
    let renamed!: (file: TFile, previous: string) => void
    app.vault.on.mockImplementation((event, listener) => { if (event === 'rename') renamed = listener })
    let finish!: () => void
    const move = (path: string) => {
      const previous = file.path
      file.path = path
      file.basename = 'Changed'
      renamed(file, previous)
    }
    Object.assign(app, { fileManager: { renameFile: async (_file: TFile, path: string) => {
      await new Promise<void>(resolve => { finish = resolve })
      move(path)
    } } })
    const start = jest.spyOn(sessions, 'startGoalSession').mockResolvedValue(null)
    const view = new GoalsView({ app } as never, host as never)
    await mount(view)
    const name = view.contentEl.querySelector<HTMLInputElement>('.goals-view__name')!
    name.focus()
    if (route !== 'external') name.value = 'Changed'
    const ai = button('.goals-view__brainstorm')
    ai.focus()
    await tick()
    ai.click()
    await tick()
    const chosen = aiRow('antigravity')
    expect(chosen).not.toBeNull()
    if (route === 'external') move('Goals/Changed.md')
    else finish()
    await tick()
    jest.advanceTimersByTime(251)
    await tick()
    expect(file.path).toBe('Goals/Changed.md')
    if (route === 'external') {
      chosen.click()
      await tick()
      expect(start).not.toHaveBeenCalled()
      expect(chosen.isConnected).toBe(false)
      return
    }
    expect(chosen.isConnected).toBe(true)
    if (route === 'escape') document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    else chosen.click()
    await tick()
    await tick()
    if (route === 'escape') {
      expect(start).not.toHaveBeenCalled()
      expect(document.activeElement).toBe(button('.goals-view__brainstorm'))
    } else expect(start).toHaveBeenCalledWith(host, file, 'brainstorm', expect.anything())
  } finally {
    jest.useRealTimers()
  }
})

test.each(['refresh', 'switch', 'replace', 'close'])('an accepted choice waits for its own goal rename during %s', async route => {
  jest.useFakeTimers()
  try {
    const { app, host, mount, file, note, changed, folder } = goalHost()
    const other = note('Other')
    folder.children.push(other)
    let renamed!: (file: TFile, previous: string) => void
    app.vault.on.mockImplementation((event, listener) => { if (event === 'rename') renamed = listener })
    let finish!: () => void
    Object.assign(app, { fileManager: { renameFile: async (_file: TFile, path: string) => {
      await new Promise<void>(resolve => { finish = resolve })
      const previous = file.path
      file.path = path
      file.basename = 'Changed'
      renamed(file, previous)
    } } })
    const start = jest.spyOn(sessions, 'startGoalSession').mockResolvedValue(null)
    const view = new GoalsView({ app } as never, host as never)
    await mount(view)
    const name = view.contentEl.querySelector<HTMLInputElement>('.goals-view__name')!
    name.focus()
    name.value = 'Changed'
    const ai = button('.goals-view__brainstorm')
    ai.focus()
    await tick()
    ai.click()
    await tick()
    changed(other)
    jest.advanceTimersByTime(251)
    await tick()
    aiRow('antigravity').click()
    await tick()
    expect(start).not.toHaveBeenCalled()
    if (route === 'switch') view.select(other.path)
    if (route === 'replace') folder.children[0] = note('Changed')
    if (route === 'close') await GoalsView.prototype.onClose.call(view)
    finish()
    for (let i = 0; i < 8; i++) await tick()
    jest.advanceTimersByTime(251)
    await tick()
    expect(file.path).toBe('Goals/Changed.md')
    if (route === 'refresh') {
      expect(start).toHaveBeenCalledTimes(1)
      expect(start).toHaveBeenCalledWith(host, file, 'brainstorm', expect.objectContaining({
        choice: expect.objectContaining({ host: 'antigravity' }),
      }))
    } else expect(start).not.toHaveBeenCalled()
  } finally {
    jest.useRealTimers()
  }
})

test('mobile keeps the existing desktop notice without starting detection', async () => {
  const desktop = Platform.isDesktop
  try {
    Platform.isDesktop = false
    mockDetect.mockClear()
    await expect(open()).resolves.toBeNull()
    expect(Notice).toHaveBeenCalledWith(expect.stringContaining('desktop'))
    expect(mockDetect).not.toHaveBeenCalled()
  } finally {
    Platform.isDesktop = desktop
  }
})

test('a runtime with picked preparation but no final session check refuses before opening', async () => {
  const old = { startAgentSession: jest.fn(), preparePickedRun: jest.fn() }
  const result = pickAiLaunch(anchor, { ...plugin, aiTaskManager: old } as never, 'goal')
  await tick()
  aiRow('antigravity')?.click()
  await expect(result).resolves.toBeNull()
  expect(old.startAgentSession).not.toHaveBeenCalled()
  expect(Notice).toHaveBeenCalledWith(expect.stringMatching(/reload/i))
})

test.each(['goal', 'project', 'task'] as const)('an older manager cannot silently accept a %s pick', async kind => {
  const legacy = { startAgentSession: jest.fn(), startRun: jest.fn() }
  const result = pickAiLaunch(anchor, { ...plugin, aiTaskManager: legacy } as never, kind)
  expect(menu()).toBeNull()
  await expect(result).resolves.toBeNull()
  expect(Notice).toHaveBeenCalledWith(expect.stringMatching(/reload|restart/i))
  expect(legacy.startAgentSession).not.toHaveBeenCalled()
  expect(legacy.startRun).not.toHaveBeenCalled()
})

test('opening the picker asks each listed CLI for its models when the list is stale', async () => {
  const stale = jest.spyOn(catalog, 'refreshIfStale')
  void open()
  await tick()
  expect(stale.mock.calls.map(([host]) => host)).toEqual(['antigravity', 'claude', 'cursor'])
})
