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
