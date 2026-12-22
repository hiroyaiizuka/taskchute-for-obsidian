import type { TaskInstance } from '@/types'

/**
 * LEV-500: the estimate a person typed for a task, in whole minutes.
 *
 * Kept in the task note's frontmatter as `estimatedMinutes`, the field the
 * Google Calendar export reads too, so an estimate entered here also sets the
 * length of an exported event, and a routine carries it to every day it appears.
 */
export const ESTIMATE_FIELD = 'estimatedMinutes'

/** The longest estimate accepted: a full day. */
export const MAX_ESTIMATE_MINUTES = 24 * 60

export function readEstimateMinutes(inst: Pick<TaskInstance, 'task'>): number | null {
  const fm = inst.task.frontmatter as Record<string, unknown> | undefined
  return normalizeEstimate(fm?.[ESTIMATE_FIELD])
}

export function normalizeEstimate(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.trim()) : NaN
  if (!Number.isFinite(n) || n <= 0) return null
  return Math.min(MAX_ESTIMATE_MINUTES, Math.round(n))
}

/**
 * What a person typed into the estimate box. Accepts `45`, `45m`, `1h30`,
 * `1:30` and `1h`, full-width too. An empty box clears the estimate (`0`); anything else
 * unreadable is `null`, and the box stays open.
 */
export function parseEstimateInput(raw: string): number | null {
  const s = raw.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, '').replace(/分/gu, 'm').replace(/時間/gu, 'h')
  if (s === '' || s === '0') return 0
  let m = /^(\d+):(\d{1,2})$/u.exec(s)
  if (m) return clamp(Number(m[1]) * 60 + Number(m[2]))
  m = /^(\d+)h(?:(\d+)m?)?$/u.exec(s)
  if (m) return clamp(Number(m[1]) * 60 + Number(m[2] ?? 0))
  m = /^(\d+)m?$/u.exec(s)
  if (m) return clamp(Number(m[1]))
  return null
}

function clamp(n: number): number | null {
  if (!Number.isFinite(n) || n <= 0) return null
  return Math.min(MAX_ESTIMATE_MINUTES, n)
}

/** `45` → `45m`, `90` → `1h30m` (both locales read these). */
export function formatEstimate(minutes: number): string {
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  if (h === 0) return `${m}m`
  return m === 0 ? `${h}h` : `${h}h${m}m`
}

export function formatClock(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}
