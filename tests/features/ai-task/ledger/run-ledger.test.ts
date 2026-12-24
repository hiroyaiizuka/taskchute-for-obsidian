import { BEAT_MS, START_WAIT_MS } from '@/features/ai-task/ledger/RunLedger'
import { at, entry, logNote, makeLedger, MemoryDisk, run, START, type Harness } from './ledgerHarness'

const DAY = 24 * 60 * 60 * 1000
const settle = () => jest.advanceTimersByTimeAsync(0)
const beats = (count: number) => jest.advanceTimersByTimeAsync(count * BEAT_MS)

/** The next ledger is of another window, or of another test. */
function forgetLedgerOfWindow(): void {
  delete (window as unknown as Record<string, unknown>)['__taskchutePlusRunLedgerV1__']
}

async function opened(options: Parameters<typeof makeLedger>[0] = {}): Promise<Harness> {
  const made = makeLedger(options)
  made.ledger.begin([])
  await settle()
  return made
}

describe('RunLedger (LEV-563)', () => {
  beforeEach(() => jest.useFakeTimers({ now: START }))
  afterEach(() => {
    jest.useRealTimers()
    forgetLedgerOfWindow()
  })

  describe('while an AI runs', () => {
    test.each([
      ['succeeded', true, 'saved'], ['failed', true, 'saved'], ['stopped', true, 'saved'],
      ['interrupted', true, 'saved'], ['succeeded', false, 'failed'],
    ] as const)('%s with the log written: %s', async (status, written, log) => {
      const { ledger, disk } = await opened()
      ledger.observe(run({ status: 'starting' }))
      ledger.observe(run())
      ledger.observe(run({ status, endedAt: START + 5 }))
      ledger.logged('run-1', written)
      expect(disk.historyOf('run-1')).toEqual(['starting/null', 'running/null', `${status}/saving`, `${status}/${log}`])
      expect(disk.runs).toEqual([entry({ startedAt: at(0), status, endedAt: at(5), log })])
      expect(disk.history).toHaveLength(5)
    })

    test('writes only when a value changes, whatever the AI prints', async () => {
      const { ledger, disk } = await opened()
      ledger.observe(run())
      for (let i = 0; i < 1_000; i += 1) ledger.observe(run({ taskId: 'task-1' }))
      expect(disk.history).toHaveLength(2)
    })

    test('news that changes nothing is not written', async () => {
      const { ledger, disk } = await opened()
      ledger.logged('a run it never saw', true)
      ledger.ended(['a run it never saw'])
      ledger.observe(run({ status: 'failed', endedAt: START }))
      expect(disk.history).toHaveLength(1)
    })

    test('says it is alive every 30 s until the log is saved, then writes nothing', async () => {
      const { ledger, disk, lock } = await opened()
      ledger.observe(run())
      await beats(1)
      expect(disk.updatedAt).toBe(at(30_000))
      ledger.observe(run({ status: 'succeeded', endedAt: START + 31_000 }))
      await beats(1)
      expect(disk.updatedAt).toBe(at(60_000))
      ledger.logged('run-1', true)
      const writes = disk.history.length
      await beats(20)
      expect(disk.history).toHaveLength(writes)
      expect(lock.touches).toBe(22)
    })

    test('the time since a chat waits stays, however often the ledger says it is alive', async () => {
      const { ledger, disk } = await opened()
      ledger.observe(run({ mode: 'chat', activity: 'working' }))
      await beats(1)
      ledger.observe(run({ mode: 'chat', activity: 'waiting' }))
      await beats(3)
      ledger.observe(run({ mode: 'chat', activity: 'waiting' }))
      expect(disk.updatedAt).toBe(at(120_000))
      expect(disk.runs).toEqual([
        entry({ mode: 'chat', startedAt: at(0), activity: 'waiting', activityAt: at(30_000) }),
      ])
    })

    test('keeps a run for 7 days, and all of them when the clock jumps', async () => {
      const disk = new MemoryDisk()
      disk.put([entry({ status: 'succeeded', endedAt: at(-7 * DAY + 10_000), log: 'saved' })])
      const { ledger } = await opened({ disk })
      ledger.observe(run({ runId: 'a' }))
      expect(disk.runs.map((r) => r.runId)).toEqual(['run-1', 'a'])
      await beats(1)
      expect(disk.runs.map((r) => r.runId)).toEqual(['a'])
      ledger.observe(run({ runId: 'a', status: 'failed', endedAt: Date.now() }))
      ledger.logged('a', true)
      for (const jump of [8 * DAY, -8 * DAY]) {
        jest.setSystemTime(Date.now() + jump)
        ledger.observe(run({ runId: `after ${jump}` }))
        expect(disk.runs[0].runId).toBe('a')
      }
    })
  })

  describe('when it opens', () => {
    test('a reattached session keeps the CLI exit already on disk, only for that run', async () => {
      const disk = new MemoryDisk()
      disk.put([{ ...entry(), endsWithProcess: true, cliEndedAt: at(-90_000) }])
      const { ledger } = makeLedger({ disk })
      ledger.begin([])
      ledger.observe(run({ startedAt: START - 3_600_000 }))
      ledger.observe(run({ runId: 'next' }))
      await settle()
      expect(disk.runs[0]).toMatchObject({ endsWithProcess: true, cliEndedAt: at(-90_000) })
      expect(disk.runs[1]).toEqual(entry({ runId: 'next', startedAt: at(0) }))
    })

    test('an empty ledger is made once, but never before the old one was read', async () => {
      const disk = new MemoryDisk()
      disk.put([entry()])
      const { ledger, listVault } = makeLedger({ disk, listed: false })
      ledger.begin([])
      await beats(3)
      expect(disk.history).toEqual([])
      listVault()
      await settle()
      expect(disk.runs).toEqual([entry({ status: 'interrupted', endedAt: at(-60_000), log: 'none' })])

      const fresh = await opened({ name: 'next' })
      expect(fresh.disk.runs).toEqual([])
      expect(fresh.disk.history).toHaveLength(1)
    })

    test('what a chat was doing is forgotten with the window that saw it', async () => {
      const disk = new MemoryDisk()
      disk.put([
        entry({ runId: 'left', mode: 'chat', activity: 'working', activityAt: at(-90_000) }),
        { ...entry({ runId: 'later version', mode: 'chat', activityAt: at(-90_000) }), activity: 'dreaming' },
        entry({ runId: 'over', mode: 'chat', status: 'stopped', endedAt: at(-80_000), log: 'saved', activity: 'idle', activityAt: at(-90_000) }),
      ])
      await opened({ disk })
      expect(disk.runs).toEqual([
        entry({ runId: 'left', mode: 'chat', status: 'interrupted', endedAt: at(-60_000), log: 'none' }),
        entry({ runId: 'later version', mode: 'chat', status: 'interrupted', endedAt: at(-60_000), log: 'none' }),
        entry({ runId: 'over', mode: 'chat', status: 'stopped', endedAt: at(-80_000), log: 'saved' }),
      ])
    })

    test('settles what was left from the log notes and the session store', async () => {
      const disk = new MemoryDisk()
      const ids = ['note', 'store', 'nothing', 'saving']
      disk.put(ids.map((runId) =>
        entry(runId === 'saving' ? { runId, status: 'stopped', endedAt: at(-70_000), log: 'saving' } : { runId })))
      const made = makeLedger({
        disk,
        logs: [logNote(START - 3_600_000, { run_id: 'note', status: 'failed', ended_at: at(-65_000) })],
      })
      made.ledger.begin([run({ runId: 'store', status: 'succeeded', endedAt: START - 61_000 })])
      await settle()
      expect(disk.runs.map((r) => `${r.runId} ${r.status} ${r.endedAt} ${r.log}`)).toEqual([
        `note failed ${at(-65_000)} saved`,
        `store succeeded ${at(-61_000)} failed`,
        `nothing interrupted ${at(-60_000)} none`,
        `saving stopped ${at(-70_000)} failed`,
      ])
    })

    test('a terminal that is back stays running, and one that is gone ended when last seen', async () => {
      const disk = new MemoryDisk()
      disk.put([entry({ runId: 'back' }), entry({ runId: 'gone' })])
      const { ledger } = makeLedger({ disk })
      ledger.begin([])
      for (const runId of ['back', 'gone']) ledger.observe(run({ runId, startedAt: START - 3_600_000 }))
      await settle()
      expect(disk.runs.map((r) => r.status)).toEqual(['running', 'running'])
      jest.setSystemTime(START + 9_000)
      ledger.observe(run({ runId: 'gone', startedAt: START - 3_600_000, status: 'interrupted', endedAt: START + 9_000 }), true)
      ledger.logged('gone', true)
      expect(disk.runs[1]).toEqual(entry({ runId: 'gone', status: 'interrupted', endedAt: at(-60_000), log: 'saved' }))
    })

    test('the end of a terminal that is gone stays as first written, also after the lock was lost', async () => {
      const disk = new MemoryDisk()
      disk.put([entry({ runId: 'gone' })])
      const { ledger, lock } = makeLedger({ disk })
      ledger.begin([])
      ledger.observe(run({ runId: 'gone' }))
      await settle()
      ledger.observe(run({ runId: 'gone', status: 'interrupted', endedAt: START }), true)
      ledger.logged('gone', true)
      const ended = disk.runs[0]
      ledger.observe(run({ runId: 'other' }))
      lock.holder = 'other'
      await beats(1)
      disk.put(disk.runs, at(3_600_000))
      lock.holder = null
      await beats(1)
      ledger.observe(run({ runId: 'other', status: 'stopping' }))
      expect(disk.runs.map((r) => `${r.runId} ${r.status}`)).toEqual(['gone interrupted', 'other stopping'])
      expect(disk.runs[0]).toEqual(ended)
    })

    test('one that waits long for the vault to be listed is not taken for another', async () => {
      const disk = new MemoryDisk()
      disk.put([entry()])
      const { ledger, listVault } = makeLedger({ disk, listed: false })
      ledger.begin([])
      await beats(2)
      listVault()
      await settle()
      expect(disk.runs.map((r) => `${r.status} ${r.log}`)).toEqual(['interrupted none'])
    })

    const whileItReadsTheNotes = async (happens: (made: Harness) => void) => {
      const disk = new MemoryDisk()
      disk.put([entry()])
      let readNote: (text: string) => void = () => undefined
      const note = { ...logNote(START - 3_600_000, {}), read: () => new Promise<string>((resolve) => (readNote = resolve)) }
      const made = await opened({ disk, logs: [note] })
      happens(made)
      readNote('')
      await settle()
      expect(disk.history).toEqual([])
      return made
    }

    test('one that lost the lock while it read the notes forgets what it made of them', async () => {
      const { disk, lock } = await whileItReadsTheNotes((made) => {
        made.lock.holder = 'other'
      })
      await beats(1)
      lock.holder = null
      await beats(1)
      expect(disk.runs).toEqual([entry()])
    })

    test('one that was closed meanwhile writes nothing, even if it could not give the lock back', async () => {
      await whileItReadsTheNotes(({ ledger, lock }) => {
        lock.stuck = true
        ledger.close()
      })
    })

    test.each(Array.from({ length: 60 }, (_, i) => i))(
      'an end that comes before it is open is never undone (#%i)',
      async (i) => {
        const disk = new MemoryDisk()
        disk.put([entry()])
        const { ledger, listVault } = makeLedger({ disk, listed: false })
        ledger.begin([])
        ledger.observe(run({ startedAt: START - 3_600_000 }))
        const steps = [
          () => ledger.observe(run({ status: 'succeeded', endedAt: START - 3 })),
          () => ledger.logged('run-1', i % 2 === 0),
        ]
        steps.splice(i % 3, 0, listVault)
        for (const step of steps) {
          step()
          for (let turns = 0; turns < i % 10; turns += 1) await Promise.resolve()
        }
        await beats(2)
        expect(disk.runs).toHaveLength(1)
        expect(disk.runs[0]).toMatchObject({
          status: 'succeeded', endedAt: at(-3), log: i % 2 === 0 ? 'saved' : 'failed',
        })
        expect(disk.historyOf('run-1').join(' ')).not.toMatch(/saving.*running|interrupted/)
      },
    )

    test('starts a new one when the old one is broken, and leaves a later version alone', async () => {
      const log = jest.fn()
      const disk = new MemoryDisk()
      disk.text = '{"schemaVersion":1,"runs":['
      await opened({ disk, log })
      expect(disk.runs).toEqual([])
      expect(log.mock.calls.filter(([level]) => level === 'debug')).toHaveLength(1)

      const later = new MemoryDisk()
      later.text = '{"schemaVersion":2}'
      const { ledger } = await opened({ disk: later, name: 'next' })
      ledger.observe(run())
      await beats(2)
      expect(later.history).toEqual([])
    })
  })

  describe('starting an AI', () => {
    test('waits for it, but only so long, and the run that did not wait is not taken for a left one', async () => {
      const disk = new MemoryDisk()
      disk.put([])
      const { ledger, told, listVault } = makeLedger({ disk, listed: false })
      ledger.begin([])
      let started = false
      const start = ledger.ready().then(() => {
        started = true
        ledger.observe(run())
      })
      await jest.advanceTimersByTimeAsync(START_WAIT_MS - 1)
      expect(started).toBe(false)
      await jest.advanceTimersByTimeAsync(1)
      await start
      expect(told).toEqual(['late'])
      listVault()
      await beats(1)
      expect(disk.historyOf('run-1')).toEqual(['running/null'])
    })

    test('a file that cannot be written holds no AI back, is told once, and catches up', async () => {
      const { ledger, disk, told } = await opened()
      disk.full = true
      ledger.observe(run())
      await ledger.ready()
      await beats(10)
      expect(told).toEqual(['unwritable'])
      disk.full = false
      await beats(1)
      expect(disk.runs).toEqual([entry({ startedAt: at(0) })])
    })

    test.each([false, true])('the last change is written too, however late (switched off: %s)', async (off) => {
      const { ledger, disk, lock } = await opened()
      ledger.observe(run({ mode: 'headless' }))
      disk.full = true
      if (off) ledger.switchOff()
      ledger.observe(run({ mode: 'headless', status: 'stopped', endedAt: START + 1 }))
      if (!off) ledger.logged('run-1', true)
      await beats(2)
      expect(disk.runs[0].status).toBe('running')
      expect(lock.holder).toBe('this window')
      disk.full = false
      await beats(1)
      expect(disk.runs[0]).toMatchObject(off ? { status: 'interrupted', log: 'none' } : { status: 'stopped', log: 'saved' })
      expect(lock.holder).toBe(off ? null : 'this window')
    })

    test('a file that cannot be written is no news while there is no AI to record', async () => {
      const disk = new MemoryDisk()
      disk.full = true
      const { told } = await opened({ disk })
      await beats(3)
      expect(told).toEqual([])
    })

    test('a file that cannot be read is not written over', async () => {
      const disk = new MemoryDisk()
      disk.put([entry()])
      disk.unreadable = true
      const { ledger, told } = await opened({ disk })
      await ledger.ready()
      ledger.observe(run({ runId: 'new' }))
      await beats(10)
      expect(disk.history).toEqual([])
      expect(told).toEqual(['unwritable'])
      disk.unreadable = false
      await beats(1)
      expect(disk.runs.map((r) => `${r.runId} ${r.status}`)).toEqual(['run-1 interrupted', 'new running'])
    })
  })

  describe('another Obsidian has the vault open', () => {
    test('one that is closing is waited for without a word', async () => {
      const lock = { holder: 'closing' as string | null, touches: 0, looks: 0 }
      const { ledger, told, disk } = await opened({ lock })
      const start = ledger.ready()
      await jest.advanceTimersByTimeAsync(2_000)
      lock.holder = null
      await jest.advanceTimersByTimeAsync(250)
      await start
      expect(told).toEqual([])
      expect(disk.history).toHaveLength(1)
    })

    test('one that stays is told of once, and later starts do not wait for it', async () => {
      const lock = { holder: 'other' as string | null, touches: 0, looks: 0 }
      const { ledger, told, disk } = await opened({ lock })
      const first = ledger.ready()
      await jest.advanceTimersByTimeAsync(START_WAIT_MS)
      await first
      ledger.observe(run())
      await ledger.ready()
      await beats(4)
      await ledger.ready()
      expect(told).toEqual(['held'])
      expect(disk.history).toEqual([])
      expect(lock).toEqual({ holder: 'other', touches: 0, looks: 4 })

      disk.put([entry({ runId: 'theirs' })])
      lock.holder = null
      await beats(1)
      expect(disk.runs.map((r) => `${r.runId} ${r.status}`)).toEqual(['theirs running', 'run-1 running'])
    })

    test('a writer whose lock was taken writes no more, and comes back when it can', async () => {
      const { ledger, disk, lock } = await opened()
      ledger.observe(run())
      const writes = disk.history.length
      lock.holder = 'other'
      ledger.observe(run({ status: 'stopping' }))
      await beats(3)
      expect(disk.history).toHaveLength(writes)
      lock.holder = null
      await beats(1)
      expect(disk.runs.map((r) => r.status)).toEqual(['stopping'])
    })
  })

  describe('AI tasks are switched off', () => {
    test.each([false, true])('one timer and no writes while no AI runs, no timer once off (an AI ran until then: %s)', async (ran) => {
      const { ledger, disk } = await opened()
      const writes = disk.history.length
      await beats(20)
      expect(disk.history).toHaveLength(writes)
      expect(jest.getTimerCount()).toBe(1)
      if (ran) ledger.observe(run({ mode: 'headless' }))
      ledger.switchOff()
      if (ran) ledger.observe(run({ mode: 'headless', status: 'stopped', endedAt: Date.now() }))
      expect(jest.getTimerCount()).toBe(0)
      const last = disk.history.length
      await beats(20)
      expect(disk.history).toHaveLength(last)
    })

    test('a conversation is cut off when its end is seen, and the ledger closes', async () => {
      const { ledger, disk, lock } = await opened()
      ledger.observe(run({ mode: 'headless' }))
      ledger.switchOff()
      ledger.observe(run({ mode: 'headless', status: 'stopping' }))
      expect(disk.runs[0].endedAt).toBeNull()
      ledger.stopWatchingTerminals()
      expect(lock.holder).toBe('this window')
      ledger.observe(run({ mode: 'headless', status: 'stopped', endedAt: START + 7 }))
      expect(disk.runs).toEqual([entry({ mode: 'headless', startedAt: at(0), status: 'interrupted', endedAt: at(7), log: 'none' })])
      expect(lock.holder).toBeNull()
    })

    test('a terminal is cut off only once its broker names it', async () => {
      const { ledger, disk, lock } = await opened()
      ledger.observe(run())
      ledger.switchOff()
      await beats(3)
      expect(disk.runs[0].status).toBe('running')
      ledger.ended(['run-1'])
      ledger.stopWatchingTerminals()
      expect(disk.runs[0]).toMatchObject({ status: 'interrupted', endedAt: at(90_000), log: 'none' })
      expect(lock.holder).toBeNull()
    })

    test.each(['from the start', 'since the AI ran'])('another Obsidian holds the lock (%s): the end is written once it is gone', async (since) => {
      const lock: Harness['lock'] = { holder: since === 'from the start' ? 'other' : null, touches: 0, looks: 0 }
      const { ledger, disk } = await opened({ lock })
      ledger.observe(run({ mode: 'headless' }))
      lock.holder = 'other'
      const writes = disk.history.length
      ledger.switchOff()
      ledger.observe(run({ mode: 'headless', status: 'stopped', endedAt: START + 7 }))
      await beats(20)
      expect(disk.history).toHaveLength(writes)
      expect(lock.holder).toBe('other')
      expect(jest.getTimerCount()).toBe(1)
      lock.holder = null
      await beats(1)
      expect(disk.runs).toEqual([entry({ mode: 'headless', startedAt: at(0), status: 'interrupted', endedAt: at(7), log: 'none' })])
      expect(lock.holder).toBeNull()
      expect(jest.getTimerCount()).toBe(0)
    })

    test('a terminal no one can speak for stays running and gives the lock back', async () => {
      const { ledger, disk, lock } = await opened()
      ledger.observe(run())
      ledger.switchOff()
      ledger.stopWatchingTerminals()
      expect(disk.runs[0].status).toBe('running')
      expect(lock.holder).toBeNull()
      expect(jest.getTimerCount()).toBe(0)
    })

    test('named after all by a repeated shutdown, it is cut off unless another one writes by now', async () => {
      for (const holder of [null, 'other']) {
        const { ledger, disk, lock } = await opened()
        ledger.observe(run())
        ledger.switchOff()
        ledger.stopWatchingTerminals()
        lock.holder = holder
        ledger.ended(['run-1'])
        await beats(1)
        expect(disk.runs[0].status).toBe(holder ? 'running' : 'interrupted')
        expect(lock.holder).toBe(holder)
        expect(jest.getTimerCount()).toBe(0)
      }
    })

    test('the result of a log being saved still gets in, also after the terminals are given up', async () => {
      const { ledger, disk, lock } = await opened()
      ledger.observe(run({ runId: 'lost' }))
      ledger.observe(run())
      ledger.observe(run({ status: 'succeeded', endedAt: START + 1 }))
      ledger.switchOff()
      ledger.stopWatchingTerminals()
      expect(lock.holder).toBe('this window')
      ledger.logged('run-1', true)
      expect(disk.runs.map((r) => `${r.status} ${r.log}`)).toEqual(['running null', 'succeeded saved'])
      expect(lock.holder).toBeNull()
    })

    test('on again at once: the old writer never writes again, and the new one waits for its log', async () => {
      const disk = new MemoryDisk()
      const lock = { holder: null as string | null, touches: 0, looks: 0 }
      const notes: ReturnType<typeof logNote>[] = []
      const old = await opened({ disk, lock, name: 'old' })
      old.ledger.observe(run({ runId: 'cut' }))
      old.ledger.observe(run())
      old.ledger.observe(run({ status: 'succeeded', endedAt: START }))
      old.ledger.switchOff()
      const writes = disk.history.length
      const next = makeLedger({ disk, lock, name: 'new', logs: notes })
      next.ledger.begin([])
      await settle()
      expect(disk.history).toHaveLength(writes)
      notes.push(logNote(START, { run_id: 'run-1', status: 'succeeded' }))
      old.ledger.logged('run-1', true)
      old.ledger.ended(['cut'])
      await settle()
      expect(disk.history).toHaveLength(writes + 1)
      expect(disk.runs.map((r) => `${r.runId} ${r.status} ${r.log}`)).toEqual(['cut interrupted none', 'run-1 succeeded saved'])
      expect(lock.holder).toBe('new')
    })

    test.each([
      ['its broker names it', (old: Harness) => old.ledger.ended(['run-1'])],
      ['its shell reports its end', (old: Harness) => old.ledger.observe(run({ status: 'stopped', endedAt: START }))],
    ])('on again while the log of a CLI that had ended is being saved: the new one waits for it (%s)', async (_name, end) => {
      const disk = new MemoryDisk()
      const lock = { holder: null as string | null, touches: 0, looks: 0 }
      const notes: ReturnType<typeof logNote>[] = []
      const old = await opened({ disk, lock, name: 'old' })
      old.ledger.observe(run({ endsWithProcess: true, cliEndedAt: START }))
      old.ledger.switchOff()
      const writes = disk.history.length
      const next = makeLedger({ disk, lock, name: 'new', logs: notes })
      next.ledger.begin([])
      end(old)
      await settle()
      expect(disk.history).toHaveLength(writes)
      notes.push(logNote(START, { run_id: 'run-1', status: 'succeeded' }))
      old.ledger.logged('run-1', true)
      await settle()
      expect(disk.runs).toMatchObject([{ runId: 'run-1', cliEndedAt: at(0), log: 'saved' }])
    })

    test.each([
      ['its process is seen to end', async (old: Harness) => old.ledger.observe(run({ status: 'stopped', endedAt: START }))],
      ['its broker names it', async (old: Harness) => old.ledger.ended(['run-1'])],
      ['no one can speak for it any more', async (old: Harness) => old.ledger.stopWatchingTerminals()],
      ['an AI would wait no longer', async () => jest.advanceTimersByTimeAsync(START_WAIT_MS)],
    ])('on again while an AI is being stopped: it is settled once %s', async (_name, happens) => {
      const disk = new MemoryDisk()
      const lock = { holder: null as string | null, touches: 0, looks: 0 }
      const old = await opened({ disk, lock, name: 'old' })
      old.ledger.observe(run())
      old.ledger.switchOff()
      const next = makeLedger({ disk, lock, name: 'new' })
      next.ledger.begin([])
      await jest.advanceTimersByTimeAsync(START_WAIT_MS - 1_000)
      expect(disk.runs[0].status).toBe('running')
      await happens(old)
      await settle()
      expect(disk.runs).toEqual([entry({ startedAt: at(0), status: 'interrupted', endedAt: at(0), log: 'none' })])
    })

    test.each([
      ['cannot be read', (disk: MemoryDisk) => {
        disk.unreadable = true
      }],
      ['was written by a later version', (disk: MemoryDisk) => {
        disk.text = JSON.stringify({ schemaVersion: 2, updatedAt: at(0), runs: [] })
      }],
    ])('one that never opened, as the file %s, keeps neither lock nor timer', async (_name, spoil) => {
      const disk = new MemoryDisk()
      spoil(disk)
      const { ledger, lock } = await opened({ disk })
      ledger.observe(run())
      ledger.switchOff()
      expect(lock.holder).toBeNull()
      expect(jest.getTimerCount()).toBe(0)
    })

    test('a log that never comes back holds the new one up no longer than an AI waits', async () => {
      const disk = new MemoryDisk()
      const lock = { holder: null as string | null, touches: 0, looks: 0 }
      const old = await opened({ disk, lock, name: 'old' })
      old.ledger.observe(run())
      old.ledger.observe(run({ status: 'failed', endedAt: START }))
      const next = makeLedger({ disk, lock, name: 'new' })
      next.ledger.begin([])
      const ready = next.ledger.ready()
      await jest.advanceTimersByTimeAsync(START_WAIT_MS)
      await ready
      await settle()
      expect(disk.runs[0]).toMatchObject({ status: 'failed', log: 'failed' })
      expect(next.told).toEqual(['late'])
    })
  })

  describe('the lock is taken over from another Obsidian', () => {
    const left = [
      entry({ runId: 'terminal' }),
      entry({ runId: 'starting', status: 'starting' }),
      entry({ runId: 'chat', mode: 'headless' }),
      entry({ runId: 'saved', status: 'succeeded', endedAt: at(-90_000), log: 'saving' }),
      entry({ runId: 'mine' }),
      entry({ runId: 'mine, cut off' }),
    ]
    const logs = () => ['saved', 'terminal'].map((run_id) => logNote(START - 3_600_000, { run_id, status: 'succeeded' }))
    const next = async (holder: string | null): Promise<Harness> => {
      const disk = new MemoryDisk()
      disk.put(left)
      const made = makeLedger({ disk, lock: { holder, touches: 0, looks: 0 }, logs: holder ? logs() : [] })
      made.ledger.begin([run({ runId: 'mine' }), run({ runId: 'mine, cut off' })])
      made.ledger.observe(run({ runId: 'mine', startedAt: START - 3_600_000 }))
      await settle()
      return made
    }
    const said = ({ disk }: Harness) => disk.runs.map((one) => `${one.runId}: ${one.status} ${one.log}`)

    test('a terminal it left stays as it is, since it may be back; the rest is settled', async () => {
      const made = await next('other')
      made.lock.holder = null
      await beats(1)
      const taken = [
        'terminal: running null', 'starting: starting null', 'chat: interrupted none',
        'saved: succeeded saved', 'mine: running null', 'mine, cut off: interrupted none',
      ]
      expect(said(made)).toEqual(taken)
      await beats(10)
      expect(said(made)).toEqual(taken)
      expect(made.disk.updatedAt).toBe(at(11 * BEAT_MS))
    })

    test('the notes are not searched for a terminal that is left as it is', async () => {
      const disk = new MemoryDisk()
      disk.put([left[0]])
      const read = jest.fn(async () => '')
      const { lock } = await opened({ disk, lock: { holder: 'other', touches: 0, looks: 0 }, logs: [{ ...logs()[0], read }] })
      lock.holder = null
      await beats(1)
      expect(lock.holder).toBe('this window')
      expect(read).not.toHaveBeenCalled()
    })

    test('one that saw no other settles every one of them', async () => {
      expect(said(await next(null))).toEqual([
        'terminal: interrupted none', 'starting: interrupted none', 'chat: interrupted none',
        'saved: succeeded failed', 'mine: running null', 'mine, cut off: interrupted none',
      ])
    })

    test('switched off, it keeps neither lock nor timer for the AI of another', async () => {
      const made = await next('other')
      made.lock.holder = null
      await beats(1)
      made.ledger.switchOff()
      made.ledger.ended(['mine'])
      expect(made.lock.holder).toBeNull()
      expect(jest.getTimerCount()).toBe(0)
      expect(said(made).slice(0, 2)).toEqual(['terminal: running null', 'starting: starting null'])
    })

    test.each([
      ['still runs', {}, 'running null'],
      ['ended meanwhile', { status: 'succeeded', endedAt: START + 5 }, 'succeeded saved'],
    ] as const)('its owner writes again, and says what it knows: the AI %s', async (_name, change, expected) => {
      const disk = new MemoryDisk()
      const lock: Harness['lock'] = { holder: null, touches: 0, looks: 0 }
      const owner = await opened({ disk, lock, name: 'owner' })
      owner.ledger.observe(run())
      forgetLedgerOfWindow()
      const other = await opened({ disk, lock, name: 'other' })
      other.ledger.observe(run({ runId: 'of the other' }))
      lock.holder = 'other'
      await beats(1)
      if ('status' in change) {
        owner.ledger.observe(run(change))
        owner.ledger.logged('run-1', true)
      }
      await beats(3)
      expect(said(owner)).toEqual(['run-1: running null', 'of the other: running null'])
      other.ledger.close()
      await beats(1)
      expect(lock.holder).toBe('owner')
      expect(said(owner)).toEqual([`run-1: ${expected}`, 'of the other: running null'])
    })

    test.each(['writing for it', 'waiting for it'])('off and on again while %s: the terminal of the other stays running', async (state) => {
      const disk = new MemoryDisk()
      disk.put([left[0]])
      const lock: Harness['lock'] = { holder: 'other', touches: 0, looks: 0 }
      const off = await opened({ disk, lock })
      lock.holder = null
      if (state === 'writing for it') await beats(1)
      off.ledger.switchOff()
      const on = await opened({ disk, lock })
      expect(lock.holder).toBe('this window')
      expect(said(on)).toEqual(['terminal: running null'])
    })

    test.each([
      ['looks again', async () => beats(1)],
      ['writes next', async ({ ledger }: Harness) => {
        ledger.observe(run({ status: 'stopping' }))
        await beats(1)
      }],
    ])('its lock taken while it stood still and free again when it %s: the terminal of the other stays running', async (_name, next) => {
      const made = await opened()
      made.ledger.observe(run())
      made.lock.holder = 'other'
      made.disk.put([...made.disk.runs, entry({ runId: 'theirs' })])
      made.lock.holder = null
      await next(made)
      expect(made.lock.holder).toBe('this window')
      expect(said(made)).toContain('theirs: running null')
    })

    test('what the file says of an end stands, whatever its owner knows; only the log is its to say', async () => {
      const { ledger, disk, lock } = await opened()
      for (const runId of ['runs', 'saving']) ledger.observe(run({ runId }))
      ledger.observe(run({ runId: 'saving', status: 'failed', endedAt: START + 5 }))
      lock.holder = 'other'
      ledger.logged('saving', true)
      const [runs, saving] = disk.runs
      disk.put([{ ...runs, status: 'interrupted', endedAt: at(9), log: 'none' }, { ...saving, endedAt: at(7) }])
      lock.holder = null
      await beats(1)
      expect(disk.runs.map((one) => `${one.status} ${one.endedAt} ${one.log}`))
        .toEqual([`interrupted ${at(9)} none`, `failed ${at(7)} saved`])
    })

    test('taken back, then over again: what its owner wrote in between stands', async () => {
      const made = await next('other')
      made.lock.holder = null
      await beats(1)
      made.lock.holder = 'other'
      await beats(1)
      const runs = made.disk.runs
      made.disk.put([{ ...runs[0], status: 'failed', endedAt: at(50_000), log: 'saving' }, { ...runs[1], status: 'running' }])
      made.lock.holder = null
      await beats(1)
      expect(said(made).slice(0, 2)).toEqual(['terminal: failed saved', 'starting: running null'])
    })
  })

  test('a window that reloads writes nothing about the AIs it stops', async () => {
    const { ledger, disk, lock } = await opened()
    ledger.observe(run({ mode: 'headless' }))
    const before = disk.text
    ledger.close()
    ledger.observe(run({ mode: 'headless', status: 'stopped', endedAt: START }))
    ledger.logged('run-1', true)
    await beats(2)
    expect(disk.text).toBe(before)
    expect(lock.holder).toBeNull()
  })
})
