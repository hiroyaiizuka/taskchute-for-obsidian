import { Notice } from 'obsidian'
import { HeatmapService } from '@/features/log/services/HeatmapService'
import type { HeatmapYearData } from '@/types'
import { createVault, yearFile } from './yearOfWork'

jest.mock('obsidian', () => ({ ...jest.requireActual<object>('obsidian'), Notice: jest.fn() }))

// LEV-730: a past year was shown from what was left in its heatmap file, not from the month files.

const june = (day: number) => new Date(2026, 5, day)
const MONTH = 'LOGS/2026-06-tasks.json'
const counts = (data: HeatmapYearData | null, day: string) => {
  const stats = data?.days[day]
  return stats ? `${stats.completedTasks}/${stats.totalTasks}` : null
}

beforeEach(() => {
  jest.useFakeTimers()
  jest.spyOn(window, 'requestAnimationFrame').mockImplementation((frame) => { frame(0); return 0 })
})
afterEach(() => {
  jest.restoreAllMocks()
  jest.useRealTimers()
  document.body.innerHTML = ''
})

const newYear = () => jest.setSystemTime(new Date(2027, 0, 1, 9, 0))

test.each([
  ['the log was last opened in the middle of it', true],
  ['the log was never opened in it', false],
])('a past year shows every day as its month file has it when %s', async (_, opened) => {
  const vault = createVault()
  const here = vault.device('device-a')
  const elsewhere = vault.device('device-b', true)
  await here.work(june(1), 4, 2)
  if (opened) (await vault.openLog()).close()
  await here.work(june(2), 4, 2)
  await elsewhere.work(june(3), 4, 3)
  await here.work(june(4), 4, 0)
  newYear()
  const months = vault.months()

  const log = await vault.openLog(2026)

  expect(['01', '02', '03', '04'].map((day) => [log.level(`2026-06-${day}`), counts(vault.savedYear(2026), `2026-06-${day}`)]))
    .toEqual([['2', '2/4'], ['2', '2/4'], ['3', '3/4'], [undefined, '0/4']])
  expect(vault.months()).toEqual(months)
})

test('a past year is right again after a backup was restored and one more day was finished', async () => {
  const vault = createVault()
  const here = vault.device('device-a')
  await here.work(june(1), 4, 2)
  vault.trash(yearFile(2026))
  await here.work(june(2), 4, 2)
  newYear()

  const log = await vault.openLog(2026)

  expect([log.level('2026-06-01'), log.level('2026-06-02')]).toEqual(['2', '2'])
})

