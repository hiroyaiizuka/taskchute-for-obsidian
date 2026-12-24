/**
 * The AI task settings and the runtime lifecycle behind their toggle.
 *
 * The toggle is the only setting that starts and stops a process, and its
 * completion can land after a newer toggle or after a hot reload has replaced
 * the plugin instance. Those races are the bulk of what is tested here.
 */
import type { SettingDefinitionItem, SettingDefinitionRender } from 'obsidian'
import { Notice, Platform, Setting, ToggleComponent, mockApp } from 'obsidian'
import { DEFAULT_SETTINGS } from '@/settings'
import { VIEW_TYPE_TASKCHUTE } from '@/types'
import { TaskChuteSettingTab } from '@/settings/SettingsTab'
import { createAiTaskManager } from '@/features/ai-task'
import type { ChatSetupCheck } from '@/features/ai-task/services/AiTaskManager'
import type { AcpSetupItem } from '@/features/ai-task/acp/acpSetup'
import { showConfirmModal } from '@/ui/modals/ConfirmModal'
import { createFakeLicenseManager } from '../license/fakeLicenseManager'
import {
  findByKey,
  findByName,
  flatten,
  headings,
  pageNamed,
} from '@tests/settings/definitionHelpers'

jest.mock('@/features/ai-task', () => ({
  createAiTaskManager: jest.fn(),
}))

jest.mock('@/ui/modals/ConfirmModal', () => ({ showConfirmModal: jest.fn() }))

const selectFileMock = jest.fn<Promise<string | null>, [unknown?]>()
jest.mock(
  '@/features/ai-task/services/ElectronDirectoryPicker',
  () => ({
    ElectronDirectoryPicker: jest.fn(() => ({ selectFile: selectFileMock })),
  }),
)

type FakeManager = {
  dispose: jest.Mock
  disposeAndWait: jest.Mock<Promise<void>, []>
  invalidateBinaryCache: jest.Mock
  checkSetup: jest.Mock<ReturnType<ChatSetupCheck>, Parameters<ChatSetupCheck>>
  signInToAgent: jest.Mock
  getRuns: () => { id: string; host: string; mode: string; status: string }[]
  probeShell: jest.Mock<Promise<unknown>, [string]>
}

function createFakeManager(): FakeManager {
  // The real disposeAndWait() disposes and then waits for the broker to
  // confirm, so the fake keeps the two linked.
  const dispose = jest.fn()
  return {
    dispose,
    disposeAndWait: jest.fn(async () => {
      dispose()
    }),
    invalidateBinaryCache: jest.fn(),
    checkSetup: jest.fn<ReturnType<ChatSetupCheck>, Parameters<ChatSetupCheck>>(),
    signInToAgent: jest.fn(),
    getRuns: () => [],
    probeShell: jest.fn(),
  }
}

interface FakePlugin {
  app: typeof mockApp
  manifest: { id: string; version: string }
  settings: Record<string, unknown>
  pathManager: { validatePath: () => { valid: boolean } }
  saveSettings: jest.Mock<Promise<void>, []>
  aiTaskManager?: FakeManager
  aiTaskManagersPendingDisposal?: Set<FakeManager>
  aiTaskLifecycleActive?: boolean
  aiTaskLifecycleGeneration?: number
}

function createTab(): { tab: TaskChuteSettingTab; plugin: FakePlugin } {
  const app = {
    ...mockApp,
    plugins: { plugins: {} },
  } as unknown as typeof mockApp

  const plugin: FakePlugin = {
    app,
    manifest: { id: 'taskchute-plus', version: '2.2.0' },
    settings: { slotKeys: {} },
    pathManager: { validatePath: () => ({ valid: true }) },
    saveSettings: jest.fn<Promise<void>, []>().mockResolvedValue(undefined),
    aiTaskManagersPendingDisposal: new Set(),
    aiTaskLifecycleActive: true,
    aiTaskLifecycleGeneration: 1,
    // The AI settings only appear for an active license.
    licenseManager: createFakeLicenseManager(),
  } as FakePlugin
  ;(app as unknown as {
    plugins: { plugins: Record<string, unknown> }
  }).plugins.plugins['taskchute-plus'] = plugin

  const tab = new TaskChuteSettingTab(app, plugin as never)
  return { tab, plugin }
}

/**
 * Render the imperative "Enabled AI agents" row into a detached jsdom tree so
 * tests can drive the switches, setup states, collapsible path drawers,
 * inputs, and browse pickers directly.
 */
function renderAgentsRow(tab: TaskChuteSettingTab): HTMLElement {
  const row = flatten(tab.getSettingDefinitions()).find(
    (item: SettingDefinitionItem): item is SettingDefinitionRender =>
      'render' in item &&
      item.render !== undefined &&
      item.name === 'Enabled AI agents',
  )
  if (!row) throw new Error('Enabled AI agents row not found')

  const container = document.createElement('div')
  const setting = new Setting(container)
  row.render(setting, undefined as never)
  return setting.controlEl
}

/**
 * The switch that turns AI on, drawn as Obsidian draws it: update() draws a row
 * again only when what is declared of it has changed.
 */
