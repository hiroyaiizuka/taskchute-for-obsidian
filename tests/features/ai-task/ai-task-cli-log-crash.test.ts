/**
 * Obsidian dies around the end of a session's CLI (LEV-595). The terminal goes
 * on as a shell in the broker, and the next window has to end up with the one
 * log note of that CLI.
 * Real: the manager, the log writer, the session store and the run ledger.
 * Fake: the vault, the broker and the disk.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { TFile } from 'obsidian'
import { createRunLedger } from '@/features/ai-task/ledger/createRunLedger'
import type { LedgerRun } from '@/features/ai-task/ledger/runLedgerFormat'
import { CLI_EXIT_FILE_ENV, CLI_EXIT_MARKER } from '@/features/ai-task/services/cliExit'
import type {
  AiTerminalDispatcher,
  TerminalRunCallbacks,
  TerminalRunRequest,
} from '@/features/ai-task/services/dispatchers/TerminalDispatcher'
import type { AiRunExitOutcome } from '@/features/ai-task/services/dispatchers/Dispatcher'
import { Device, flush, taskFile, type Window } from './aiRunTurnsHarness'
import { CrashDisk } from './crashDisk'

const NOTE = 'TaskChute/Task/Plan.md'
const SHELL_EXIT: AiRunExitOutcome = { status: 'succeeded', exitCode: 0, signal: null }
const STOPPED: AiRunExitOutcome = { status: 'stopped', exitCode: 1, signal: null }
const never = () => new Promise<void>(() => undefined)

interface Session {
  request: TerminalRunRequest
  callbacks?: TerminalRunCallbacks
  ended?: AiRunExitOutcome
}

/** Keeps the terminals while no window is there, and says to the next one how they are. */
class Broker implements AiTerminalDispatcher {
  readonly isPersistent = true
  readonly sessions = new Map<string, Session>()

  start(request: TerminalRunRequest, callbacks: TerminalRunCallbacks) {
    this.sessions.set(request.sessionId!, { request, callbacks })
    return this.handle(request.sessionId!)
  }

  attach = (sessionId: string, callbacks: TerminalRunCallbacks) => {
    const session = this.sessions.get(sessionId)
    void Promise.resolve().then(() => {
      if (!session) return callbacks.onUnavailable?.()
      session.callbacks = callbacks
      callbacks.onAttached?.(4242, session.request.transcriptPath)
      if (session.ended) callbacks.onExit(session.ended)
    })
    return this.handle(sessionId)
  }

  detach = () => this.sessions.forEach((session) => (session.callbacks = undefined))
  shutdown = async (onSessionsEnded?: (sessionIds: string[]) => void) => onSessionsEnded?.([...this.sessions.keys()])

  end(sessionId: string, outcome = SHELL_EXIT): void {
    const session = this.sessions.get(sessionId)!
    session.ended = outcome
    session.callbacks?.onExit(outcome)
  }

  /** The connection to a terminal was lost, and is back. */
  attached(sessionId: string): void {
    const { callbacks, request } = this.sessions.get(sessionId)!
    callbacks!.onAttached?.(4242, request.transcriptPath)
  }

  private handle(sessionId: string) {
    return { sessionId, write: () => undefined, resize: () => undefined, stop: () => undefined }
  }
}

