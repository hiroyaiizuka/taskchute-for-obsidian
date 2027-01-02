import {
  AI_RUN_SESSION_CHAT_TEXT_LIMIT,
  AI_RUN_SESSION_EVENT_LIMIT,
  AI_RUN_SESSION_REPLAY_LIMIT,
  AI_RUN_SESSION_SAVE_DELAY_MS,
  AI_RUN_SESSION_SAVE_IDLE_DELAY_MS,
  AI_RUN_SESSION_SERIALIZED_LIMIT,
  AI_RUN_SESSION_STATE_STORAGE_KEY,
  AiRunSessionStateStore,
  type AiRunSessionSnapshot,
  type AiRunSessionTimer,
} from '@/features/ai-task/services/AiRunSessionStateStore'
import { AI_TASK_HOSTS } from '@/features/ai-task/types'
import { runTabLabel } from '@/features/ai-task/ui/runTabLabel'

function createSnapshot(overrides: Partial<AiRunSessionSnapshot> = {}): AiRunSessionSnapshot {
  return {
    record: {
      id: 'run-1',
      taskPath: 'TaskChute/Task/AI.md',
      taskName: 'AI',
      cwd: '/workspace',
      host: 'claude',
      status: 'running',
      mode: 'terminal',
      startedAt: 1_000,
      events: [],
    },
    terminalReplay: 'hello\r\n',
    extraArgs: ['--model', 'claude-test'],
    ...overrides,
  }
}

function createTimer(): AiRunSessionTimer & { fire(): void; clear: jest.Mock } {
  let callback: (() => void) | null = null
  const clear = jest.fn(() => {
    callback = null
  })
  return {
    setTimeout: (handler) => {
      callback = handler
      return 1
    },
    clearTimeout: clear,
    clear,
    fire: () => {
      const pending = callback
      callback = null
      pending?.()
    },
  }
}

function createTierTimer(): AiRunSessionTimer & {
  delays: number[]
  clear: jest.Mock
  fire(): void
  advance(ms: number): void
} {
  let callback: (() => void) | null = null
  let currentTime = 0
  const delays: number[] = []
  const clear = jest.fn(() => {
    callback = null
  })
  return {
    setTimeout: (handler, timeoutMs) => {
      callback = handler
      delays.push(timeoutMs)
      return delays.length
    },
    clearTimeout: clear,
    now: () => currentTime,
    delays,
    clear,
    fire: () => {
      const pending = callback
      callback = null
      pending?.()
    },
    advance: (ms) => {
      currentTime += ms
    },
  }
}