function openAiSwitch(tab: TaskChuteSettingTab): { readonly isOn: boolean; press(): void } {
  const el = document.createElement('div')
  let drawn = ''
  const draw = (): void => {
    const row = findByName(tab.getSettingDefinitions(), 'Enable AI tasks')
    if (!row) throw new Error('The switch is not there')
    if (JSON.stringify(row) === drawn) return
    drawn = JSON.stringify(row)
    el.replaceChildren()
    if (row.render) row.render(new Setting(el), undefined as never)
    else if (row.control) {
      const { key } = row.control
      new ToggleComponent(el).setValue(Boolean(tab.getControlValue(key))).onChange((value) => tab.setControlValue(key, value))
    }
  }
  jest.spyOn(tab, 'update').mockImplementation(draw)
  draw()
  const input = (): HTMLInputElement => el.querySelector<HTMLInputElement>('input[type="checkbox"]')!
  return {
    get isOn() {
      return input().closest('.checkbox-container')!.classList.contains('is-enabled')
    },
    press: () => {
      input().checked = !input().checked
      input().dispatchEvent(new Event('change'))
    },
  }
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}

/** Types into one agent's drawer path field and commits on blur. */
async function typePath(
  tab: TaskChuteSettingTab,
  host: string,
  value: string,
): Promise<void> {
  const root = renderAgentsRow(tab)
  const input = root.querySelector<HTMLInputElement>(
    `input[data-ai-path-input="${host}"]`,
  )
  if (!input) throw new Error(`path input for "${host}" not found`)
  input.value = value
  input.dispatchEvent(new Event('blur'))
  await flushMicrotasks()
}

/** Flips an agent's Obsidian toggle the way a click does: the checkbox changes, then `change` fires. */
function flipAgentToggle(root: HTMLElement, host: string): void {
  const input = root.querySelector<HTMLInputElement>(`[data-ai-host-toggle="${host}"] input[type="checkbox"]`)!
  input.checked = !input.checked
  input.dispatchEvent(new Event('change'))
}

