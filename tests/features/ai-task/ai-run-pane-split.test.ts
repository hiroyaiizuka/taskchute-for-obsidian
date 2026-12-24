/**
 * AiRunPaneController split panels + plain shell terminals (U2):
 *   - a split (◫) button next to the expand toggle splits the RIGHT content
 *     area into side-by-side panels; the new panel IMMEDIATELY spawns and
 *     shows a NEW plain shell terminal session and takes the focus
 *   - each panel independently displays one run; sidebar clicks target the
 *     FOCUSED panel; the focused panel carries a subtle highlight
 *   - split is refused with a Notice when the pane is too narrow (mirrors
 *     the reference app's canSplitPanel)
 *   - a panel's tab × on a shell session stops it and unsplits the panel
 *     once the manager reports 'persisted'
 *   - a + button in each panel's tab strip opens a new shell session in that
 *     (focused) panel
 *   - stdin stays per-session across panels; adapters dispose per panel
 */
import { Notice } from 'obsidian'
import {
  AiRunPaneController,
  RUN_SIDEBAR_WIDTH_PX,
  SPLIT_MIN_PANEL_WIDTH_PX,
  TERMINAL_FALLBACK_COLS,
  TERMINAL_FALLBACK_ROWS,
} from '@/features/ai-task/ui/AiRunPaneController'
import type { AiRunPaneControllerHost } from '@/features/ai-task/ui/AiRunPaneController'
import type { AiRunChangeType } from '@/features/ai-task/services/AiTaskManager'
import type { TerminalViewAdapterLike } from '@/features/ai-task/ui/TerminalViewAdapter'
import type { AiRunRecord } from '@/features/ai-task/types'
import type { AgentSessionListItem } from '@/features/ai-task/sessions/AgentSessionHistory'

type ChangeListener = (record: AiRunRecord, changeType?: AiRunChangeType) => void
type TerminalDataListener = (chunk: string) => void

class FakeTerminalAdapter implements TerminalViewAdapterLike {
  opened: { container: HTMLElement; cols: number; rows: number } | null = null
  written: string[] = []
  focus = jest.fn()
  fit = jest.fn()
  disposed = false
  private readonly dataListeners = new Set<(data: string) => void>()

  open(container: HTMLElement, cols: number, rows: number): void {
    this.opened = { container, cols, rows }
  }

  write(data: string): void {
    this.written.push(data)
  }

  snapshotText(): string {
    return this.disposed ? '' : 'snapshot'
  }

  onData(callback: (data: string) => void): () => void {
    this.dataListeners.add(callback)
    return () => {
      this.dataListeners.delete(callback)
    }
  }

  /** Simulate the user typing into this terminal view */
  type(data: string): void {
    for (const listener of Array.from(this.dataListeners)) {
      listener(data)
    }
  }

  dispose(): void {
    this.disposed = true
    this.dataListeners.clear()
  }
}

class FakeManager {
  readonly listeners = new Set<ChangeListener>()
  readonly records: AiRunRecord[] = []
  readonly terminalListeners = new Map<string, Set<TerminalDataListener>>()
  readonly stopRun = jest.fn()
  readonly followUp = jest.fn(() => Promise.resolve())
  readonly sendTerminalInput = jest.fn()
  /**
   * Mirrors the real manager: drops a finished run's record for good, or
   * keeps it (viewClosed) while runs opened beside it remain, and drops a
   * kept parent with the last of them.
   */
  readonly releaseRun = jest.fn((runId: string): void => {
    const record = this.getRun(runId)
    if (!record) return
    if (this.records.some((other) => other.parentRunId === runId)) {
      record.viewClosed = true
      return
    }
    this.records.splice(this.records.indexOf(record), 1)
    const parent = record.parentRunId ? this.getRun(record.parentRunId) : undefined
    if (parent?.viewClosed) this.releaseRun(parent.id)
  })
  failNextShellStart: Error | null = null
  private shellSequence = 0
  private readonly exitPersistedRunIds = new Set<string>()

  readonly startShellSession = jest.fn(
    (options?: {
      cols?: number
      rows?: number
      name?: string
      cwd?: string
      parentRunId?: string
    }): AiRunRecord => {
      this.shellSequence += 1
      const record: AiRunRecord = {
        id: `shell-${this.shellSequence}`,
        taskPath: '',
        taskName: options?.name ?? 'Terminal',
        cwd: options?.cwd,
        parentRunId: options?.parentRunId,
        host: 'shell',
        mode: 'terminal',
        status: 'starting',
        cols: options?.cols ?? 80,
        rows: options?.rows ?? 24,
        startedAt: Date.now(),
        events: [],
      }
      // Mirror the real manager: the run is registered and 'starting' is
      // emitted BEFORE the dispatch, so a dispatch failure leaves an
      // already-announced run behind (status 'failed') and then throws.
      this.emit(record)
      if (this.failNextShellStart) {
        const error = this.failNextShellStart
        this.failNextShellStart = null
        record.status = 'failed'
        record.errorMessage = error.message
        record.endedAt = Date.now()
        this.emit(record)
        throw error
      }
      record.status = 'running'
      this.emit(record)
      return record
    },
  )

  getRuns(): AiRunRecord[] {
    return [...this.records]
  }

  getRun(runId: string): AiRunRecord | undefined {
    return this.records.find((record) => record.id === runId)
  }

  isRunExitPersisted(runId: string): boolean {
    return this.exitPersistedRunIds.has(runId)
  }

  getActiveRunForTask(taskPath: string): AiRunRecord | undefined {
    return this.records.find(
      (record) =>
        record.host !== 'shell' &&
        record.taskPath === taskPath &&
        (record.status === 'starting' ||
          record.status === 'running' ||
          record.status === 'stopping'),
    )
  }

