import {
  composeLedger,
  parseLedger,
  withLog,
  withoutOldRuns,
  withRunState,
  withRunSwitchedOff,
} from '@/features/ai-task/ledger/runLedgerFormat'
import { at, entry, run, START } from './ledgerHarness'

const DAY = 24 * 60 * 60 * 1000

describe('run ledger format (LEV-563)', () => {
  test('is one JSON object with the keys other programs read', () => {
    const runs = withRunState([], run({ taskId: undefined, mode: 'headless', status: 'starting' }))
    expect(JSON.parse(composeLedger({ updatedAt: at(5), runs }))).toEqual({
      schemaVersion: 1,
      updatedAt: '2026-12-18T01:00:00.005Z',
      runs: [
        {
          runId: 'run-1',
          taskId: null,
          mode: 'headless',
          status: 'starting',
          startedAt: '2026-12-18T01:00:00.000Z',
          endedAt: null,
          log: null,
        },
      ],
    })
  })

  test.each(['succeeded', 'failed', 'stopped', 'interrupted'] as const)(
    'a run that %s waits for its log, then keeps how it ended',
    (status) => {
      const ended = withRunState(withRunState([], run()), run({ status, endedAt: START + 9 }))
      expect(ended).toEqual([entry({ startedAt: at(0), status, endedAt: at(9), log: 'saving' })])
      expect(withLog(ended, 'run-1', 'saved')[0].log).toBe('saved')
      expect(withLog(ended, 'run-1', 'failed')[0].log).toBe('failed')
      expect(withRunState(ended, run())).toBe(ended)
      expect(withRunState(ended, run({ status: 'failed', endedAt: START + 99 }))).toBe(ended)
      expect(withRunSwitchedOff(ended, 'run-1', START + 99)).toBe(ended)
    },
  )

  test('a saved log is not unsaved, and the end of an unknown run adds nothing', () => {
    const saved = [entry({ status: 'failed', endedAt: at(0), log: 'saved' })]
    expect(withLog(saved, 'run-1', 'failed')).toBe(saved)
    expect(withRunState(saved, run({ runId: 'other', status: 'failed', endedAt: START }))).toBe(saved)
  })

  test.each([
    ['saved', 'failed'], ['failed', 'saved'], ['none', 'saved'],
  ] as const)('a log that is settled as %s does not become %s', (log, later) => {
    const settled = [entry({ mode: 'chat', status: 'interrupted', endedAt: at(0), log })]
    expect(withLog(settled, 'run-1', later)).toBe(settled)
  })

  test('fills in a session on an old running entry and keeps the first known CLI exit for that run', () => {
    const session = { ...run(), endsWithProcess: true } as const
    const marked = withRunState([entry()], session)
    expect(marked[0]).toMatchObject({ endsWithProcess: true })
    expect(marked[0]).not.toHaveProperty('cliEndedAt')
    const exit = { ...session, cliEndedAt: START + 4 }
    const seen = withRunState(marked, exit)
    const later = { ...exit, cliEndedAt: START + 8 }
    expect(seen[0]).toMatchObject({ cliEndedAt: at(4) })
    expect(withRunState(seen, later)).toBe(seen)
    expect(withRunState(seen, run())).toBe(seen)
    const ended = withRunState(seen, run({ status: 'stopped', endedAt: START + 10 }))
    expect(ended[0]).toMatchObject({ endsWithProcess: true, cliEndedAt: at(4), log: 'saving' })
    const saved = withLog(ended, 'run-1', 'saved')
    expect(withRunState(saved, later)).toBe(saved)
  })

  test('switching off cuts off a run at work and stops one that still waited for its turn', () => {
    const runs = [entry(), entry({ runId: 'waiting', status: 'starting', startedAt: null })]
    expect(withRunSwitchedOff(withRunSwitchedOff(runs, 'run-1', START), 'waiting', START)).toEqual([
      entry({ status: 'interrupted', endedAt: at(0), log: 'none' }),
      entry({ runId: 'waiting', status: 'stopped', startedAt: null, endedAt: at(0), log: 'none' }),
    ])
  })

  test.each([
    ['not JSON', '{"schemaVersion":1,', 'broken'],
    ['no object', 'null', 'broken'],
    ['no version', '{"updatedAt":"2026-12-18T01:00:00.000Z","runs":[]}', 'broken'],
    ['no runs', '{"schemaVersion":1,"updatedAt":"2026-12-18T01:00:00.000Z"}', 'broken'],
    ['a later version', '{"schemaVersion":2}', 'newer'],
  ])('reads %s as %s', (_name, text, kind) => {
    expect(parseLedger(text).kind).toBe(kind)
  })

  test('drops an entry it cannot understand and keeps the others', () => {
    const good = entry()
    const bad = [null, { ...good, runId: '' }, { ...good, status: 'asleep' }, { ...good, log: 'saved' },
      { ...good, endedAt: at(0) }, { ...good, startedAt: 'yesterday' }]
    expect(parseLedger(JSON.stringify({ schemaVersion: 1, updatedAt: at(0), runs: [...bad, good] })))
      .toEqual({ kind: 'content', content: { updatedAt: at(0), runs: [good] } })
  })

  describe('what ended more than 7 days ago', () => {
    const old = entry({ runId: 'old', status: 'succeeded', endedAt: at(-7 * DAY - 1), log: 'saved' })
    const recent = entry({ runId: 'recent', status: 'succeeded', endedAt: at(-7 * DAY), log: 'saved' })
    const atWork = entry({ runId: 'at work', startedAt: at(-30 * DAY) })
    const saving = entry({ runId: 'saving', status: 'failed', endedAt: at(-30 * DAY), log: 'saving' })
    const runs = [old, recent, atWork, saving]

    test('goes, and only that', () => {
      expect(withoutOldRuns(runs, START, at(-30_000))).toEqual([recent, atWork, saving])
    })

    test.each([['went back', 1], ['is 7 days ahead', -7 * DAY]])(
      'stays while the clock %s since the last write',
      (_name, lastWrite) => {
        expect(withoutOldRuns(runs, START, at(lastWrite))).toBe(runs)
      },
    )
  })
})
