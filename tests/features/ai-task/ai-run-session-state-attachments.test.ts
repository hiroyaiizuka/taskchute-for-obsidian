import {
  AiRunSessionStateStore,
  type AiRunSessionSnapshot,
} from '@/features/ai-task/services/AiRunSessionStateStore'
import type { TerminalAttachmentStorage } from '@/features/ai-task/services/TerminalAttachmentFile'
import type { AiRunStatus } from '@/features/ai-task/types'

/**
 * localStorage as a crash leaves it: what reached the disk at the last
 * `commit()`. The attachments file is on the disk the moment it is written.
 */
class Disk {
  private written = new Map<string, unknown>()
  private committed = new Map<string, unknown>()
  file: string | null = null
  failFileWrites = false
  readonly fileWrites: Array<string | null> = []

  commit(): void {
    this.committed = new Map(this.written)
  }

  /** The store of a window that wrote; and of the next one, after a crash. */
  store(attachments = true): AiRunSessionStateStore {
    const file: TerminalAttachmentStorage = {
      read: () => this.file,
      write: (text) => {
        if (this.failFileWrites) throw new Error('attachment write failed')
        this.file = text
        this.fileWrites.push(text)
      },
    }
    return new AiRunSessionStateStore(
      {
        loadLocalStorage: (key) => this.committed.get(key),
        saveLocalStorage: (key, value) => this.written.set(key, JSON.parse(JSON.stringify(value))),
      },
      attachments ? { attachments: file } : {},
    )
  }
}

function terminal(id: string, status: AiRunStatus = 'running', extra: Partial<AiRunSessionSnapshot['record']> = {}): AiRunSessionSnapshot {
  return {
    record: {
      id,
      taskPath: `TaskChute/Task/${id}.md`,
      taskName: id,
      host: 'claude',
      status,
      mode: 'terminal',
      startedAt: 1_000,
      terminalSessionId: id,
      events: [{ kind: 'raw', text: 'said something' }],
      ...extra,
    },
    terminalReplay: 'screen\r\n',
    extraArgs: [],
  }
}

const ids = (snapshots: AiRunSessionSnapshot[]) =>
  snapshots.map(({ record }) => `${record.id} ${record.status} ${record.terminalSessionId ?? '-'}`)

