import type { App } from 'obsidian'
import type { QuotaMeter, QuotaPool } from '@agentclientprotocol/sdk/unstable'
import { getAiQuotas } from '@/features/ai-task/quota/AiQuotas'
import { currentLimits, isUsedUp, lowLimit, readQuota } from '@/features/ai-task/quota/aiQuota'
import { limitName, quotaText } from '@/features/ai-task/ui/quotaRow'

const NOW = new Date(2026, 11, 24, 12)
const TODAY = new Date(2026, 11, 24, 18, 5)
const FRIDAY = new Date(2026, 11, 25, 19)

const meter = (usedPercent: number | undefined, resetsAt: Date | null = FRIDAY, over: Partial<QuotaMeter> = {}): QuotaMeter => ({
  meterId: 'm',
  window: 'P7D',
  usedPercent,
  resetsAt: resetsAt?.toISOString(),
  ...over,
})
const pool = (poolId: string, meters: QuotaMeter[], over: Partial<QuotaPool> = {}): QuotaPool => ({ poolId, state: 'available', meters, ...over })
const claude = (...pools: QuotaPool[]) => readQuota('claude', { pools })

describe('what is left of a plan', () => {
  test('is told apart by model and window, in whole percent', () => {
    const quota = claude(
      pool('plan', [meter(62.8), meter(99.7, TODAY, { window: 'PT5H' }), meter(undefined)]),
      pool('seven_day_opus', [meter(6.4)], { label: 'Opus weekly' }),
      pool('extra_usage', [meter(10)], { state: 'unavailable' }),
    )
    expect(quota).toEqual({
      limits: [
        { model: null, window: 'P7D', left: 37, resetsAt: FRIDAY.getTime() },
        { model: null, window: 'PT5H', left: 1, resetsAt: TODAY.getTime() },
        { model: 'Opus', window: 'P7D', left: 93, resetsAt: FRIDAY.getTime() },
      ],
      hasExtra: false,
    })
    expect(readQuota('codex', { pools: [pool('codex', [meter(50)])] }).limits[0].model).toBeNull()
  })

  test('is shown when it is low, the limit reached first', () => {
    expect(lowLimit(undefined, NOW)).toBeNull()
    expect(lowLimit(claude(pool('plan', [meter(79)])), NOW)).toBeNull()
    expect(lowLimit(claude(pool('plan', [meter(80), meter(88, TODAY)])), NOW)?.left).toBe(12)
    // Both used up: it goes on when the later one starts over.
    expect(lowLimit(claude(pool('plan', [meter(100, TODAY), meter(100, FRIDAY)])), NOW)?.resetsAt).toBe(FRIDAY.getTime())
  })

  test('of one model counts only where that model is used', () => {
    const quota = claude(pool('plan', [meter(10)]), pool('seven_day_opus', [meter(95)], { label: 'Opus weekly' }))
    expect(lowLimit(quota, NOW)).toBeNull()
    expect(lowLimit(quota, NOW, 'sonnet Sonnet 5.6')).toBeNull()
    expect(lowLimit(quota, NOW, 'default Default Opus 5.6')?.left).toBe(5)
  })

  test('no longer holds once its window started over', () => {
    const quota = claude(pool('plan', [meter(100, TODAY)]))
    expect(isUsedUp(quota, NOW)).toBe(true)
    expect(currentLimits(quota, TODAY)).toEqual([])
    expect(isUsedUp(quota, TODAY)).toBe(false)
  })

  test('is used up only when that is sure to last a while and nothing is paid beside it', () => {
    expect(isUsedUp(undefined, NOW)).toBe(false)
    expect(isUsedUp(claude(pool('plan', [meter(undefined, FRIDAY, { status: 'exceeded' })])), NOW)).toBe(true)
    expect(isUsedUp(claude(pool('plan', [meter(100, null)])), NOW)).toBe(false)
    expect(isUsedUp(claude(pool('plan', [meter(99.9)])), NOW)).toBe(false)
    expect(isUsedUp(claude(pool('seven_day_opus', [meter(100)])), NOW)).toBe(false)
    expect(isUsedUp(claude(pool('plan', [meter(100)]), pool('extra_usage', [])), NOW)).toBe(false)
  })

  test('in words, with the day when it is not today', () => {
    const limit = { model: null, window: 'PT5H', left: 12, resetsAt: TODAY.getTime() }
    expect(quotaText(limit, NOW)).toBe('12% left · resets 18:05')
    expect(quotaText({ ...limit, resetsAt: FRIDAY.getTime() }, NOW)).toBe('12% left · resets 12/25 19:00')
    expect(quotaText({ ...limit, resetsAt: null }, NOW)).toBe('12% left')
    expect(limitName(limit)).toBe('5 hours')
    expect(limitName({ ...limit, model: 'Opus', window: 'P7D' })).toBe('Opus · Week')
    expect(limitName({ ...limit, window: 'P30D' })).toBe('30 days')
    expect(limitName({ ...limit, window: 'odd' })).toBe('')
  })

  test('is one for the vault, and tells of changes only', () => {
    const app = {} as App
    const changed = jest.fn()
    const stop = getAiQuotas(app).onChange(changed)
    const status = { pools: [pool('plan', [meter(50)])] }
    getAiQuotas(app).set('claude', status)
    getAiQuotas(app).set('claude', status)
    expect(changed).toHaveBeenCalledTimes(1)
    expect(getAiQuotas(app).get('claude')?.limits[0].left).toBe(50)
    expect(getAiQuotas(app).get('codex')).toBeUndefined()
    stop()
    getAiQuotas(app).set('claude', { pools: [] })
    expect(changed).toHaveBeenCalledTimes(1)
  })
})