describe('TaskChute AI task settings section', () => {
  const createAiTaskManagerMock = createAiTaskManager as jest.Mock

  // The run-mode row only offers a choice where a pseudoterminal exists, so
  // every test that is not about that branch runs as macOS.
  beforeEach(() => {
    Platform.isMacOS = true
    Platform.isLinux = false
    Platform.isWin = false
  })

  afterEach(() => {
    jest.clearAllMocks()
    mockApp.workspace.getLeavesOfType.mockReturnValue([])
    delete (Platform as Partial<typeof Platform>).isMacOS
    delete (Platform as Partial<typeof Platform>).isLinux
    delete (Platform as Partial<typeof Platform>).isWin
  })

  test('each agent keeps its own model and effort, clearing unsupported effort on a model change', () => {
    const { tab, plugin } = createTab()
    const root = renderAgentsRow(tab)
    const change = (field: string, value: string) => {
      const control = root.querySelector<HTMLSelectElement>(`[data-ai-default-${field}="claude"]`)!
      control.value = value
      control.dispatchEvent(new Event('change'))
    }
    change('model', 'opus')
    change('effort', 'high')
    expect(plugin.settings.aiTaskAgentDefaults).toEqual({ claude: { modelId: 'opus', effort: 'high' } })
    expect(renderAgentsRow(tab).querySelector<HTMLSelectElement>('[data-ai-default-effort="claude"]')!.value).toBe('high')
    change('model', 'haiku')
    expect(root.querySelector<HTMLSelectElement>('[data-ai-default-effort="claude"]')!.disabled).toBe(true)
    expect(plugin.settings.aiTaskAgentDefaults).toEqual({ claude: { modelId: 'haiku', effort: 'automatic' } })
    expect(plugin.saveSettings).toHaveBeenCalled()
  })

  test('is disabled by default with a 30-day retention', () => {
    expect(DEFAULT_SETTINGS.aiTaskEnabled).toBe(false)
    expect(DEFAULT_SETTINGS.aiTaskLogRetentionDays).toBe(30)
  })

  test('declares the AI settings only once the license is active', () => {
    const { tab } = createTab()

    const items = tab.getSettingDefinitions()
    expect(findByName(items, 'Enable AI tasks')).toBeDefined()
    expect(findByKey(items, 'aiTaskLogRetentionDays')?.control.type).toBe(
      'number',
    )
  })

  test('offers the default AI a human task runs on, Claude Code unless chosen', async () => {
    expect(DEFAULT_SETTINGS.aiTaskDefaultHost).toBe('claude')
    const { tab, plugin } = createTab()

    const row = findByKey(tab.getSettingDefinitions(), 'aiTaskDefaultHost')
    expect(row?.name).toBe('Default AI')
    expect(row?.control.type).toBe('dropdown')
    expect(Object.keys((row?.control as { options: Record<string, string> }).options)).toEqual([
      'claude',
      'codex',
      'cursor',
      'antigravity',
    ])

    await tab.setControlValue('aiTaskDefaultHost', 'codex')
    expect(plugin.settings.aiTaskDefaultHost).toBe('codex')
    await tab.setControlValue('aiTaskDefaultHost', 'antigravity')
    expect(plugin.settings.aiTaskDefaultHost).toBe('antigravity')
    await tab.setControlValue('aiTaskDefaultHost', 'gpt')
    expect(plugin.settings.aiTaskDefaultHost).toBe('claude')
  })

  // LEV-320: runs use the terminal where it can run and fall back to
  // conversation mode elsewhere, so there is nothing to choose.
  test.each([
    ['macOS', { isMacOS: true, isLinux: false, isWin: false }],
    ['Windows', { isMacOS: false, isLinux: false, isWin: true }],
    ['an OS without a pseudoterminal', { isMacOS: false, isLinux: false, isWin: false }],
  ])('offers no run mode setting on %s', (_os, flags) => {
    Object.assign(Platform, flags)
    const { tab } = createTab()

    const items = tab.getSettingDefinitions()
    expect(findByKey(items, 'aiTaskRunMode')).toBeUndefined()
    expect(findByName(items, 'Run mode')).toBeUndefined()
  })

  /**
   * The license unlocks AI tasks and nothing else, and those spawn a local CLI
   * that evaluateAiTaskAvailability refuses on mobile as `not-desktop`, so the
   * page has nothing to offer there -- activation form included.
   */
  test('declares no Pro page at all on mobile, license rows included', () => {
    Platform.isDesktop = false
    Platform.isMobile = true
    try {
      const { tab } = createTab()

      const items = tab.getSettingDefinitions()
      expect(pageNamed(items, 'Pro settings')).toBeUndefined()
      expect(findByName(items, 'Enable AI tasks')).toBeUndefined()
      expect(findByKey(items, 'aiTaskRunMode')).toBeUndefined()
      expect(findByKey(items, 'aiTaskLogRetentionDays')).toBeUndefined()
      expect(findByName(items, 'Enabled AI agents')).toBeUndefined()
      expect(headings(items)).not.toContain('AI task')
      // The rest of the tab is unaffected.
      expect(findByName(items, 'Version')).toBeDefined()
    } finally {
      Platform.isDesktop = true
      Platform.isMobile = false
    }
  })

  describe('the runtime toggle', () => {
    test('enabling creates the manager and notifies open views', async () => {
      const manager = createFakeManager()
      createAiTaskManagerMock.mockReturnValue(manager)
      const { tab, plugin } = createTab()
      const view = { onAiTaskSettingsChanged: jest.fn() }
      mockApp.workspace.getLeavesOfType.mockImplementation((type: string) => (type === VIEW_TYPE_TASKCHUTE ? [{ view }] : []))

      await tab.setControlValue('aiTaskEnabled', true)

      expect(plugin.settings.aiTaskEnabled).toBe(true)
      expect(plugin.saveSettings).toHaveBeenCalled()
      expect(createAiTaskManagerMock).toHaveBeenCalledWith(plugin)
      expect(plugin.aiTaskManager).toBe(manager)
      expect(view.onAiTaskSettingsChanged).toHaveBeenCalledTimes(1)
    })

    test('disabling disposes the manager and notifies open views', async () => {
      const manager = createFakeManager()
      const { tab, plugin } = createTab()
      plugin.settings.aiTaskEnabled = true
      plugin.aiTaskManager = manager
      const view = { onAiTaskSettingsChanged: jest.fn() }
      mockApp.workspace.getLeavesOfType.mockImplementation((type: string) => (type === VIEW_TYPE_TASKCHUTE ? [{ view }] : []))

      await tab.setControlValue('aiTaskEnabled', false)

      expect(plugin.settings.aiTaskEnabled).toBe(false)
      expect(manager.dispose).toHaveBeenCalledTimes(1)
      expect(manager.disposeAndWait).toHaveBeenCalledTimes(1)
      expect(plugin.aiTaskManager).toBeUndefined()
      expect(view.onAiTaskSettingsChanged).toHaveBeenCalledTimes(1)
    })

    describe('turned off while there are terminals', () => {
      const asked = jest.mocked(showConfirmModal)
      const atPrompt = { program: null }
      const busy = { program: { pid: 7, name: 'sleep' } }
      let manager: FakeManager
      let tab: TaskChuteSettingTab
      let plugin: FakePlugin

      /** One terminal for each of what runs in them. */
      const open = (samples: readonly unknown[], status = 'running'): void => {
        const runs = samples.map((_sample, index) => ({ id: `shell ${index}`, host: 'shell', mode: 'terminal', status }))
        manager.getRuns = () => runs
        manager.probeShell.mockImplementation((id) => Promise.resolve(samples[Number(id.slice(-1))]))
      }

      beforeEach(() => {
        manager = createFakeManager()
        ;({ tab, plugin } = createTab())
        plugin.settings.aiTaskEnabled = true
        plugin.aiTaskManager = manager
        asked.mockReset()
      })

      test.each([
        ['a program runs in one of them', [atPrompt, busy, busy]],
        ['a job runs behind the prompt', [{ program: null, background: { pid: 7 } }]],
        ['it cannot be told what runs', [null]],
      ])('asks once when %s, and stays as it is when that is cancelled', async (_what, samples) => {
        open(samples)
        asked.mockResolvedValueOnce(false)
        await tab.setControlValue('aiTaskEnabled', false)
        expect(asked).toHaveBeenCalledTimes(1)
        expect(tab.getControlValue('aiTaskEnabled')).toBe(true)
        expect(plugin.saveSettings).not.toHaveBeenCalled()
        expect(manager.dispose).not.toHaveBeenCalled()

        asked.mockResolvedValueOnce(true)
        await tab.setControlValue('aiTaskEnabled', false)
        expect(plugin.settings.aiTaskEnabled).toBe(false)
        expect(manager.dispose).toHaveBeenCalledTimes(1)
      })

      test.each([
        ['they are at their prompt', [atPrompt, atPrompt], 'running'],
        ['they are being stopped', [busy], 'stopping'],
        ['they have ended', [null], 'succeeded'],
      ])('does not ask when %s', async (_what, samples, status) => {
        open(samples, status)
        await tab.setControlValue('aiTaskEnabled', false)
        expect(asked).not.toHaveBeenCalled()
        expect(plugin.settings.aiTaskEnabled).toBe(false)
        expect(manager.dispose).toHaveBeenCalledTimes(1)
      })

      test('does not ask about one that ends while it is found out', async () => {
        open([null])
        const [run] = manager.getRuns()
        manager.probeShell.mockImplementation(() => {
          run.status = 'succeeded'
          return Promise.resolve(null)
        })
        await tab.setControlValue('aiTaskEnabled', false)
        expect(asked).not.toHaveBeenCalled()
        expect(plugin.settings.aiTaskEnabled).toBe(false)
      })

      test('does not ask when it was turned on again meanwhile', async () => {
        open([busy])
        let answer: (sample: unknown) => void = () => undefined
        manager.probeShell.mockReturnValue(new Promise((resolve) => (answer = resolve)))
        const off = tab.setControlValue('aiTaskEnabled', false)
        await tab.setControlValue('aiTaskEnabled', true)
        answer(busy)
        await off
        expect(asked).not.toHaveBeenCalled()
        expect(plugin.settings.aiTaskEnabled).toBe(true)
        expect(manager.dispose).not.toHaveBeenCalled()
      })

      describe.each([
        ['says nothing when its value is set', false],
        ['also reports a value that is set', true],
      ])('with a switch that %s', (_what, isReported) => {
        let answers: ((isConfirmed: boolean) => void)[]
        const settle = async (): Promise<void> => {
          for (let turn = 0; turn < 10; turn += 1) await flushMicrotasks()
        }
        const answer = async (question: number, isConfirmed: boolean): Promise<void> => {
          answers[question](isConfirmed)
          await settle()
        }
        /** What is saved, what is seen, and whether AI is there. */
        const expectAi = (isOn: boolean, { isOn: isSeen }: { isOn: boolean }): void =>
          expect([plugin.settings.aiTaskEnabled, isSeen, plugin.aiTaskManager !== undefined]).toEqual([isOn, isOn, isOn])

        beforeEach(() => {
          open([busy])
          answers = []
          asked.mockImplementation(() => new Promise((resolve) => answers.push(resolve)))
          createAiTaskManagerMock.mockReturnValue(manager)
          if (!isReported) return
          const { setValue } = ToggleComponent.prototype
          jest.spyOn(ToggleComponent.prototype, 'setValue').mockImplementation(function (this: ToggleComponent, value) {
            const isNew = this.getValue() !== value
            setValue.call(this, value)
            if (isNew) this.toggleEl.querySelector('input')?.dispatchEvent(new Event('change'))
            return this
          })
        })

        afterEach(() => jest.restoreAllMocks())

        test('it is on again once that is cancelled, asked once and nothing saved', async () => {
          const aiSwitch = openAiSwitch(tab)
          aiSwitch.press()
          await settle()
          expect(aiSwitch.isOn).toBe(false)
          await answer(0, false)
          expectAi(true, aiSwitch)
          expect(asked).toHaveBeenCalledTimes(1)
          expect(plugin.saveSettings).not.toHaveBeenCalled()

          aiSwitch.press()
          await settle()
          await answer(1, true)
          expectAi(false, aiSwitch)
          expect(plugin.saveSettings).toHaveBeenCalledTimes(1)
          expect(manager.dispose).toHaveBeenCalledTimes(1)
        })

        test.each([
          ['is turned on again meanwhile', 2, [[0, true]], true],
          ['is turned on and off again, and the last question is confirmed', 3, [[0, false], [1, true]], false],
          ['is turned on and off again, and the last question is confirmed first', 3, [[1, true], [0, false]], false],
          ['is turned on and off again, and the last question is cancelled', 3, [[1, false], [0, true]], true],
        ] as const)('it shows what is so when it %s', async (_when, presses, said, isOn) => {
          const aiSwitch = openAiSwitch(tab)
          for (let press = 0; press < presses; press += 1) {
            aiSwitch.press()
            await settle()
          }
          expect(answers).toHaveLength(said.length)
          for (const [question, isConfirmed] of said) await answer(question, isConfirmed)
          expectAi(isOn, aiSwitch)
        })

        test.each([true, false])('it shows what is so when the settings were closed and opened again meanwhile, confirmed: %s', async (isConfirmed) => {
          openAiSwitch(tab).press()
          await settle()
          tab.hide()
          const aiSwitch = openAiSwitch(tab)
          expect(aiSwitch.isOn).toBe(true)
          await answer(0, isConfirmed)
          expectAi(!isConfirmed, aiSwitch)
        })

        test('what is so is saved when the settings were closed meanwhile, and seen once they are open', async () => {
          openAiSwitch(tab).press()
          await settle()
          tab.hide()
          await answer(0, true)
          expectAi(false, openAiSwitch(tab))
        })
      })
    })

    test('re-enabling waits for the previous broker shutdown', async () => {
      let finishShutdown: (() => void) | undefined
      const shutdown = new Promise<void>((resolve) => {
        finishShutdown = resolve
      })
      const oldManager = createFakeManager()
      oldManager.disposeAndWait.mockImplementation(() => shutdown)
      const replacementManager = createFakeManager()
      createAiTaskManagerMock.mockReturnValue(replacementManager)
      const { tab, plugin } = createTab()
      plugin.settings.aiTaskEnabled = true
      plugin.aiTaskManager = oldManager

      await tab.setControlValue('aiTaskEnabled', false)
      const enabling = tab.setControlValue('aiTaskEnabled', true)
      await Promise.resolve()
      await Promise.resolve()

      expect(plugin.aiTaskManagersPendingDisposal?.has(oldManager)).toBe(true)
      expect(createAiTaskManagerMock).not.toHaveBeenCalled()

      finishShutdown?.()
      await enabling

      expect(createAiTaskManagerMock).toHaveBeenCalledWith(plugin)
      expect(plugin.aiTaskManager).toBe(replacementManager)
      expect(plugin.aiTaskManagersPendingDisposal?.has(oldManager)).toBe(false)
    })

    test('a failed prior shutdown keeps AI tasks disabled rather than racing', async () => {
      const oldManager = createFakeManager()
      oldManager.disposeAndWait.mockRejectedValue(new Error('broker still alive'))
      const { tab, plugin } = createTab()
      plugin.settings.aiTaskEnabled = true
      plugin.aiTaskManager = oldManager

      await tab.setControlValue('aiTaskEnabled', false)
      await tab.setControlValue('aiTaskEnabled', true)

      expect(createAiTaskManagerMock).not.toHaveBeenCalled()
      expect(plugin.aiTaskManager).toBeUndefined()
      expect(plugin.settings.aiTaskEnabled).toBe(false)
      expect(plugin.aiTaskManagersPendingDisposal?.has(oldManager)).toBe(true)
      expect(Notice).toHaveBeenCalledWith(
        'The previous AI runtime could not be stopped safely. AI tasks remain disabled; please try again.',
      )
    })

    test('a save completed by an old plugin instance cannot adopt a manager', async () => {
      let finishSave: (() => void) | undefined
      const { tab, plugin } = createTab()
      plugin.saveSettings.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            finishSave = resolve
          }),
      )

      const pending = tab.setControlValue('aiTaskEnabled', true)
      await Promise.resolve()
      // A hot reload swaps the registry entry for a fresh plugin instance.
      const reloadedApp = {
        ...mockApp,
        plugins: { plugins: { 'taskchute-plus': { replacement: true } } },
      } as unknown as typeof mockApp
      plugin.app = reloadedApp
      finishSave?.()
      await pending

      expect(plugin.settings.aiTaskEnabled).toBe(true)
      expect(createAiTaskManagerMock).not.toHaveBeenCalled()
      expect(plugin.aiTaskManager).toBeUndefined()
    })

    test('an old disable callback cannot dispose the replacement plugin’s manager', async () => {
      let finishSave: (() => void) | undefined
      const manager = createFakeManager()
      const { tab, plugin } = createTab()
      plugin.settings.aiTaskEnabled = true
      plugin.aiTaskManager = manager
      plugin.saveSettings.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            finishSave = resolve
          }),
      )

      const pending = tab.setControlValue('aiTaskEnabled', false)
      await Promise.resolve()
      const replacement = { aiTaskManager: manager }
      ;(plugin.app as unknown as {
        plugins: { plugins: Record<string, unknown> }
      }).plugins.plugins['taskchute-plus'] = replacement
      finishSave?.()
      await pending

      expect(manager.dispose).not.toHaveBeenCalled()
      expect(manager.disposeAndWait).not.toHaveBeenCalled()
      expect(replacement.aiTaskManager).toBe(manager)
    })

    test('an unload-started callback cannot dispose while the registry is stale', async () => {
      let finishSave: (() => void) | undefined
      const manager = createFakeManager()
      const { tab, plugin } = createTab()
      plugin.settings.aiTaskEnabled = true
      plugin.aiTaskManager = manager
      plugin.saveSettings.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            finishSave = resolve
          }),
      )

      const pending = tab.setControlValue('aiTaskEnabled', false)
      await Promise.resolve()

      // Hostile event order: onunload has begun, but Obsidian has not replaced
      // the old instance in its plugin registry yet.
      plugin.aiTaskLifecycleActive = false
      plugin.aiTaskLifecycleGeneration = 2
      expect(
        (plugin.app as unknown as {
          plugins: { plugins: Record<string, unknown> }
        }).plugins.plugins['taskchute-plus'],
      ).toBe(plugin)

      finishSave?.()
      await pending

      expect(manager.dispose).not.toHaveBeenCalled()
      expect(manager.disposeAndWait).not.toHaveBeenCalled()
      expect(plugin.aiTaskManager).toBe(manager)
    })

    test('only the newest toggle applies when saves complete out of order', async () => {
      const saveResolvers: Array<() => void> = []
      const { tab, plugin } = createTab()
      plugin.saveSettings.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            saveResolvers.push(resolve)
          }),
      )

      const enable = tab.setControlValue('aiTaskEnabled', true)
      await Promise.resolve()
      const disable = tab.setControlValue('aiTaskEnabled', false)
      await Promise.resolve()
      saveResolvers[1]?.()
      await disable
      saveResolvers[0]?.()
      await enable

      expect(plugin.settings.aiTaskEnabled).toBe(false)
      expect(createAiTaskManagerMock).not.toHaveBeenCalled()
      expect(plugin.aiTaskManager).toBeUndefined()
    })
  })

  describe('enabled AI agents and collapsible CLI paths', () => {
    test('lists all 4 agents with collapsible path drawers (no exposed standalone path rows)', async () => {
      const { tab } = createTab()

      // Standalone CLI path rows are gone; paths live inside each agent's drawer.
      const items = tab.getSettingDefinitions()
      expect(findByName(items, 'Claude CLI path (advanced fallback)')).toBeUndefined()
      expect(findByName(items, 'Browse')).toBeUndefined()

      const root = renderAgentsRow(tab)
      await flushMicrotasks()

      const rows = Array.from(root.querySelectorAll<HTMLElement>('.taskchute-ai-agent-row'))
      expect(rows.map((row) => row.dataset.aiHost)).toEqual([
        'claude',
        'codex',
        'cursor',
        'antigravity',
      ])
      // Each row renders its registered brand logo (no emoji text).
      for (const host of ['claude', 'codex', 'cursor', 'antigravity']) {
        const iconContainer = root.querySelector(
          `.taskchute-ai-agent-row[data-ai-host="${host}"] .taskchute-ai-agent-row__icon`,
        )
        expect(iconContainer?.textContent).toBe('')
        expect(iconContainer?.querySelector(`[data-ai-icon="${host}"][data-icon="taskchute-agent-${host}"]`)).not.toBeNull()
      }

      // Drawers start collapsed when no manual path is stored, and toggle open/closed on click.
      const toggleBtn = root.querySelector<HTMLButtonElement>('button[data-ai-path-toggle="antigravity"]')!
      const drawer = root.querySelector<HTMLElement>('div[data-ai-path-drawer="antigravity"]')!
      expect(drawer.hidden).toBe(true)
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('false')
      expect(toggleBtn.querySelector('[data-icon]')?.getAttribute('data-icon')).toBe('chevron-right')

      toggleBtn.click()
      expect(drawer.hidden).toBe(false)
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('true')
      expect(toggleBtn.querySelector('[data-icon]')?.getAttribute('data-icon')).toBe('chevron-down')

      toggleBtn.click()
      expect(drawer.hidden).toBe(true)
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('false')
    })

    test('auto-expands the path drawer on initial render when a manual CLI path is already saved', () => {
      const { tab, plugin } = createTab()
      plugin.settings.aiTaskAntigravityPath = '/custom/bin/agy'

      const root = renderAgentsRow(tab)
      expect(
        root.querySelector<HTMLElement>('div[data-ai-path-drawer="antigravity"]')?.hidden,
      ).toBe(false)
      expect(
        root.querySelector<HTMLElement>('div[data-ai-path-drawer="claude"]')?.hidden,
      ).toBe(true)
    })

    test('toggling agents filters Default AI options, auto-switches Default AI when turned off, and enforces min 1 enabled', async () => {
      const { tab, plugin } = createTab()
      plugin.settings.aiTaskDefaultHost = 'claude'

      // Turn off Claude (the current default) -> Default AI switches to Codex.
      let root = renderAgentsRow(tab)
      flipAgentToggle(root, 'claude')
      await flushMicrotasks()

      expect(plugin.settings.aiTaskEnabledHosts).toEqual(['codex', 'cursor', 'antigravity'])
      expect(plugin.settings.aiTaskDefaultHost).toBe('codex')
      expect(plugin.saveSettings).toHaveBeenCalledTimes(1)

      const defaultRow = findByKey(tab.getSettingDefinitions(), 'aiTaskDefaultHost')
      expect(
        Object.keys((defaultRow?.control as { options: Record<string, string> }).options),
      ).toEqual(['codex', 'cursor', 'antigravity'])

      // Disable down to a single remaining enabled agent (antigravity).
      plugin.settings.aiTaskEnabledHosts = ['antigravity']
      plugin.settings.aiTaskDefaultHost = 'antigravity'
      root = renderAgentsRow(tab)
      const lastToggle = root.querySelector<HTMLElement>('[data-ai-host-toggle="antigravity"]')!
      const lastInput = lastToggle.querySelector<HTMLInputElement>('input[type="checkbox"]')!
      // Obsidian's own ToggleComponent, disabled, with the reason as its tooltip.
      expect(lastToggle.classList.contains('checkbox-container')).toBe(true)
      expect(lastInput.checked).toBe(true)
      expect(lastInput.disabled).toBe(true)
      expect(lastToggle.getAttribute('aria-label')).toBe('Use Antigravity')
      expect(plugin.settings.aiTaskEnabledHosts).toEqual(['antigravity'])
      expect(plugin.saveSettings).toHaveBeenCalledTimes(1)

      // A subsequent re-render clears the warning instead of carrying it across updates.
      const rerendered = renderAgentsRow(tab)
      expect(rerendered.querySelector('.taskchute-ai-agents__warning')?.textContent).toBe('')
      // Disabled rows carry .is-disabled and data-ai-enabled="false".
      const claudeRow = rerendered.querySelector<HTMLElement>(
        '.taskchute-ai-agent-row[data-ai-host="claude"]',
      )
      const agyRow = rerendered.querySelector<HTMLElement>(
        '.taskchute-ai-agent-row[data-ai-host="antigravity"]',
      )
      expect(claudeRow?.classList.contains('is-disabled')).toBe(true)
      expect(claudeRow?.dataset.aiEnabled).toBe('false')
      expect(agyRow?.classList.contains('is-disabled')).toBe(false)
      expect(agyRow?.dataset.aiEnabled).toBe('true')
    })

    test('always persists normalized aiTaskDefaultHost when toggling an enabled agent', async () => {
      const { tab, plugin } = createTab()
      plugin.settings.aiTaskEnabledHosts = ['claude', 'codex', 'antigravity']
      // Simulate a stale/unnormalized default value in data.json.
      plugin.settings.aiTaskDefaultHost = 'cursor'

      const root = renderAgentsRow(tab)
      flipAgentToggle(root, 'codex')
      await flushMicrotasks()

      expect(plugin.settings.aiTaskEnabledHosts).toEqual(['claude', 'antigravity'])
      expect(plugin.settings.aiTaskDefaultHost).toBe('claude')
      expect(plugin.saveSettings).toHaveBeenCalledTimes(1)
    })

    test('trims paths on blur, and invalidates the locator cache', async () => {
      const manager = createFakeManager()
      const { tab, plugin } = createTab()
      plugin.aiTaskManager = manager

      await typePath(tab, 'claude', '  /opt/homebrew/bin/claude  ')
      await typePath(tab, 'codex', ' ')
      await typePath(tab, 'antigravity', '  /Users/me/.local/bin/agy  ')

      expect(plugin.settings.aiTaskClaudePath).toBe('/opt/homebrew/bin/claude')
      expect(plugin.settings.aiTaskCodexPath).toBe('')
      expect(plugin.settings.aiTaskAntigravityPath).toBe('/Users/me/.local/bin/agy')
      expect(plugin.saveSettings).toHaveBeenCalledTimes(3)
      expect(manager.invalidateBinaryCache).toHaveBeenCalledTimes(3)
    })

    test('leaves the stored path alone when a blur changed nothing', async () => {
      const manager = createFakeManager()
      const { tab, plugin } = createTab()
      plugin.aiTaskManager = manager
      plugin.settings.aiTaskClaudePath = '/opt/homebrew/bin/claude'

      const root = renderAgentsRow(tab)
      const input = root.querySelector<HTMLInputElement>('input[data-ai-path-input="claude"]')!
      input.dispatchEvent(new Event('blur'))
      await flushMicrotasks()

      expect(plugin.saveSettings).not.toHaveBeenCalled()
      expect(manager.invalidateBinaryCache).not.toHaveBeenCalled()
    })

    test('rejects Windows command shims with a visible notice and clears the input', async () => {
      const manager = createFakeManager()
      const { tab, plugin } = createTab()
      plugin.aiTaskManager = manager

      await typePath(
        tab,
        'claude',
        'C:\\Users\\tester\\AppData\\Roaming\\npm\\claude.cmd',
      )
      await typePath(
        tab,
        'antigravity',
        'C:\\Users\\tester\\AppData\\Roaming\\npm\\agy.ps1',
      )

      expect(plugin.settings.aiTaskClaudePath).toBe('')
      expect(plugin.settings.aiTaskAntigravityPath).toBe('')
      expect(
        renderAgentsRow(tab).querySelector<HTMLInputElement>('input[data-ai-path-input="claude"]')
          ?.value,
      ).toBe('')
      expect(Notice).toHaveBeenCalledTimes(2)
      expect(manager.invalidateBinaryCache).toHaveBeenCalledTimes(2)
    })

    test('browsing writes the picked file into the setting', async () => {
      const manager = createFakeManager()
      const { tab, plugin } = createTab()
      plugin.aiTaskManager = manager
      selectFileMock.mockResolvedValue('/opt/homebrew/bin/claude')

      const root = renderAgentsRow(tab)
      root.querySelector<HTMLButtonElement>('button[data-ai-path-browse="claude"]')?.click()
      await flushMicrotasks()

      expect(plugin.settings.aiTaskClaudePath).toBe('/opt/homebrew/bin/claude')
      expect(manager.invalidateBinaryCache).toHaveBeenCalledTimes(1)
    })

    test('cancelling the picker leaves the stored path untouched', async () => {
      const { tab, plugin } = createTab()
      plugin.settings.aiTaskClaudePath = '/existing/claude'
      selectFileMock.mockResolvedValue(null)

      const root = renderAgentsRow(tab)
      root.querySelector<HTMLButtonElement>('button[data-ai-path-browse="claude"]')?.click()
      await flushMicrotasks()

      expect(plugin.settings.aiTaskClaudePath).toBe('/existing/claude')
      expect(plugin.saveSettings).not.toHaveBeenCalled()
    })
  })

  describe('the setup of each AI', () => {
    const READY: AcpSetupItem[] = [
      { id: 'node', state: { kind: 'ok', version: '26.15.1' } },
      { id: 'cli', state: { kind: 'ok', version: '2.1.327' } },
      { id: 'adapter', state: { kind: 'ok', version: '0.119.0' } },
      { id: 'start', state: { kind: 'ok' } },
      { id: 'signIn', state: { kind: 'ok' } },
    ]
    const MISSING = READY.map((item): AcpSetupItem => (item.id === 'cli' ? { id: 'cli', state: { kind: 'missing' } } : item))

    const row = (root: HTMLElement, host = 'claude') =>
      root.querySelector<HTMLElement>(`.taskchute-ai-agent-row[data-ai-host="${host}"]`)!
    const status = (root: HTMLElement, host = 'claude') =>
      row(root, host).querySelector('.taskchute-ai-agent-row__status')!.textContent
    const checkButton = (root: HTMLElement, host = 'claude') =>
      row(root, host).querySelector<HTMLButtonElement>('[data-ai-check]')!
    const openButton = (root: HTMLElement) => row(root).querySelector<HTMLButtonElement>('button.mod-cta')
    const names = (root: HTMLElement) =>
      Array.from(row(root).querySelectorAll('.ai-setup__name'), (name) => name.textContent)

    function setUp() {
      const manager = createFakeManager()
      const { tab, plugin } = createTab()
      plugin.aiTaskManager = manager
      return { manager, tab, plugin, root: renderAgentsRow(tab) }
    }

    test('is checked only when asked for, one AI at a time', async () => {
      const { manager, root } = setUp()
      expect(manager.checkSetup).not.toHaveBeenCalled()
      expect(status(root)).toBe('Not checked yet')
      expect(names(root)).toEqual([])

      let finish!: (items: AcpSetupItem[]) => void
      manager.checkSetup.mockReturnValue(new Promise((resolve) => (finish = resolve)))
      checkButton(root).click()
      expect(status(root)).toBe('Checking')
      expect(checkButton(root).hidden).toBe(true)
      expect(status(root, 'codex')).toBe('Not checked yet')

      finish(READY)
      await flushMicrotasks()
      expect(status(root)).toBe('Ready to use')
      expect(checkButton(root).hidden).toBe(false)
      expect(openButton(root)).toBeNull()
      expect(names(root)).toEqual([
        'Node.js 22 or newerv26.15.1',
        'Claude Codev2.1.327',
        'ACP adapter (claude-agent-acp)v0.119.0',
        'Start',
        'Sign-in',
      ])
      expect(manager.checkSetup).toHaveBeenCalledTimes(1)
    })

    test('opens the setup window when something is missing, and shows what that finds', async () => {
      const { manager, root } = setUp()
      manager.checkSetup.mockResolvedValue(MISSING)
      checkButton(root).click()
      await flushMicrotasks()
      expect(status(root)).toBe('Setup needed')

      manager.checkSetup.mockResolvedValue(READY)
      openButton(root)!.click()
      await flushMicrotasks()
      expect(manager.checkSetup).toHaveBeenCalledTimes(2)
      expect(status(root)).toBe('Ready to use')
    })

    test('is shown in a list drawn while it is checked, and kept in the next', async () => {
      const { manager, tab, root } = setUp()
      let finish!: (items: AcpSetupItem[]) => void
      manager.checkSetup.mockReturnValue(new Promise((resolve) => (finish = resolve)))
      checkButton(root).click()
      const second = renderAgentsRow(tab)
      expect(status(second)).toBe('Checking')
      finish(READY)
      await flushMicrotasks()
      expect(status(second)).toBe('Ready to use')
      expect(status(renderAgentsRow(tab))).toBe('Ready to use')
    })

    test('has to be checked again after its place changed, also while it is checked', async () => {
      const { manager, tab, root } = setUp()
      let finish!: (items: AcpSetupItem[]) => void
      manager.checkSetup.mockReturnValue(new Promise((resolve) => (finish = resolve)))
      checkButton(root).click()
      const input = row(root).querySelector<HTMLInputElement>('input[data-ai-path-input]')!
      input.value = '/opt/claude'
      input.dispatchEvent(new Event('blur'))
      await flushMicrotasks()
      expect(status(root)).toBe('Not checked yet')
      finish(READY)
      await flushMicrotasks()
      expect(status(root)).toBe('Not checked yet')
      expect(status(renderAgentsRow(tab))).toBe('Not checked yet')
    })

    test('a check started while the new place is saved counts', async () => {
      const { manager, plugin, root } = setUp()
      let saved!: () => void
      plugin.saveSettings.mockReturnValue(new Promise((resolve) => (saved = resolve)))
      const input = row(root).querySelector<HTMLInputElement>('input[data-ai-path-input]')!
      input.value = '/opt/claude'
      input.dispatchEvent(new Event('blur'))
      manager.checkSetup.mockResolvedValue(READY)
      checkButton(root).click()
      saved()
      await flushMicrotasks()
      await flushMicrotasks()
      expect(status(root)).toBe('Ready to use')
    })

    test('says what went wrong when it cannot be checked', async () => {
      const { manager, root } = setUp()
      manager.checkSetup.mockImplementation(() => {
        throw new Error('Chats are not available')
      })
      checkButton(root).click()
      await flushMicrotasks()
      expect(status(root)).toBe('Setup needed')
    })

    test('cannot be checked while AI tasks are off', async () => {
      const { tab, plugin } = createTab()
      const root = renderAgentsRow(tab)
      expect(checkButton(root).disabled).toBe(true)

      createAiTaskManagerMock.mockReturnValue(createFakeManager())
      await tab.setControlValue('aiTaskEnabled', true)
      expect(plugin.aiTaskManager).toBeDefined()
      expect(checkButton(root).disabled).toBe(false)
    })
  })

  test('retention days clamp instead of rejecting', async () => {
    const { tab, plugin } = createTab()

    await tab.setControlValue('aiTaskLogRetentionDays', 0)
    expect(plugin.settings.aiTaskLogRetentionDays).toBe(1)

    await tab.setControlValue('aiTaskLogRetentionDays', 45.4)
    expect(plugin.settings.aiTaskLogRetentionDays).toBe(45)

    await tab.setControlValue('aiTaskLogRetentionDays', Number.NaN)
    expect(plugin.settings.aiTaskLogRetentionDays).toBe(30)
  })
})
