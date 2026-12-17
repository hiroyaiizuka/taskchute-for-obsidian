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
import { AiModelCatalog } from '@/features/ai-task/models/AiModelCatalog'

jest.mock('obsidian', () => ({ ...jest.requireActual('obsidian'), FileSystemAdapter: class {} }))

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
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  document.body.replaceChildren()
  jest.restoreAllMocks()
})

test('one panel, default first, disabled or unsupported rows, one-shot effort and mode', async () => {
  const before = JSON.stringify(settings)
  const result = open()
  await tick()
  const start = button('[data-ai-start="antigravity"]')
  expect(Array.from(document.querySelectorAll('[data-ai-start]'), el => el.getAttribute('data-ai-start')))
    .toEqual(['antigravity', 'claude', 'cursor'])
  expect(start.textContent).toMatch(/Advance.*Antigravity.*Default.*Gemini 4 Neon/i)
  expect(button('[data-ai-start="cursor"]').disabled).toBe(true)
  expect(document.querySelectorAll('[data-ai-effort]')).toHaveLength(1)
  expect(document.querySelectorAll('.ai-launch-picker__dash')).toHaveLength(2)
  button('[data-mode="brainstorm"]').click()
  expect(start.textContent).toMatch(/Brainstorm/)
  const effort = button('[data-ai-effort="antigravity"]')
  effort.click()
  expect(document.querySelectorAll('.ai-launch-picker')).toHaveLength(1)
  expect(button('[data-effort="high"]').textContent).toContain('Default')
  button('[data-effort="automatic"]').click()
  expect(effort.classList.contains('is-changed')).toBe(true)
  start.click()
  start.click()
  await expect(result).resolves.toEqual({
    host: 'antigravity', modelId: 'gemini-4-neon', effort: 'automatic', mode: 'brainstorm',
  })
  expect(JSON.stringify(settings)).toBe(before)
  const reopened = open(true)
  await tick()
  expect(document.querySelector('[data-mode]')).toBeNull()
  expect(button('[data-ai-effort]').textContent).toContain('High')
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  await expect(reopened).resolves.toBeNull()
  expect(document.activeElement).toBe(anchor)
})

test('single host, advertised efforts only, outside dismissal and superseded selection', async () => {
  jest.spyOn(catalog, 'find').mockReturnValue({ id: 'gemini-4-neon', label: 'Neon', reasoningLevels: ['low', 'high'] })
  const first = open()
  const current = pickAiLaunch(anchor, { ...plugin, settings: { ...settings, aiTaskEnabledHosts: ['antigravity'] } } as never, 'task')
  await tick()
  expect(document.querySelectorAll('[data-ai-start]')).toHaveLength(1)
  button('[data-ai-effort]').click()
  expect(Array.from(document.querySelectorAll('[data-effort]'), el => el.getAttribute('data-effort')))
    .toEqual(['automatic', 'low', 'high'])
  document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
  expect(document.querySelector('.ai-launch-picker')).toBeNull()
  await expect(first).resolves.toBeNull()
  await expect(current).resolves.toBeNull()
})

test('keyboard traversal skips collapsed options and disabled rows', async () => {
  const result = open(true)
  await tick()
  const tab = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
  tab()
  expect(document.activeElement).toBe(button('[data-ai-start="antigravity"]'))
  tab()
  expect(document.activeElement).toBe(button('[data-ai-effort]'))
  tab()
  expect(document.activeElement).toBe(button('[data-ai-start="claude"]'))
  tab()
  expect(document.activeElement).toBe(button('[data-ai-start="antigravity"]'))
  button('[data-ai-start="cursor"]').click()
  expect(document.querySelector('.ai-launch-picker')).not.toBeNull()
  button('[data-ai-start="claude"]').click()
  await expect(result).resolves.toEqual({ host: 'claude', modelId: 'haiku', effort: 'automatic', mode: 'brainstorm' })
})

test.each(['body', 'origin', 'outside'])('Escape with focus on %s closes the front picker and restores its anchor', async focus => {
  const selection = open()
  await tick()
  if (focus === 'body') (document.activeElement as HTMLElement).blur()
  else if (focus === 'origin') anchor.focus()
  else document.body.createEl('button').focus()
  const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  document.activeElement!.dispatchEvent(escape)
  expect(document.querySelector('.ai-launch-picker')).toBeNull()
  expect(escape.defaultPrevented).toBe(true)
  expect(document.activeElement).toBe(anchor)
  await expect(selection).resolves.toBeNull()
})

