import { Notice, Platform } from 'obsidian'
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
