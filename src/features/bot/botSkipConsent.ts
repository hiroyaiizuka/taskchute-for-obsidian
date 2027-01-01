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
 * changes the digest and revokes the consent until saved here again.
 */
export function allowSkipPermissions(app: DeviceLocalStorage, botId: string, job: BotSkipConsentTarget): void {
  if (!botId || !job.id) return
  const key = `${botId}:${job.id}`
  const host = readJobHost(job.aiHost)
  const shouldKeep =
    host !== null &&
    (job.kind === undefined || job.kind === 'ai-task') &&
    (job.aiPermission === undefined || job.aiPermission === 'skip-permissions')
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

/** Whether this device recorded skip-permissions consent for this exact schedule content. */
export function maySkipPermissions(app: DeviceLocalStorage, botId: string, job: BotSkipConsentTarget): boolean {
  if (!botId || !job.id) return false
  if (job.kind !== undefined && job.kind !== 'ai-task') return false
  if (job.aiPermission !== undefined && job.aiPermission !== 'skip-permissions') return false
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
  return sha256Hex(JSON.stringify([host, model, effort, job.prompt.trim()]))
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

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits))
}

export function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input)
  const bitLength = bytes.length * 8
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64
  const padded = new Uint8Array(paddedLength)
  padded.set(bytes)
  padded[bytes.length] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x1_0000_0000), false)
  view.setUint32(paddedLength - 4, bitLength >>> 0, false)

  let h0 = 0x6a09e667
  let h1 = 0xbb67ae85
  let h2 = 0x3c6ef372
  let h3 = 0xa54ff53a
  let h4 = 0x510e527f
  let h5 = 0x9b05688c
  let h6 = 0x1f83d9ab
  let h7 = 0x5be0cd19
  const w = new Uint32Array(64)

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4, false)
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
    }
    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    let f = h5
    let g = h6
    let h = h7
    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (S0 + maj) >>> 0
      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }
    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7].map((word) => word.toString(16).padStart(8, '0')).join('')
}