test('a modal opened above the picker gets Escape first, even if focus fell back to the body', async () => {
  const selection = open()
  await tick()
  const front = document.body.createDiv({ cls: 'modal-container' })
  const other = front.createEl('button')
  other.focus()
  const escape = () => {
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    document.activeElement!.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
    expect(document.querySelector('.ai-launch-picker')).not.toBeNull()
  }
  escape()
  other.blur()
  escape()
  front.remove()
  document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  expect(document.querySelector('.ai-launch-picker')).toBeNull()
  await expect(selection).resolves.toBeNull()
})

test('same-agent task defaults refer to the note, never the CLI model it overrides', async () => {
  jest.spyOn(catalog, 'defaultModel').mockResolvedValue('haiku')
  const host = { ...plugin, settings: { aiTaskEnabled: true, aiTaskEnabledHosts: ['claude', 'codex'] } }
  const result = pickAiLaunch(anchor, host as never, 'task', false, { taskHost: 'claude' })
  await tick()
  const row = button('[data-ai-start="claude"]')
  expect(row.textContent).toContain('Use task settings')
  expect(row.textContent).not.toContain('haiku')
  expect(button('[data-ai-start="codex"]').textContent).not.toContain('Use task settings')
  row.click()
  const note = { host: 'claude' as const, args: ['--model=opus', '--effort=high'] }
  expect(pickedTaskConfig(note, (await result)!)).toEqual(note)
})

test('Tab stays inside a brainstorm panel during detection and with no detected agents', async () => {
  const result = pickAiLaunch(anchor, {
    ...plugin, settings: { aiTaskEnabled: true, aiTaskEnabledHosts: ['cursor'] },
  } as never, 'goal', true)
  for (const shiftKey of [false, true]) {
    const tab = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true })
    document.activeElement!.dispatchEvent(tab)
    expect(tab.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(document.querySelector('.ai-launch-picker'))
    await tick()
  }
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  await expect(result).resolves.toBeNull()
})

test('the open panel follows a pending catalog refresh without changing the model, mode or settings', async () => {
  let levels = ['low', 'high']
  const live = new AiModelCatalog({}, async () => [
    { id: 'gemini-4-neon', label: 'Neon', reasoningLevels: levels },
  ])
  await live.refresh('antigravity')
  const before = JSON.stringify(settings)
  const host = { ...plugin, aiTaskManager: { ...plugin.aiTaskManager, getModelCatalog: () => live } }
  levels = ['low']
  const pending = live.refresh('antigravity')
  const result = pickAiLaunch(anchor, host as never, 'goal')
  await pending
  await tick()
  expect(button('[data-ai-effort="antigravity"]').textContent).toContain('Auto')
  button('[data-mode="brainstorm"]').click()
  button('[data-ai-effort="antigravity"]').click()
  expect(button('[data-effort="high"]')).toBeNull()
  button('[data-effort="low"]').click()
  levels = ['low', 'medium']
  await live.refresh('antigravity')
  expect(button('[data-ai-effort="antigravity"]').textContent).toContain('Low')
  button('[data-ai-start="antigravity"]').click()
  await expect(result).resolves.toEqual({
    host: 'antigravity', modelId: 'gemini-4-neon', effort: 'low', mode: 'brainstorm',
  })
  expect(JSON.stringify(settings)).toBe(before)
})

test('a stale effort at click time cannot escape the picker', async () => {
  const result = open()
  await tick()
  jest.spyOn(catalog, 'find').mockReturnValue({ id: 'gemini-4-neon', label: 'Neon', reasoningLevels: ['low'] })
  button('[data-ai-start="antigravity"]').click()
  expect(button('[data-ai-effort="antigravity"]')?.textContent).toContain('Auto')
  button('[data-ai-start="antigravity"]').click()
  await expect(result).resolves.toEqual({
    host: 'antigravity', modelId: 'gemini-4-neon', effort: 'automatic', mode: 'advance',
  })
})