describe('AiRunSessionStateStore', () => {
  test('round-trips bounded run metadata, events, args, and terminal replay', () => {
    let state: unknown = null
    const storage = {
      loadLocalStorage: jest.fn(() => state),
      saveLocalStorage: jest.fn((_key: string, value: unknown) => {
        state = value
      }),
    }
    const store = new AiRunSessionStateStore(storage)
    const snapshot = createSnapshot({
      record: {
        ...createSnapshot().record,
        sessionId: 'session-1',
        events: [
          { kind: 'init', sessionId: 'session-1', model: 'test' },
          { kind: 'assistant-text', text: 'answer' },
        ],
      },
    })

    store.saveNow([snapshot])
    const restored = store.load()

    expect(storage.saveLocalStorage).toHaveBeenCalledWith(
      AI_RUN_SESSION_STATE_STORAGE_KEY,
      expect.objectContaining({ version: 1 }),
    )
    expect(restored).toEqual([snapshot])
  })

  test("a session task's CLI end comes back across a reload; an AI task row carries none (LEV-607)", () => {
    let state: unknown = null
    const store = new AiRunSessionStateStore({
      loadLocalStorage: () => state,
      saveLocalStorage: (_key: string, value: unknown) => {
        state = value
      },
    })
    const record = { ...createSnapshot().record, cliEndedAt: 5_000 }
    store.saveNow([
      createSnapshot({ record: { ...record, id: 'session', endsWithProcess: true } }),
      createSnapshot({ record: { ...record, id: 'row' } }),
      createSnapshot({ record: { ...record, id: 'garbled', endsWithProcess: true, cliEndedAt: 'soon' as never } }),
    ])

    const [session, row, garbled] = store.load()
    expect(session?.record).toMatchObject({ endsWithProcess: true, cliEndedAt: 5_000 })
    expect(row?.record.cliEndedAt).toBeUndefined()
    expect(garbled?.record.cliEndedAt).toBeUndefined()
  })

  test('a shell session keeps its tab name across a reload; other runs carry none (LEV-376)', () => {
    let state: unknown = null
    const store = new AiRunSessionStateStore({
      loadLocalStorage: () => state,
      saveLocalStorage: (_key: string, value: unknown) => {
        state = value
      },
    })
    const shell = createSnapshot({
      record: {
        id: 'shell-1',
        taskPath: '',
        taskName: 'ターミナル',
        host: 'shell',
        status: 'running',
        mode: 'terminal',
        startedAt: 1_000,
        events: [],
        terminalTitle: 'ID63 書き直し',
        terminalLabel: 'ID63 書き直し',
      },
    })
    const task = createSnapshot({
      record: {
        ...createSnapshot().record,
        terminalTitle: 'not a shell',
        terminalLabel: 'not a shell',
      },
    })

    const ended = createSnapshot({
      record: { ...shell.record, id: 'shell-2', status: 'succeeded' },
    })

    store.saveNow([shell, task, ended])
    const [restoredShell, restoredTask, restoredEnded] = store.load()

    expect(restoredShell?.record).toMatchObject({
      terminalTitle: 'ID63 書き直し',
      terminalLabel: 'ID63 書き直し',
    })
    expect(restoredTask?.record.terminalTitle).toBeUndefined()
    expect(restoredTask?.record.terminalLabel).toBeUndefined()
    // An ended session runs nothing: no name about a program survives.
    expect(restoredEnded?.record.status).toBe('succeeded')
    expect(restoredEnded?.record.terminalTitle).toBeUndefined()
    expect(restoredEnded?.record.terminalLabel).toBeUndefined()
  })

  // LEV-600: what a release before it saved has no mark of how the session
  // was named, and the agent's name in terminalLabel.
  describe('a shell session saved by a release before LEV-600', () => {
    const FALLBACK = { terminal: 'Terminal', untitled: 'Untitled run' }

    function loadSaved(taskName: string, terminalLabel: string) {
      const store = new AiRunSessionStateStore({
        loadLocalStorage: () => ({
          version: 1,
          runs: [
            {
              record: {
                id: 'shell-1',
                taskPath: '',
                taskName,
                cwd: '/vault',
                host: 'shell',
                status: 'running',
                mode: 'terminal',
                startedAt: 1_000,
                events: [],
                terminalTitle: terminalLabel,
                terminalLabel,
              },
              terminalReplay: '',
              extraArgs: [],
            },
          ],
        }),
        saveLocalStorage: () => undefined,
      })
      const [restored] = store.load()
      return restored.record
    }

    for (const agent of ['Claude Code', 'Codex', 'Cursor', 'Antigravity']) {
      test(`a named session comes back with its own name, though ${agent} named its terminal`, () => {
        const record = loadSaved('プロジェクトの壁打ち：新LP', agent)
        expect(runTabLabel(record, FALLBACK)).toBe('プロジェクトの壁打ち：新LP')
      })
    }

    for (const terminalName of ['Terminal', 'ターミナル', '']) {
      test(`a + terminal named "${terminalName}" comes back naming its program`, () => {
        const record = loadSaved(terminalName, 'Codex')
        expect(runTabLabel(record, FALLBACK)).toBe('Codex')
      })
    }
  })

  test('a shell session keeps how its tab is named across a reload (LEV-600)', () => {
    let state: unknown = null
    const store = new AiRunSessionStateStore({
      loadLocalStorage: () => state,
      saveLocalStorage: (_key: string, value: unknown) => {
        state = value
      },
    })
    const shell = (id: string, taskName: string, labelSource: unknown) =>
      createSnapshot({
        record: {
          id,
          taskPath: '',
          taskName,
          host: 'shell',
          status: 'running',
          mode: 'terminal',
          startedAt: 1_000,
          events: [],
          terminalLabel: 'Codex',
          labelSource: labelSource as 'name',
        },
      })
    store.saveNow([
      shell('named', 'Terminal', 'name'),
      shell('plus', 'プロジェクトの壁打ち：新LP', 'program'),
      shell('forged', 'プロジェクトの壁打ち：新LP', 'title'),
    ])
    const fallback = { terminal: 'Terminal', untitled: 'Untitled run' }
    const labels = store.load().map((snapshot) => runTabLabel(snapshot.record, fallback))

    expect(labels).toEqual(['Terminal', 'Codex', 'プロジェクトの壁打ち：新LP'])
  })

  test('an AI task run does not keep a mark of how a shell tab is named (LEV-600)', () => {
    let state: unknown = null
    const store = new AiRunSessionStateStore({
      loadLocalStorage: () => state,
      saveLocalStorage: (_key: string, value: unknown) => {
        state = value
      },
    })
    const task = createSnapshot()
    store.saveNow([createSnapshot({ record: { ...task.record, labelSource: 'program' } })])

    const [restored] = store.load()
    expect(restored?.record.host).toBe(task.record.host)
    expect(restored?.record).not.toHaveProperty('labelSource')
  })

  test('a stopped run comes back only when it was kept for the terminals beside it (LEV-382)', () => {
    let state: unknown = null
    const store = new AiRunSessionStateStore({
      loadLocalStorage: () => state,
      saveLocalStorage: (_key: string, value: unknown) => {
        state = value
      },
    })
    const kept = createSnapshot({
      record: { ...createSnapshot().record, id: 'kept', status: 'stopped', viewClosed: true },
    })
    const stopped = createSnapshot({
      record: { ...createSnapshot().record, id: 'stopped', status: 'stopped' },
    })
    const notTrue = createSnapshot({
      record: {
        ...createSnapshot().record,
        id: 'not-true',
        status: 'succeeded',
        viewClosed: 'yes' as unknown as boolean,
      },
    })

    store.saveNow([kept, stopped, notTrue])
    const restored = store.load()

    expect(restored.map((snapshot) => snapshot.record.id)).toEqual(['kept', 'not-true'])
    expect(restored[0]?.record).toMatchObject({ status: 'stopped', viewClosed: true })
    expect(restored[1]?.record.viewClosed).toBeUndefined()
  })

  test('default save deadline stays on the root window when popout focus changes', () => {
    const originalActiveWindow = activeWindow
    const focusedPopout = {
      setTimeout: jest.fn(() => 999),
      clearTimeout: jest.fn(),
    } as unknown as Window
    const replacementPopout = {
      setTimeout: jest.fn(() => 1000),
      clearTimeout: jest.fn(),
    } as unknown as Window
    const saveLocalStorage = jest.fn()
    jest.useFakeTimers()

    try {
      ;(globalThis as typeof globalThis & { activeWindow: Window }).activeWindow =
        focusedPopout
      const store = new AiRunSessionStateStore({
        loadLocalStorage: () => null,
        saveLocalStorage,
      })
      store.scheduleSave([createSnapshot()])
      ;(globalThis as typeof globalThis & { activeWindow: Window }).activeWindow =
        replacementPopout

      expect(focusedPopout.setTimeout).not.toHaveBeenCalled()
      expect(replacementPopout.setTimeout).not.toHaveBeenCalled()

      jest.advanceTimersByTime(AI_RUN_SESSION_SAVE_DELAY_MS)

      expect(saveLocalStorage).toHaveBeenCalledTimes(1)
    } finally {
      ;(globalThis as typeof globalThis & { activeWindow: Window }).activeWindow =
        originalActiveWindow
      jest.useRealTimers()
    }
  })

  test('keeps only a run-bound broker id and never restores a transcript path', () => {
    let state: unknown = null
    const store = new AiRunSessionStateStore({
      loadLocalStorage: () => state,
      saveLocalStorage: (_key, value) => {
        state = value
      },
    })
    store.saveNow([
      createSnapshot({
        record: {
          ...createSnapshot().record,
          terminalSessionId: 'run-1',
          transcriptPath: '/Users/example/valuable-file.md',
        },
      }),
    ])

    expect(store.load()[0]?.record).toMatchObject({
      id: 'run-1',
      terminalSessionId: 'run-1',
    })
    expect(store.load()[0]?.record.transcriptPath).toBeUndefined()

    state = {
      version: 1,
      runs: [
        createSnapshot({
          record: {
            ...createSnapshot().record,
            terminalSessionId: '../another-session',
          },
        }),
      ],
    }
    expect(store.load()[0]?.record.terminalSessionId).toBeUndefined()
  })

  test('coalesces output-heavy updates and flush writes only the latest snapshot', () => {
    const timer = createTimer()
    const saveLocalStorage = jest.fn()
    const store = new AiRunSessionStateStore(
      { loadLocalStorage: () => null, saveLocalStorage },
      { timer, saveDelayMs: 250 },
    )

    const oldSnapshot = jest.fn(() => [createSnapshot({ terminalReplay: 'old' })])
    const latestSnapshot = jest.fn(() => [
      createSnapshot({ terminalReplay: 'latest' }),
    ])
    store.scheduleSave(oldSnapshot)
    store.scheduleSave(latestSnapshot)
    expect(saveLocalStorage).not.toHaveBeenCalled()
    expect(oldSnapshot).not.toHaveBeenCalled()
    expect(latestSnapshot).not.toHaveBeenCalled()

    timer.fire()

    expect(saveLocalStorage).toHaveBeenCalledTimes(1)
    expect(saveLocalStorage.mock.calls[0]?.[1]).toMatchObject({
      runs: [{ terminalReplay: 'latest' }],
    })
    expect(oldSnapshot).not.toHaveBeenCalled()
    expect(latestSnapshot).toHaveBeenCalledTimes(1)
  })

  test('a prompt-tier request re-arms a pending idle-tier save earlier', () => {
    const timer = createTierTimer()
    const saveLocalStorage = jest.fn()
    const store = new AiRunSessionStateStore(
      { loadLocalStorage: () => null, saveLocalStorage },
      { timer },
    )

    store.scheduleSave(
      () => [createSnapshot({ terminalReplay: 'output' })],
      AI_RUN_SESSION_SAVE_IDLE_DELAY_MS,
    )
    timer.advance(100)
    store.scheduleSave(() => [createSnapshot({ terminalReplay: 'status change' })])

    expect(timer.clear).toHaveBeenCalledTimes(1)
    expect(timer.delays).toEqual([
      AI_RUN_SESSION_SAVE_IDLE_DELAY_MS,
      AI_RUN_SESSION_SAVE_DELAY_MS,
    ])

    timer.fire()

    expect(saveLocalStorage).toHaveBeenCalledTimes(1)
    expect(saveLocalStorage.mock.calls[0]?.[1]).toMatchObject({
      runs: [{ terminalReplay: 'status change' }],
    })
  })

  test('an idle-tier request never extends an armed prompt-tier deadline', () => {
    const timer = createTierTimer()
    const saveLocalStorage = jest.fn()
    const store = new AiRunSessionStateStore(
      { loadLocalStorage: () => null, saveLocalStorage },
      { timer },
    )

    store.scheduleSave([createSnapshot({ terminalReplay: 'status change' })])
    timer.advance(100)
    store.scheduleSave(
      [createSnapshot({ terminalReplay: 'output' })],
      AI_RUN_SESSION_SAVE_IDLE_DELAY_MS,
    )

    expect(timer.clear).not.toHaveBeenCalled()
    expect(timer.delays).toEqual([AI_RUN_SESSION_SAVE_DELAY_MS])

    timer.fire()

    expect(saveLocalStorage).toHaveBeenCalledTimes(1)
    expect(saveLocalStorage.mock.calls[0]?.[1]).toMatchObject({
      runs: [{ terminalReplay: 'output' }],
    })
  })

  test('a prompt-tier request near an elapsed idle deadline keeps the earlier deadline', () => {
    const timer = createTierTimer()
    const store = new AiRunSessionStateStore(
      { loadLocalStorage: () => null, saveLocalStorage: jest.fn() },
      { timer },
    )

    store.scheduleSave(
      [createSnapshot({ terminalReplay: 'output' })],
      AI_RUN_SESSION_SAVE_IDLE_DELAY_MS,
    )
    timer.advance(AI_RUN_SESSION_SAVE_IDLE_DELAY_MS - 100)
    store.scheduleSave([createSnapshot({ terminalReplay: 'status change' })])

    expect(timer.clear).not.toHaveBeenCalled()
    expect(timer.delays).toEqual([AI_RUN_SESSION_SAVE_IDLE_DELAY_MS])
  })

  test('renderer reload flushes an idle-tier pending save without losing the latest replay', () => {
    const timer = createTierTimer()
    let state: unknown = null
    const store = new AiRunSessionStateStore(
      {
        loadLocalStorage: () => state,
        saveLocalStorage: (_key, value) => {
          state = value
        },
      },
      { timer },
    )

    store.scheduleSave(
      () => [createSnapshot({ terminalReplay: 'latest terminal output' })],
      AI_RUN_SESSION_SAVE_IDLE_DELAY_MS,
    )
    // prepareForRendererReload → persistSessionStateNow → saveNow: the write
    // must be synchronous and complete even though only the lazy idle tier
    // was armed.
    store.saveNow([createSnapshot({ terminalReplay: 'latest terminal output' })])

    expect(store.load()[0]?.terminalReplay).toBe('latest terminal output')

    timer.fire()
    expect(store.load()[0]?.terminalReplay).toBe('latest terminal output')
  })

  test('flush writes an idle-tier lazy source synchronously', () => {
    const timer = createTierTimer()
    let state: unknown = null
    const store = new AiRunSessionStateStore(
      {
        loadLocalStorage: () => state,
        saveLocalStorage: (_key, value) => {
          state = value
        },
      },
      { timer },
    )

    store.scheduleSave(
      () => [createSnapshot({ terminalReplay: 'latest terminal output' })],
      AI_RUN_SESSION_SAVE_IDLE_DELAY_MS,
    )
    store.flush()

    expect(store.load()[0]?.terminalReplay).toBe('latest terminal output')
  })

  test('saveNow cancels a pending throttled write so stale output cannot win', () => {
    const timer = createTimer()
    const saveLocalStorage = jest.fn()
    const store = new AiRunSessionStateStore(
      { loadLocalStorage: () => null, saveLocalStorage },
      { timer },
    )

    store.scheduleSave([createSnapshot({ terminalReplay: 'stale' })])
    store.saveNow([createSnapshot({ terminalReplay: 'shutdown snapshot' })])
    timer.fire()

    expect(timer.clear).toHaveBeenCalledTimes(1)
    expect(saveLocalStorage).toHaveBeenCalledTimes(1)
    expect(saveLocalStorage.mock.calls[0]?.[1]).toMatchObject({
      runs: [{ terminalReplay: 'shutdown snapshot' }],
    })
  })

  test('keeps what a chat said whole, and the beginning of what is too long', () => {
    const saveLocalStorage = jest.fn()
    const store = new AiRunSessionStateStore({ loadLocalStorage: () => null, saveLocalStorage }, { timer: createTimer() })
    const text = `Report ${'x'.repeat(10_000)}`
    const events = [{ kind: 'user-text', text: `Old ${'y'.repeat(200_000)}` }, { kind: 'stderr', text: 'z' }, { kind: 'assistant-text', text }] as const
    const { record } = createSnapshot()
    store.saveNow([createSnapshot({ record: { ...record, mode: 'chat', events: [...events] } })])

    const [{ record: saved }] = (saveLocalStorage.mock.calls[0]?.[1] as { runs: AiRunSessionSnapshot[] }).runs
    expect(saved.events[2]).toEqual({ kind: 'assistant-text', text })
    const [first] = saved.events
    expect(first.kind === 'user-text' && [first.text.slice(0, 5), first.text.slice(-2), first.text.length + text.length]).toEqual([
      'Old y', 'y…', AI_RUN_SESSION_CHAT_TEXT_LIMIT + 1,
    ])
  })

  test.each<[string, unknown, true | undefined, boolean]>([
    ['is kept whole while it waits to be sent', true, true, true],
    ['is cut like the rest otherwise', undefined, true, false],
    ['is cut like the rest when the mark is not one of ours', 'yes', true, false],
    ['is cut like the rest when an earlier version did not say which message it is', true, undefined, false],
  ])('the request of a task in a long chat %s', (_name, requestHeld, isMarked, isWhole) => {
    const saved: unknown[] = []
    const storage = { loadLocalStorage: () => saved[saved.length - 1] ?? null, saveLocalStorage: (_key: string, value: unknown) => void saved.push(value) }
    const store = new AiRunSessionStateStore(storage, { timer: createTimer() })
    const request = `Do ${'y'.repeat(20_000)}`
    const later = `Add ${'z'.repeat(20_000)}`
    const events = [
      { kind: 'user-text', text: request, request: isMarked }, { kind: 'user-text', text: later }, { kind: 'assistant-text', text: 'x'.repeat(AI_RUN_SESSION_CHAT_TEXT_LIMIT) },
    ] as const
    const { record } = createSnapshot()
    store.saveNow([createSnapshot({ record: { ...record, mode: 'chat', events: [...events], ...({ requestHeld } as object) } })])

    const [{ record: loaded }] = store.load()
    const texts = loaded.events.map((event) => (event.kind === 'user-text' ? event.text : ''))
    expect(texts[0] === request).toBe(isWhole)
    expect(texts[1]).not.toBe(later)
    expect(loaded.requestHeld).toBe(requestHeld === true ? true : undefined)
  })

  test('rejects corrupt entries and clamps untrusted replay/events before UI restore', () => {
    const oversizedReplay = 'x'.repeat(AI_RUN_SESSION_REPLAY_LIMIT + 100)
    const tooManyEvents = Array.from(
      { length: AI_RUN_SESSION_EVENT_LIMIT + 100 },
      (_, index) => ({ kind: 'raw' as const, text: `event-${index}` }),
    )
    const state = {
      version: 1,
      runs: [
        { record: { id: '__proto__' } },
        createSnapshot({
          terminalReplay: oversizedReplay,
          record: { ...createSnapshot().record, events: tooManyEvents },
        }),
      ],
    }
    const store = new AiRunSessionStateStore({
      loadLocalStorage: () => state,
      saveLocalStorage: () => undefined,
    })

    const restored = store.load()

    expect(restored).toHaveLength(1)
    expect(restored[0]?.terminalReplay).toHaveLength(AI_RUN_SESSION_REPLAY_LIMIT)
    expect(restored[0]?.record.events.length).toBeLessThanOrEqual(
      AI_RUN_SESSION_EVENT_LIMIT,
    )
    expect(restored[0]?.record.events).toContainEqual({
      kind: 'elision',
      omittedCount: 101,
    })
  })

  test("restores runs of every agent and shell sessions, and drops an unknown host", () => {
    const run = (id: string, host: string) =>
      createSnapshot({ record: { ...createSnapshot().record, id, host } as AiRunSessionSnapshot['record'] })
    const state = {
      version: 1,
      runs: [
        ...AI_TASK_HOSTS.map((host) => run(`run-${host}`, host)),
        run('run-shell', 'shell'),
        run('run-unknown', 'not-an-agent'),
      ],
    }
    const store = new AiRunSessionStateStore({
      loadLocalStorage: () => state,
      saveLocalStorage: () => undefined,
    })

    expect(store.load().map((snapshot) => snapshot.record.host).sort()).toEqual(
      [...AI_TASK_HOSTS, 'shell'].sort(),
    )
  })

  test('never evicts an old active run behind twelve newer finished runs', () => {
    const active = createSnapshot({
      record: { ...createSnapshot().record, id: 'old-active', startedAt: 1 },
    })
    const finished = Array.from({ length: 12 }, (_, index) =>
      createSnapshot({
        record: {
          ...createSnapshot().record,
          id: `finished-${index}`,
          status: 'succeeded',
          startedAt: index + 10,
          endedAt: index + 20,
        },
      }),
    )
    const store = new AiRunSessionStateStore({
      loadLocalStorage: () => ({ version: 1, runs: [active, ...finished] }),
      saveLocalStorage: () => undefined,
    })

    const restored = store.load()

    expect(restored).toHaveLength(12)
    expect(restored.map((snapshot) => snapshot.record.id)).toContain('old-active')
    expect(restored.map((snapshot) => snapshot.record.id)).not.toContain(
      'finished-0',
    )
  })

  test('capacity pressure evicts oldest disposable history before touching critical output', () => {
    const bulkEvents = Array.from({ length: 100 }, () => ({
      kind: 'raw' as const,
      text: 'x'.repeat(4 * 1024),
    }))
    const critical = createSnapshot({
      terminalReplay: 'c'.repeat(AI_RUN_SESSION_REPLAY_LIMIT),
      record: {
        ...createSnapshot().record,
        id: 'critical-run',
        events: bulkEvents,
      },
    })
    const history = Array.from({ length: 12 }, (_, index) =>
      createSnapshot({
        terminalReplay: 'h'.repeat(AI_RUN_SESSION_REPLAY_LIMIT),
        record: {
          ...createSnapshot().record,
          id: `history-${index}`,
          status: 'succeeded',
          startedAt: index + 10,
          events: bulkEvents,
        },
      }),
    )
    let saved: unknown = null
    const store = new AiRunSessionStateStore({
      loadLocalStorage: () => null,
      saveLocalStorage: (_key, value) => {
        saved = value
      },
    })

    store.saveNow([critical, ...history])

    const state = saved as { runs: AiRunSessionSnapshot[] }
    expect(JSON.stringify(saved).length).toBeLessThanOrEqual(
      AI_RUN_SESSION_SERIALIZED_LIMIT,
    )
    const ids = state.runs.map((snapshot) => snapshot.record.id)
    expect(ids[0]).toBe('critical-run')
    expect(ids).toContain('history-11')
    expect(ids).not.toContain('history-1')
    // Fitting stopped at history eviction: critical bulk stays untouched.
    expect(state.runs[0]?.terminalReplay).toHaveLength(AI_RUN_SESSION_REPLAY_LIMIT)
    expect(state.runs[0]?.record.events).toHaveLength(100)
  })

  test('the timer linked to a run comes back, also when everything else has to go', () => {
    let saved: unknown = null
    const store = new AiRunSessionStateStore({
      loadLocalStorage: () => saved,
      saveLocalStorage: (_key, value) => {
        saved = JSON.parse(JSON.stringify(value))
      },
    })
    const bulk = 'x'.repeat(8 * 1024)
    const run = (id: string, errorMessage?: string) =>
      createSnapshot({
        record: { ...createSnapshot().record, status: 'running', id, linkedInstanceId: 'human-timer', cwd: errorMessage, recipePath: errorMessage, sessionId: errorMessage, errorMessage },
      })

    store.saveNow([run('run-1')])
    expect(store.load()[0].record.linkedInstanceId).toBe('human-timer')

    store.saveNow(Array.from({ length: 120 }, (_, index) => run(`run-${index}`, bulk)))
    const [restored] = store.load()
    expect(restored.record.cwd).toBeUndefined()
    expect(restored.record.linkedInstanceId).toBe('human-timer')
  })

  test('capacity pressure sheds critical output but keeps every run at work', () => {
    const denseEvents = Array.from({ length: AI_RUN_SESSION_EVENT_LIMIT }, () => ({
      kind: 'raw' as const,
      text: 'x'.repeat(4 * 1024),
    }))
    const criticalA = createSnapshot({
      terminalReplay: 'a'.repeat(AI_RUN_SESSION_REPLAY_LIMIT),
      record: {
        ...createSnapshot().record,
        id: 'critical-a',
        status: 'running',
        events: denseEvents,
      },
    })
    const criticalB = createSnapshot({
      terminalReplay: 'b'.repeat(AI_RUN_SESSION_REPLAY_LIMIT),
      record: {
        ...createSnapshot().record,
        id: 'critical-b',
        status: 'running',
        events: denseEvents,
      },
    })
    let saved: unknown = null
    const store = new AiRunSessionStateStore({
      loadLocalStorage: () => null,
      saveLocalStorage: (_key, value) => {
        saved = value
      },
    })

    store.saveNow([criticalA, criticalB])

    expect(JSON.stringify(saved).length).toBeLessThanOrEqual(
      AI_RUN_SESSION_SERIALIZED_LIMIT,
    )
    expect(saved).toMatchObject({
      runs: [
        {
          record: { id: 'critical-a', events: [] },
          extraArgs: [],
        },
        {
          record: { id: 'critical-b', events: [] },
          extraArgs: [],
        },
      ],
    })
  })

  describe('the turns of a conversation (LEV-562)', () => {
    const turns = {
      runId: 'run-3',
      startedAt: 3_000,
      earlierRunIds: ['run-2', 'run-1'],
      lastNote: { path: 'TaskChute/AI/Logs/2026-12/2.md', runId: 'run-2' },
      cli: { version: '2.1.348', totalCostUsd: 1.25 },
    }
    const conversation = (record: object = {}, overrides: object = {}) =>
      createSnapshot({
        terminalReplay: undefined,
        record: { ...createSnapshot().record, mode: 'headless', taskId: 'tc-1', turns, ...record },
        ...overrides,
      })
    function saveAndLoad(snapshots: AiRunSessionSnapshot[]): AiRunSessionSnapshot[] {
      let saved: unknown = null
      const store = new AiRunSessionStateStore({
        loadLocalStorage: () => saved,
        saveLocalStorage: (_key, value) => {
          saved = JSON.parse(JSON.stringify(value))
        },
      })
      store.saveNow(snapshots)
      return store.load()
    }

    test('come back as they were saved', () => {
      const [restored] = saveAndLoad([conversation({}, { unloggedEvents: 0 })])

      expect(restored.record.turns).toEqual(turns)
      expect(restored.unloggedEvents).toBe(0)
    })

    test('are for conversations only, and only when whole', () => {
      const restored = saveAndLoad([
        conversation({ id: 'terminal', mode: 'terminal' }),
        conversation({ id: 'no-run-id', turns: { ...turns, runId: ' ' } }),
        conversation({ id: 'no-start', turns: { ...turns, startedAt: 'yesterday' } }),
        conversation({ id: 'list', turns: [turns] }),
      ])

      expect(restored.map((snapshot) => snapshot.record.turns)).toEqual(Array(4).fill(undefined))
    })

    test('drop what is not theirs', () => {
      const [restored] = saveAndLoad([
        conversation({
          turns: {
            ...turns,
            earlierRunIds: ['run-2', 7, null],
            lastNote: { path: 'note.md' },
            cli: { version: 2, totalCostUsd: 'much' },
          },
        }),
      ])

      expect(restored.record.turns).toEqual({ runId: 'run-3', startedAt: 3_000, earlierRunIds: ['run-2'] })
    })

    test('no more than 50 earlier run ids are kept', () => {
      const ids = Array.from({ length: 60 }, (_, index) => `run-${60 - index}`)
      const [restored] = saveAndLoad([conversation({ turns: { ...turns, earlierRunIds: ids } })])

      expect(restored.record.turns?.earlierRunIds).toEqual(ids.slice(0, 50))
    })

    // Without its run id, the AI that is told to report by it is not found.
    test('keep their run id, start and task when everything else has to go', () => {
      const bulk = 'x'.repeat(8 * 1024)
      const snapshots = Array.from({ length: 120 }, (_, index) =>
        conversation(
          {
            id: `run-${index}`,
            errorMessage: bulk,
            cwd: bulk,
            recipePath: bulk,
            recipeName: bulk,
            sessionId: bulk,
            turns: { ...turns, earlierRunIds: Array(50).fill('y'.repeat(512)), lastNote: { path: bulk, runId: 'run-2' } },
            events: [{ kind: 'raw', text: bulk }],
          },
          { unloggedEvents: 1 },
        ),
      )
      const [restored] = saveAndLoad(snapshots)

      expect(restored.record.events).toEqual([])
      expect(restored.record.cwd).toBeUndefined()
      expect(restored.record.taskId).toBe('tc-1')
      expect(restored.record.turns).toEqual({ runId: 'run-3', startedAt: 3_000, earlierRunIds: [] })
    })
  })

  describe('what waits in a chat', () => {
    const chat = (id: string, status: 'running' | 'interrupted', waits: readonly string[], events: AiRunSessionSnapshot['record']['events'] = []): AiRunSessionSnapshot => ({
      record: { ...createSnapshot().record, id, status, mode: 'chat', events, ...(waits.length ? { waiting: waits.map((text, i) => (
        { id: `${id}-${i}`, attempt: 1, text, evidence: 'notDelivered' as const, intent: 'stopped' as const })) } : {}) },
      extraArgs: [],
    })
    const owner = { runId: 'gone', tabId: 'gone', host: 'claude' as const, surface: 'right' as const, sessionId: 's' }
    const copies = [{ runId: 'gone', copy: { owner, revision: 1, rows: [{ id: 'r', attempt: 1, text: 'of a stopped chat', evidence: 'notDelivered' as const, intent: 'stopped' as const }] } }]
    const device = () => {
      const saved = new Map<string, unknown>()
      return { saved, loadLocalStorage: (key: string) => saved.get(key) ?? null, saveLocalStorage: (key: string, value: unknown) => void saved.set(key, JSON.parse(JSON.stringify(value))) }
    }
    const waitsOf = (runs: AiRunSessionSnapshot[]) => runs.flatMap(({ record }) => record.waiting?.map(({ text }) => text) ?? [])

    test('stays behind more finished runs than are kept, and so does that of a stopped chat', () => {
      const storage = device()
      const store = new AiRunSessionStateStore(storage)
      store.copies = copies
      expect(store.saveNow([chat('old', 'interrupted', ['one', 'two']), ...Array.from({ length: 20 }, (_, i) => chat(`run-${i}`, 'interrupted', []))])).toBe(true)
      const next = new AiRunSessionStateStore(storage)
      const runs = next.load()
      expect(runs).toHaveLength(12)
      expect(waitsOf(runs)).toEqual(['one', 'two'])
      expect(next.copies).toEqual(copies)
    })

    test('is put on the disk at once, with what is saved elsewhere in the same moment, and so is that its AI got it', () => {
      jest.useFakeTimers()
      const storage = device()
      const onDisk: string[] = []
      const store = new AiRunSessionStateStore(storage, { putOnDisk: () => onDisk.push(`${waitsOf(new AiRunSessionStateStore(storage).load()).join()}|${JSON.stringify(storage.saved.get('box') ?? '')}`) })
      const save = (waits: readonly string[], ...events: AiRunSessionSnapshot['record']['events']) => { store.saveNow([chat('a', 'running', waits, events)]) }
      const now = () => { jest.advanceTimersByTime(0); return onDisk.splice(0) }
      save([])
      expect(now()).toEqual([])
      save(['one', 'two'])
      expect(now()).toEqual(['one,two|""'])
      save(['one', 'two'], { kind: 'assistant-text', text: 'Reading.' })
      expect(now()).toEqual([])
      save(['one'])
      expect(now()).toEqual(['one|""'])
      save([])
      storage.saveLocalStorage('box', 'one')
      save([], { kind: 'assistant-text', text: 'Reading.' })
      expect(now()).toEqual(['|"one"'])
      store.copies = copies
      save([])
      expect(now()).toHaveLength(1)
      store.copies = []
      save([])
      expect(now()).toHaveLength(1)
      jest.useRealTimers()
    })

    test('stays when everything else has to go', () => {
      const storage = device()
      const store = new AiRunSessionStateStore(storage)
      store.copies = copies
      const long = 'x'.repeat(8 * 1024)
      store.saveNow(Array.from({ length: 400 }, (_, i) => ({ ...chat(`run-${i}`, 'running', [`waits ${i}`], [{ kind: 'user-text', text: long }]),
        record: { ...chat(`run-${i}`, 'running', [`waits ${i}`]).record, cwd: long } })))
      const next = new AiRunSessionStateStore(storage)
      const runs = next.load()
      expect(runs[0].record.cwd).toBeUndefined()
      expect(waitsOf(runs)).toEqual(Array.from({ length: 400 }, (_, i) => `waits ${i}`))
      expect(next.copies).toEqual(copies)
    })

    test('is only said to be kept when it is', () => {
      const runs = [chat('run-1', 'running', ['one'])]
      expect(new AiRunSessionStateStore({ loadLocalStorage: () => null, saveLocalStorage: () => undefined }).saveNow(runs)).toBe(false)
      expect(new AiRunSessionStateStore({ loadLocalStorage: () => null, saveLocalStorage: () => { throw new Error('quota') } }).saveNow(runs)).toBe(false)
      const broken = new AiRunSessionStateStore({ loadLocalStorage: () => 'broken', saveLocalStorage: () => undefined })
      broken.load()
      expect(broken.saveNow(runs)).toBe(false)
      const storage = device()
      const store = new AiRunSessionStateStore(storage)
      store.load()
      new AiRunSessionStateStore(storage).saveNow([])
      expect(store.saveNow(runs)).toBe(false)
    })

    test('is read when nothing of an earlier release tells of it, and what is no message is left out', () => {
      const storage = device()
      new AiRunSessionStateStore(storage).saveNow([chat('run-1', 'running', ['one'])])
      const state = storage.saved.get(AI_RUN_SESSION_STATE_STORAGE_KEY) as { runs: { record: { waiting?: unknown } }[]; copies?: unknown }
      state.runs[0].record.waiting = [null, 5, { id: '', attempt: 1, text: 'x' }, { id: 'a', attempt: 0, text: 'x' }, { id: 'b', attempt: 1, text: '' }, { id: 'c', attempt: 2, text: 'kept', evidence: 'unknown', shown: true }]
      state.copies = [null, { runId: 'x' }, { runId: '', copy: copies[0].copy }]
      const next = new AiRunSessionStateStore(storage)
      expect(next.load()[0].record.waiting).toEqual([{ id: 'c', attempt: 2, text: 'kept', evidence: 'unknown', intent: 'stopped', shown: true }])
      expect(next.copies).toEqual([])
      delete state.runs[0].record.waiting
      delete state.copies
      expect(new AiRunSessionStateStore(storage).load()[0].record.waiting).toBeUndefined()
    })
  })

  test('contains local-storage read/write exceptions', () => {
    const log = jest.fn()
    const store = new AiRunSessionStateStore(
      {
        loadLocalStorage: () => {
          throw new Error('read denied')
        },
        saveLocalStorage: () => {
          throw new Error('quota')
        },
      },
      { log },
    )

    expect(store.load()).toEqual([])
    expect(() => store.saveNow([createSnapshot()])).not.toThrow()
    expect(log).toHaveBeenCalledTimes(2)
  })
})