describe('the log of a CLI that ended just before Obsidian died', () => {
  let home: string
  let disk: CrashDisk
  let device: Device
  let broker: Broker
  let window: Window
  let onLayoutReady: (ready: () => void) => void

  const run = (runId: string) => {
    const folder = path.join(home, '.taskchute', 'runtime')
    const file = fs.readdirSync(folder).find((name) => name.endsWith('.json'))!
    const { runs } = JSON.parse(fs.readFileSync(path.join(folder, file), 'utf8')) as { runs: LedgerRun[] }
    return runs.find((one) => one.runId === runId)
  }
  const open = async () => {
    window = device.openWindow()
    await flush()
  }
  const start = async () => {
    const prepared = await window.manager.prepareSessionRun(window.deps.app.vault.getAbstractFileByPath!(NOTE) as TFile, {
      host: 'claude', mode: 'brainstorm', modelId: '', effort: 'automatic', session: { cwd: home, prompt: 'plan' },
    })
    const { id } = await window.manager.startPreparedRun(prepared)
    const { request } = broker.sessions.get(id)!
    disk.temp.set(request.transcriptPath, 'what the CLI said\r\n')
    return { id, exitFile: request.envPatch![CLI_EXIT_FILE_ENV]!, transcript: request.transcriptPath }
  }
  const cliExits = async ({ id, exitFile }: { id: string; exitFile: string }) => {
    device.clock.advance(5_000)
    const endedAt = Date.now() - 1_000
    disk.temp.set(exitFile, `7 ${endedAt / 1000}\n`)
    broker.sessions.get(id)!.callbacks!.onData(CLI_EXIT_MARKER)
    await flush()
    return endedAt
  }
  /** Obsidian dies; what it was still waiting for never comes. */
  const crash = () => {
    disk.crash()
    window.manager.prepareForRendererReload()
    device.notes.beforeCreate = async () => undefined
    device.notes.afterCreate = async () => undefined
  }
  const reopen = async () => {
    device.clock.advance(60_000)
    await open()
  }

  beforeEach(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'lev595-home-'))
    onLayoutReady = (ready) => ready()
    disk = new CrashDisk()
    device = new Device()
    const note = taskFile(NOTE)
    device.prepare = (deps) => {
      disk.prepare(deps)
      deps.app.vault.getAbstractFileByPath = (path) => (path === NOTE ? note : null)
    }
    broker = new Broker()
    device.broker = broker
    device.createRunLedger = (logWriter) => createRunLedger({
      app: { workspace: { onLayoutReady: (ready: () => void) => onLayoutReady(ready) } } as never,
      home,
      vaultPath: home,
      listLogFiles: () => logWriter.listLogFiles(),
    })
    await open()
  })

  afterEach(() => {
    window.manager.prepareForRendererReload()
    jest.restoreAllMocks()
    fs.rmSync(home, { recursive: true, force: true })
  })


  const noteOf = (session: { id: string }, cliEndedAt: number) => ({
    fields: { run_id: session.id, status: 'failed', exit_code: 7, ended_at: new Date(cliEndedAt).toISOString() },
  })
  const stores: Array<[string, () => void]> = [
    ['both copies of the run state', () => undefined],
    ['only the file', () => (disk.localIsLate = true)],
    ['only localStorage', () => (disk.terminalsFail = true)],
    ['neither', () => (disk.localIsLate = disk.terminalsFail = true)],
  ]
  const moments: Array<[string, () => void]> = [
    ['before its note was made', () => (device.notes.beforeCreate = never)],
    ['after its note was made', () => (device.notes.afterCreate = never)],
  ]

  test.each(moments.flatMap(([when, stop]) => stores.map(([saved, lose]) => [when, saved, stop, lose] as const)))(
    '%s, with the end in %s: one note, as of the end of the CLI',
    async (_when, _saved, stop, lose) => {
      const session = await start()
      lose()
      stop()
      const cliEndedAt = await cliExits(session)
      const kept = disk.temp.get(session.transcript)
      crash()

      await reopen()

      expect(device.notes.all()).toMatchObject([noteOf(session, cliEndedAt)])
      expect(device.notes.countOf('what the CLI said')).toEqual([1])
      expect(kept).toBe('what the CLI said\r\n')
      expect(window.manager.getRun(session.id)).toMatchObject({ status: 'running', cliEndedAt })
      expect(disk.temp.size).toBe(0)

      broker.end(session.id)
      await flush()
      expect(device.notes.all()).toHaveLength(1)
      expect(run(session.id)).toMatchObject({ status: 'succeeded', log: 'saved', cliEndedAt: new Date(cliEndedAt).toISOString() })
    },
  )

  test.each(moments)('%s, no copy says so and its shell was closed too: one note, as of the end of the CLI', async (_when, stop) => {
    const session = await start()
    disk.localIsLate = disk.terminalsFail = true
    stop()
    const cliEndedAt = await cliExits(session)
    crash()
    broker.end(session.id)

    await reopen()

    expect(device.notes.all()).toMatchObject([noteOf(session, cliEndedAt)])
    expect(device.notes.countOf('what the CLI said')).toEqual([1])
    expect(run(session.id)).toMatchObject({ status: 'succeeded', log: 'saved' })
    expect(disk.temp.size).toBe(0)
  })

  test.each(['the run state', 'the run ledger'])('its note was made, but %s could not be written: no second note', async (what) => {
    const session = await start()
    const rename = jest.spyOn(fs, 'renameSync')
    if (what === 'the run state') disk.localIsLate = disk.terminalsFail = true
    else rename.mockImplementation(() => { throw new Error('EROFS') })
    const cliEndedAt = await cliExits(session)
    const notes = device.notes.all()
    crash()
    rename.mockRestore()

    await reopen()
    broker.end(session.id)
    await flush()

    expect(notes).toMatchObject([noteOf(session, cliEndedAt)])
    expect(device.notes.all()).toEqual(notes)
    expect(run(session.id)).toMatchObject({ status: 'succeeded', log: 'saved' })
    expect(disk.temp.size).toBe(0)
  })

  test.each(['its shell was closed meanwhile', 'its terminal is gone'])('%s: the note is still that of the CLI', async (what) => {
    const session = await start()
    device.notes.beforeCreate = never
    const cliEndedAt = await cliExits(session)
    crash()
    if (what === 'its terminal is gone') broker.sessions.clear()
    else broker.end(session.id)

    await reopen()

    expect(device.notes.all()).toMatchObject([noteOf(session, cliEndedAt)])
    expect(device.notes.all()[0].fields).not.toHaveProperty('error')
    expect(run(session.id)).toMatchObject({ log: 'saved' })
    // Only the broker can say where the transcript of a restored terminal is.
    expect([...disk.temp.keys()]).toEqual(what === 'its terminal is gone' ? [session.transcript] : [])
  })

  test('a note that cannot be written is tried once by each next window, until it is there', async () => {
    const session = await start()
    device.notes.failNext()
    const cliEndedAt = await cliExits(session)
    const files = [...disk.temp]
    crash()

    const create = jest.spyOn(device.notes, 'beforeCreate').mockRejectedValue(new Error('disk full'))
    await reopen()
    broker.attached(session.id)
    await flush()
    expect(create).toHaveBeenCalledTimes(1)
    expect(device.notes.all()).toEqual([])
    expect([...disk.temp]).toEqual(files)
    crash()

    await reopen()
    expect(device.notes.all()).toMatchObject([noteOf(session, cliEndedAt)])
    expect(device.notes.countOf('what the CLI said')).toEqual([1])
    expect(disk.temp.size).toBe(0)
    broker.end(session.id)
    await flush()
    expect(run(session.id)).toMatchObject({ log: 'saved' })
  })

  test('a note that may be there already is not made again while the logs cannot be read', async () => {
    const session = await start()
    device.notes.afterCreate = never
    const cliEndedAt = await cliExits(session)
    crash()
    const prepare = device.prepare!
    device.prepare = (deps) => {
      prepare(deps)
      deps.logWriter.findRunLog = () => Promise.reject(new Error('cannot read'))
    }

    await reopen()
    device.prepare = prepare
    expect(device.notes.all()).toHaveLength(1)
    crash()

    await reopen()
    broker.end(session.id)
    await flush()
    expect(device.notes.all()).toMatchObject([noteOf(session, cliEndedAt)])
    expect(run(session.id)).toMatchObject({ log: 'saved' })
  })

  test('closing the shell without opening Obsidian again keeps the failure, and leaves no files', async () => {
    const session = await start()
    device.notes.failNext()
    await cliExits(session)

    broker.end(session.id)
    await flush()

    expect(device.notes.all()).toEqual([])
    expect(run(session.id)).toMatchObject({ status: 'succeeded', log: 'failed' })
    expect(disk.temp.size).toBe(0)
  })

  test('AI tasks go off while the note is being made: its files stay until it is there', async () => {
    const session = await start()
    let made = () => undefined as void
    device.notes.beforeCreate = () => new Promise((resolve) => (made = resolve))
    await cliExits(session)

    window.manager.dispose()
    broker.end(session.id)
    await flush()
    expect(disk.temp.size).toBe(2)

    made()
    await flush()
    expect(device.notes.countOf('what the CLI said')).toEqual([1])
    expect(run(session.id)).toMatchObject({ log: 'saved' })
    expect(disk.temp.size).toBe(0)
  })

  test('a session whose CLI was still running ends without waiting for the logs to be listed', async () => {
    const session = await start()
    crash()
    onLayoutReady = () => undefined

    await reopen()
    broker.end(session.id)
    await flush()

    expect(device.notes.all()).toMatchObject([{ fields: { run_id: session.id, status: 'succeeded', exit_code: 0 } }])
    expect(disk.temp.size).toBe(0)
  })

  test('the next session of the same task keeps its own note, end and files', async () => {
    const first = await start()
    device.notes.beforeCreate = never
    await cliExits(first)
    const second = await start()
    crash()

    await reopen()

    expect(device.notes.all().map((note) => note.fields.run_id)).toEqual([first.id])
    expect(window.manager.getRun(second.id)).toMatchObject({ status: 'running' })
    expect(window.manager.getRun(second.id)?.cliEndedAt).toBeUndefined()
    expect([...disk.temp.keys()].sort()).toEqual([second.exitFile, second.transcript].sort())
    expect(run(second.id)).toMatchObject({ status: 'running', log: null })
  })

  test('a plain terminal whose old logs are never done being pruned: its log is reported, and no files are left', async () => {
    window.deps.logWriter.pruneOldLogs = never
    const { id } = await window.manager.startRun(taskFile(NOTE), { mode: 'terminal' })
    disk.temp.set(broker.sessions.get(id)!.request.transcriptPath, 'what the CLI said\r\n')

    broker.end(id)
    await flush()

    expect(device.notes.countOf('what the CLI said')).toEqual([1])
    expect(run(id)).toMatchObject({ status: 'succeeded', log: 'saved' })
    expect(disk.temp.size).toBe(0)
  })

  // The bootstrap also writes how a CLI ended that the stop itself ended.
  describe('the user stops the session', () => {
    const stoppedNote = ({ id }: { id: string }) => ({ fields: { run_id: id, status: 'stopped', exit_code: 1 } })
    const stop = ({ id }: { id: string }) => window.manager.stopRun(id)
    const stopEndsCli = (exitFile: string, text = '143 {now}\n') => {
      device.clock.advance(2_000)
      disk.temp.set(exitFile, text.replace('{now}', String(Date.now() / 1000 - 1)))
    }

    test.each([
      ['how the stop ended the CLI', (file: string) => stopEndsCli(file)],
      ['that, between what was meant for the screen', (file: string) => stopEndsCli(file, '\x18\x1b[sended unexpectedly\n143 {now}\n')],
      ['nothing', () => undefined],
      ['nothing, as it is gone', (file: string) => void disk.temp.delete(file)],
    ])('while its CLI runs, and the exit file says %s: it was stopped', async (_what, write) => {
      const session = await start()
      stop(session)
      await flush()
      write(session.exitFile)
      broker.end(session.id, STOPPED)
      await flush()

      expect(device.notes.all()).toMatchObject([stoppedNote(session)])
      expect(run(session.id)).toMatchObject({ status: 'stopped', log: 'saved' })
      expect(window.manager.getRun(session.id)).toMatchObject({ status: 'stopped', exitCode: 1 })
      expect(disk.temp.size).toBe(0)
    })

    test('while its CLI runs, and hears of its end before that of the shell: it was stopped', async () => {
      const session = await start()
      stop(session)
      await flush()
      stopEndsCli(session.exitFile)
      broker.sessions.get(session.id)!.callbacks!.onData(CLI_EXIT_MARKER)
      await flush()
      broker.end(session.id, STOPPED)
      await flush()

      expect(device.notes.all()).toMatchObject([stoppedNote(session)])
      expect(window.manager.getRun(session.id)?.cliEndedAt).toBeUndefined()
      expect(run(session.id)).toMatchObject({ status: 'stopped', log: 'saved' })
    })

    test.each(['seen', 'not seen yet'])('after its CLI had ended, %s: one note, as of the end of the CLI', async (what) => {
      const session = await start()
      let cliEndedAt: number
      if (what === 'seen') cliEndedAt = await cliExits(session)
      else {
        device.clock.advance(5_000)
        cliEndedAt = Date.now() - 1_000
        disk.temp.set(session.exitFile, `7 ${cliEndedAt / 1000}\n`)
      }
      stop(session)
      await flush()
      broker.end(session.id, STOPPED)
      await flush()

      expect(device.notes.all()).toMatchObject([noteOf(session, cliEndedAt)])
      expect(run(session.id)).toMatchObject({ status: 'stopped', log: 'saved', cliEndedAt: new Date(cliEndedAt).toISOString() })
      expect(window.manager.getRun(session.id)).toMatchObject({ status: 'stopped', cliEndedAt })
      expect(disk.temp.size).toBe(0)
    })

    test.each(['still open', 'closed', 'gone'])('after its CLI had ended, and Obsidian dies before the note was made; its terminal is %s: the note is that of the CLI', async (terminal) => {
      const session = await start()
      device.notes.beforeCreate = never
      const cliEndedAt = await cliExits(session)
      stop(session)
      crash()
      if (terminal === 'gone') broker.sessions.clear()
      if (terminal === 'closed') broker.end(session.id, STOPPED)

      await reopen()
      expect(device.notes.all()).toMatchObject([noteOf(session, cliEndedAt)])
      if (terminal === 'still open') broker.end(session.id, STOPPED)
      await flush()

      expect(device.notes.all()).toHaveLength(1)
      expect(run(session.id)).toMatchObject({ log: 'saved' })
    })

    test('while its CLI runs, and Obsidian dies once the note was made, with how the stop ended the CLI still there: no second note', async () => {
      const session = await start()
      stop(session)
      await flush()
      stopEndsCli(session.exitFile)
      device.notes.afterCreate = never
      broker.end(session.id, STOPPED)
      await flush()
      const notes = device.notes.all()
      const left = disk.temp.has(session.exitFile)
      crash()

      await reopen()

      expect(notes).toMatchObject([stoppedNote(session)])
      expect(left).toBe(true)
      expect(device.notes.all()).toEqual(notes)
      expect(run(session.id)).toMatchObject({ status: 'stopped', log: 'saved' })
      expect(disk.temp.size).toBe(0)
    })

    test.each([
      ['once its note was made: that note is kept', () => (device.notes.afterCreate = never), (session: { id: string }, end: number) => noteOf(session, end)],
      ['before its note was made: it was stopped', () => (device.notes.beforeCreate = never), stoppedNote],
    ])('after its CLI had ended, which no copy of the run state has, and Obsidian dies %s', async (_when, hold, expected) => {
      const session = await start()
      disk.localIsLate = disk.terminalsFail = true
      hold()
      const cliEndedAt = await cliExits(session)
      stop(session)
      crash()
      broker.end(session.id, STOPPED)

      await reopen()

      expect(device.notes.all()).toMatchObject([expected(session, cliEndedAt)])
      expect(run(session.id)).toMatchObject({ status: 'stopped', log: 'saved' })
      expect(disk.temp.size).toBe(0)
    })

    test.each([
      ['Obsidian dies', 'still known', 'stopped', () => crash()],
      ['Obsidian dies', 'gone', 'interrupted', () => crash()],
      ['the plugin is reloaded', 'still known', 'stopped', () => window.manager.prepareForRendererReload()],
      ['the plugin is reloaded', 'gone', 'interrupted', () => window.manager.prepareForRendererReload()],
      ['AI tasks go off', 'gone', 'interrupted', () => window.manager.dispose()],
    ])('and at once %s; its terminal is %s afterwards: it was %s everywhere', async (_how, terminal, status, part) => {
      const session = await start()
      stop(session)
      part()
      broker.detach()
      stopEndsCli(session.exitFile)
      if (terminal === 'gone') broker.sessions.clear()
      else broker.end(session.id, STOPPED)

      await reopen()

      expect(device.notes.all().map(({ fields }) => fields.status)).toEqual([status])
      expect(run(session.id)).toMatchObject({ status })
      expect(window.manager.getRun(session.id)).toMatchObject({ status })
      expect(window.manager.getRun(session.id)?.cliEndedAt).toBeUndefined()
      expect([...disk.temp.keys()]).not.toContain(session.exitFile)
    })
  })
})