function goalHost() {
  const note = (basename: string) => Object.assign(new TFile(), { path: 'Goals/' + basename + '.md', basename, extension: 'md' })
  const file = note('Draft')
  const folder = Object.assign(new TFolder(), { path: 'Goals', children: [file] })
  // Every screen part listens (the tree and its command-center badge), so keep them all.
  const listeners: ((file: TFile) => void)[] = []
  const changed = (target: TFile) => { for (const listener of [...listeners]) listener(target) }
  const app = {
    vault: {
      getAbstractFileByPath: (path: string) => path === 'Goals' ? folder : folder.children.find(child => child.path === path) ?? null,
      cachedRead: async () => '', on: jest.fn(),
      process: jest.fn(async () => { changed(file) }),
    },
    metadataCache: {
      getFileCache: () => ({ frontmatter: {} }),
      on: (_event: string, callback: (file: TFile) => void) => { listeners.push(callback) },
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
    expect(button('[data-ai-start="antigravity"]')).not.toBeNull()
    if (route === 'escape') document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    if (route === 'outside') {
      anchor.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      anchor.focus()
    }
    if (route === 'launch') button('[data-ai-start="antigravity"]').click()
    await tick()
    jest.advanceTimersByTime(251)
    await tick()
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
    button('[data-ai-start="antigravity"]')?.click()
    await tick()
    expect(goal).not.toHaveBeenCalled()
    expect(project).not.toHaveBeenCalled()
    expect(task).not.toHaveBeenCalled()
    expect(previous.isConnected).toBe(false)
    expect(Notice).toHaveBeenCalledWith(expect.stringMatching(/choose again/i))
    button(selector).click()
    await tick()
    button('[data-ai-start="antigravity"]').click()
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
  expect(document.querySelector('.ai-launch-picker')).toBeNull()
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
    if (mode === 'brainstorm') button('[data-mode="brainstorm"]').click()
    links.delete(a)
    links.set(b, { project_path: project.path, title: 'New member' })
    changed(a)
    changed(b)
    jest.advanceTimersByTime(600)
    await tick()
    expect(origin.isConnected).toBe(true)
    button('[data-ai-start="antigravity"]').click()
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
    button('[data-ai-start="antigravity"]').click()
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
    button('[data-ai-start="antigravity"]').click()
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
    Object.assign(host.settings, { aiTaskRunMode: 'terminal', aiTaskDefaultHost: 'claude', recipeFeatureEnabled: enabled })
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
      app, modelCatalog: catalog, dispatchers: {} as never, recipeContextProvider,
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
      app, plugin: host, aiTaskStarter: starter, taskInstances: rows, linkedAiTaskCandidates: [], aiStartGenerations: new WeakMap(),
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
      if (stage === 'brainstorm') button('[data-mode="brainstorm"]').click()
      if (stage === 'edit') original.stat.mtime++
      if (stage === 'deleted') recipe = null
      if (['replace', 'brainstorm', 'appeared', 'disabled'].includes(stage)) replace()
      changed(recipe ?? original)
      jest.advanceTimersByTime(550)
      await tick()
      button('[data-ai-start="antigravity"]').click()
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
  const confirm = () => button('[data-ai-start="antigravity"]')?.click()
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
    button('[data-ai-start="antigravity"]').click()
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
  button('[data-ai-start="antigravity"]')?.click()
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
  button('[data-ai-start="antigravity"]').click()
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
  expect(button('[data-ai-start="antigravity"]')).not.toBeNull()
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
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
  button('[data-ai-start="antigravity"]').click()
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
  expect(document.querySelector('.ai-launch-picker')).toBeNull()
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
  button('[data-ai-start="antigravity"]').click()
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
  button('[data-ai-start="antigravity"]').click()
  await GoalTreeView.prototype.onClose.call(view)
  expect(start).not.toHaveBeenCalled()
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
      const choice = button('[data-ai-start="antigravity"]')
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
        button('[data-ai-start="antigravity"]').click()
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
    button('[data-ai-start="antigravity"]').click()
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
    expect(button('[data-ai-start="antigravity"]')).not.toBeNull()
    expect(brainstorm.isConnected).toBe(true)
    if (route === 'outside') {
      anchor.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      anchor.focus()
    } else {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      if (route === 'moved') {
        await Promise.resolve()
        anchor.focus()
      }
    }
    await tick()
    jest.advanceTimersByTime(251)
    await tick()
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
    const chosen = button('[data-ai-start="antigravity"]')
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
    if (route === 'escape') document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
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
    button('[data-ai-start="antigravity"]').click()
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
  button('[data-ai-start="antigravity"]')?.click()
  await expect(result).resolves.toBeNull()
  expect(old.startAgentSession).not.toHaveBeenCalled()
  expect(Notice).toHaveBeenCalledWith(expect.stringMatching(/reload/i))
})

test.each(['goal', 'project', 'task'] as const)('an older manager cannot silently accept a %s pick', async kind => {
  const legacy = { startAgentSession: jest.fn(), startRun: jest.fn() }
  const result = pickAiLaunch(anchor, { ...plugin, aiTaskManager: legacy } as never, kind)
  expect(document.querySelector('.ai-launch-picker')).toBeNull()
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
