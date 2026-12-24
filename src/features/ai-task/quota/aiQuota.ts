/**
 * What is left of an AI's plan: a share of each window of time, such as five
 * hours or a week, and when the window starts over. It belongs to the account,
 * so every chat and every Bot with the same AI uses up the same.
 *
 * Read from ACP's `quota/status`, which Claude Code and Codex have. Its
 * specification is not final (https://agentclientprotocol.com/rfds/quotas-and-limits).
 */

import type { QuotaMeter, QuotaPool, QuotaStatusResponse } from '@agentclientprotocol/sdk/unstable'
import type { AiTaskHost } from '../types'

export interface AiQuotaLimit {
  /** The one model it is for, such as "Opus"; null for the whole plan. */
  model: string | null
  /** The length of the window as ISO 8601, such as "PT5H"; null when unknown. */
  window: string | null
  /** In whole percent; 0 only when nothing is left. */
  left: number
  /** When it starts over, in milliseconds; null when unknown. */
  resetsAt: number | null
}

export interface AiQuota {
  limits: readonly AiQuotaLimit[]
  /** The AI goes on past the plan's limits, for extra pay. */
  hasExtra: boolean
}

/** From this share on, what is left is shown where the AI is used. */
export const LOW_QUOTA_PERCENT = 20

/** The pool of the plan itself. Others are for one model. */
const PLAN_POOL: Partial<Record<AiTaskHost, string>> = { claude: 'plan', codex: 'codex' }
/** Pools of what is paid beside the plan. */
const EXTRA_POOLS: ReadonlySet<string> = new Set(['extra_usage', 'credits'])

/** What the agent said, as far as it is of use here. */
export function readQuota(host: AiTaskHost, { pools }: QuotaStatusResponse): AiQuota {
  return {
    limits: pools.flatMap((pool) => (EXTRA_POOLS.has(pool.poolId) ? [] : limitsOf(host, pool))),
    hasExtra: pools.some((pool) => EXTRA_POOLS.has(pool.poolId) && pool.state === 'available'),
  }
}

function limitsOf(host: AiTaskHost, pool: QuotaPool): AiQuotaLimit[] {
  // Claude's are called "Opus weekly".
  const model = pool.poolId === PLAN_POOL[host] ? null : (pool.label ?? pool.poolId).replace(/ weekly$/iu, '')
  return pool.meters.flatMap((meter) => {
    const left = leftOf(meter)
    if (left === null) return []
    const resetsAt = Date.parse(meter.resetsAt ?? '')
    return [{ model, window: meter.window ?? null, left, resetsAt: Number.isNaN(resetsAt) ? null : resetsAt }]
  })
}

function leftOf({ status, usedPercent }: QuotaMeter): number | null {
  if (status === 'exceeded') return 0
  if (typeof usedPercent !== 'number') return null
  if (usedPercent >= 100) return 0
  return Math.min(100, Math.max(1, Math.floor(100 - usedPercent)))
}

/** The limits that still hold: a window that started over says nothing about the new one. */
export function currentLimits(quota: AiQuota | undefined, now: Date): AiQuotaLimit[] {
  return quota?.limits.filter(({ resetsAt }) => resetsAt === null || resetsAt > now.getTime()) ?? []
}

/**
 * The limit that is reached first, when little is left of it. `model` is what
 * the agent calls the model in use: a limit of another model does not count.
 */
export function lowLimit(quota: AiQuota | undefined, now: Date, model = ''): AiQuotaLimit | null {
  const low = currentLimits(quota, now).filter(
    (limit) => limit.left <= LOW_QUOTA_PERCENT && (limit.model === null || model.toLowerCase().includes(limit.model.toLowerCase())),
  )
  // Of two that are used up, the AI is held back until the later one starts over.
  low.sort((one, other) => one.left - other.left || (other.resetsAt ?? 0) - (one.resetsAt ?? 0))
  return low[0] ?? null
}

/** Whether the plan is used up, until a time that is known, and nothing is paid beside it. */
export function isUsedUp(quota: AiQuota | undefined, now: Date): boolean {
  return quota?.hasExtra === false && currentLimits(quota, now).some(({ model, left, resetsAt }) => model === null && left === 0 && resetsAt !== null)
}
