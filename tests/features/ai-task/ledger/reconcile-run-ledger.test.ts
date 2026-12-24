import { endUnseen, findLoggedEnds, settleLeftRun } from '@/features/ai-task/ledger/reconcileRunLedger'
import { at, entry, logNote, run, START } from './ledgerHarness'

const DAY = 24 * 60 * 60 * 1000
const LAST = at(-60_000)

describe('settling what an earlier window left (LEV-563)', () => {
  const saving = entry({ status: 'failed', endedAt: at(-70_000), log: 'saving' })
  const logged = { status: 'succeeded' as const, endedAt: at(-80_000) }

  test('a run whose log was being saved keeps how it ended', () => {
    expect(settleLeftRun(saving, LAST, logged, undefined)).toEqual({ ...saving, log: 'saved' })
    expect(settleLeftRun(saving, LAST, undefined, run({ status: 'succeeded', endedAt: START })))
      .toEqual({ ...saving, log: 'failed' })
  })

  test('a log note says how the run ended, before the session store does', () => {
    expect(settleLeftRun(entry(), LAST, logged, run({ status: 'failed', endedAt: START })))
      .toEqual(entry({ ...logged, log: 'saved' }))
    expect(settleLeftRun(entry(), LAST, {}, undefined))
      .toEqual(entry({ status: 'interrupted', endedAt: LAST, log: 'saved' }))
  })

  test.each(['succeeded', 'failed'] as const)('the session store knew it had %s', (status) => {
    expect(settleLeftRun(entry(), LAST, undefined, run({ status, endedAt: START - 65_000 })))
      .toEqual(entry({ status, endedAt: at(-65_000), log: 'failed' }))
  })

  test.each([undefined, run(), run({ status: 'interrupted', endedAt: START }), run({ status: 'stopped', endedAt: START })])(
    'otherwise it was interrupted when its window was last known to be alive (%#)',
    (before) => {
      expect(settleLeftRun(entry(), LAST, undefined, before))
        .toEqual(entry({ status: 'interrupted', endedAt: LAST, log: 'none' }))
    },
  )

  test('the CLI of its session had ended, so there was a log to save', () => {
    const session = entry({ endsWithProcess: true, cliEndedAt: at(-70_000) })
    expect(settleLeftRun(session, LAST, undefined, run()))
      .toEqual({ ...session, status: 'interrupted', endedAt: LAST, log: 'failed' })
    expect(settleLeftRun(session, LAST, logged, run())).toEqual({ ...session, ...logged, log: 'saved' })
  })

  test('it never ends before it started, and a settled run is left alone', () => {
    expect(endUnseen(entry({ startedAt: at(0) }), LAST)).toBe(at(0))
    const settled = entry({ status: 'stopped', endedAt: at(-90_000), log: 'saved' })
    expect(settleLeftRun(settled, LAST, logged, undefined)).toBe(settled)
  })

  test('finds a note by the run id inside it, up to a day off by name', async () => {
    const started = START - 3_600_000
    const reads: string[] = []
    const watched = (file: ReturnType<typeof logNote>) => ({
      name: file.name,
      read: () => {
        reads.push(file.name)
        return file.read()
      },
    })
    const far = watched(logNote(started - 2 * DAY, { run_id: 'run-1', status: 'failed' }))
    const other = watched(logNote(started, { run_id: 'run-9', status: 'failed' }))
    const moved = watched(logNote(started + 9 * 3_600_000, {
      run_id: '"run-1"', status: 'succeeded', ended_at: '"2026-12-18T00:30:00.000Z"',
    }))
    const found = await findLoggedEnds([entry()], [
      far, { name: 'notes.md', read: async () => Promise.reject(new Error('never read')) }, moved, other,
    ])
    expect([...found]).toEqual([['run-1', { status: 'succeeded', endedAt: '2026-12-18T00:30:00.000Z' }]])
    expect(reads).toEqual([other.name, moved.name])
  })

  test('gives the end in the form of the ledger, whatever form the note has it in', async () => {
    const note = logNote(START - 3_600_000, { run_id: 'run-1', status: 'succeeded', ended_at: '2026-12-18T09:30:00+09:00' })
    const found = await findLoggedEnds([entry()], [note])
    expect(found.get('run-1')?.endedAt).toBe('2026-12-18T00:30:00.000Z')
  })

  test('does not open the notes of other days', async () => {
    const read = jest.fn(async () => '---\nrun_id: run-1\n---\n')
    const { name } = logNote(START - 3_600_000 - DAY - 2_000, {})
    expect((await findLoggedEnds([entry()], [{ name, read }])).size).toBe(0)
    expect(read).not.toHaveBeenCalled()
  })

  test('a note it cannot read, or of a run still named active, says only that there is a log', async () => {
    const started = START - 3_600_000
    const broken = { ...logNote(started, {}), read: async () => Promise.reject(new Error('gone')) }
    const odd = logNote(started, { run_id: 'run-1', status: 'running', ended_at: 'soon' })
    expect([...await findLoggedEnds([entry()], [broken, odd])]).toEqual([['run-1', {}]])
  })
})