describe('a past year with a heatmap file', () => {
  const day = (completedTasks: number, totalTasks: number) => ({
    totalTasks, completedTasks, procrastinatedTasks: totalTasks - completedTasks, completionRate: completedTasks / totalTasks,
  })
  const run = (id: string) => ({ taskTitle: 'Sample', instanceId: id, startTime: '09:00:00', stopTime: '09:30:00', durationSec: 1800 })
  const saved = (days: HeatmapYearData['days']) =>
    JSON.stringify({ year: 2026, days, metadata: { version: '1.0', lastUpdated: '2026-06-30T00:00:00.000Z' } })

  beforeEach(newYear)

  test('only writes its heatmap file, and only when a day changed', async () => {
    const vault = createVault()
    // The totals of this month file are out of date: rebuilding this year's heatmap would correct them.
    vault.seed(MONTH, JSON.stringify({ taskExecutions: { '2026-06-01': [run('a'), run('b')] }, dailySummary: { '2026-06-01': { totalTasks: 2, completedTasks: 1 } } }))
    vault.seed(yearFile(2026), saved({ '2026-06-01': day(1, 1) }))
    const months = vault.months()
    // Opening the log writes this year's heatmap file; only what 2026 writes counts here.
    const writes = () => vault.writes.filter((path) => path !== yearFile(2027))

    ;(await vault.openLog(2026)).close()
    expect(counts(vault.savedYear(2026), '2026-06-01')).toBe('2/2')
    expect(writes()).toEqual([yearFile(2026)])

    ;(await vault.openLog(2026)).close()
    expect(writes()).toEqual([yearFile(2026)])
    expect(vault.months()).toEqual(months)
  })

  test('keeps the days whose month file is gone or cannot be read', async () => {
    const vault = createVault()
    const file = saved({ '2026-05-01': day(1, 2), '2026-06-01': day(2, 2) })
    vault.seed(MONTH, '{"taskExecutions": {"2026-06-01"')
    vault.seed(yearFile(2026), file)

    const log = await vault.openLog(2026)

    expect([log.level('2026-05-01'), log.level('2026-06-01')]).toEqual(['2', '4'])
    expect(vault.store.get(yearFile(2026))).toBe(file)
  })

  test('has the months around one that could not be read as they are, and that month once it can be', async () => {
    const vault = createVault()
    const days = ['2026-05-01', '2026-06-01', '2026-07-01', '2026-12-01']
    for (const key of days) {
      vault.seed(`LOGS/${key.slice(0, 7)}-tasks.json`, JSON.stringify({ taskExecutions: { [key]: [run('a'), run('b')] }, dailySummary: { [key]: { totalTasks: 4, completedTasks: 2 } } }))
    }
    vault.seed(yearFile(2026), saved(Object.fromEntries(days.map((key) => [key, day(1, 1)]))))
    const months = vault.months()
    const shown = (log: Awaited<ReturnType<typeof vault.openLog>>) => days.map((key) => [log.level(key), counts(vault.savedYear(2026), key)])
    const files = vault.plugin.app.vault
    const read = files.read
    files.read = async (file) => {
      if (file.path === MONTH) throw new Error('could not be read')
      return read(file)
    }

    const unread = await vault.openLog(2026)
    expect(shown(unread)).toEqual([['2', '2/4'], ['4', '1/1'], ['2', '2/4'], ['2', '2/4']])
    unread.close()

    files.read = read
    expect(shown(await vault.openLog(2026))).toEqual(days.map(() => ['2', '2/4']))
    expect(vault.months()).toEqual(months)
  })

  test.each(['read fails', 'not indexed', 'existence check fails'])('keeps year-only days while months are readable (%s)', async (fault) => {
    const vault = createVault()
    const path = yearFile(2026)
    const kept = { '2026-03-01': day(1, 2) }
    vault.seed(path, saved(kept))
    vault.seed(MONTH, JSON.stringify({ taskExecutions: { '2026-06-01': [run('a')] }, dailySummary: {} }))
    const months = vault.months()
    const files = vault.plugin.app.vault
    const { read, getAbstractFileByPath } = files
    const { exists } = files.adapter
    if (fault === 'read fails') {
      files.read = async (file) => {
        if (file.path === path) throw new Error('read failed')
        return read(file)
      }
    } else {
      files.getAbstractFileByPath = (key) => key === path ? null : getAbstractFileByPath(key)
      files.adapter.exists = async (key) => {
        if (key !== path) return exists(key)
        if (fault === 'not indexed') return true
        throw new Error('lookup failed')
      }
    }

    const log = await vault.openLog(2026)
    expect(log.level('2026-06-01')).toBe('4')
    log.close()
    const during = { writes: vault.writes.filter((key) => key !== yearFile(2027)), year: vault.store.get(path) }

    files.read = read
    files.getAbstractFileByPath = getAbstractFileByPath
    files.adapter.exists = exists
    const reopened = await vault.openLog(2026)
    expect(during).toEqual({ writes: [], year: saved(kept) })
    expect(reopened.level('2026-03-01')).toBe('2')
    expect(vault.savedYear(2026)?.days).toEqual({ ...kept, '2026-06-01': day(1, 1) })
    expect(vault.months()).toEqual(months)
  })

  test('creates the visible year when the hidden legacy file is not indexed', async () => {
    const vault = createVault()
    const hidden = 'LOGS/.heatmap/2026/yearly-heatmap.json'
    const legacy = saved({ '2026-03-01': day(1, 2) })
    const { adapter } = vault.plugin.app.vault
    await adapter.write(hidden, legacy)
    vault.seed(MONTH, JSON.stringify({ dailySummary: { '2026-06-01': day(1, 1) } }))
    const months = vault.months()

    const log = await vault.openLog(2026)

    expect(vault.savedYear(2026)?.days).toEqual({ '2026-03-01': day(1, 2), '2026-06-01': day(1, 1) })
    expect(log.level('2026-03-01')).toBe('2')
    expect(await adapter.read(hidden)).toBe(legacy)
    expect(vault.months()).toEqual(months)
  })

  test('keeps legacy days when migration fails and the year is picked again', async () => {
    const vault = createVault()
    const legacy = 'LOGS/2026/yearly-heatmap.json'
    const file = saved({ '2026-03-01': day(1, 2) })
    vault.seed(legacy, file)
    vault.seed(MONTH, JSON.stringify({ taskExecutions: { '2026-06-01': [run('a')] } }))
    const months = vault.months()
    const files = vault.plugin.app.vault
    const create = files.create
    files.create = async (path, data) => {
      if (path === yearFile(2026)) throw new Error('migration failed')
      return create(path, data)
    }

    const log = await vault.openLog(2026)
    const first = [log.level('2026-03-01'), log.level('2026-06-01')]
    expect(vault.savedYear(2026)).toBeNull()
    files.create = create
    await log.pick(2027)
    await log.pick(2026)

    const again = [log.level('2026-03-01'), log.level('2026-06-01')]
    expect({ first, again }).toEqual({ first: ['2', '4'], again: ['2', '4'] })
    log.close()
    ;(await vault.openLog(2026)).close()
    expect(vault.savedYear(2026)?.days).toEqual({ '2026-03-01': day(1, 2), '2026-06-01': day(1, 1) })
    expect(vault.store.get(legacy)).toBe(file)
    expect(vault.months()).toEqual(months)
  })

  test('does not replace a visible year that appears during legacy migration', async () => {
    const vault = createVault()
    const path = yearFile(2026)
    const current = saved({ '2026-05-01': day(2, 3) })
    vault.seed('LOGS/2026/yearly-heatmap.json', saved({ '2026-03-01': day(1, 2) }))
    const files = vault.plugin.app.vault
    const read = files.read
    files.read = async (file) => {
      if (file.path === 'LOGS/2026/yearly-heatmap.json') vault.seed(path, current)
      return read(file)
    }

    await new HeatmapService(vault.plugin).loadYearlyData(2026)

    expect(vault.store.get(path)).toBe(current)
    expect(vault.writes).toEqual([])
  })

  test('finishing a task keeps the saved day until the month can be read again', async () => {
    const vault = createVault()
    await vault.device('elsewhere', true).work(june(2), 2, 1)
    const previous = { '2026-06-01': day(1, 3), '2026-06-02': day(1, 2) }
    vault.seed(yearFile(2026), saved(previous))
    const files = vault.plugin.app.vault
    let failedPath: string | undefined
    const update = HeatmapService.prototype.updateDailyStats
    jest.spyOn(HeatmapService.prototype, 'updateDailyStats').mockImplementationOnce(function (this: HeatmapService, date) {
      jest.spyOn(files, 'read').mockImplementationOnce(async (file) => {
        failedPath = file.path
        throw new Error('month unavailable')
      })
      return update.call(this, date)
    })

    await vault.device('here').work(june(2), 2, 1)
    expect(failedPath).toBe(MONTH)
    expect(vault.savedYear(2026)?.days).toEqual(previous)

    const months = vault.months()
    const recovered = { ...previous, '2026-06-02': day(2, 2) }
    const service = new HeatmapService(vault.plugin)
    expect((await service.loadYearlyData(2026)).days).toEqual(recovered)
    expect(vault.savedYear(2026)?.days).toEqual(recovered)
    await service.updateDailyStats('2026-06-02')
    await service.updateDailyStats('2026-06-02')
    expect(vault.savedYear(2026)?.days).toEqual(recovered)
    expect(vault.months()).toEqual(months)
  })

  test('a daily update cannot replace an unreadable year with a legacy copy or a single day', async () => {
    const vault = createVault()
    const file = saved({ '2026-03-01': day(1, 2) })
    vault.seed(yearFile(2026), file)
    vault.seed('LOGS/2026/yearly-heatmap.json', saved({}))
    vault.seed(MONTH, JSON.stringify({ taskExecutions: { '2026-06-01': [run('a')] } }))
    const files = vault.plugin.app.vault
    const read = files.read
    files.read = async (target) => {
      if (target.path === yearFile(2026)) throw new Error('read failed')
      return read(target)
    }

    await new HeatmapService(vault.plugin).updateDailyStats('2026-06-01')
    expect(vault.writes).toEqual([])
    expect(vault.store.get(yearFile(2026))).toBe(file)
  })

  test('creates a missing year from the month without changing a correct summary', async () => {
    const vault = createVault()
    vault.seed(MONTH, JSON.stringify({ dailySummary: { '2026-06-01': day(1, 2) } }))
    const months = vault.months()
    await new HeatmapService(vault.plugin).loadYearlyData(2026)
    expect(vault.writes).toEqual([yearFile(2026)])
    expect(vault.savedYear(2026)?.days).toEqual({ '2026-06-01': day(1, 2) })
    expect(vault.months()).toEqual(months)
  })

  test('is not written over while neither it nor a month file can be read', async () => {
    const vault = createVault()
    // Twelve days that only the heatmap file still has, and two months with a file.
    const kept = Array.from({ length: 12 }, (_, n) => `2026-03-${String(n + 1).padStart(2, '0')}`)
    const file = saved(Object.fromEntries(kept.map((key) => [key, day(1, 2)])))
    vault.seed(yearFile(2026), file)
    for (const key of ['2026-06-01', '2026-07-01']) {
      vault.seed(`LOGS/${key.slice(0, 7)}-tasks.json`, JSON.stringify({ taskExecutions: { [key]: [run('a')] }, dailySummary: {} }))
    }
    const months = vault.months()
    const files = vault.plugin.app.vault
    const read = files.read
    files.read = async (target) => {
      if (target.path === yearFile(2026) || target.path === MONTH) throw new Error('could not be read')
      return read(target)
    }

    const partial = await vault.openLog(2026)
    expect(partial.level('2026-07-01')).toBe('4')
    partial.close()
    expect(vault.store.get(yearFile(2026))).toBe(file)
    expect(vault.writes.filter((key) => key !== yearFile(2027))).toEqual([])

    files.read = read
    const log = await vault.openLog(2026)
    expect(kept.map(log.level)).toEqual(kept.map(() => '2'))
    expect([log.level('2026-06-01'), log.level('2026-07-01')]).toEqual(['4', '4'])
    expect(vault.months()).toEqual(months)
  })

  test('is not read again when it is picked again in the same log', async () => {
    const vault = createVault()
    vault.seed(MONTH, JSON.stringify({ taskExecutions: { '2026-06-01': [run('a')] }, dailySummary: {} }))
    vault.seed(yearFile(2026), saved({}))
    const log = await vault.openLog(2026)
    await log.pick(2027)
    const reads = vault.reads.length

    await log.pick(2026)

    expect(log.level('2026-06-01')).toBe('4')
    expect(vault.reads).toHaveLength(reads)
  })
})

