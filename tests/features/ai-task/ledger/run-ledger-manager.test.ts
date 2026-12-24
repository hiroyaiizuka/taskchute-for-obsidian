/**
 * The run ledger as a program outside Obsidian sees it, driven through the
 * manager. Real: the manager, the log writer, the session store, the ledger
 * file and its lock, in a temporary home. Fake: the spawn, the vault, the broker.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { Notice } from 'obsidian'
import { RunLedger } from '@/features/ai-task/ledger/RunLedger'
import { createRunLedger } from '@/features/ai-task/ledger/createRunLedger'
import { parseLedger, type LedgerRun } from '@/features/ai-task/ledger/runLedgerFormat'
import { AiRunAlreadyActiveError } from '@/features/ai-task/services/AiTaskManager'
import { CLI_EXIT_MARKER } from '@/features/ai-task/services/cliExit'
import type {
  AiTerminalDispatcher,
  TerminalRunCallbacks,
} from '@/features/ai-task/services/dispatchers/TerminalDispatcher'
import { Device, flush, STATE_KEY, taskFile, TASK_ID, type Window } from '@tests/features/ai-task/aiRunTurnsHarness'

const SECRET_TASK = 'Secret-Task-Name'
const NOTE = `TaskChute/Task/${SECRET_TASK}.md`

/**
 * A broker whose terminals are driven by hand. Like the real one's client, it
 * names the terminals again until it was told they ended, and none once a
 * shutdown left no broker to ask.
 */
class FakeBroker implements AiTerminalDispatcher {
  readonly isPersistent = true
  readonly terminals = new Map<string, TerminalRunCallbacks>()
  /** What the ledger said when each AI was started. */
  readonly ledgerAtStart: string[] = []
  acknowledges = true
  /** The only ones it names, as the others are of another window. */
  names: string[] | undefined
  fails = false
  shutdowns = 0
  private gone = false

  constructor(private readonly readLedger: () => string) {}

  start(request: { sessionId?: string }, callbacks: TerminalRunCallbacks) {
    this.ledgerAtStart.push(this.readLedger())
    const sessionId = request.sessionId ?? ''
    this.terminals.set(sessionId, callbacks)
    return { sessionId, write: jest.fn(), resize: jest.fn(), stop: jest.fn(), forceKill: jest.fn() }
  }

  attach = (sessionId: string, callbacks: TerminalRunCallbacks) => {
    this.terminals.set(sessionId, callbacks)
    return { sessionId, write: jest.fn(), resize: jest.fn(), stop: jest.fn(), forceKill: jest.fn() }
  }

  detach = (): void => undefined

  shutdown = async (onSessionsEnded?: (sessionIds: string[]) => void): Promise<void> => {
    this.shutdowns += 1
    await Promise.resolve()
    if (this.fails) throw new Error('timed out')
    if (this.acknowledges && !this.gone) onSessionsEnded?.(this.names ?? [...this.terminals.keys()])
    this.gone = true
  }

  get only(): TerminalRunCallbacks {
    return [...this.terminals.values()][0]
  }
}

