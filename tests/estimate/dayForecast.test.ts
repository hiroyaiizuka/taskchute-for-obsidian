import { averageMinutes } from '@/features/estimate/pastMinutes'
import { computeDayForecast, desiredEndFor } from '@/features/estimate/dayForecast'
import { formatEstimate, parseEstimateInput, readEstimateMinutes } from '@/features/estimate/estimateMinutes'
import type { TaskInstance } from '@/types'

type Inst = Pick<TaskInstance, 'task' | 'state' | 'startTime'>

function inst(state: TaskInstance['state'], est?: number, extra: Partial<TaskInstance['task']> = {}, startTime?: Date): Inst {
  return {
    state,
    startTime,
    task: {
      file: null,
      path: 'x.md',
      name: 'x',
      frontmatter: est === undefined ? {} : { estimatedMinutes: est },
      ...extra,
    },
  }
}

const at = (h: number, m = 0) => new Date(2026, 11, 16, h, m, 0, 0)

describe('parseEstimateInput', () => {
  it.each([
    ['45', 45],
    ['45m', 45],
    ['45分', 45],
    ['1h30', 90],
    ['1h30m', 90],
    ['1:30', 90],
    ['2h', 120],
    ['４５分', 45],
    ['１：３０', 90],
    ['1時間30分', 90],
    ['', 0],
    ['0', 0],
  ])('%s → %s', (raw, expected) => {
    expect(parseEstimateInput(raw)).toBe(expected)
  })

  it('rejects text it cannot read', () => {
    expect(parseEstimateInput('soon')).toBeNull()
  })
})

describe('readEstimateMinutes / formatEstimate', () => {
  it('reads the frontmatter field, numbers and numeric strings', () => {
    expect(readEstimateMinutes(inst('idle', 30))).toBe(30)
    expect(readEstimateMinutes({ task: { frontmatter: { estimatedMinutes: '25' } } } as never)).toBe(25)
    expect(readEstimateMinutes(inst('idle'))).toBeNull()
  })

  it('formats minutes and hours', () => {
    expect(formatEstimate(45)).toBe('00:45')
    expect(formatEstimate(90)).toBe('01:30')
    expect(formatEstimate(120)).toBe('02:00')
  })
})

describe('computeDayForecast', () => {
  it('adds the running remainder and every remaining estimate to now', () => {
    const f = computeDayForecast({
      now: at(10, 0),
      desiredEnd: null,
      instances: [
        inst('done', 60),
        inst('running', 45, {}, at(9, 45)), // 30 left
        inst('idle', 30),
        inst('idle', 60),
      ],
    })
    expect(f.endAt).toEqual(at(12, 0))
    expect(f.remainingMinutes).toBe(120)
    expect(f.overflowMinutes).toBe(0)
  })

  it('keeps a task with a start time at that time', () => {
    const f = computeDayForecast({
      now: at(10, 0),
      desiredEnd: null,
      instances: [inst('idle', 30), inst('idle', 60, { scheduledTime: '13:00' }), inst('idle', 15)],
    })
    // 10:00 +30 → 10:30, jump to 13:00 +60 → 14:00, +15 → 14:15
    expect(f.endAt).toEqual(at(14, 15))
  })

  it('reports the overflow past the desired end and counts tasks without an estimate', () => {
    const f = computeDayForecast({
      now: at(17, 0),
      desiredEnd: at(18, 0),
      instances: [inst('idle', 90), inst('idle'), inst('idle', 50)],
    })
    expect(f.endAt).toEqual(at(19, 20))
    expect(f.overflowMinutes).toBe(80)
    expect(f.unestimatedCount).toBe(1)
    expect(f.estimatedCount).toBe(2)
  })

  it('treats an overrun running task as finishing now', () => {
    const f = computeDayForecast({
      now: at(12, 0),
      desiredEnd: null,
      instances: [inst('running', 30, {}, at(11, 0))],
    })
    expect(f.endAt).toEqual(at(12, 0))
  })
})

describe('desiredEndFor', () => {
  it('reads the entry for the weekday (0 = Sunday)', () => {
    const wed = at(9) // 2026-12-16 is a Wednesday
    expect(desiredEndFor(wed, ['', '', '', '18:30'])).toEqual(at(18, 30))
    expect(desiredEndFor(wed, ['', '', '', ''])).toBeNull()
    expect(desiredEndFor(wed, undefined)).toBeNull()
  })

  it('reads a time past midnight written on from 24', () => {
    expect(desiredEndFor(at(9), ['', '', '', '25:00'])).toEqual(new Date(2026, 11, 17, 1, 0))
    expect(desiredEndFor(at(9), ['', '', '', '30:00'])).toBeNull()
  })
})

describe('averageMinutes', () => {
  const run = (date: string, start: string, stop: string, completed = true) => ({ date, start, stop, completed })

  it('is of the measured runs, also past midnight', () => {
    expect(averageMinutes([run('2026-12-01', '10:00:00', '10:20:00'), run('2026-12-02', '23:50:00', '00:30:00')])).toBe(30)
    expect(averageMinutes([run('2026-12-01', '10:00:00', ''), run('2026-12-02', '10:00:00', '11:00:00', false)])).toBeNull()
    expect(averageMinutes([run('2026-12-01', '10:00:00', '10:00:05')])).toBe(1)
  })

  it('is of the latest ones', () => {
    const latest = Array.from({ length: 10 }, (_, day) => run(`2026-12-${10 + day}`, '10:00', '10:10'))
    expect(averageMinutes([run('2025-01-01', '10:00', '20:00'), ...latest])).toBe(10)
  })
})