// The number is which of the picks is read to its end next; a minus sign means that read fails.
test.each([
  { picks: [2026, 2025], ends: [2, 1], shown: 2025 },
  { picks: [2026, 2025], ends: [2, -1], shown: 2025 },
  { picks: [2026, 2025], ends: [-1, 2], shown: 2025 },
  { picks: [2026, 2025, 2026], ends: [3, 2, 1], shown: 2026 },
  { picks: [2026, 2025, 2026], ends: [1, 3, -2], shown: 2026 },
])('the year picked last is the one shown ($picks, read in the order $ends)', async ({ picks, ends, shown }) => {
  newYear()
  const log = await createVault().openLog()
  const reads: { end(): void; fail(): void }[] = []
  jest.spyOn(HeatmapService.prototype, 'loadYearlyData').mockImplementation((year) => new Promise((resolve, reject) => {
    reads.push({ end: () => resolve({ year, days: {} }), fail: () => reject(new Error('unreadable')) })
  }))
  jest.mocked(Notice).mockClear()
  for (const year of picks) log.choose(year)

  for (const pick of ends) {
    const read = reads[Math.abs(pick) - 1]
    if (pick > 0) read.end()
    else read.fail()
    await jest.advanceTimersByTimeAsync(0)
  }

  const { container } = log
  expect(container.querySelectorAll('.heatmap-container')).toHaveLength(1)
  expect(container.querySelectorAll('.heatmap-loading, .heatmap-error')).toHaveLength(0)
  expect(container.querySelector(`.heatmap-cell[data-date="${shown}-06-15"]`)).not.toBeNull()
  expect(jest.mocked(Notice)).not.toHaveBeenCalled()
})

test('the last day of a year that touches 54 weeks has a cell', async () => {
  jest.setSystemTime(new Date(2028, 11, 31, 9, 0))
  const vault = createVault()
  const log = await vault.openLog()
  const weeks = () => [
    log.container.querySelectorAll('.heatmap-cell').length / 7,
    log.container.querySelector<HTMLElement>('.heatmap-container')!.style.getPropertyValue('--heatmap-total-weeks'),
  ]

  expect(log.container.querySelector('[data-date="2028-12-31"]')).not.toBeNull()
  expect(weeks()).toEqual([54, '54'])
  await log.pick(2027)
  expect(weeks()).toEqual([53, ''])
})
