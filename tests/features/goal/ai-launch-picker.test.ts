import { GoalsView } from '@/features/goal/ui/GoalsView'
import { pickedTaskConfig } from '@/features/ai-task/config/aiLaunchChoice'
import { Notice, Platform, TFile, TFolder } from 'obsidian'
import { pickAiLaunch } from '@/features/goal/ui/AiLaunchPicker'
import { AiModelCatalog } from '@/features/ai-task/models/AiModelCatalog'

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
  aiTaskManager: { startAgentSession: jest.fn(), preparePickedRun: jest.fn(), getModelCatalog: () => catalog },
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

test('saving goal notes defers a redraw until the brainstorm panel closes', async () => {
  jest.useFakeTimers()
  try {
    const file = Object.assign(new TFile(), { path: 'Goals/Draft.md', basename: 'Draft', extension: 'md' })
    const folder = Object.assign(new TFolder(), { path: 'Goals', children: [file] })
    let changed!: () => void
    const app = {
      vault: {
        getAbstractFileByPath: (path: string) => path === 'Goals' ? folder : null,
        cachedRead: async () => '', on: jest.fn(),
        process: jest.fn(async () => { changed() }),
      },
      metadataCache: {
        getFileCache: () => ({ frontmatter: {} }),
        on: (_event: string, callback: () => void) => { changed = callback },
      },
      workspace: { onLayoutReady: jest.fn() },
    }
    const host = {
      ...plugin, app, settings: { ...settings, goalsFolder: 'Goals', goalFeatureEnabled: true },
      pathManager: { ...plugin.pathManager, getTaskFolderPath: () => 'Tasks', getProjectFolderPath: () => 'Projects' },
    }
    const view = new GoalsView({ app } as never, host as never)
    const root = document.body.createDiv()
    Object.assign(view, {
      app, containerEl: root, contentEl: root.createDiv(), registerEvent: jest.fn(),
      registerDomEvent: (el: HTMLElement, name: string, listener: EventListener) => el.addEventListener(name, listener),
    })
    await GoalsView.prototype.onOpen.call(view)
    await tick()
    const area = root.querySelector<HTMLTextAreaElement>('.goals-view__text--notes')!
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
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await tick()
    jest.advanceTimersByTime(251)
    await tick()
    expect(brainstorm.isConnected).toBe(false)
    expect(button('.goals-view__brainstorm')).not.toBeNull()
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

test.each(['goal', 'project', 'task'] as const)('an older manager cannot silently accept a %s pick', async kind => {
  const legacy = { startAgentSession: jest.fn(), startRun: jest.fn() }
  const result = pickAiLaunch(anchor, { ...plugin, aiTaskManager: legacy } as never, kind)
  expect(document.querySelector('.ai-launch-picker')).toBeNull()
  await expect(result).resolves.toBeNull()
  expect(Notice).toHaveBeenCalledWith(expect.stringMatching(/reload|restart/i))
  expect(legacy.startAgentSession).not.toHaveBeenCalled()
  expect(legacy.startRun).not.toHaveBeenCalled()
})
