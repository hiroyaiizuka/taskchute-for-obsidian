import { isSafeAiModelId } from '@/features/ai-task/config/AiTaskAdvancedOptions'
import { isSkipPermissionsAllowedOnThisDevice, type DeviceLocalStorage } from '@/features/ai-task/services/AiSkipPermissionsConsent'
import { readJobHost, readJobPermission } from './botJobs'
import type { BotJobEffort, BotJobHost, BotJobKind, BotJobPermission } from './botTypes'

export const BOT_SKIP_CONSENT_STORAGE_KEY = 'taskchute-plus.bot-skip-consent.v1'

const VALID_EFFORTS: ReadonlySet<string> = new Set(['low', 'medium', 'high', 'xhigh', 'max', 'ultra'])

export interface BotSkipConsentTarget {
  id: string
  prompt: string
  kind?: BotJobKind
  aiHost?: BotJobHost | null
  aiModel?: string | null
  aiEffort?: BotJobEffort | 'automatic' | '' | null
  aiPermission?: BotJobPermission | null
}

/**
 * Records on this device that a person saved this exact AI-task schedule with
 * skip-permissions in the schedule editor. Editing the note outside the dialog
 * changes the stored JSON value and revokes consent until saved here again.
 */
export function allowSkipPermissions(app: DeviceLocalStorage, botId: string, job: BotSkipConsentTarget): void {
  if (!botId || !job.id) return
  const key = `${botId}:${job.id}`
  const host = readJobHost(job.aiHost)
  const shouldKeep =
    host !== null &&
    job.kind === 'ai-task' &&
    job.aiPermission === 'skip-permissions'
  try {
    const saved = readSavedConsents(app)
    if (shouldKeep) {
      saved[key] = fingerprintOf(host, job)
    } else {
      delete saved[key]
    }
    app.saveLocalStorage?.(BOT_SKIP_CONSENT_STORAGE_KEY, Object.keys(saved).length > 0 ? saved : null)
  } catch {
    // Best effort: without local storage the run falls back to auto mode.
  }
}

/** A schedule that no longer asks for it has to be allowed anew before it skips permissions again. */
export function forgetNarrowedJob(app: DeviceLocalStorage, botId: string, job: BotSkipConsentTarget): void {
  if (job.kind === 'ai-task' && job.aiPermission === 'skip-permissions') return
  try {
    if (`${botId}:${job.id}` in readSavedConsents(app)) allowSkipPermissions(app, botId, job)
  } catch {
    // Nothing is allowed while it cannot be read.
  }
}

/** Whether this device recorded skip-permissions consent for this exact schedule content. */
export function maySkipPermissions(app: DeviceLocalStorage, botId: string, job: BotSkipConsentTarget): boolean {
  if (!botId || !job.id) return false
  if (job.kind !== 'ai-task' || job.aiPermission !== 'skip-permissions') return false
  const host = readJobHost(job.aiHost)
  if (!host) return false
  try {
    const saved = readSavedConsents(app)
    return saved[`${botId}:${job.id}`] === fingerprintOf(host, job)
  } catch {
    return false
  }
}

/** The execution mode a scheduled AI task actually runs with on this device. */
export function effectiveJobPermission(
  app: DeviceLocalStorage,
  botId: string,
  job: BotSkipConsentTarget,
): BotJobPermission {
  const wanted = readJobPermission(job.aiPermission)
  if (wanted !== 'skip-permissions') return wanted
  return maySkipPermissions(app, botId, job) && isSkipPermissionsAllowedOnThisDevice(app)
    ? 'skip-permissions'
    : 'auto'
}

function fingerprintOf(host: BotJobHost, job: BotSkipConsentTarget): string {
  const rawModel = typeof job.aiModel === 'string' ? job.aiModel.trim() : ''
  const model = rawModel !== '' && isSafeAiModelId(rawModel) ? rawModel : ''
  const effort = model && typeof job.aiEffort === 'string' && VALID_EFFORTS.has(job.aiEffort) ? job.aiEffort : ''
  return JSON.stringify([host, model, effort, job.prompt.trim()])
}

function readSavedConsents(app: DeviceLocalStorage): Record<string, string> {
  const raw = app.loadLocalStorage?.(BOT_SKIP_CONSENT_STORAGE_KEY)
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === 'string') out[key] = value
  }
  return out
}