  onChange(listener: ChangeListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  onTerminalData(runId: string, listener: TerminalDataListener): () => void {
    const listeners = this.terminalListeners.get(runId) ?? new Set()
    this.terminalListeners.set(runId, listeners)
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  emit(record: AiRunRecord, changeType: AiRunChangeType = 'update'): void {
    if (!this.records.includes(record)) {
      this.records.push(record)
    }
    if (changeType === 'persisted') {
      this.exitPersistedRunIds.add(record.id)
    } else if (
      record.status === 'starting' ||
      record.status === 'running' ||
      record.status === 'stopping'
    ) {
      this.exitPersistedRunIds.delete(record.id)
    }
    for (const listener of Array.from(this.listeners)) {
      listener(record, changeType)
    }
  }
}

function createRun(overrides: Partial<AiRunRecord> = {}): AiRunRecord {
  return {
    id: 'run-1',
    taskPath: 'TASKS/ai-sample.md',
    taskName: 'AI sample',
    host: 'claude',
    mode: 'terminal',
    status: 'running',
    cols: 100,
    rows: 25,
    startedAt: Date.now(),
    events: [],
    ...overrides,
  }
}

describe('AiRunPaneController split panels', () => {
  let container: HTMLElement
  let manager: FakeManager
  let adapters: FakeTerminalAdapter[]
  let host: AiRunPaneControllerHost
  let controller: AiRunPaneController

  const panels = (): HTMLElement[] =>
    Array.from(container.querySelectorAll<HTMLElement>('.ai-run-pane__panel'))
  const visiblePanels = (): HTMLElement[] =>
    panels().filter((panel) => !panel.hidden)
  const rows = (): HTMLElement[] =>
    Array.from(container.querySelectorAll<HTMLElement>('.ai-run-pane__run'))
  const splitButton = (): HTMLButtonElement | null =>
    container.querySelector<HTMLButtonElement>('.ai-run-pane__split')
  const noticeMock = (): jest.Mock => Notice as unknown as jest.Mock

  /** The selected internal tab of one panel */
  function panelTab(panel: HTMLElement): HTMLElement | null {
    return panel.querySelector<HTMLElement>('.ai-run-pane__tab.is-active')
  }

  function setContainerWidth(width: number): void {
    Object.defineProperty(container, 'clientWidth', {
      configurable: true,
      value: width,
    })
  }

  beforeEach(() => {
    document.body.replaceChildren()
    noticeMock().mockClear()
    container = document.body.createDiv({ cls: 'ai-pane-container' })
    manager = new FakeManager()
    adapters = []
    host = {
      tv: (_key, fallback, vars) => {
        if (!vars) return fallback
        return Object.entries(vars).reduce(
          (acc, [name, value]) => acc.replace(`{${name}}`, String(value)),
          fallback,
        )
      },
      manager,
      createTerminalAdapter: () => {
        const adapter = new FakeTerminalAdapter()
        adapters.push(adapter)
        return adapter
      },
      registerManagedDisposer: () => undefined,
    }
    controller = new AiRunPaneController(host)
  })

  describe('the host hears of every session the pane shows', () => {
    test('a session opened with + or split is reported like one picked in the list', () => {
      const shown: string[] = []
      controller = new AiRunPaneController({ ...host, onRunShown: (runId: string) => shown.push(runId) })
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a' }))
      setContainerWidth(RUN_SIDEBAR_WIDTH_PX + SPLIT_MIN_PANEL_WIDTH_PX * 2)
      container.querySelector<HTMLElement>('.ai-run-pane__add')!.click()
      splitButton()!.click()
      const started = manager.startShellSession.mock.results.map((result) => (result.value as { id: string }).id)
      expect(started).toHaveLength(2)
      expect(shown).toEqual(expect.arrayContaining(started))
    })
  })

  describe('split button', () => {
    test('draws neither split nor + where the manager cannot host shell sessions', () => {
      Object.assign(manager, { supportsShellSessions: () => false })
      controller.mount(container)
      manager.emit(createRun())

      expect(splitButton()).toBeNull()
      expect(container.querySelector('.ai-run-pane__add')).toBeNull()
      expect(container.querySelector('.ai-run-pane__expand')).not.toBeNull()
      expect(container.querySelector('.ai-run-pane__actions')).not.toBeNull()
    })

    test('draws + and split once the Windows probe proves shell sessions, in their usual places', async () => {
      let supported = false
      let settle: () => void = () => undefined
      Object.assign(manager, {
        supportsShellSessions: () => supported,
        settleShellSessionSupport: () =>
          new Promise<void>((resolve) => {
            settle = () => {
              supported = true
              resolve()
            }
          }),
      })
      controller.mount(container)
      manager.emit(createRun())
      expect(splitButton()).toBeNull()

      settle()
      await Promise.resolve()
      await Promise.resolve()

      const add = container.querySelector('.ai-run-pane__add')
      const actions = container.querySelector('.ai-run-pane__actions')
      expect(add?.nextElementSibling).toBe(actions)
      expect(actions?.firstElementChild).toBe(splitButton())
      expect(container.querySelectorAll('.ai-run-pane__add')).toHaveLength(1)
    })

    test('keeps split local to the panel and expand global in the AI Runs header', () => {
      controller.mount(container)
      manager.emit(createRun())

      const split = splitButton()
      const expand = container.querySelector('.ai-run-pane__expand')
      expect(split).not.toBeNull()
      expect(expand).not.toBeNull()
      expect(split?.getAttribute('aria-label')).toBeTruthy()
      expect(split?.parentElement?.classList.contains('ai-run-pane__actions')).toBe(
        true,
      )
      expect(expand?.parentElement?.classList.contains('ai-run-pane__header-actions')).toBe(
        true,
      )
      expect(expand?.closest('.ai-run-pane__tabstrip')).toBeNull()
      expect(container.querySelectorAll('.ai-run-pane__expand')).toHaveLength(1)
    })

    test('splitting creates a second panel, spawns a shell session, and focuses it', () => {
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a', cwd: '/workspace/project' }))
      expect(panels()).toHaveLength(1)
      expect(adapters).toHaveLength(1)

      splitButton()?.click()

      // The new panel exists and holds the focus highlight.
      const allPanels = panels()
      expect(allPanels).toHaveLength(2)
      expect(allPanels[1].classList.contains('is-focused')).toBe(true)
      expect(allPanels[0].classList.contains('is-focused')).toBe(false)

      // The shell session spawned immediately, sized for the split layout.
      expect(manager.startShellSession).toHaveBeenCalledTimes(1)
      expect(manager.startShellSession).toHaveBeenCalledWith({
        cols: TERMINAL_FALLBACK_COLS,
        rows: TERMINAL_FALLBACK_ROWS,
        name: 'Terminal',
        cwd: '/workspace/project',
        parentRunId: 'run-a',
      })

      // ...and is displayed in the new panel: tab + body + live adapter.
      const tab = panelTab(allPanels[1])
      expect(tab?.getAttribute('data-run-id')).toBe('shell-1')
      expect(tab?.querySelector('.ai-run-pane__tab-label')?.textContent).toBe(
        'Terminal',
      )
      const body = allPanels[1].querySelector<HTMLElement>(
        '.ai-run-pane__body[data-run-id="shell-1"]',
      )
      expect(body).not.toBeNull()
      expect(body?.classList.contains('is-active')).toBe(true)
      expect(adapters).toHaveLength(2)
      expect(adapters[1].opened).not.toBeNull()
      expect(allPanels[1].contains(adapters[1].opened?.container ?? null)).toBe(true)

      // The first panel keeps showing the original run.
      expect(panelTab(allPanels[0])?.getAttribute('data-run-id')).toBe('run-a')
    })

    test('a split terminal names the program it runs, as before (LEV-376, LEV-600)', () => {
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a' }))
      splitButton()?.click()

      const shell = manager.getRun('shell-1')!
      shell.terminalLabel = 'Codex'
      manager.emit(shell)

      const label = panelTab(panels()[1])?.querySelector('.ai-run-pane__tab-label')
      expect(label?.textContent).toBe('Codex')
      expect(label?.getAttribute('title')).toBe('Codex')
    })

    test('split shell stays in the panel tabs and does not add a vertical tab', () => {
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a' }))

      splitButton()?.click()

      const shellRow = container.querySelector<HTMLElement>(
        '.ai-run-pane__run[data-run-id="shell-1"]',
      )
      expect(shellRow).toBeNull()
      expect(rows().map((row) => row.getAttribute('data-run-id'))).toEqual([
        'run-a',
      ])
      expect(
        panels()[1].querySelector(
          '.ai-run-pane__tab[data-run-id="shell-1"]',
        ),
      ).not.toBeNull()
      // Task runs keep the plain row class.
      const taskRow = container.querySelector<HTMLElement>(
        '.ai-run-pane__run[data-run-id="run-a"]',
      )
      expect(taskRow?.classList.contains('ai-run-pane__run--shell')).toBe(false)
    })

    test('refuses the split with a Notice when the pane is too narrow', () => {
      controller.mount(container)
      manager.emit(createRun())
      // The 180px run sidebar is part of the measured container but not of
      // the panels area: with it excluded, two panels would each fall 0.5px
      // below the minimum width.
      setContainerWidth(RUN_SIDEBAR_WIDTH_PX + SPLIT_MIN_PANEL_WIDTH_PX * 2 - 1)

      splitButton()?.click()

      expect(noticeMock()).toHaveBeenCalledTimes(1)
      expect(manager.startShellSession).not.toHaveBeenCalled()
      expect(panels()).toHaveLength(1)
    })

    test('a content width wide enough for two panels allows the split', () => {
      controller.mount(container)
      manager.emit(createRun())
      setContainerWidth(RUN_SIDEBAR_WIDTH_PX + SPLIT_MIN_PANEL_WIDTH_PX * 2)

      splitButton()?.click()

      expect(noticeMock()).not.toHaveBeenCalled()
      expect(panels()).toHaveLength(2)
    })

    test('once split, the sidebar cannot be dragged wide enough to squeeze the panels', () => {
      controller.mount(container)
      manager.emit(createRun())
      const layout = container.querySelector<HTMLElement>('.ai-run-pane__layout')!
      Object.defineProperty(layout, 'clientWidth', { configurable: true, value: 1000 })
      const handle = container.querySelector<HTMLElement>('.ai-run-pane__sidebar-resizer')!
      const widthProperty = (): string =>
        container.querySelector<HTMLElement>('.ai-run-pane')!.style.getPropertyValue('--tc-ai-sidebar-width')
      const drag = (toX: number): void => {
        for (const [type, x] of [['pointerdown', 500], ['pointermove', toX], ['pointerup', toX]] as const) {
          const event = new MouseEvent(type, { clientX: x, bubbles: true, button: 0 })
          Object.defineProperty(event, 'pointerId', { value: 1 })
          handle.dispatchEvent(event)
        }
      }

      // One panel: half the row, 500px, capped at 480px.
      drag(900)
      expect(widthProperty()).toBe('480px')
      drag(100)
      expect(widthProperty()).toBe('80px')

      splitButton()?.click()
      expect(panels()).toHaveLength(2)

      // Two panels keep 320px each: 1000 - 640 = 360px for the sidebar.
      drag(900)
      expect(widthProperty()).toBe('360px')
      expect(handle.getAttribute('aria-valuemax')).toBe(String(1000 - SPLIT_MIN_PANEL_WIDTH_PX * 2))
      handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
      expect(widthProperty()).toBe('360px')
    })

    test('a sidebar drag refits the terminal once, when it settles, not per snap crossing', () => {
      controller.mount(container)
      manager.emit(createRun())
      const adapter = adapters[0]
      const handle = container.querySelector<HTMLElement>('.ai-run-pane__sidebar-resizer')!
      const send = (type: string, x: number): void => {
        const event = new MouseEvent(type, { clientX: x, bubbles: true, button: 0 })
        Object.defineProperty(event, 'pointerId', { value: 1 })
        handle.dispatchEvent(event)
      }
      adapter.fit.mockClear()

      send('pointerdown', 500)
      // Closed, open, closed, open again: four snap crossings.
      for (const x of [300, 450, 300, 450]) send('pointermove', x)
      expect(adapter.fit).not.toHaveBeenCalled()
      send('pointerup', 450)
      expect(adapter.fit).toHaveBeenCalled()

      // Cancelled after crossing: one refit, back where it started.
      adapter.fit.mockClear()
      send('pointerdown', 500)
      send('pointermove', 300)
      expect(adapter.fit).not.toHaveBeenCalled()
      send('pointercancel', 300)
      expect(adapter.fit).toHaveBeenCalledTimes(1)
      expect(container.querySelector('.ai-run-pane')!.classList.contains('is-sidebar-collapsed')).toBe(false)
    })

    test('a shell start failure rolls the split back with a Notice and a clean sidebar', () => {
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a' }))
      manager.failNextShellStart = new Error('no shell available')

      splitButton()?.click()

      expect(noticeMock()).toHaveBeenCalledTimes(1)
      expect(panels()).toHaveLength(1)
      expect(panels()[0].classList.contains('is-focused')).toBe(true)
      // The manager announced the run ('starting') before the dispatch
      // failed, so the pane briefly held a view for it — the rollback must
      // close it: no failed row lingers in the sidebar, no body remains,
      // and its adapter (if one was created) is disposed.
      expect(rows().map((row) => row.getAttribute('data-run-id'))).toEqual(['run-a'])
      expect(
        container.querySelector('.ai-run-pane__body[data-run-id="shell-1"]'),
      ).toBeNull()
      for (const adapter of adapters.slice(1)) {
        expect(adapter.disposed).toBe(true)
      }
      expect(panelTab(panels()[0])?.getAttribute('data-run-id')).toBe('run-a')
    })
  })

  describe('the collapsed tab row', () => {
    const pane = () => container.querySelector('.ai-run-pane')
    const collapse = () =>
      container.querySelector<HTMLButtonElement>('.ai-run-pane__collapse')?.click()

    test('pressing ＋ on it opens the pane before the new shell starts', () => {
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a' }))
      collapse()
      expect(pane()?.classList.contains('is-collapsed')).toBe(true)

      let collapsedWhenStarted: boolean | undefined
      const start = manager.startShellSession.getMockImplementation()!
      manager.startShellSession.mockImplementationOnce((options) => {
        collapsedWhenStarted = pane()?.classList.contains('is-collapsed')
        return start(options)
      })
      container.querySelector<HTMLButtonElement>('.ai-run-pane__add')?.click()

      expect(manager.startShellSession).toHaveBeenCalledTimes(1)
      expect(collapsedWhenStarted).toBe(false)
      expect(pane()?.classList.contains('is-collapsed')).toBe(false)
    })
  })

  describe('carried fixes: PTY sizing excludes the run sidebar', () => {
    function setParentHeight(height: number): void {
      Object.defineProperty(document.body, 'clientHeight', {
        configurable: true,
        value: height,
      })
    }

    test('computeTerminalSize subtracts the sidebar width and the pane chrome', () => {
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a' }))
      setContainerWidth(1000)
      setParentHeight(500)

      // cols: (1000 total - 180 sidebar - 16 horizontal inset) / 8 px cells
      // rows: (500 * 0.5 pane share - 35 vertical chrome) / 17 px cells —
      // the vertical inset covers the splitter (6px), the pane's top and
      // bottom borders and the tab row (25px incl. border), which the pane's
      // own controls share.
      expect(controller.computeTerminalSize()).toEqual({ cols: 100, rows: 12 })
    })

    test('a split spawns the shell with the sidebar-excluded per-panel size', () => {
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a' }))
      // Content width of exactly two minimum panels: the split is allowed
      // and each panel measures 320px.
      setContainerWidth(RUN_SIDEBAR_WIDTH_PX + SPLIT_MIN_PANEL_WIDTH_PX * 2)
      setParentHeight(500)

      splitButton()?.click()

      expect(panels()).toHaveLength(2)
      expect(manager.startShellSession).toHaveBeenCalledWith({
        cols: 38, // (320 panel - 16 horizontal inset) / 8 px cells
        rows: 12,
        name: 'Terminal',
        parentRunId: 'run-a',
      })
    })
  })

  describe('carried fixes: panel focus and empty-primary repair', () => {
    test('clicking a panel moves the keyboard focus to its terminal adapter', () => {
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a' }))
      splitButton()?.click()
      const allPanels = panels()
      expect(allPanels[1].classList.contains('is-focused')).toBe(true)
      const focusCallsBefore = adapters[0].focus.mock.calls.length

      allPanels[0].click()

      // The focus ring and the keyboard focus must not diverge: keystrokes
      // now belong to panel 1's terminal, not the previously focused one.
      expect(allPanels[0].classList.contains('is-focused')).toBe(true)
      expect(adapters[0].focus.mock.calls.length).toBe(focusCallsBefore + 1)
    })

    test('closing the primary panel last run while split merges the next panel in', () => {
      controller.mount(container)
      const run = createRun({ id: 'run-a' })
      manager.emit(run)
      splitButton()?.click()
      run.status = 'succeeded'
      manager.emit(run)
      manager.emit(run, 'persisted')

      container
        .querySelector<HTMLButtonElement>(
          '.ai-run-pane__tab[data-run-id="run-a"] .ai-run-pane__tab-close',
        )
        ?.click()

      // The reference reducer removes any panel whose last tab closes: the
      // emptied primary adopts the next panel's shell instead of staying on
      // screen as a dead panel.
      expect(panels()).toHaveLength(1)
      expect(panelTab(panels()[0])?.getAttribute('data-run-id')).toBe('shell-1')
      // run-a's row stays for shell-1, opened beside it (LEV-382), with a ×
      // that closes what is left (LEV-383).
      expect(rows()).toHaveLength(1)
      expect(rows()[0].querySelector('.ai-run-pane__run-close')).not.toBeNull()
      expect(adapters[1].disposed).toBe(false)
      expect(
        container.querySelector('.ai-run-pane')?.classList.contains('is-hidden'),
      ).toBe(false)
    })
  })

  // LEV-384: closing the task on screen moves on to another task the way a
  // row click does — its workspace and terminals come up with it.
  describe('closing the task on screen', () => {
    const tabRunIds = (): Array<string | null> =>
      Array.from(
        panels()[0].querySelectorAll<HTMLElement>('.ai-run-pane__tab'),
        (tab) => tab.getAttribute('data-run-id'),
      )
    const showTask = (runId: string): void =>
      container
        .querySelector<HTMLElement>(`.ai-run-pane__run[data-run-id="${runId}"]`)
        ?.click()
    const finish = (runId: string): void => {
      const record = manager.getRun(runId)
      if (!record) throw new Error(`${runId} missing`)
      record.status = 'stopped'
      manager.emit(record)
      manager.emit(record, 'persisted')
    }
    const bodyOf = (runId: string): HTMLElement | null =>
      container.querySelector<HTMLElement>(`.ai-run-pane__body[data-run-id="${runId}"]`)
    /** Whether a live terminal view is open in the run's body. */
    const hasTerminal = (runId: string): boolean =>
      adapters.some(
        (adapter) =>
          !adapter.disposed &&
          bodyOf(runId)?.contains(adapter.opened?.container ?? null) === true,
      )

    test("brings the next task's terminal up, though it was never shown since the pane was built", () => {
      // Runs that were already there when the pane mounted: only the one it
      // shows gets a terminal.
      manager.emit(createRun({ id: 'run-a', taskName: 'AI Weekly Journal' }))
      manager.emit(createRun({ id: 'run-b', taskName: 'AI Weekly Review', taskPath: 'TASKS/b.md' }))
      controller.mount(container)
      expect(adapters).toHaveLength(1)

      finish('run-a')

      expect(tabRunIds()).toEqual(['run-b'])
      expect(rows()[0]?.getAttribute('aria-selected')).toBe('true')
      expect(adapters).toHaveLength(2)
      expect(bodyOf('run-b')?.contains(adapters[1].opened?.container ?? null)).toBe(true)
    })

    test('leaves the keyboard where it is unless it was in the pane', () => {
      manager.emit(createRun({ id: 'run-a', taskName: 'AI Weekly Journal' }))
      manager.emit(createRun({ id: 'run-b', taskName: 'AI Weekly Review', taskPath: 'TASKS/b.md' }))
      manager.emit(createRun({ id: 'run-c', taskName: 'AI Daily', taskPath: 'TASKS/c.md' }))
      controller.mount(container)
      const note = document.body.createEl('input')

      // Typing in a note: the task stops on its own and the next one (the
      // latest, run-c) comes up, but its terminal does not take the keyboard.
      note.focus()
      finish('run-a')
      expect(tabRunIds()).toEqual(['run-c'])
      expect(adapters[1].focus).not.toHaveBeenCalled()
      expect(document.activeElement).toBe(note)

      // With the keyboard nowhere in particular (the closed tab took it
      // along), the next terminal takes it.
      note.blur()
      finish('run-c')
      expect(tabRunIds()).toEqual(['run-b'])
      expect(adapters[2].focus).toHaveBeenCalled()
      note.remove()
    })

    test('leaves the keyboard in a note when a split terminal moves into the primary panel', () => {
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a', taskName: 'AI Weekly Journal' }))
      manager.emit(createRun({ id: 'run-b', taskName: 'AI Weekly Review', taskPath: 'TASKS/b.md' }))
      showTask('run-a')
      splitButton()?.click()
      panels()[0].querySelector<HTMLElement>('.ai-run-pane__tab[data-run-id="run-a"]')?.click()
      const splitTerminal = adapters.find((adapter) =>
        bodyOf('shell-1')?.contains(adapter.opened?.container ?? null),
      )
      if (!splitTerminal) throw new Error('split terminal missing')
      splitTerminal.focus.mockClear()
      const note = document.body.createEl('input')
      note.focus()

      // The task stops on its own: its split terminal takes the primary
      // panel, and the keyboard stays in the note.
      finish('run-a')

      expect(tabRunIds()).toEqual(['shell-1'])
      expect(splitTerminal.focus).not.toHaveBeenCalled()
      expect(document.activeElement).toBe(note)
      note.remove()
    })

    test("brings back the tab the next task had selected", () => {
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a', taskName: 'AI Weekly Journal' }))
      manager.emit(createRun({ id: 'run-b', taskName: 'AI Weekly Review', taskPath: 'TASKS/b.md' }))
      showTask('run-b')
      container.querySelector<HTMLButtonElement>('.ai-run-pane__add')?.click()
      expect(panelTab(panels()[0])?.getAttribute('data-run-id')).toBe('shell-1')
      showTask('run-a')

      finish('run-a')

      expect(tabRunIds()).toEqual(['run-b', 'shell-1'])
      expect(panelTab(panels()[0])?.getAttribute('data-run-id')).toBe('shell-1')
    })

    test('ends on the next task after the last tab beside a closed task tab goes', () => {
      manager.emit(createRun({ id: 'run-a', taskName: 'AI Weekly Journal' }))
      manager.emit(createRun({ id: 'run-b', taskName: 'AI Weekly Review', taskPath: 'TASKS/b.md' }))
      controller.mount(container)
      container.querySelector<HTMLButtonElement>('.ai-run-pane__add')?.click()
      // The task's own tab closes (its row stays), then the terminal beside it.
      finish('run-a')
      expect(tabRunIds()).toEqual(['shell-1'])

      finish('shell-1')

      expect(rows().map((row) => row.getAttribute('data-run-id'))).toEqual(['run-b'])
      expect(tabRunIds()).toEqual(['run-b'])
      expect(hasTerminal('run-b')).toBe(true)
    })

    test("ends on the next task after the row's × closes every tab of the task", async () => {
      Object.assign(host, { confirm: jest.fn(() => Promise.resolve(true)) })
      manager.emit(createRun({ id: 'run-a', taskName: 'AI Weekly Journal' }))
      manager.emit(createRun({ id: 'run-b', taskName: 'AI Weekly Review', taskPath: 'TASKS/b.md' }))
      controller.mount(container)
      container.querySelector<HTMLButtonElement>('.ai-run-pane__add')?.click()

      container
        .querySelector<HTMLButtonElement>('.ai-run-pane__run[data-run-id="run-a"] .ai-run-pane__run-close')
        ?.click()
      for (let i = 0; i < 5; i += 1) await Promise.resolve()
      finish('run-a')
      finish('shell-1')

      expect(rows().map((row) => row.getAttribute('data-run-id'))).toEqual(['run-b'])
      expect(tabRunIds()).toEqual(['run-b'])
      expect(hasTerminal('run-b')).toBe(true)
    })

    test("brings the next task's split panel up with it", () => {
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a', taskName: 'AI Weekly Journal' }))
      manager.emit(createRun({ id: 'run-b', taskName: 'AI Weekly Review', taskPath: 'TASKS/b.md' }))
      showTask('run-b')
      splitButton()?.click()
      expect(visiblePanels()).toHaveLength(2)
      showTask('run-a')
      expect(visiblePanels()).toHaveLength(1)

      finish('run-a')

      expect(tabRunIds()).toEqual(['run-b'])
      expect(visiblePanels()).toHaveLength(2)
      expect(panelTab(visiblePanels()[1])?.getAttribute('data-run-id')).toBe('shell-1')
    })

    test('stays on the task while it still has a tab in a split panel', () => {
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a', taskName: 'AI Weekly Journal' }))
      manager.emit(createRun({ id: 'run-b', taskName: 'AI Weekly Review', taskPath: 'TASKS/b.md' }))
      showTask('run-a')
      splitButton()?.click()
      // The task's own tab, selected in the primary panel, closes.
      panels()[0].querySelector<HTMLElement>('.ai-run-pane__tab[data-run-id="run-a"]')?.click()

      finish('run-a')

      // The split terminal moves into the primary panel; the other task
      // stays where it was.
      expect(panels()).toHaveLength(1)
      expect(tabRunIds()).toEqual(['shell-1'])
      expect(panelTab(panels()[0])?.getAttribute('data-run-id')).toBe('shell-1')
    })
  })

  // LEV-689: an AI task starts at its time while a note beside the pane is typed in.
  describe('a run that starts by itself', () => {
    let note: HTMLElement

    beforeEach(() => {
      note = document.body.createEl('input')
      note.focus()
      controller.mount(container)
    })

    afterEach(() => note.remove())

    test('leaves the keyboard in the note when it is the first in the pane', () => {
      manager.emit(createRun({ id: 'run-a' }))

      expect(adapters).toHaveLength(1)
      expect(adapters[0].focus).not.toHaveBeenCalled()
    })

    test('leaves the keyboard in the note when it comes up in place of another', () => {
      manager.emit(createRun({ id: 'run-a' }))
      adapters[0].focus.mockClear()
      manager.emit(createRun({ id: 'run-b', taskPath: 'TASKS/b.md' }))

      controller.openStartedRun('run-b')

      expect(panelTab(panels()[0])?.getAttribute('data-run-id')).toBe('run-b')
      expect(adapters[0].focus).not.toHaveBeenCalled()
      expect(adapters[1].focus).not.toHaveBeenCalled()
    })

    describe('while a terminal in the pane has the keyboard', () => {
      const selected = () => panelTab(panels()[0])?.getAttribute('data-run-id')
      let run: AiRunRecord

      beforeEach(() => {
        run = createRun({ id: 'run-a' })
        manager.emit(run)
        adapters[0].opened?.container.createEl('textarea').focus()
        manager.emit(createRun({ id: 'run-b', taskPath: 'TASKS/b.md' }))
      })

      test('leaves that terminal up and has its row in the sidebar', () => {
        controller.openStartedRun('run-b')

        expect(selected()).toBe('run-a')
        const row = rows().find((each) => each.getAttribute('data-run-id') === 'run-b')
        row?.click()
        expect(selected()).toBe('run-b')
      })

      test('comes up when the AI of that terminal has ended', () => {
        run.status = 'succeeded'
        manager.emit(run)

        controller.openStartedRun('run-b')

        expect(selected()).toBe('run-b')
      })

      test('comes up when the keyboard is elsewhere in the pane', () => {
        splitButton()?.focus()

        controller.openStartedRun('run-b')

        expect(selected()).toBe('run-b')
      })
    })

    test.each([
      ['a field of the pane', () => container.querySelector<HTMLElement>('.ai-session-history__search')?.focus()],
      ['nothing', () => note.blur()],
    ])('leaves the keyboard in %s', (_where, focus) => {
      manager.emit(createRun({ id: 'run-a' }))
      manager.emit(createRun({ id: 'run-b', taskPath: 'TASKS/b.md' }))
      focus()
      const keyboard = document.activeElement
      expect(keyboard).not.toBe(note)

      controller.openStartedRun('run-b')

      expect(panelTab(panels()[0])?.getAttribute('data-run-id')).toBe('run-b')
      expect(adapters.flatMap(({ focus }) => focus.mock.calls)).toEqual([])
      expect(document.activeElement).toBe(keyboard)
    })

    test('leaves the keyboard in a field of the pane when it is the first in it', () => {
      container.querySelector<HTMLElement>('.ai-session-history__search')?.focus()

      manager.emit(createRun({ id: 'run-a' }))

      expect(adapters).toHaveLength(1)
      expect(adapters[0].focus).not.toHaveBeenCalled()
    })

    test('leaves the follow-up being written to another run where it is', () => {
      manager.emit(createRun({ id: 'run-a', mode: 'headless', status: 'succeeded', sessionId: 'session-a' }))
      const followUp = container.querySelector<HTMLInputElement>('.ai-run-pane__composer-input')
      followUp?.focus()
      expect(document.activeElement).toBe(followUp)
      manager.emit(createRun({ id: 'run-b', taskPath: 'TASKS/b.md' }))

      controller.openStartedRun('run-b')

      expect(panelTab(panels()[0])?.getAttribute('data-run-id')).toBe('run-a')
      expect(followUp?.disabled).toBe(false)
    })

    test('comes up when the task it starts takes the follow-up from under the keyboard', () => {
      manager.emit(createRun({ id: 'run-a', mode: 'headless', status: 'succeeded', sessionId: 'session-a' }))
      const followUp = container.querySelector<HTMLInputElement>('.ai-run-pane__composer-input')
      followUp?.focus()
      manager.emit(createRun({ id: 'run-b', mode: 'headless' }))
      expect(followUp?.disabled).toBe(true)
      expect(document.activeElement).toBe(followUp)

      controller.openStartedRun('run-b')

      expect(panelTab(panels()[0])?.getAttribute('data-run-id')).toBe('run-b')
    })

    test('takes the keyboard when the person started it', () => {
      manager.emit(createRun({ id: 'run-a' }))

      controller.openRun('run-a')

      expect(adapters[0].focus).toHaveBeenCalled()
    })
  })

  describe('carried fixes: unsplit keyboard focus + run release', () => {
    test('closing a secondary panel selected run returns the keyboard focus to the primary terminal', () => {
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a' }))
      splitButton()?.click()
      const shellRecord = manager.getRun('shell-1')
      if (!shellRecord) throw new Error('shell record missing')
      shellRecord.status = 'succeeded'
      manager.emit(shellRecord)
      manager.emit(shellRecord, 'persisted')
      const focusCallsBefore = adapters[0].focus.mock.calls.length

      panels()[1]
        .querySelector<HTMLButtonElement>('.ai-run-pane__tab-close')
        ?.click()

      // The unsplit moved the focus ring back to the primary panel; the
      // keyboard focus must follow it, or keystrokes go nowhere until a
      // click (same contract as clicking a panel).
      expect(panels()).toHaveLength(1)
      expect(panels()[0].classList.contains('is-focused')).toBe(true)
      expect(adapters[0].focus.mock.calls.length).toBe(focusCallsBefore + 1)
    })

    test('the × on a finished run releases its record from the manager', () => {
      controller.mount(container)
      const run = createRun({ id: 'run-a' })
      manager.emit(run)
      run.status = 'succeeded'
      manager.emit(run)
      manager.emit(run, 'persisted')

      container
        .querySelector<HTMLButtonElement>(
          '.ai-run-pane__run[data-run-id="run-a"] .ai-run-pane__run-close',
        )
        ?.click()

      expect(manager.releaseRun).toHaveBeenCalledWith('run-a')
      // A remount must not resurrect the x-closed run.
      controller.unmount()
      controller.mount(container)
      expect(rows()).toHaveLength(0)
    })

    test('a stopped run auto-closing on persisted releases its record', () => {
      controller.mount(container)
      const run = createRun({ id: 'run-a' })
      manager.emit(run)

      run.status = 'stopped'
      manager.emit(run)
      expect(manager.releaseRun).not.toHaveBeenCalled()
      manager.emit(run, 'persisted')

      expect(manager.releaseRun).toHaveBeenCalledWith('run-a')
    })

    test('a rolled-back shell spawn releases the failed record (no remount ghost)', () => {
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a' }))
      manager.failNextShellStart = new Error('spawn failed')

      splitButton()?.click()

      expect(manager.releaseRun).toHaveBeenCalledWith('shell-1')
      controller.unmount()
      controller.mount(container)
      expect(rows().map((row) => row.getAttribute('data-run-id'))).toEqual(['run-a'])
    })
  })

  describe('focus semantics', () => {
    test('clicking a panel moves the focus highlight', () => {
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a' }))
      splitButton()?.click()
      const allPanels = panels()
      expect(allPanels[1].classList.contains('is-focused')).toBe(true)

      allPanels[0].click()

      expect(allPanels[0].classList.contains('is-focused')).toBe(true)
      expect(allPanels[1].classList.contains('is-focused')).toBe(false)
    })

    test('sidebar clicks swap the complete task workspace through the primary panel', () => {
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a', taskName: 'Task A' }))
      manager.emit(createRun({ id: 'run-b', taskName: 'Task B', taskPath: 'TASKS/b.md' }))
      splitButton()?.click()
      const allPanels = panels()

      // A Vertical Tab never grafts task B into task A's focused split.
      // It swaps to B's own one-panel workspace through the shared primary.
      container
        .querySelector<HTMLElement>('.ai-run-pane__run[data-run-id="run-b"]')
        ?.click()
      expect(panelTab(allPanels[0])?.getAttribute('data-run-id')).toBe('run-b')
      expect(
        allPanels[0].querySelector('.ai-run-pane__body[data-run-id="run-b"]'),
      ).not.toBeNull()
      expect(allPanels[1].hidden).toBe(true)

      // Returning to A restores A's secondary split and main task.
      container
        .querySelector<HTMLElement>('.ai-run-pane__run[data-run-id="run-a"]')
        ?.click()
      expect(allPanels[0].classList.contains('is-focused')).toBe(false)
      expect(allPanels[1].classList.contains('is-focused')).toBe(true)
      expect(panelTab(allPanels[0])?.getAttribute('data-run-id')).toBe('run-a')
      expect(allPanels[1].hidden).toBe(false)
      expect(panelTab(allPanels[1])?.getAttribute('data-run-id')).toBe('shell-1')
    })

    test('vertical task rail keeps one roving tab across split panels', () => {
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a', taskName: 'Task A' }))
      manager.emit(
        createRun({
          id: 'run-b',
          taskName: 'Task B',
          taskPath: 'TASKS/b.md',
        }),
      )
      splitButton()?.click()

      container
        .querySelector<HTMLElement>('.ai-run-pane__run[data-run-id="run-b"]')
        ?.click()

      const selectedRows = (): HTMLElement[] =>
        Array.from(
          container.querySelectorAll<HTMLElement>(
            '.ai-run-pane__sidebar-runs [role="tab"][aria-selected="true"]',
          ),
        )
      const rovingRows = (): HTMLElement[] =>
        Array.from(
          container.querySelectorAll<HTMLElement>(
            '.ai-run-pane__sidebar-runs [role="tab"][tabindex="0"]',
          ),
        )

      expect(selectedRows()).toHaveLength(1)
      expect(rovingRows()).toHaveLength(1)
      expect(selectedRows()[0]?.getAttribute('data-run-id')).toBe('run-b')

      container
        .querySelector<HTMLElement>('.ai-run-pane__run[data-run-id="run-a"]')
        ?.click()
      expect(selectedRows()).toHaveLength(1)
      expect(rovingRows()).toHaveLength(1)
      expect(selectedRows()[0]?.getAttribute('data-run-id')).toBe('run-a')
    })

    test('shell-selected panel retains one task row as the roving target', () => {
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a', taskName: 'Task A' }))

      container.querySelector<HTMLButtonElement>('.ai-run-pane__add')?.click()

      const selectedRows = container.querySelectorAll(
        '.ai-run-pane__sidebar-runs [role="tab"][aria-selected="true"]',
      )
      const rovingRows = container.querySelectorAll(
        '.ai-run-pane__sidebar-runs [role="tab"][tabindex="0"]',
      )
      expect(selectedRows).toHaveLength(1)
      expect(rovingRows).toHaveLength(1)
      expect(selectedRows[0]?.getAttribute('data-run-id')).toBe('run-a')
    })
  })

  describe('unsplit via the panel tab ×', () => {
    test('closing one of multiple internal tabs keeps the split and selects its sibling', () => {
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a' }))
      splitButton()?.click()
      const secondPanel = panels()[1]
      secondPanel.querySelector<HTMLButtonElement>('.ai-run-pane__add')?.click()
      const newest = manager.getRun('shell-2')
      if (!newest) throw new Error('second shell record missing')
      newest.status = 'succeeded'
      manager.emit(newest)
      manager.emit(newest, 'persisted')

      secondPanel
        .querySelector<HTMLButtonElement>(
          '.ai-run-pane__tab.is-active .ai-run-pane__tab-close',
        )
        ?.click()

      expect(panels()).toHaveLength(2)
      expect(panelTab(panels()[1])?.getAttribute('data-run-id')).toBe('shell-1')
      expect(
        panels()[1].querySelector('.ai-run-pane__tab[data-run-id="shell-2"]'),
      ).toBeNull()
      expect(rows().map((row) => row.getAttribute('data-run-id'))).toEqual([
        'run-a',
      ])
    })

    test('the × on an active shell stops it and unsplits once persisted', () => {
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a' }))
      splitButton()?.click()
      const shellRecord = manager.getRun('shell-1')
      expect(shellRecord).toBeDefined()
      if (!shellRecord) return

      const secondPanel = panels()[1]
      secondPanel
        .querySelector<HTMLButtonElement>('.ai-run-pane__tab-close')
        ?.click()

      expect(manager.stopRun).toHaveBeenCalledWith('shell-1')
      // Nothing closes before the persist chain completes.
      expect(panels()).toHaveLength(2)
      expect(adapters[1].disposed).toBe(false)

      shellRecord.status = 'stopped'
      manager.emit(shellRecord)
      expect(panels()).toHaveLength(2)

      manager.emit(shellRecord, 'persisted')
      expect(panels()).toHaveLength(1)
      expect(panels()[0].classList.contains('is-focused')).toBe(true)
      expect(adapters[1].disposed).toBe(true)
      expect(rows().map((row) => row.getAttribute('data-run-id'))).toEqual(['run-a'])
      // The primary panel still shows its run; the pane stays visible.
      expect(panelTab(panels()[0])?.getAttribute('data-run-id')).toBe('run-a')
      expect(
        container.querySelector('.ai-run-pane')?.classList.contains('is-hidden'),
      ).toBe(false)
    })

    test('the × on a persisted finished shell unsplits immediately', () => {
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a' }))
      splitButton()?.click()
      const shellRecord = manager.getRun('shell-1')
      if (!shellRecord) throw new Error('shell record missing')
      shellRecord.status = 'succeeded'
      manager.emit(shellRecord)
      manager.emit(shellRecord, 'persisted')

      panels()[1]
        .querySelector<HTMLButtonElement>('.ai-run-pane__tab-close')
        ?.click()

      expect(manager.stopRun).not.toHaveBeenCalled()
      expect(panels()).toHaveLength(1)
      expect(adapters[1].disposed).toBe(true)
    })
  })

  describe('+ button (new shell in the focused panel)', () => {
    test('restores each Vertical Tab own + and split workspace', () => {
      controller.mount(container)
      manager.emit(
        createRun({
          id: 'run-a',
          taskName: 'AAA',
          taskPath: 'TASKS/a.md',
        }),
      )
      manager.emit(
        createRun({
          id: 'run-b',
          taskName: 'GGG',
          taskPath: 'TASKS/b.md',
        }),
      )

      // AAA: main task + an explicit tab + an explicit split panel.
      container
        .querySelector<HTMLElement>('.ai-run-pane__run[data-run-id="run-a"]')
        ?.click()
      container.querySelector<HTMLButtonElement>('.ai-run-pane__add')?.click()
      visiblePanels()[0]
        .querySelector<HTMLButtonElement>('.ai-run-pane__split')
        ?.click()
      expect(visiblePanels()).toHaveLength(2)
      expect(manager.getRun('shell-1')?.parentRunId).toBe('run-a')
      expect(manager.getRun('shell-2')?.parentRunId).toBe('run-a')

      // GGG has never used + or split: it must open as one panel / one tab.
      container
        .querySelector<HTMLElement>('.ai-run-pane__run[data-run-id="run-b"]')
        ?.click()
      expect(visiblePanels()).toHaveLength(1)
      expect(
        Array.from(
          visiblePanels()[0].querySelectorAll<HTMLElement>('.ai-run-pane__tab'),
        ).map((tab) => tab.getAttribute('data-run-id')),
      ).toEqual(['run-b'])

      // GGG's own + is retained only in GGG.
      visiblePanels()[0]
        .querySelector<HTMLButtonElement>('.ai-run-pane__add')
        ?.click()
      expect(manager.getRun('shell-3')?.parentRunId).toBe('run-b')
      expect(
        Array.from(
          visiblePanels()[0].querySelectorAll<HTMLElement>('.ai-run-pane__tab'),
        ).map((tab) => tab.getAttribute('data-run-id')),
      ).toEqual(['run-b', 'shell-3'])

      // Returning to AAA revives AAA's original two-panel layout and tabs.
      container
        .querySelector<HTMLElement>('.ai-run-pane__run[data-run-id="run-a"]')
        ?.click()
      expect(visiblePanels()).toHaveLength(2)
      expect(
        Array.from(
          visiblePanels()[0].querySelectorAll<HTMLElement>('.ai-run-pane__tab'),
        ).map((tab) => tab.getAttribute('data-run-id')),
      ).toEqual(['run-a', 'shell-1'])
      expect(
        Array.from(
          visiblePanels()[1].querySelectorAll<HTMLElement>('.ai-run-pane__tab'),
        ).map((tab) => tab.getAttribute('data-run-id')),
      ).toEqual(['shell-2'])
      expect(
        container.querySelector('.ai-run-pane__panels')?.classList,
      ).toContain('is-split')
    })

    test('restores each task primary selection and focused split panel', () => {
      controller.mount(container)
      manager.emit(
        createRun({
          id: 'run-a',
          taskName: 'AAA',
          taskPath: 'TASKS/a.md',
        }),
      )
      manager.emit(
        createRun({
          id: 'run-b',
          taskName: 'GGG',
          taskPath: 'TASKS/b.md',
        }),
      )

      container
        .querySelector<HTMLElement>('.ai-run-pane__run[data-run-id="run-a"]')
        ?.click()
      visiblePanels()[0]
        .querySelector<HTMLButtonElement>('.ai-run-pane__add')
        ?.click()
      visiblePanels()[0]
        .querySelector<HTMLButtonElement>('.ai-run-pane__split')
        ?.click()

      const taskAPanels = visiblePanels()
      expect(panelTab(taskAPanels[0])?.getAttribute('data-run-id')).toBe(
        'shell-1',
      )
      expect(panelTab(taskAPanels[1])?.getAttribute('data-run-id')).toBe(
        'shell-2',
      )
      expect(taskAPanels[1].classList.contains('is-focused')).toBe(true)

      container
        .querySelector<HTMLElement>('.ai-run-pane__run[data-run-id="run-b"]')
        ?.click()
      expect(panelTab(visiblePanels()[0])?.getAttribute('data-run-id')).toBe(
        'run-b',
      )

      container
        .querySelector<HTMLElement>('.ai-run-pane__run[data-run-id="run-a"]')
        ?.click()

      expect(visiblePanels()).toHaveLength(2)
      expect(panelTab(taskAPanels[0])?.getAttribute('data-run-id')).toBe(
        'shell-1',
      )
      expect(panelTab(taskAPanels[1])?.getAttribute('data-run-id')).toBe(
        'shell-2',
      )
      expect(taskAPanels[1].classList.contains('is-focused')).toBe(true)
      expect(taskAPanels[0].classList.contains('is-focused')).toBe(false)
    })

    test('fits only the newly active task terminals while switching workspaces', () => {
      controller.mount(container)
      manager.emit(
        createRun({
          id: 'run-a',
          taskName: 'AAA',
          taskPath: 'TASKS/a.md',
        }),
      )
      manager.emit(
        createRun({
          id: 'run-b',
          taskName: 'GGG',
          taskPath: 'TASKS/b.md',
        }),
      )
      visiblePanels()[0]
        .querySelector<HTMLButtonElement>('.ai-run-pane__split')
        ?.click()
      expect(adapters).toHaveLength(2)
      adapters[0].fit.mockClear()
      adapters[1].fit.mockClear()

      container
        .querySelector<HTMLElement>('.ai-run-pane__run[data-run-id="run-b"]')
        ?.click()

      expect(adapters).toHaveLength(3)
      expect(adapters[0].fit).not.toHaveBeenCalled()
      expect(adapters[1].fit).not.toHaveBeenCalled()

      adapters[2].fit.mockClear()
      container
        .querySelector<HTMLElement>('.ai-run-pane__run[data-run-id="run-a"]')
        ?.click()
      expect(adapters[2].fit).not.toHaveBeenCalled()
      expect(adapters[0].fit).toHaveBeenCalled()
      expect(adapters[1].fit).toHaveBeenCalled()
    })

    test('a hidden panel close fallback never steals the active task workspace', () => {
      controller.mount(container)
      manager.emit(
        createRun({
          id: 'run-a',
          taskName: 'AAA',
          taskPath: 'TASKS/a.md',
        }),
      )
      manager.emit(
        createRun({
          id: 'run-b',
          taskName: 'GGG',
          taskPath: 'TASKS/b.md',
        }),
      )
      visiblePanels()[0]
        .querySelector<HTMLButtonElement>('.ai-run-pane__split')
        ?.click()
      visiblePanels()[1]
        .querySelector<HTMLButtonElement>('.ai-run-pane__add')
        ?.click()
      const taskAPanels = visiblePanels()
      taskAPanels[1]
        .querySelector<HTMLElement>(
          '.ai-run-pane__tab[data-run-id="shell-1"]',
        )
        ?.click()
      taskAPanels[1]
        .querySelector<HTMLButtonElement>(
          '.ai-run-pane__tab[data-run-id="shell-1"] .ai-run-pane__tab-close',
        )
        ?.click()

      container
        .querySelector<HTMLElement>('.ai-run-pane__run[data-run-id="run-b"]')
        ?.click()
      const stoppedShell = manager.getRun('shell-1')
      if (!stoppedShell) throw new Error('shell record missing')
      stoppedShell.status = 'stopped'
      manager.emit(stoppedShell)
      manager.emit(stoppedShell, 'persisted')

      expect(visiblePanels()).toHaveLength(1)
      expect(panelTab(visiblePanels()[0])?.getAttribute('data-run-id')).toBe(
        'run-b',
      )
      expect(
        container
          .querySelector('.ai-run-pane__run[data-run-id="run-b"]')
          ?.classList.contains('is-active'),
      ).toBe(true)

      container
        .querySelector<HTMLElement>('.ai-run-pane__run[data-run-id="run-a"]')
        ?.click()
      expect(visiblePanels()).toHaveLength(2)
      expect(panelTab(taskAPanels[1])?.getAttribute('data-run-id')).toBe(
        'shell-2',
      )
    })

    test('a + pressed from a shell keeps the original task as root owner', () => {
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a', taskName: 'AAA' }))

      const add = (): void => {
        visiblePanels()[0]
          .querySelector<HTMLButtonElement>('.ai-run-pane__add')
          ?.click()
      }
      add()
      expect(panelTab(visiblePanels()[0])?.getAttribute('data-run-id')).toBe(
        'shell-1',
      )
      add()

      expect(manager.getRun('shell-1')?.parentRunId).toBe('run-a')
      expect(manager.getRun('shell-2')?.parentRunId).toBe('run-a')
      expect(
        Array.from(
          visiblePanels()[0].querySelectorAll<HTMLElement>('.ai-run-pane__tab'),
        ).map((tab) => tab.getAttribute('data-run-id')),
      ).toEqual(['run-a', 'shell-1', 'shell-2'])
    })

    test('keeps explicit shell tabs scoped to the Vertical Tab that created them', () => {
      controller.mount(container)
      manager.emit(
        createRun({
          id: 'run-a',
          taskName: 'AAA',
          taskPath: 'TASKS/a.md',
        }),
      )
      manager.emit(
        createRun({
          id: 'run-b',
          taskName: 'GGG',
          taskPath: 'TASKS/b.md',
        }),
      )

      // AAA owns shell-1.
      container
        .querySelector<HTMLElement>('.ai-run-pane__run[data-run-id="run-a"]')
        ?.click()
      container.querySelector<HTMLButtonElement>('.ai-run-pane__add')?.click()
      expect(manager.getRun('shell-1')?.parentRunId).toBe('run-a')
      expect(
        panels()[0].querySelectorAll('.ai-run-pane__tab'),
      ).toHaveLength(2)

      // Switching to GGG swaps the complete task-local tab set. AAA's shell
      // remains alive, but is neither a visible tab nor an active body.
      container
        .querySelector<HTMLElement>('.ai-run-pane__run[data-run-id="run-b"]')
        ?.click()
      expect(
        Array.from(
          panels()[0].querySelectorAll<HTMLElement>('.ai-run-pane__tab'),
        ).map((tab) => tab.getAttribute('data-run-id')),
      ).toEqual(['run-b'])
      expect(
        panels()[0]
          .querySelector('.ai-run-pane__body[data-run-id="shell-1"]')
          ?.classList.contains('is-active'),
      ).toBe(false)

      // GGG's + creates an independent shell set.
      container.querySelector<HTMLButtonElement>('.ai-run-pane__add')?.click()
      expect(manager.getRun('shell-2')?.parentRunId).toBe('run-b')
      expect(
        Array.from(
          panels()[0].querySelectorAll<HTMLElement>('.ai-run-pane__tab'),
        ).map((tab) => tab.getAttribute('data-run-id')),
      ).toEqual(['run-b', 'shell-2'])

      // Returning to AAA restores only AAA + its own shell.
      container
        .querySelector<HTMLElement>('.ai-run-pane__run[data-run-id="run-a"]')
        ?.click()
      expect(
        Array.from(
          panels()[0].querySelectorAll<HTMLElement>('.ai-run-pane__tab'),
        ).map((tab) => tab.getAttribute('data-run-id')),
      ).toEqual(['run-a', 'shell-1'])
      expect(
        panels()[0].querySelector('.ai-run-pane__tab[data-run-id="shell-2"]'),
      ).toBeNull()

      // The persisted parentRunId relationship rebuilds the same task-local
      // tab set after a pane remount (the UI equivalent of plugin reload).
      controller.unmount()
      controller.mount(container)
      expect(
        Array.from(
          panels()[0].querySelectorAll<HTMLElement>('.ai-run-pane__tab'),
        ).map((tab) => tab.getAttribute('data-run-id')),
      ).toEqual(['run-a', 'shell-1'])
    })

    test('closing a selected shell returns to the existing task slot, not a hidden concurrent run', () => {
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a', taskName: 'Task A' }))
      manager.emit(
        createRun({
          id: 'run-b',
          taskName: 'Task B',
          taskPath: 'TASKS/b.md',
        }),
      )
      container
        .querySelector<HTMLElement>('.ai-run-pane__run[data-run-id="run-a"]')
        ?.click()
      container.querySelector<HTMLButtonElement>('.ai-run-pane__add')?.click()
      const shell = manager.getRun('shell-1')
      if (!shell) throw new Error('shell record missing')
      shell.status = 'succeeded'
      manager.emit(shell)
      manager.emit(shell, 'persisted')

      panels()[0]
        .querySelector<HTMLButtonElement>(
          '.ai-run-pane__tab[data-run-id="shell-1"] .ai-run-pane__tab-close',
        )
        ?.click()

      expect(panelTab(panels()[0])?.getAttribute('data-run-id')).toBe('run-a')
      expect(
        panels()[0].querySelector('.ai-run-pane__tab[data-run-id="run-b"]'),
      ).toBeNull()
      expect(
        container
          .querySelector('.ai-run-pane__run[data-run-id="run-a"]')
          ?.classList.contains('is-active'),
      ).toBe(true)
    })

    test('task slot and explicit shell tabs expose a roving ARIA tablist', () => {
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a' }))
      container.querySelector<HTMLButtonElement>('.ai-run-pane__add')?.click()

      const tablist = panels()[0].querySelector<HTMLElement>(
        '.ai-run-pane__tabs',
      )
      expect(tablist?.getAttribute('role')).toBe('tablist')
      expect(tablist?.getAttribute('aria-orientation')).toBe('horizontal')

      const press = (runId: string, key: string): void => {
        const tab = panels()[0].querySelector<HTMLElement>(
          `.ai-run-pane__tab[data-run-id="${runId}"]`,
        )
        tab?.focus()
        tab?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
      }
      const activeRunId = (): string | null =>
        panelTab(panels()[0])?.getAttribute('data-run-id') ?? null

      press('run-a', 'ArrowRight')
      expect(activeRunId()).toBe('shell-1')
      expect(document.activeElement?.getAttribute('data-run-id')).toBe('shell-1')

      press('shell-1', 'ArrowLeft')
      expect(activeRunId()).toBe('run-a')

      press('run-a', 'End')
      expect(activeRunId()).toBe('shell-1')

      press('shell-1', 'Home')
      expect(activeRunId()).toBe('run-a')
      expect(document.activeElement?.getAttribute('data-run-id')).toBe('run-a')
    })

    test('closing a non-selected internal tab removes its stale tab DOM', () => {
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a' }))
      container.querySelector<HTMLButtonElement>('.ai-run-pane__add')?.click()
      const shell = manager.getRun('shell-1')
      if (!shell) throw new Error('shell record missing')
      panels()[0]
        .querySelector<HTMLElement>('.ai-run-pane__tab[data-run-id="run-a"]')
        ?.click()
      shell.status = 'succeeded'
      manager.emit(shell)
      manager.emit(shell, 'persisted')

      panels()[0]
        .querySelector<HTMLButtonElement>(
          '.ai-run-pane__tab[data-run-id="shell-1"] .ai-run-pane__tab-close',
        )
        ?.click()

      expect(
        panels()[0].querySelector('.ai-run-pane__tab[data-run-id="shell-1"]'),
      ).toBeNull()
      expect(panelTab(panels()[0])?.getAttribute('data-run-id')).toBe('run-a')
    })

    test('a stopped shell removes its tab after the user switched to its sibling', () => {
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a' }))
      container.querySelector<HTMLButtonElement>('.ai-run-pane__add')?.click()
      const shell = manager.getRun('shell-1')
      if (!shell) throw new Error('shell record missing')
      panels()[0]
        .querySelector<HTMLButtonElement>(
          '.ai-run-pane__tab[data-run-id="shell-1"] .ai-run-pane__tab-close',
        )
        ?.click()
      panels()[0]
        .querySelector<HTMLElement>('.ai-run-pane__tab[data-run-id="run-a"]')
        ?.click()

      shell.status = 'stopped'
      manager.emit(shell)
      manager.emit(shell, 'persisted')

      expect(
        panels()[0].querySelector('.ai-run-pane__tab[data-run-id="shell-1"]'),
      ).toBeNull()
      expect(panelTab(panels()[0])?.getAttribute('data-run-id')).toBe('run-a')
    })

    test("closing a parent AI run's tab leaves its shell tabs running, under its row until the last one closes", () => {
      controller.mount(container)
      const parent = createRun({ id: 'run-a', cwd: '/workspace/project' })
      manager.emit(parent)
      splitButton()?.click()
      const shell = manager.getRun('shell-1')
      if (!shell) throw new Error('shell record missing')
      parent.status = 'succeeded'
      manager.emit(parent)

      container
        .querySelector<HTMLButtonElement>(
          '.ai-run-pane__tab[data-run-id="run-a"] .ai-run-pane__tab-close',
        )
        ?.click()
      manager.emit(parent, 'persisted')

      // LEV-382: only the parent's own view goes. The shell beside it keeps
      // running, and the parent's row stays as the way back to it.
      expect(manager.stopRun).not.toHaveBeenCalledWith('shell-1')
      expect(rows()).toHaveLength(1)
      expect(manager.getRun('run-a')?.viewClosed).toBe(true)
      expect(
        Array.from(container.querySelectorAll('.ai-run-pane__tab'), (tab) =>
          tab.getAttribute('data-run-id'),
        ),
      ).toEqual(['shell-1'])

      // The row goes with the last shell beside it.
      shell.status = 'stopped'
      manager.emit(shell)
      manager.emit(shell, 'persisted')
      expect(rows()).toHaveLength(0)
      expect(manager.getRun('run-a')).toBeUndefined()
      expect(container.querySelectorAll('.ai-run-pane__tab')).toHaveLength(0)
      expect(
        container.querySelector('.ai-run-pane')?.classList.contains('is-hidden'),
      ).toBe(true)
    })

    test('spawns a shell session and selects it in the single panel', () => {
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a' }))
      expect(adapters).toHaveLength(1)

      container
        .querySelector<HTMLButtonElement>('.ai-run-pane__add')
        ?.click()

      expect(manager.startShellSession).toHaveBeenCalledTimes(1)
      expect(panels()).toHaveLength(1)
      expect(panelTab(panels()[0])?.getAttribute('data-run-id')).toBe('shell-1')
      expect(
        panels()[0].querySelectorAll('.ai-run-pane__tab'),
      ).toHaveLength(2)
      expect(rows().map((row) => row.getAttribute('data-run-id'))).toEqual([
        'run-a',
      ])
      // The previous run keeps its body (hidden), the shell body is active.
      const panel = panels()[0]
      expect(
        panel
          .querySelector('.ai-run-pane__body[data-run-id="run-a"]')
          ?.classList.contains('is-active'),
      ).toBe(false)
      expect(
        panel
          .querySelector('.ai-run-pane__body[data-run-id="shell-1"]')
          ?.classList.contains('is-active'),
      ).toBe(true)
      expect(adapters).toHaveLength(2)
    })

    test('a + shell start failure leaves no lingering run row', () => {
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a' }))
      manager.failNextShellStart = new Error('spawn failed')

      container.querySelector<HTMLButtonElement>('.ai-run-pane__add')?.click()

      expect(noticeMock()).toHaveBeenCalledTimes(1)
      expect(rows().map((row) => row.getAttribute('data-run-id'))).toEqual(['run-a'])
      expect(
        container.querySelector('.ai-run-pane__body[data-run-id="shell-1"]'),
      ).toBeNull()
      expect(panelTab(panels()[0])?.getAttribute('data-run-id')).toBe('run-a')
    })

    test('after a split, each panel has its own + and it targets that panel', () => {
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a' }))
      splitButton()?.click()
      const allPanels = panels()

      allPanels[1]
        .querySelector<HTMLButtonElement>('.ai-run-pane__add')
        ?.click()

      expect(manager.startShellSession).toHaveBeenCalledTimes(2)
      expect(panelTab(allPanels[1])?.getAttribute('data-run-id')).toBe('shell-2')
      expect(panelTab(allPanels[0])?.getAttribute('data-run-id')).toBe('run-a')
      expect(allPanels[1].classList.contains('is-focused')).toBe(true)
    })
  })

  describe('per-session wiring across panels', () => {
    test('keystrokes stay routed to their own session (stdin isolation)', () => {
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a' }))
      splitButton()?.click()

      const adapterA = adapters[0]
      const adapterB = adapters[1]
      adapterA.type('aaa')
      adapterB.type('bbb')

      expect(manager.sendTerminalInput).toHaveBeenCalledTimes(2)
      expect(manager.sendTerminalInput).toHaveBeenNthCalledWith(1, 'run-a', 'aaa')
      expect(manager.sendTerminalInput).toHaveBeenNthCalledWith(2, 'shell-1', 'bbb')
    })

    test('terminal output reaches only the subscribed panel adapter', () => {
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a' }))
      splitButton()?.click()

      for (const listener of manager.terminalListeners.get('run-a') ?? []) {
        listener('for-a')
      }
      for (const listener of manager.terminalListeners.get('shell-1') ?? []) {
        listener('for-shell')
      }

      expect(adapters[0].written).toEqual(['for-a'])
      expect(adapters[1].written).toEqual(['for-shell'])
    })

    test('unmount disposes the adapters of every panel', () => {
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a' }))
      splitButton()?.click()
      expect(adapters).toHaveLength(2)

      controller.unmount()

      expect(adapters[0].disposed).toBe(true)
      expect(adapters[1].disposed).toBe(true)
      expect(container.querySelector('.ai-run-pane')).toBeNull()
    })
  })

  // LEV-381: a session resumed from the history joins the task shown, as +
  // does, instead of taking over the panel as a tab set of its own.
  describe('a session resumed from the history', () => {
    const SESSION: AgentSessionListItem = {
      host: 'claude',
      id: 'session-1',
      path: '/home/.claude/projects/p/session-1.jsonl',
      cwd: '/vault',
      title: 'weekly-journal',
      updatedAt: Date.now(),
      archived: false,
    }

    const tabRunIds = (): Array<string | null> =>
      Array.from(
        panels()[0].querySelectorAll<HTMLElement>('.ai-run-pane__tab'),
      ).map((tab) => tab.getAttribute('data-run-id'))
    const showTask = (runId: string): void =>
      container
        .querySelector<HTMLElement>(`.ai-run-pane__run[data-run-id="${runId}"]`)
        ?.click()
    const flush = async (): Promise<void> => {
      for (let i = 0; i < 5; i += 1) await Promise.resolve()
    }

    let resumeAgentSession: jest.Mock

    beforeEach(() => {
      let sequence = 0
      resumeAgentSession = jest.fn(
        (options: { name: string; cwd: string; parentRunId?: string }) => {
          sequence += 1
          const record: AiRunRecord = {
            id: `resumed-${sequence}`,
            taskPath: '',
            taskName: options.name,
            cwd: options.cwd,
            parentRunId: options.parentRunId,
            host: 'shell',
            mode: 'terminal',
            status: 'running',
            startedAt: Date.now(),
            events: [],
          }
          manager.emit(record)
          return Promise.resolve(record)
        },
      )
      Object.assign(manager, {
        resumeAgentSession,
        supportsSessionResume: () => true,
        getSessionHistory: () => ({
          folder: '/vault',
          history: {
            canResume: () => Promise.resolve(true),
            refresh: () => Promise.resolve(),
            prepareSearch: () => Promise.resolve(),
            page: () => Promise.resolve({ items: [SESSION], nextCursor: null }),
          },
        }),
      })
    })

    async function resumeFromHistory(): Promise<void> {
      container.querySelector<HTMLElement>('.ai-run-pane__sidebar-history')?.click()
      await flush()
      container.querySelector<HTMLElement>('.ai-session-history__resume')?.click()
      await flush()
      container.querySelector<HTMLElement>('.ai-run-pane__sidebar-history')?.click()
    }

    // LEV-607: a goal or project session belongs to its task, so it opens as that task runs again.
    test('a goal or project session opens as a run of its task, as its own task, not a terminal beside another', async () => {
      const resumeSessionTask = jest.fn(async () => {
        manager.emit(createRun({ id: 'task-run', taskName: 'プロジェクトの壁打ち：LP', taskPath: 'TASKS/lp.md' }))
        return 'task-run'
      })
      controller = new AiRunPaneController({ ...host, resumeSessionTask })
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a', taskName: 'AI Weekly Journal' }))
      showTask('run-a')

      await resumeFromHistory()

      expect(resumeSessionTask).toHaveBeenCalledWith(SESSION)
      expect(resumeAgentSession).not.toHaveBeenCalled()
      expect(tabRunIds()).toEqual(['task-run'])
      expect(panelTab(panels()[0])?.getAttribute('data-run-id')).toBe('task-run')
    })

    test.each([
      ['not a goal or project session', undefined],
    ])('a conversation that is %s resumes as before', async (_case, answer) => {
      const resumeSessionTask = jest.fn(async () => answer)
      controller = new AiRunPaneController({ ...host, resumeSessionTask })
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a', taskName: 'AI Weekly Journal' }))
      showTask('run-a')

      await resumeFromHistory()

      expect(resumeAgentSession).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'session-1', parentRunId: 'run-a' }))
      expect(tabRunIds()).toEqual(['run-a', 'resumed-1'])
    })

    test.each([
      // Its resume said so already.
      ['could not start opens nothing else and adds no notice', async () => null, 0],
      ['failing to start opens nothing else and says it did not start', async () => { throw new Error('vault gone') }, 1],
    ])('a session task that %s', async (_case, answer, notices) => {
      const resumeSessionTask = jest.fn(answer)
      controller = new AiRunPaneController({ ...host, resumeSessionTask })
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a', taskName: 'AI Weekly Journal' }))
      showTask('run-a')
      noticeMock().mockClear()
      jest.spyOn(console, 'error').mockImplementation(() => undefined)

      await resumeFromHistory()

      expect(resumeAgentSession).not.toHaveBeenCalled()
      expect(tabRunIds()).toEqual(['run-a'])
      expect(noticeMock().mock.calls).toEqual(Array.from({ length: notices }, () => ['Could not start working on the goal with AI.']))
    })

    test('opens beside the task tab and stays there across task switches', async () => {
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a', taskName: 'AI Weekly Journal' }))
      manager.emit(
        createRun({ id: 'run-b', taskName: 'AI Weekly Review', taskPath: 'TASKS/b.md' }),
      )
      showTask('run-a')

      await resumeFromHistory()

      expect(resumeAgentSession).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: 'session-1', parentRunId: 'run-a' }),
      )
      expect(tabRunIds()).toEqual(['run-a', 'resumed-1'])
      expect(panelTab(panels()[0])?.getAttribute('data-run-id')).toBe('resumed-1')

      showTask('run-b')
      expect(tabRunIds()).toEqual(['run-b'])
      showTask('run-a')
      expect(tabRunIds()).toEqual(['run-a', 'resumed-1'])
      expect(panelTab(panels()[0])?.getAttribute('data-run-id')).toBe('resumed-1')
    })

    test('resumed from a + terminal, it joins that terminal’s task', async () => {
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a', taskName: 'AI Weekly Journal' }))
      container.querySelector<HTMLButtonElement>('.ai-run-pane__add')?.click()

      await resumeFromHistory()

      expect(resumeAgentSession).toHaveBeenCalledWith(
        expect.objectContaining({ parentRunId: 'run-a' }),
      )
      expect(tabRunIds()).toEqual(['run-a', 'shell-1', 'resumed-1'])
    })

    test("keeps the conversation's title as its tab name while the agent runs (LEV-600)", async () => {
      controller.mount(container)
      manager.emit(createRun({ id: 'run-a', taskName: 'AI Weekly Journal' }))
      await resumeFromHistory()
      const label = () =>
        container.querySelector('.ai-run-pane__tab[data-run-id="resumed-1"] .ai-run-pane__tab-label')
      expect(label()?.textContent).toBe('weekly-journal')

      const resumed = manager.getRun('resumed-1')!
      resumed.terminalLabel = 'Claude Code'
      manager.emit(resumed)

      expect(label()?.textContent).toBe('weekly-journal')
      expect(label()?.getAttribute('title')).toBe('weekly-journal\nClaude Code')
    })

    test('stays open when the task it joined is closed, as a + terminal does', async () => {
      controller.mount(container)
      const task = createRun({ id: 'run-a', taskName: 'AI Weekly Journal' })
      manager.emit(task)
      await resumeFromHistory()

      task.status = 'succeeded'
      manager.emit(task)
      manager.emit(task, 'persisted')
      container
        .querySelector<HTMLButtonElement>('.ai-run-pane__tab[data-run-id="run-a"] .ai-run-pane__tab-close')
        ?.click()

      expect(manager.stopRun).not.toHaveBeenCalledWith('resumed-1')
      expect(tabRunIds()).toEqual(['resumed-1'])
      expect(rows()).toHaveLength(1)
    })

    // LEV-382: AI Weekly Journal with a resumed session and a + terminal
    // beside it; the × on the task's own tab used to close all three.
    test("the task tab's × closes that tab only; its row leads back to the rest", async () => {
      controller.mount(container)
      const task = createRun({ id: 'run-a', taskName: 'AI Weekly Journal' })
      manager.emit(task)
      manager.emit(
        createRun({ id: 'run-b', taskName: 'AI Weekly Review', taskPath: 'TASKS/b.md' }),
      )
      showTask('run-a')
      await resumeFromHistory()
      container.querySelector<HTMLButtonElement>('.ai-run-pane__add')?.click()
      expect(tabRunIds()).toEqual(['run-a', 'resumed-1', 'shell-1'])

      // The task's own tab, selected, then its ×: the task stops, and once
      // its log is written only its tab goes.
      container.querySelector<HTMLElement>('.ai-run-pane__tab[data-run-id="run-a"]')?.click()
      container
        .querySelector<HTMLButtonElement>('.ai-run-pane__tab[data-run-id="run-a"] .ai-run-pane__tab-close')
        ?.click()
      expect(manager.stopRun).toHaveBeenCalledWith('run-a')
      task.status = 'stopped'
      manager.emit(task)
      manager.emit(task, 'persisted')

      expect(manager.stopRun).not.toHaveBeenCalledWith('resumed-1')
      expect(manager.stopRun).not.toHaveBeenCalledWith('shell-1')
      expect(tabRunIds()).toEqual(['resumed-1', 'shell-1'])
      // The tab beside the closed one is shown.
      expect(panelTab(panels()[0])?.getAttribute('data-run-id')).toBe('resumed-1')
      // The row stays, with a × for the tabs that remain (LEV-383).
      const row = container.querySelector('.ai-run-pane__run[data-run-id="run-a"]')
      expect(row).not.toBeNull()
      expect(row?.querySelector('.ai-run-pane__run-close')).not.toBeNull()

      // Over to the other task and back: the row shows them again.
      showTask('run-b')
      expect(tabRunIds()).toEqual(['run-b'])
      showTask('run-a')
      expect(tabRunIds()).toEqual(['resumed-1', 'shell-1'])
      expect(panelTab(panels()[0])?.getAttribute('data-run-id')).toBe('resumed-1')

      // The row goes with the last of them.
      for (const runId of ['shell-1', 'resumed-1']) {
        const record = manager.getRun(runId)
        if (!record) throw new Error(`${runId} missing`)
        record.status = 'stopped'
        manager.emit(record)
        manager.emit(record, 'persisted')
      }
      expect(container.querySelector('.ai-run-pane__run[data-run-id="run-a"]')).toBeNull()
      expect(manager.getRun('run-a')).toBeUndefined()
      expect(rows().map((r) => r.getAttribute('data-run-id'))).toEqual(['run-b'])
    })

    test('after a remount, a task whose tab was closed comes back as the row of the tabs beside it', () => {
      manager.emit(
        createRun({ id: 'run-a', taskName: 'AI Weekly Journal', status: 'stopped', viewClosed: true }),
      )
      manager.emit(
        createRun({ id: 'run-b', taskName: 'AI Weekly Review', taskPath: 'TASKS/b.md' }),
      )
      manager.emit(
        createRun({
          id: 'resumed-1',
          taskPath: '',
          taskName: 'weekly-journal',
          host: 'shell',
          parentRunId: 'run-a',
        }),
      )

      controller.mount(container)

      expect(rows().map((r) => r.getAttribute('data-run-id'))).toEqual(['run-a', 'run-b'])
      expect(manager.getRun('run-a')).toBeDefined()
      showTask('run-a')
      expect(tabRunIds()).toEqual(['resumed-1'])
      showTask('run-b')
      expect(tabRunIds()).toEqual(['run-b'])
    })

    // LEV-383: the row's × asks, then closes every tab of the row.
    describe("the row's ×", () => {
      const pressRowClose = (runId: string): void =>
        container
          .querySelector<HTMLButtonElement>(`.ai-run-pane__run[data-run-id="${runId}"] .ai-run-pane__run-close`)
          ?.click()
      const finish = (runId: string): void => {
        const record = manager.getRun(runId)
        if (!record) throw new Error(`${runId} missing`)
        record.status = 'stopped'
        manager.emit(record)
        manager.emit(record, 'persisted')
      }

      let answer: boolean
      let confirm: jest.Mock

      beforeEach(() => {
        answer = false
        confirm = jest.fn(() => Promise.resolve(answer))
        Object.assign(host, { confirm })
      })

      async function journalWithTwoBeside(): Promise<void> {
        controller.mount(container)
        manager.emit(createRun({ id: 'run-a', taskName: 'AI Weekly Journal' }))
        manager.emit(
          createRun({ id: 'run-b', taskName: 'AI Weekly Review', taskPath: 'TASKS/b.md' }),
        )
        showTask('run-a')
        await resumeFromHistory()
        container.querySelector<HTMLButtonElement>('.ai-run-pane__add')?.click()
        expect(tabRunIds()).toEqual(['run-a', 'resumed-1', 'shell-1'])
      }

      test('asks first, naming the task and each tab; no leaves everything as it was', async () => {
        await journalWithTwoBeside()

        pressRowClose('run-a')
        await flush()

        expect(confirm).toHaveBeenCalledTimes(1)
        const options = confirm.mock.calls[0]?.[0] as {
          title: string
          message: string
          description: string
          confirmText: string
          destructive: boolean
        }
        expect(options.title).toBe('Close "AI Weekly Journal"?')
        expect(options.message.split('\n')).toEqual([
          "This closes all 3 of this row's tabs.",
          '• AI Weekly Journal (running)',
          '• weekly-journal (running)',
          '• Terminal (running)',
        ])
        expect(options.description).toBe(
          'Anything running is stopped. The task note and its run logs are kept.',
        )
        expect(options.confirmText).toBe('Close all')
        expect(options.destructive).toBe(true)
        expect(manager.stopRun).not.toHaveBeenCalled()
        expect(tabRunIds()).toEqual(['run-a', 'resumed-1', 'shell-1'])
      })

      test('yes closes every tab of the row and the row with them; other rows stay', async () => {
        await journalWithTwoBeside()
        answer = true

        pressRowClose('run-a')
        await flush()

        expect(manager.stopRun.mock.calls.map(([runId]) => runId as string).sort()).toEqual([
          'resumed-1',
          'run-a',
          'shell-1',
        ])
        for (const runId of ['run-a', 'resumed-1', 'shell-1']) finish(runId)
        expect(rows().map((r) => r.getAttribute('data-run-id'))).toEqual(['run-b'])
        expect(manager.getRun('run-a')).toBeUndefined()
        expect(tabRunIds()).toEqual(['run-b'])
      })

      test('a row whose own tab is closed closes the tabs that remain', async () => {
        await journalWithTwoBeside()
        container
          .querySelector<HTMLButtonElement>('.ai-run-pane__tab[data-run-id="run-a"] .ai-run-pane__tab-close')
          ?.click()
        finish('run-a')
        manager.stopRun.mockClear()
        answer = true

        pressRowClose('run-a')
        await flush()

        const options = confirm.mock.calls[0]?.[0] as { message: string }
        expect(options.message.split('\n')[0]).toBe("This closes all 2 of this row's tabs.")
        expect(manager.stopRun.mock.calls.map(([runId]) => runId as string).sort()).toEqual([
          'resumed-1',
          'shell-1',
        ])
        finish('resumed-1')
        finish('shell-1')
        expect(rows().map((r) => r.getAttribute('data-run-id'))).toEqual(['run-b'])
      })

      test("stops the task's timer once, for the task only", async () => {
        const onStopAndCloseTaskRun = jest.fn()
        Object.assign(host, { onStopAndCloseTaskRun })
        await journalWithTwoBeside()
        answer = true

        pressRowClose('run-a')
        await flush()

        expect(onStopAndCloseTaskRun).toHaveBeenCalledTimes(1)
        expect(onStopAndCloseTaskRun).toHaveBeenCalledWith(expect.objectContaining({ id: 'run-a' }))
      })

      test('what closes while the dialog is open is left alone', async () => {
        const onStopAndCloseTaskRun = jest.fn()
        Object.assign(host, { onStopAndCloseTaskRun })
        let resolveAnswer: (value: boolean) => void = () => undefined
        confirm.mockImplementation(
          () => new Promise<boolean>((resolve) => {
            resolveAnswer = resolve
          }),
        )
        await journalWithTwoBeside()

        pressRowClose('run-a')
        await flush()
        // The task stops on its own while the dialog is still up.
        finish('run-a')
        resolveAnswer(true)
        await flush()

        expect(manager.stopRun.mock.calls.map(([runId]) => runId as string).sort()).toEqual([
          'resumed-1',
          'shell-1',
        ])
        expect(onStopAndCloseTaskRun).not.toHaveBeenCalled()
        finish('resumed-1')
        finish('shell-1')
        expect(rows().map((r) => r.getAttribute('data-run-id'))).toEqual(['run-b'])
      })

      test('a row with one finished tab says so, with nothing to stop', async () => {
        controller.mount(container)
        // A finished (not stopped) run keeps its tab until its ×.
        const task = createRun({ id: 'run-a', taskName: 'AI Weekly Journal', status: 'succeeded' })
        manager.emit(task)
        manager.emit(task, 'persisted')
        answer = true

        pressRowClose('run-a')
        await flush()

        const options = confirm.mock.calls[0]?.[0] as { message: string; description: string }
        expect(options.message.split('\n')).toEqual([
          "This closes this row's tab.",
          '• AI Weekly Journal',
        ])
        expect(options.description).toBe('The task note and its run logs are kept.')
        expect(manager.stopRun).not.toHaveBeenCalled()
        expect(rows()).toHaveLength(0)
      })

      test('closes a split panel beside the task as well', async () => {
        controller.mount(container)
        manager.emit(createRun({ id: 'run-a', taskName: 'AI Weekly Journal' }))
        splitButton()?.click()
        expect(panels()).toHaveLength(2)
        answer = true

        pressRowClose('run-a')
        await flush()

        expect(manager.stopRun.mock.calls.map(([runId]) => runId as string).sort()).toEqual([
          'run-a',
          'shell-1',
        ])
        finish('run-a')
        finish('shell-1')
        expect(rows()).toHaveLength(0)
        expect(panels()).toHaveLength(1)
        expect(
          container.querySelector('.ai-run-pane')?.classList.contains('is-hidden'),
        ).toBe(true)
      })

      test('a row left with no tab to show goes without asking', async () => {
        // Its last terminal went while no pane was listening.
        manager.emit(
          createRun({ id: 'run-a', taskName: 'AI Weekly Journal', status: 'stopped', viewClosed: true }),
        )
        manager.emit(
          createRun({ id: 'run-b', taskName: 'AI Weekly Review', taskPath: 'TASKS/b.md' }),
        )
        controller.mount(container)
        expect(rows().map((r) => r.getAttribute('data-run-id'))).toEqual(['run-a', 'run-b'])

        pressRowClose('run-a')
        await flush()

        expect(confirm).not.toHaveBeenCalled()
        expect(rows().map((r) => r.getAttribute('data-run-id'))).toEqual(['run-b'])
      })
    })

    // LEV-385: with no task running, a resumed session (and a + terminal
    // beside it) belongs to no task. It used to have no row, so once a task
    // started there was no way back to it.
    describe('opened with no task', () => {
      const rowIds = (): Array<string | null> =>
        rows().map((r) => r.getAttribute('data-run-id'))
      const selectedRowId = (): string | null =>
        rows().find((r) => r.getAttribute('aria-selected') === 'true')?.getAttribute('data-run-id') ?? null

      async function terminalsWithNoTask(): Promise<void> {
        controller.mount(container)
        await resumeFromHistory()
        container.querySelector<HTMLButtonElement>('.ai-run-pane__add')?.click()
        expect(manager.getRun('resumed-1')?.parentRunId).toBeUndefined()
        expect(manager.getRun('shell-1')?.parentRunId).toBe('resumed-1')
      }

      test('the resumed session gets a row; the + terminal beside it does not', async () => {
        await terminalsWithNoTask()

        expect(rowIds()).toEqual(['resumed-1'])
        expect(tabRunIds()).toEqual(['resumed-1', 'shell-1'])
        expect(selectedRowId()).toBe('resumed-1')
      })

      test('a task started afterwards leaves their row to come back to', async () => {
        await terminalsWithNoTask()

        // As TaskChuteView does when a task starts.
        manager.emit(createRun({ id: 'run-a', taskName: 'AI Weekly Journal' }))
        controller.openRun('run-a')
        expect(tabRunIds()).toEqual(['run-a'])
        expect(rowIds()).toEqual(['resumed-1', 'run-a'])
        expect(selectedRowId()).toBe('run-a')

        showTask('resumed-1')
        expect(tabRunIds()).toEqual(['resumed-1', 'shell-1'])
        // The tab shown when the task took over is shown again.
        expect(panelTab(panels()[0])?.getAttribute('data-run-id')).toBe('shell-1')
        expect(selectedRowId()).toBe('resumed-1')
        expect(manager.stopRun).not.toHaveBeenCalled()

        showTask('run-a')
        expect(tabRunIds()).toEqual(['run-a'])
        expect(selectedRowId()).toBe('run-a')
      })

      test('closing the task on screen moves on to them', async () => {
        await terminalsWithNoTask()
        const task = createRun({ id: 'run-a', taskName: 'AI Weekly Journal' })
        manager.emit(task)
        controller.openRun('run-a')

        task.status = 'succeeded'
        manager.emit(task)
        manager.emit(task, 'persisted')
        container
          .querySelector<HTMLButtonElement>('.ai-run-pane__tab[data-run-id="run-a"] .ai-run-pane__tab-close')
          ?.click()

        expect(rowIds()).toEqual(['resumed-1'])
        expect(tabRunIds()).toEqual(['resumed-1', 'shell-1'])
        expect(selectedRowId()).toBe('resumed-1')
      })

      test("their row's × is worded for terminals, and closes both", async () => {
        const confirm: jest.Mock = jest.fn(() => Promise.resolve(true))
        Object.assign(host, { confirm })
        await terminalsWithNoTask()
        manager.emit(createRun({ id: 'run-a', taskName: 'AI Weekly Journal' }))
        controller.openRun('run-a')

        const close = container.querySelector<HTMLButtonElement>(
          '.ai-run-pane__run[data-run-id="resumed-1"] .ai-run-pane__run-close',
        )
        expect(close?.getAttribute('aria-label')).toBe("Close all of this row's tabs")
        close?.click()
        await flush()

        const options = confirm.mock.calls[0]?.[0] as {
          title: string
          message: string
          description?: string
        }
        expect(options.title).toBe('Close "weekly-journal"?')
        expect(options.message.split('\n')[0]).toBe("This closes all 2 of this row's tabs.")
        expect(options.description).toBe('Anything running is stopped.')
        expect(manager.stopRun.mock.calls.map(([runId]) => runId as string).sort()).toEqual([
          'resumed-1',
          'shell-1',
        ])
        for (const runId of ['resumed-1', 'shell-1']) {
          const record = manager.getRun(runId)
          if (!record) throw new Error(`${runId} missing`)
          record.status = 'stopped'
          manager.emit(record)
          manager.emit(record, 'persisted')
        }
        expect(rowIds()).toEqual(['run-a'])
        expect(manager.stopRun).not.toHaveBeenCalledWith('run-a')
      })

      // A task holds the panel's task slot behind their workspace; repairing
      // the slot must not swap the strip to that task while they show.
      const finish = (runId: string): void => {
        const record = manager.getRun(runId)
        if (!record) throw new Error(`${runId} missing`)
        record.status = 'stopped'
        manager.emit(record)
        manager.emit(record, 'persisted')
      }
      const shownTab = (): string | null =>
        panelTab(panels()[0])?.getAttribute('data-run-id') ?? null

      test('a split closed among them leaves them on screen', async () => {
        await terminalsWithNoTask()
        manager.emit(createRun({ id: 'run-a', taskName: 'AI Weekly Journal' }))
        controller.openRun('run-a')
        showTask('resumed-1')

        panels()[0].querySelector<HTMLButtonElement>('.ai-run-pane__split')?.click()
        expect(manager.getRun('shell-2')?.parentRunId).toBe('resumed-1')
        finish('shell-2')

        expect(tabRunIds()).toEqual(['resumed-1', 'shell-1'])
        expect(shownTab()).not.toBeNull()
        expect(selectedRowId()).toBe('resumed-1')
      })

      test('a task stopping behind them leaves them on screen', async () => {
        await terminalsWithNoTask()
        manager.emit(createRun({ id: 'run-a', taskName: 'AI Weekly Journal' }))
        controller.openRun('run-a')
        manager.emit(
          createRun({ id: 'run-b', taskName: 'AI Weekly Review', taskPath: 'TASKS/b.md' }),
        )
        controller.openRun('run-b')
        showTask('resumed-1')

        finish('run-b')

        expect(rowIds()).toEqual(['resumed-1', 'run-a'])
        expect(tabRunIds()).toEqual(['resumed-1', 'shell-1'])
        expect(shownTab()).toBe('shell-1')
        expect(selectedRowId()).toBe('resumed-1')
        showTask('run-a')
        expect(tabRunIds()).toEqual(['run-a'])
      })

      test('after a remount, the strip and the row match what is shown', async () => {
        await terminalsWithNoTask()
        manager.emit(createRun({ id: 'run-a', taskName: 'AI Weekly Journal' }))
        controller.openRun('run-a')

        controller.unmount()
        controller.mount(container)

        // They came back first, so they show; the task waits on its row.
        expect(rowIds()).toEqual(['resumed-1', 'run-a'])
        expect(tabRunIds()).toEqual(['resumed-1', 'shell-1'])
        expect(shownTab()).toBe('resumed-1')
        expect(selectedRowId()).toBe('resumed-1')
        showTask('run-a')
        expect(tabRunIds()).toEqual(['run-a'])
        expect(selectedRowId()).toBe('run-a')
      })

      test('their row carries the terminal-row style', async () => {
        await terminalsWithNoTask()
        manager.emit(createRun({ id: 'run-a', taskName: 'AI Weekly Journal' }))

        const classes = (runId: string): string[] =>
          Array.from(
            container.querySelector(`.ai-run-pane__run[data-run-id="${runId}"]`)?.classList ?? [],
          )
        expect(classes('resumed-1')).toContain('ai-run-pane__run--shell')
        expect(classes('run-a')).not.toContain('ai-run-pane__run--shell')
      })
    })
  })
})