describe('live terminals kept beside localStorage (LEV-595)', () => {
  test('a terminal that never reached localStorage comes back from the file', () => {
    const disk = new Disk()
    disk.store().saveNow([terminal('new')])

    expect(ids(disk.store().load())).toEqual(['new running new'])
  })

  test('without the file it is lost, as before', () => {
    const disk = new Disk()
    disk.store(false).saveNow([terminal('new')])

    expect(disk.store(false).load()).toEqual([])
  })

  test('only live terminals go to the file, with neither screen nor events', () => {
    const disk = new Disk()
    disk.store().saveNow([
      terminal('live'),
      terminal('ended', 'succeeded'),
      terminal('unattached', 'running', { terminalSessionId: undefined }),
      { ...terminal('conversation'), record: { ...terminal('conversation').record, mode: 'headless', terminalSessionId: undefined } },
    ])

    const saved = JSON.parse(disk.file ?? 'null') as { runs: AiRunSessionSnapshot[] }
    expect(saved.runs.map(({ record }) => record.id)).toEqual(['live'])
    expect(saved.runs[0].record.events).toEqual([])
    expect(saved.runs[0].terminalReplay).toBeUndefined()
  })

  test('the file goes once no terminal is alive, and is not written again for nothing', () => {
    const disk = new Disk()
    const store = disk.store()
    store.saveNow([terminal('a')])
    store.saveNow([terminal('a')])
    store.saveNow([terminal('a', 'stopped')])
    store.saveNow([])

    expect(disk.fileWrites.map((text) => (text === null ? null : 'a'))).toEqual(['a', null])
    expect(ids(disk.store().load())).toEqual([])
  })

  test('the next window clears a file an earlier one left, at its first save', () => {
    const disk = new Disk()
    disk.file = JSON.stringify({ version: 1, runs: [terminal('left')] })

    disk.store().saveNow([])

    expect(disk.file).toBeNull()
  })

  test('the file says what localStorage had not yet: the session id, kept with the saved screen and events', () => {
    const disk = new Disk()
    const store = disk.store()
    store.saveNow([terminal('run', 'starting', { terminalSessionId: undefined })])
    disk.commit()
    store.saveNow([terminal('run', 'running')])

    const [restored] = disk.store().load()
    expect(ids([restored])).toEqual(['run running run'])
    expect(restored.terminalReplay).toBe('screen\r\n')
    expect(restored.record.events).toEqual([{ kind: 'raw', text: 'said something' }])
  })

  test.each(['CLI exit', 'log acknowledgement'])('keeps the session exit and log when the file misses the %s', (step) => {
    const disk = new Disk()
    const store = disk.store()
    const session = { endsWithProcess: true } as const
    const exit = { ...session, cliEndedAt: 3_000 }
    store.saveNow([terminal('a', 'running', session)])
    disk.failFileWrites = step === 'CLI exit'
    store.saveNow([terminal('a', 'running', exit)])
    disk.failFileWrites = true
    store.saveNow([
      terminal('a', 'running', { ...exit, logNotePath: 'Logs/a.md' }),
      terminal('b', 'running', { ...session, taskPath: 'TaskChute/Task/a.md' }),
    ])
    disk.commit()

    const [first, next] = disk.store().load()
    expect(first.record).toMatchObject({
      id: 'a', terminalSessionId: 'a', status: 'running', cliEndedAt: 3_000, logNotePath: 'Logs/a.md',
    })
    expect(next.record.id).toBe('b')
    expect(next.record.cliEndedAt).toBeUndefined()
    expect(next.record.logNotePath).toBeUndefined()
  })

  test('keeps the CLI exit and log when only the file reached disk after the CLI ended', () => {
    const disk = new Disk()
    const store = disk.store()
    store.saveNow([terminal('a', 'running', { endsWithProcess: true })])
    disk.commit()
    const exit = { endsWithProcess: true, cliEndedAt: 3_000, logNotePath: 'Logs/a.md' } as const
    store.saveNow([terminal('a', 'running', exit)])

    expect(disk.store().load()[0].record).toMatchObject(exit)
  })

  test('what only the file missed is not taken back, whatever part of the run it is', () => {
    const disk = new Disk()
    const store = disk.store()
    const before = { linkedInstanceId: 'row-1', cols: 80, sessionId: 'old' }
    const now = { taskPath: 'TaskChute/Task/Renamed.md', taskName: 'Renamed', instanceId: 'row-2', cols: 120, sessionId: 'new' }
    store.saveNow([terminal('a', 'running', before)])
    disk.failFileWrites = true
    store.saveNow([terminal('a', 'running', now)])
    disk.commit()

    const [{ record }] = disk.store().load()
    expect(record).toMatchObject(now)
    expect(record).not.toHaveProperty('linkedInstanceId')
  })

  test('a terminal that ended stays gone though its file could not be removed, also for the windows after', () => {
    const disk = new Disk()
    const first = disk.store()
    first.saveNow([terminal('ended')])
    disk.failFileWrites = true
    first.saveNow([])
    disk.commit()

    const second = disk.store()
    expect(second.load()).toEqual([])
    second.saveNow([terminal('next')])
    disk.commit()

    expect(ids(disk.store().load())).toEqual(['next running next'])
  })

  test('a window that could never write the file goes by what it read from it', () => {
    const disk = new Disk()
    disk.store().saveNow([terminal('run', 'running', { taskPath: 'TaskChute/Task/Old.md' })])
    disk.failFileWrites = true
    const next = disk.store()
    next.saveNow(next.load().map((run) => ({ ...run, record: { ...run.record, taskPath: 'TaskChute/Task/New.md' } })))
    disk.commit()

    expect(disk.store().load()[0].record.taskPath).toBe('TaskChute/Task/New.md')
  })

  test('the file is ahead of localStorage again after a save that left it as it was', () => {
    const disk = new Disk()
    const store = disk.store()
    store.saveNow([terminal('a')])
    store.saveNow([{ ...terminal('a'), terminalReplay: 'more\r\n' }])
    disk.commit()
    store.saveNow([terminal('a', 'running', { taskPath: 'TaskChute/Task/Renamed.md' }), terminal('b')])

    const restored = disk.store().load()
    expect(ids(restored)).toEqual(['a running a', 'b running b'])
    expect(restored[0].record.taskPath).toBe('TaskChute/Task/Renamed.md')
    expect(restored[0].terminalReplay).toBe('more\r\n')
  })

  test('two windows of one vault write over each other: the terminals of both are found', () => {
    const disk = new Disk()
    const one = disk.store()
    const other = disk.store()
    one.saveNow([terminal('one')])
    other.saveNow([terminal('other')])
    one.saveNow([{ ...terminal('one'), terminalReplay: 'more\r\n' }])
    disk.commit()

    expect(ids(disk.store().load())).toEqual(['one running one', 'other running other'])
  })

  test('copies that do not say which is newer lose nothing', () => {
    const disk = new Disk()
    const exit = { endsWithProcess: true, cliEndedAt: 3_000, logNotePath: 'Logs/a.md' } as const
    disk.store(false).saveNow([terminal('a', 'running', exit), terminal('stored')])
    disk.commit()
    disk.file = JSON.stringify({ version: 1, runs: [terminal('a', 'running', { endsWithProcess: true }), terminal('filed')] })

    const restored = disk.store().load()
    expect(ids(restored)).toEqual(['a running a', 'stored running stored', 'filed running filed'])
    expect(restored[0].record).toMatchObject(exit)
  })

  test('a run localStorage says ended stays ended, whatever an old file says', () => {
    const disk = new Disk()
    const store = disk.store()
    store.saveNow([terminal('run', 'succeeded')])
    disk.commit()
    disk.file = JSON.stringify({ version: 1, runs: [terminal('run')] })

    expect(disk.store().load().map(({ record }) => record.status)).toEqual(['succeeded'])
  })

  test('the file is written when localStorage refuses to save', () => {
    let file: string | null = null
    const store = new AiRunSessionStateStore(
      {
        loadLocalStorage: () => undefined,
        saveLocalStorage: () => {
          throw new Error('QuotaExceededError')
        },
      },
      {
        attachments: { read: () => file, write: (text) => (file = text) },
        log: () => undefined,
      },
    )
    store.saveNow([terminal('full')])

    expect(ids(store.load())).toEqual(['full running full'])
  })

  test('a file that cannot be read or is of another version is not used', () => {
    const disk = new Disk()
    disk.file = '{'
    expect(disk.store().load()).toEqual([])
    disk.file = JSON.stringify({ version: 2, runs: [terminal('later')] })
    expect(disk.store().load()).toEqual([])
  })
})
