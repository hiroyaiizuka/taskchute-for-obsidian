import { normalizePath, type TFile } from 'obsidian'
import type { TaskChutePluginLike } from '@/types'
import type { TaskLogEntry } from '@/types/ExecutionLog'
import { DeviceIdentityService } from '@/services/DeviceIdentityService'
import { LOG_INBOX_FOLDER } from '../constants'
import { MonthSyncCoordinator } from './MonthSyncCoordinator'

/** A single accepted stop keeps its destination across plugin disposal. */
export interface StopDestination {
  base: string
  isCurrent: () => boolean
  startedFile?: TFile
  /** The row had a project, and its note no longer does. */
  unlinked?: boolean
}

export type ExecutionLogDeltaOperation = 'upsert' | 'delete' | 'summary'

export interface ExecutionLogDeltaSummaryPayload {
  summary: {
    totalTasks: number
  }
}

export type ExecutionLogDeltaPayloadEntry = TaskLogEntry | ExecutionLogDeltaSummaryPayload

export interface ExecutionLogDeltaRecord {
  schemaVersion: number
  op: ExecutionLogDeltaOperation
  entryId: string
  deviceId: string
  monthKey: string
  dateKey: string
  recordedAt: string
  payload: ExecutionLogDeltaPayloadEntry
}

export interface ExecutionLogDeltaPayload {
  monthKey: string
  dateKey: string
  entry: ExecutionLogDeltaPayloadEntry
  operation?: ExecutionLogDeltaOperation
}

const DEFAULT_SCHEMA_VERSION = 1

/**
 * Whether a rename read the latest of the `saved` rows of its execution. A rename
 * that missed it would put the older comment back.
 */
function carriesLatestSave({ dateKey, payload }: ExecutionLogDeltaRecord, saved: ReadonlySet<string>): boolean {
  const renamed = payload as TaskLogEntry
  const latest = [...saved].map(line => JSON.parse(line) as ExecutionLogDeltaRecord & { payload: TaskLogEntry })
    .filter(row => row.dateKey === dateKey && !!row.payload.instanceId && row.payload.instanceId === renamed.instanceId)
    .pop()
  if (latest?.op !== 'upsert') return false
  return Object.entries(latest.payload).every(([field, value]) =>
    field === 'taskPath' || field === 'deviceId' || JSON.stringify(renamed[field]) === JSON.stringify(value))
}

export class ExecutionLogDeltaWriter {
  constructor(
    private readonly plugin: TaskChutePluginLike,
    private readonly deviceIdentity: DeviceIdentityService,
  ) {}

  async appendEntry(payload: ExecutionLogDeltaPayload, source: 'edit' | 'rename' = 'edit', stop?: StopDestination): Promise<void> {
    const recordedAt = new Date().toISOString()
    const adapter = this.plugin.app.vault.adapter as
      | ({ append?: (path: string, data: string) => Promise<void> } & {
          read(path: string): Promise<string>
          write(path: string, data: string): Promise<void>
          exists?(path: string): Promise<boolean>
        })
      | undefined

    if (!adapter) {
      console.warn('[ExecutionLogDeltaWriter] Vault adapter unavailable; skip delta append')
      return
    }

    const deviceId = await this.deviceIdentity.getOrCreateDeviceId()
    if (stop && !stop.isCurrent()) throw new Error('Stop destination changed')
    const directory = await this.ensureDeviceInbox(deviceId, stop?.base)
    const deltaPath = normalizePath(`${directory}/${payload.monthKey}.jsonl`)

    const currentWrite = MonthSyncCoordinator.withInboxLock(payload.monthKey, async () => {
      if (stop && !stop.isCurrent()) throw new Error('Stop destination changed')
      await this.ensureFileExists(deltaPath, adapter)

      const record: ExecutionLogDeltaRecord = {
        schemaVersion: DEFAULT_SCHEMA_VERSION,
        op: payload.operation ?? 'upsert',
        entryId: this.generateEntryId(deviceId),
        deviceId,
        monthKey: payload.monthKey,
        dateKey: payload.dateKey,
        recordedAt,
        payload: { ...payload.entry },
      }

      if (stop && !stop.isCurrent()) throw new Error('Stop destination changed')
      const line = JSON.stringify(record)
      if (typeof adapter.append === 'function') {
        await adapter.append(deltaPath, line + '\n')
      } else {
        const existing = await adapter.read(deltaPath)
        await adapter.write(deltaPath, `${existing}${line}\n`)
      }
      // A rename of a pre-restore row is not a new completion.
      MonthSyncCoordinator.recordAppend(payload.monthKey, line,
        source === 'rename' ? saved => carriesLatestSave(record, saved) : undefined)
    })

    // Propagate error to caller while logging it
    try {
      await currentWrite
    } catch (err) {
      console.error('[ExecutionLogDeltaWriter] Write failed', deltaPath, err)
      throw err
    }
  }

  private async ensureDeviceInbox(deviceId: string, acceptedBase?: string): Promise<string> {
    const base = acceptedBase ?? (this.plugin.pathManager.requireGroupFolderPath
      ? await this.plugin.pathManager.requireGroupFolderPath('log')
      : this.plugin.pathManager.getLogDataPath())
    await this.plugin.pathManager.ensureFolderExists(base)

    const inboxPath = normalizePath(`${base}/${LOG_INBOX_FOLDER}`)
    await this.plugin.pathManager.ensureFolderExists(inboxPath)

    const devicePath = normalizePath(`${inboxPath}/${deviceId}`)
    await this.plugin.pathManager.ensureFolderExists(devicePath)

    return devicePath
  }

  private async ensureFileExists(
    path: string,
    adapter: {
      exists?(path: string): Promise<boolean>
      read?(path: string): Promise<string>
      write(path: string, data: string): Promise<void>
    },
  ): Promise<void> {
    // 1. Use exists() if available
    if (typeof adapter.exists === 'function') {
      const exists = await adapter.exists(path)
      if (exists) {
        return
      }
    } else if (typeof adapter.read === 'function') {
      // 2. Fall back to read() for existence check when exists() is unavailable
      // This prevents overwriting existing files with empty content
      try {
        await adapter.read(path)
        return // File exists
      } catch {
        // File does not exist - proceed to create
      }
    }

    // 3. Create file only if it doesn't exist
    try {
      await adapter.write(path, '')
    } catch (e) {
      // Ignore error if file was created by another concurrent operation
      console.warn('[ExecutionLogDeltaWriter] ensureFileExists write failed (may be concurrent)', path, e)
    }
  }

  private generateEntryId(deviceId: string): string {
    const timePart = Date.now().toString(36)
    const randomPart = Math.random().toString(36).slice(2, 10)
    return `${deviceId}:${timePart}:${randomPart}`
  }
}