describe('the run ledger of a manager (LEV-563)', () => {
  let home: string
  let folder: string
  let vault: string
  let device: Device
  let broker: FakeBroker
  let window: Window
  let history: string[]
  let onLayoutReady: (ready: () => void) => void
  const notices = Notice as unknown as jest.Mock

  const files = () => fs.readdirSync(folder)
  const isLocked = () => files().some((name) => name.endsWith('.lock'))
  const file = () => path.join(folder, files().find((name) => name.endsWith('.json')) ?? 'none')
  const text = () => fs.readFileSync(file(), 'utf8')
  const runs = () => (JSON.parse(text()) as { runs: LedgerRun[] }).runs
  const ids = () => runs().map((run) => run.runId)
  const said = (runId: string) =>
    history
      .flatMap((written) => (JSON.parse(written) as { runs: LedgerRun[] }).runs)
      .filter((run) => run.runId === runId)
      .map((run) => `${run.status}/${run.log}`)
      .filter((value, index, all) => value !== all[index - 1])

  const open = async (): Promise<Window> => {
    const opened = device.openWindow()
    await flush()
    return opened
  }
  const startTerminal = () => window.manager.startRun(taskFile(NOTE), { mode: 'terminal' })
  const iso = (ms: number) => new Date(ms).toISOString()

  beforeEach(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'lev563-home-'))
    folder = path.join(home, '.taskchute', 'runtime')
    vault = fs.mkdtempSync(path.join(os.tmpdir(), 'lev563-secret-vault-'))
    notices.mockClear()
    history = []
    const rename = fs.renameSync
    jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(to).startsWith(folder)) history.push(fs.readFileSync(from, 'utf8'))
      rename(from, to)
    })
    device = new Device()
    broker = new FakeBroker(text)
    device.broker = broker
    onLayoutReady = (ready) => ready()
    device.createRunLedger = (logWriter) =>
      createRunLedger({
        app: { workspace: { onLayoutReady } } as never,
        home,
        vaultPath: vault,
        listLogFiles: () => logWriter.listLogFiles(),
      })
    window = await open()
  })

  afterEach(async () => {
    broker.acknowledges = true
    broker.fails = false
    window.manager.prepareForRendererReload()
    jest.restoreAllMocks()
    for (const made of [home, vault]) fs.rmSync(made, { recursive: true, force: true })
  })

  test('an empty ledger is there from the start, readable by this user only', () => {
    expect(runs()).toEqual([])
    const [ledger, lock] = files().sort()
    expect(ledger).toMatch(/^[0-9a-f]{24}\.json$/)
    expect(lock).toBe(ledger.replace('.json', '.lock'))
    if (process.platform !== 'win32') {
      expect(files().map((name) => fs.statSync(path.join(folder, name)).mode & 0o777)).toEqual([0o600, 0o600])
      expect(fs.statSync(folder).mode & 0o777).toBe(0o700)
    }
  })

  describe('a run says how it goes', () => {
    test.each([
      ['succeeds', {}, 0, 'succeeded'],
      ['fails', { isError: true, subtype: 'error_during_execution' }, 1, 'failed'],
    ] as const)('a conversation that %s', async (_name, answer, code, status) => {
      const record = await window.start(NOTE)
      const startedAt = Date.now()
      await window.finish(answer, code)
      expect(said(record.id)).toEqual(['starting/null', 'running/null', `${status}/saving`, `${status}/saved`])
      expect(runs()).toEqual([{
        runId: record.id, taskId: TASK_ID, mode: 'headless', status,
        startedAt: iso(startedAt), endedAt: iso(startedAt + 60_000), log: 'saved',
      }])
    })

    test.each([
      ['succeeds', { status: 'succeeded' }], ['fails', { status: 'failed' }], ['was stopped', { status: 'stopped' }],
    ] as const)('a terminal that %s', async (_name, outcome) => {
      const record = await startTerminal()
      expect(runs()[0]).toMatchObject({ runId: record.id, mode: 'terminal', status: 'running', log: null })
      if (outcome.status === 'stopped') {
        window.manager.stopRun(record.id)
        expect(runs()[0].status).toBe('stopping')
      }
      broker.only.onExit({ ...outcome, exitCode: 0 } as never)
      expect(runs()[0]).toMatchObject({ status: outcome.status, log: 'saving' })
      await flush()
      expect(runs()[0]).toMatchObject({ status: outcome.status, log: 'saved' })
    })

    test('a prepared start is checked after the wait: the task may run by then, also under a new name', async () => {
      const { manager } = window
      const file = taskFile(NOTE)
      device.frontmatter.set(NOTE, { ai_task: true })
      const prepared = await manager.prepareRun(file, { mode: 'headless' })
      let opened: () => void = () => undefined
      const ready = jest.spyOn(RunLedger.prototype, 'ready')
        .mockReturnValueOnce(new Promise((resolve) => (opened = resolve)))
      const waiting = manager.startPreparedRun(prepared)
      ready.mockResolvedValue()
      file.path = 'TaskChute/Task/Renamed.md'
      device.frontmatter = new Map([[file.path, { ai_task: true }]])
      await window.start(file.path)
      opened()
      await expect(waiting).rejects.toThrow(AiRunAlreadyActiveError)
      expect(window.children).toHaveLength(1)
    })

    test('a terminal the broker lost was interrupted', async () => {
      await startTerminal()
      broker.only.onUnavailable?.()
      await flush()
      expect(runs()[0]).toMatchObject({ status: 'interrupted', log: 'saved' })
    })

    test('a log that could not be written', async () => {
      await window.start(NOTE)
      device.notes.failNext()
      await window.finish()
      await window.manager.startRun(taskFile('TaskChute/Task/Other.md'), { mode: 'terminal' })
      device.notes.failNext()
      broker.only.onExit({ status: 'succeeded', exitCode: 0 } as never)
      await flush()
      expect(runs().map((run) => `${run.mode} ${run.status} ${run.log}`))
        .toEqual(['headless succeeded failed', 'terminal succeeded failed'])
    })

    test.each(['a start', 'a prepared start', 'a follow-up'])('%s waits for the ledger', async (what) => {
      const first = what === 'a follow-up' ? await window.firstTurn({}, NOTE) : undefined
      const children = window.children.length
      let opened: () => void = () => undefined
      const ready = jest.spyOn(RunLedger.prototype, 'ready').mockReturnValue(new Promise((resolve) => (opened = resolve)))
      const { manager } = window
      const started = first
        ? manager.followUp(first.id, 'and then?')
        : what === 'a start'
          ? window.start(NOTE)
          : manager.startPreparedRun(await manager.prepareRun(taskFile(NOTE), { mode: 'headless' }))
      await flush()
      expect(window.children).toHaveLength(children)
      opened()
      await started
      expect(window.children).toHaveLength(children + 1)
      ready.mockRestore()
    })

    test('it is in the ledger before its AI is started', async () => {
      const record = await startTerminal()
      expect(broker.ledgerAtStart).toHaveLength(1)
      expect((JSON.parse(broker.ledgerAtStart[0]) as { runs: LedgerRun[] }).runs)
        .toMatchObject([{ runId: record.id, endedAt: null }])
    })

    test('each turn of a conversation is a run of its own', async () => {
      const record = await window.firstTurn({}, NOTE)
      const second = await window.followUp(record, 'and then?')
      expect(runs().map((run) => `${run.runId} ${run.status}`))
        .toEqual([`${record.id} succeeded`, `${second.runId} running`])
      expect(runs()[1].startedAt).toBe(iso(Date.now()))
      await window.finish()
      expect(runs().map((run) => run.log)).toEqual(['saved', 'saved'])
    })

    test.each(['terminal', 'headless'] as const)('a %s run has no keys of a chat, at work or over', async (mode) => {
      const record = await window.manager.startRun(taskFile(NOTE), { mode })
      const keys = ['runId', 'taskId', 'mode', 'status', 'startedAt', 'endedAt', 'log']
      expect(Object.keys(runs()[0])).toEqual(keys)
      if (mode === 'terminal') broker.only.onExit({ status: 'succeeded', exitCode: 0 } as never)
      else window.last.exit(0)
      await flush()
      expect(runs()[0]).toMatchObject({ runId: record.id, mode, log: 'saved' })
      expect(Object.keys(runs()[0])).toEqual(keys)
    })

    test('a plain terminal is no run of a task', () => {
      window.manager.startShellSession()
      expect(broker.terminals.size).toBe(1)
      expect(runs()).toEqual([])
    })
  })

  describe('a brainstorm session in a terminal', () => {
    const note = taskFile(NOTE)
    const exitFile = (id: string) => path.join(home, id + '.cli-exit')
    const start = async (resumeArgs?: string[]) => {
      const prepared = await window.manager.prepareSessionRun(note, {
        host: 'claude', mode: 'brainstorm', modelId: '', effort: 'automatic',
        session: { cwd: vault, prompt: 'brainstorm', resumeArgs },
      })
      return window.manager.startPreparedRun(prepared)
    }
    const exitCli = async (id: string, code = 0) => {
      device.clock.advance(5_000)
      const time = Date.now() - 1_000
      fs.writeFileSync(exitFile(id), `${code} ${time / 1000}\n`)
      broker.terminals.get(id)!.onData(CLI_EXIT_MARKER)
      await flush()
      return iso(time)
    }

    beforeEach(() => {
      window.deps.app.vault.getAbstractFileByPath = () => note
      window.deps.terminal!.cliExitFile = {
        path: exitFile,
        create: (file) => {
          fs.writeFileSync(file, '')
          return true
        },
        read: async (file) => fs.readFileSync(file, 'utf8'),
        remove: async (file) => fs.unlinkSync(file),
      }
    })

    test('identifies the session before launch and never infers a CLI exit from output or shell exit', async () => {
      const { id } = await start()
      const before = parseLedger(broker.ledgerAtStart[0])
      const active = runs()[0]
      broker.only.onData('finished\r\n' + CLI_EXIT_MARKER)
      await flush()
      expect(runs()[0]).toEqual(active)
      broker.only.onExit({ status: 'succeeded', exitCode: 0, signal: null })
      await flush()
      expect(before).toMatchObject({ content: { runs: [{ runId: id, endsWithProcess: true }] } })
      expect(active).toMatchObject({ status: 'running', endsWithProcess: true })
      expect(runs()[0]).toMatchObject({ status: 'succeeded', endsWithProcess: true, log: 'saved' })
      for (const run of [active, runs()[0]]) expect(run).not.toHaveProperty('cliEndedAt')
    })

    test('writes the CLI exit once while running and keeps it out of the next session of the same task', async () => {
      const first = await start()
      const before = history.length
      const cliEndedAt = await exitCli(first.id)
      expect(first.cliEndedAt).toBe(Date.parse(cliEndedAt))
      broker.only.onData(CLI_EXIT_MARKER)
      await flush()
      expect(parseLedger(text())).toMatchObject({
        content: { runs: [{
          runId: first.id, taskId: TASK_ID, endsWithProcess: true, cliEndedAt, status: 'running', endedAt: null, log: null,
        }] },
      })
      expect(history).toHaveLength(before + 1)
      const second = await start(['--resume', 'session'])
      expect(second.id).not.toBe(first.id)
      const active = runs()[1]
      expect(active).toMatchObject({ runId: second.id, taskId: TASK_ID, status: 'running', endsWithProcess: true })
      expect(active).not.toHaveProperty('cliEndedAt')
      broker.only.onExit({ status: 'succeeded', exitCode: 0, signal: null })
      await flush()
      expect(runs()[0]).toMatchObject({ status: 'succeeded', cliEndedAt, endedAt: iso(Date.now()), log: 'saved' })
      expect(runs()[1]).toEqual(active)
      expect(device.notes.all()).toHaveLength(1)
    })

    test.each(['saved', 'failed'])('closing the shell keeps the CLI log result of %s', async (log) => {
      const { id } = await start()
      const lookup = jest.spyOn(window.deps.logWriter, 'findRunLog')
      if (log === 'failed') device.notes.failNext()
      await exitCli(id)
      broker.only.onExit({ status: 'succeeded', exitCode: 0, signal: null })
      await flush()
      expect(runs()[0].log).toBe(log)
      expect(lookup).not.toHaveBeenCalled()
      expect(device.notes.all()).toHaveLength(log === 'saved' ? 1 : 0)
    })

    test.each([
      ['awaiting the create response', 'saved'],
      ['already acknowledged', 'saved'],
      ['write failed', 'failed'],
      ['only another run saved', 'failed'],
      ['lookup throws', 'failed'],
    ])('closing a restored shell settles the CLI log when %s', async (scenario, log) => {
      const record = await start()
      let release!: () => void
      const response = new Promise<void>((resolve) => { release = resolve })
      if (scenario === 'only another run saved') {
        await window.deps.logWriter.writeTerminalRunLog!({ ...record, id: 'other' }, 'other session')
      }
      if (log === 'failed') device.notes.failNext()
      if (scenario === 'awaiting the create response') device.notes.afterCreate = () => response
      const cliEndedAt = await exitCli(record.id, 7)
      const notes = device.notes.all()
      expect(notes.map((n) => n.fields.run_id)).toEqual(
        scenario === 'only another run saved' ? ['other'] : log === 'saved' ? [record.id] : [],
      )
      window.manager.prepareForRendererReload()
      release()
      await flush()
      window = await open()
      broker.only.onAttached?.(42)
      const restored = window.manager.getRun(record.id)!
      expect(restored.logNotePath !== undefined).toBe(scenario === 'already acknowledged')
      const lookup = jest.spyOn(window.deps.logWriter, 'findRunLog')
      if (scenario === 'lookup throws') lookup.mockRejectedValueOnce(new Error('cannot read log'))
      device.clock.advance(60_000)
      broker.only.onExit({ status: 'succeeded', exitCode: 0, signal: null })
      await flush()
      const closed = runs()[0]
      window.manager.prepareForRendererReload()
      window = await open()
      expect(runs()[0]).toEqual(closed)
      expect(closed).toMatchObject({ runId: record.id, cliEndedAt, status: 'succeeded', log })
      expect(device.notes.all()).toEqual(notes)
      expect(lookup).toHaveBeenCalledTimes(scenario === 'already acknowledged' ? 0 : 1)
    })

    const delayListing = () => {
      const waiting: Array<() => void> = []
      let listed = false
      onLayoutReady = (ready) => {
        if (listed) ready()
        else waiting.push(ready)
      }
      const at = device.notes.at.bind(device.notes)
      device.notes.at = (path) => listed ? at(path) : null
      return async () => {
        expect(waiting).toHaveLength(1)
        listed = true
        waiting[0]()
        await flush()
      }
    }

    test.each([
      ['exits', 'before', 'saved'], ['cannot reattach', 'before', 'saved'],
      ['exits', 'after', 'saved'], ['cannot reattach', 'after', 'saved'],
      ['exits', 'before', 'failed'], ['cannot reattach', 'before', 'failed'],
      ['exits', 'after', 'failed'], ['cannot reattach', 'after', 'failed'],
    ])('restored shell %s %s listing, CLI log %s', async (end, order, log) => {
      const first = await start()
      let acknowledge!: () => void
      const response = new Promise<void>((resolve) => { acknowledge = resolve })
      device.notes.afterCreate = () => response
      if (log === 'failed') device.notes.failNext()
      const cliEndedAt = await exitCli(first.id, 7)
      const notes = device.notes.all()
      expect(notes).toMatchObject(log === 'saved' ? [{ fields: { run_id: first.id, status: 'failed', exit_code: 7 } }] : [])
      window.manager.prepareForRendererReload()
      expect(device.storedRecord().logNotePath).toBeUndefined()
      acknowledge()
      await flush()

      const listVault = delayListing()
      window = await open()
      window.deps.app.vault.getAbstractFileByPath = () => note
      const writer = window.deps.logWriter
      const find = writer.findRunLog!.bind(writer)
      let finish!: () => void
      const checking = new Promise<void>((resolve) => { finish = resolve })
      const lookup = jest.spyOn(writer, 'findRunLog')
      const enable = async () => {
        lookup.mockImplementation(async (record) => {
          await checking
          return find(record)
        })
        await listVault()
      }
      const persisted: string[] = []
      window.manager.onChange((record, change) => {
        if (change === 'persisted') persisted.push(record.id)
      })
      if (order === 'after') await enable()
      device.clock.advance(60_000)
      if (end === 'exits') {
        broker.only.onAttached?.(42)
        broker.only.onExit({ status: 'succeeded', exitCode: 0, signal: null })
      } else broker.only.onUnavailable?.()
      await flush()
      if (order === 'before') await enable()
      const second = await start(['--resume', 'session'])
      const [pending, active] = runs()
      const earlyNotifications = [...persisted]
      finish()
      await flush()
      const closed = runs()[0]
      window.manager.prepareForRendererReload()
      window = await open()
      broker.terminals.get(second.id)!.onAttached?.(77)
      await flush()
      expect(runs()[0]).toEqual(closed)
      expect(closed).toMatchObject({ runId: first.id, cliEndedAt, log })
      expect(device.notes.all()).toEqual(notes)
      expect(lookup).toHaveBeenCalledTimes(1)
      expect(pending.log).toBe('saving')
      expect(earlyNotifications).toEqual([])
      expect(persisted).toEqual([first.id])
      expect(active).toMatchObject({ runId: second.id, taskId: TASK_ID, status: 'running', log: null })
      expect(active).not.toHaveProperty('cliEndedAt')
      expect(runs()[1]).toEqual(active)
    })

    test('a pending CLI log check does not block stopping another run or disposing the manager', async () => {
      const first = await start()
      device.notes.failNext()
      await exitCli(first.id, 7)
      const second = await start(['--resume', 'session'])
      window.manager.prepareForRendererReload()
      const listVault = delayListing()
      window = await open()
      const persisted: string[] = []
      window.manager.onChange((record, change) => {
        if (change === 'persisted') persisted.push(record.id)
      })
      broker.only.onUnavailable?.()
      await flush()
      window.manager.stopRun(second.id)
      expect(window.manager.getRun(second.id)?.status).toBe('stopping')
      broker.terminals.get(second.id)!.onExit({ status: 'stopped', exitCode: null, signal: 'SIGTERM' })
      await flush()
      const beforeListing = [...persisted]
      await window.manager.disposeAndWait()
      await listVault()
      expect(beforeListing).toEqual([second.id])
      expect(runs()).toMatchObject([
        { runId: first.id, log: 'failed' },
        { runId: second.id, status: 'stopped', log: 'saved' },
      ])
      expect(isLocked()).toBe(false)
    })

    describe('AI tasks go off while its shell is still open', () => {
      const endings = {
        'its broker names it': () => undefined,
        'the shell reports its own end': () => {
          broker.names = []
          broker.only.onExit({ status: 'stopped', exitCode: null, signal: 'SIGTERM' })
        },
      }

      test.each([
        ['saved', 'its broker names it'], ['failed', 'its broker names it'],
        ['saved', 'the shell reports its own end'], ['failed', 'the shell reports its own end'],
      ] as const)('the CLI had ended and its log was %s: the ledger says so once %s', async (log, ending) => {
        const { id } = await start()
        if (log === 'failed') device.notes.failNext()
        const cliEndedAt = await exitCli(id)
        window.manager.dispose()
        endings[ending]()
        await flush()
        expect(runs()).toMatchObject([{ runId: id, status: 'interrupted', cliEndedAt, endedAt: iso(Date.now()), log }])
        expect(device.notes.all()).toHaveLength(log === 'saved' ? 1 : 0)
        expect(isLocked()).toBe(false)
      })

      test.each(['saved', 'failed'])('the log was still being saved, and then %s', async (log) => {
        let settle!: () => void
        device.notes.beforeCreate = () => new Promise((resolve, reject) => {
          settle = log === 'saved' ? resolve : () => reject(new Error('disk full'))
        })
        const { id } = await start()
        await exitCli(id)
        window.manager.dispose()
        await flush()
        expect(runs()[0]).toMatchObject({ status: 'interrupted', log: 'saving' })
        expect(isLocked()).toBe(true)
        settle()
        await flush()
        expect(runs()[0]).toMatchObject({ status: 'interrupted', log })
        expect(isLocked()).toBe(false)
      })

      test('the log was saved, but a reload came before its path did', async () => {
        const { id } = await start()
        let acknowledge!: () => void
        device.notes.afterCreate = () => new Promise((resolve) => { acknowledge = resolve })
        await exitCli(id)
        window.manager.prepareForRendererReload()
        acknowledge()
        await flush()
        window = await open()
        broker.only.onAttached?.(42)
        expect(window.manager.getRun(id)?.logNotePath).toBeUndefined()
        window.manager.dispose()
        await flush()
        expect(runs()[0]).toMatchObject({ runId: id, status: 'interrupted', log: 'saved' })
      })

      test.each([
        ['Obsidian died before the session store had it', 'its broker names it'],
        ['Obsidian died before the session store had it', 'the shell reports its own end'],
        ['the session store could not be written', 'its broker names it'],
      ] as const)('only the ledger knows that the CLI had ended, as %s: it is settled once %s', async (why, ending) => {
        const { id } = await start()
        const sessionState = window.deps.sessionState!
        sessionState.flush()
        const stored = device.stored.get(STATE_KEY)
        if (why === 'the session store could not be written') {
          jest.spyOn(sessionState, 'saveNow').mockImplementation(() => {
            throw new Error('QuotaExceededError')
          })
        }
        const cliEndedAt = await exitCli(id)
        window.manager.prepareForRendererReload()
        device.stored.set(STATE_KEY, stored)
        window = await open()
        broker.only.onAttached?.(42)
        await flush()
        expect(window.manager.getRun(id)?.cliEndedAt).toBeUndefined()
        expect(runs()[0]).toMatchObject({ status: 'running', cliEndedAt })
        window.manager.dispose()
        endings[ending]()
        await flush()
        expect(runs()).toMatchObject([{ runId: id, status: 'interrupted', cliEndedAt, log: 'saved' }])
        expect(said(id)).toEqual(['starting/null', 'running/null', 'interrupted/saving', 'interrupted/saved'])
        expect(device.notes.all()).toHaveLength(1)
        expect(isLocked()).toBe(false)
      })

      test.each(['before', 'after'])('off while its log is saved, on again, and off before its terminal is found gone: the log is there %s that', async (when) => {
        let settle!: () => void
        device.notes.beforeCreate = () => new Promise((resolve) => { settle = resolve })
        const { id } = await start()
        await exitCli(id)
        window.manager.dispose()
        await flush()
        const next = open()
        if (when === 'before') settle()
        window = await next
        await flush()
        expect(runs()[0]).toMatchObject({ status: 'interrupted', log: 'saving' })
        broker.names = []
        await window.manager.disposeAndWait()
        settle()
        await flush()
        expect(runs()).toMatchObject([{ runId: id, status: 'interrupted', log: 'saved' }])
        expect(device.notes.all()).toHaveLength(1)
        expect(isLocked()).toBe(false)
      })

      test('the CLI was still at work: there is no log', async () => {
        await start()
        window.manager.dispose()
        await flush()
        expect(runs()[0]).toMatchObject({ status: 'interrupted', log: 'none' })
        expect(runs()[0]).not.toHaveProperty('cliEndedAt')
        expect(isLocked()).toBe(false)
      })
    })
  })

  test('names no task, no vault and nothing that was asked', async () => {
    const record = await window.firstTurn({ text: 'secret answer' }, NOTE)
    await window.nextTurn(record, 'secret question', {})
    await window.manager.startRun(taskFile('TaskChute/Task/Other.md'), { mode: 'terminal' })
    const keys = new Set(runs().flatMap((run) => Object.keys(run)))
    expect([...keys].sort()).toEqual(['endedAt', 'log', 'mode', 'runId', 'startedAt', 'status', 'taskId'])
    for (const written of history) {
      for (const secret of [SECRET_TASK, 'Other', 'secret', vault, path.basename(vault), 'Do the thing', 'TaskChute']) {
        expect(written).not.toContain(secret)
      }
    }
  })

  test('AIs run when the ledger cannot be written, and it is said once', async () => {
    const rename = jest.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw new Error('EACCES')
    })
    await window.firstTurn({}, NOTE)
    await startTerminal()
    expect(broker.terminals.size).toBe(1)
    expect(notices).toHaveBeenCalledTimes(1)
    expect(String(notices.mock.calls[0][0])).toMatch(/could not be written|書けませんでした/)
    rename.mockRestore()
  })

  describe('the next window', () => {
    test('uses what was stored before the restore changed it', async () => {
      const record = await window.start(NOTE)
      window.manager.prepareForRendererReload()
      const stored = device.storedRecord() as { status: string; endedAt?: number }
      const endedAt = Date.now() + 1_000
      Object.assign(stored, { status: 'succeeded', endedAt })
      device.clock.advance(60_000)
      window = await open()
      expect(runs()).toMatchObject([{ runId: record.id, status: 'succeeded', endedAt: iso(endedAt), log: 'failed' }])
    })

    test('says a conversation cut off by the reload was interrupted, when last seen', async () => {
      const record = await window.start(NOTE)
      const lastWrite = (JSON.parse(text()) as { updatedAt: string }).updatedAt
      window.manager.prepareForRendererReload()
      device.clock.advance(60_000)
      window = await open()
      expect(runs()).toMatchObject([{ runId: record.id, status: 'interrupted', endedAt: lastWrite, log: 'none' }])
    })

    test('hears nothing of the conversations the closing window stops', async () => {
      const record = await window.start(NOTE)
      const before = text()
      const stopped = window.manager.stopNonPersistentRunsForRendererTransitionAndWait()
      window.last.exit(null, 'SIGTERM')
      await stopped
      expect(text()).toBe(before)
      expect(said(record.id).at(-1)).toBe('running/null')
    })

    test('takes the word of a log note the closing window still wrote', async () => {
      const record = await window.start(NOTE)
      window.manager.prepareForRendererReload()
      device.clock.advance(2_000)
      window.last.exit(null, 'SIGTERM')
      await flush()
      expect(said(record.id).at(-1)).toBe('running/null')
      const [{ fields }] = device.notes.all()
      window = await open()
      expect(runs()).toMatchObject([{ runId: record.id, status: fields.status, endedAt: fields.ended_at, log: 'saved' }])
    })

    test('keeps a terminal that comes back running, until it ends', async () => {
      const record = await startTerminal()
      window.manager.prepareForRendererReload()
      device.clock.advance(60_000)
      window = await open()
      broker.only.onAttached?.(1)
      expect(said(record.id).slice(-1)).toEqual(['running/null'])
      broker.only.onExit({ status: 'succeeded', exitCode: 0 } as never)
      await flush()
      expect(runs()).toMatchObject([{ runId: record.id, status: 'succeeded', log: 'saved' }])
    })

    test('a terminal that did not come back ended when its window was last alive', async () => {
      const record = await startTerminal()
      const lastWrite = (JSON.parse(text()) as { updatedAt: string }).updatedAt
      window.manager.prepareForRendererReload()
      device.clock.advance(60_000)
      broker.attach = () => {
        throw new Error('gone')
      }
      window = await open()
      expect(runs()).toMatchObject([{ runId: record.id, status: 'interrupted', endedAt: lastWrite, log: 'saved' }])
      expect(said(record.id)).not.toContain('running/saved')
    })
  })

  describe('AI tasks go off', () => {
    test('a terminal its broker names was cut off', async () => {
      await startTerminal()
      window.manager.dispose()
      expect(runs()[0].status).toBe('running')
      await flush()
      expect(runs()[0]).toMatchObject({ status: 'interrupted', log: 'none' })
      expect(isLocked()).toBe(false)
    })

    test('a terminal its broker does not name is not said to have ended', async () => {
      for (const task of ['Task', 'Other']) device.frontmatter.set(`TaskChute/Task/${task}.md`, { ai_task: true })
      const named = await window.manager.startRun(taskFile('TaskChute/Task/Task.md'), { mode: 'terminal' })
      await window.manager.startRun(taskFile('TaskChute/Task/Other.md'), { mode: 'terminal' })
      broker.names = [named.terminalSessionId ?? '']
      window.manager.dispose()
      await flush()
      expect(runs().map((run) => run.status)).toEqual(['interrupted', 'running'])
    })

    test.each([
      ['the shutdown still succeeds', false],
      ['the shutdown fails', true],
    ])('a terminal whose broker had died stays running, and the lock is given back (%s)', async (_name, fails) => {
      await startTerminal()
      broker.acknowledges = false
      broker.fails = fails
      await window.manager.disposeAndWait().catch(() => undefined)
      await flush()
      expect(runs()[0].status).toBe('running')
      expect(isLocked()).toBe(false)
    })

    test('a shutdown that failed is heard when it is repeated, though the lock was given back', async () => {
      await startTerminal()
      broker.fails = true
      await window.manager.disposeAndWait().catch(() => undefined)
      await flush()
      expect(runs()[0].status).toBe('running')
      broker.fails = false
      await window.manager.disposeAndWait()
      await flush()
      expect(runs()[0]).toMatchObject({ status: 'interrupted', log: 'none' })
      expect(isLocked()).toBe(false)
    })

    test('a conversation is cut off when its process is seen to end, after the terminals are done', async () => {
      await window.start(NOTE)
      window.manager.dispose()
      await flush()
      expect(runs()[0].endedAt).toBeNull()
      device.clock.advance(5_000)
      window.last.exit(null, 'SIGTERM')
      expect(runs()[0]).toMatchObject({ status: 'interrupted', endedAt: iso(Date.now()), log: 'none' })
      expect(device.notes.all()).toEqual([])
    })

    describe('while the CLI is looked for again, as it could not be started', () => {
      const failToStart = () => {
        window.last.onLaunchError({ code: 'ENOENT', message: 'spawn claude ENOENT' })
        window.last.exit(null)
      }

      test.each([
        ['after that', false], ['after the user stopped it', true],
      ])('off %s: no AI runs, so it was cut off and the lock is given back', async (_name, stopped) => {
        const record = await window.start(NOTE)
        let found: (path: string) => void = () => undefined
        window.deps.binaryLocator.resolve = () => new Promise((resolve) => (found = resolve))
        failToStart()
        await flush()
        expect(runs()[0].status).toBe('starting')
        if (stopped) window.manager.stopRun(record.id)
        device.clock.advance(5_000)
        window.manager.dispose()
        expect(runs()).toMatchObject([{ status: 'interrupted', endedAt: iso(Date.now()), log: 'none' }])
        await flush()
        expect(isLocked()).toBe(false)
        const written = text()
        found('/bin/claude')
        await flush()
        expect(window.children).toHaveLength(1)
        expect(text()).toBe(written)
      })

      test('off once it was found and started: it has ended when it is seen to end', async () => {
        await window.start(NOTE)
        failToStart()
        await flush()
        expect(window.children).toHaveLength(2)
        window.manager.dispose()
        await flush()
        expect(runs()[0].endedAt).toBeNull()
        window.last.exit(null, 'SIGTERM')
        expect(runs()[0]).toMatchObject({ status: 'interrupted', log: 'none' })
      })

      test('off in a later turn, as it was not found: that turn has ended when it is seen to end', async () => {
        const record = await window.start(NOTE)
        window.last.say({})
        const { resolve } = window.deps.binaryLocator
        window.last.exit(0)
        await flush()
        await window.followUp(record, 'and then?')
        window.deps.binaryLocator.resolve = async () => Promise.reject(new Error('not found'))
        failToStart()
        await flush()
        expect(runs()[1].status).toBe('failed')
        window.deps.binaryLocator.resolve = resolve
        await window.followUp(record, 'and now?')
        window.manager.dispose()
        await flush()
        expect(runs()[2]).toMatchObject({ status: 'running', endedAt: null })
        expect(isLocked()).toBe(true)
        device.clock.advance(1_000)
        window.last.exit(null, 'SIGTERM')
        expect(runs()[2]).toMatchObject({ status: 'interrupted', endedAt: iso(Date.now()), log: 'none' })
        expect(isLocked()).toBe(false)
      })

      test('off before it was known that it did not start', async () => {
        await window.start(NOTE)
        window.manager.dispose()
        await flush()
        expect(runs()[0].endedAt).toBeNull()
        failToStart()
        await flush()
        expect(runs()).toMatchObject([{ status: 'interrupted', log: 'none' }])
        expect(isLocked()).toBe(false)
        expect(window.children).toHaveLength(1)
      })
    })

    test('a log being saved still says how that went', async () => {
      let write: () => void = () => undefined
      device.notes.beforeCreate = () => new Promise((resolve) => (write = resolve))
      await window.start(NOTE)
      window.last.say({})
      window.last.exit(0)
      await flush()
      window.manager.dispose()
      await flush()
      expect(runs()[0]).toMatchObject({ status: 'succeeded', log: 'saving' })
      write()
      await flush()
      expect(runs()[0]).toMatchObject({ status: 'succeeded', log: 'saved' })
      expect(isLocked()).toBe(false)
    })

    test('on again before the AI is gone: only the new manager writes', async () => {
      const record = await window.start(NOTE)
      const old = window
      old.manager.dispose()
      window = await open()
      expect(said(record.id).at(-1)).toBe('running/null')
      const writes = history.length
      old.last.exit(null, 'SIGTERM')
      await flush()
      expect(history).toHaveLength(writes + 1)
      expect(runs()).toMatchObject([{ runId: record.id, status: 'interrupted', log: 'none' }])
    })
  })

  test('a manager that is adopted makes no second ledger, and an earlier one none at all', async () => {
    const createLedger = jest.fn()
    window.manager.rebindRuntimeDependencies({ ...window.deps, createRunLedger: createLedger })
    await window.firstTurn({}, NOTE)
    expect(createLedger).not.toHaveBeenCalled()
    expect(ids()).toHaveLength(1)

    const before = history.length
    device.createRunLedger = undefined
    const earlier = await open()
    earlier.manager.rebindRuntimeDependencies({ ...earlier.deps, createRunLedger: createLedger })
    await earlier.firstTurn({}, 'TaskChute/Task/Other.md')
    expect(createLedger).not.toHaveBeenCalled()
    expect(history).toHaveLength(before)
    earlier.manager.prepareForRendererReload()
  })
})
