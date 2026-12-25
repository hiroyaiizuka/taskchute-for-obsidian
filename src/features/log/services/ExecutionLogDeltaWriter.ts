import { normalizePath } from 'obsidian'
import type { TaskChutePluginLike } from '@/types'
import type { TaskLogEntry } from '@/types/ExecutionLog'
import { DeviceIdentityService } from '@/services/DeviceIdentityService'
import { LOG_INBOX_FOLDER } from '../constants'
import { MonthSyncCoordinator } from './MonthSyncCoordinator'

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

/** New path of each renamed execution, for a save prepared before the rename that still has the old one. */
const renamedPaths = new WeakMap<TaskChutePluginLike, Map<string, string>>()

const executionKey = (dateKey: string, entry: TaskLogEntry, path?: string) => JSON.stringify([dateKey, entry.instanceId, path])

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

  async appendEntry(payload: ExecutionLogDeltaPayload): Promise<void> {
    await this.append(payload.monthKey, () => Promise.resolve([payload]))
  }

  /** Writes the rows of `load`, which runs under the inbox lock so that no save lands in between. Returns their number. */
  async append(monthKey: string, load: () => Promise<ExecutionLogDeltaPayload[]>, renamedFrom?: string): Promise<number> {
    // Taken together with the place in the queue, so that rows are written in the order of their times.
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
      return 0
    }

    const currentWrite = MonthSyncCoordinator.withInboxLock(monthKey, async () => {
      const payloads = await load()
      if (payloads.length === 0) return 0
      const deviceId = await this.deviceIdentity.getOrCreateDeviceId()
      const directory = await this.ensureDeviceInbox(deviceId)
      const deltaPath = normalizePath(`${directory}/${monthKey}.jsonl`)
      await this.ensureFileExists(deltaPath, adapter)

      const records = payloads.map((payload): ExecutionLogDeltaRecord => ({
        schemaVersion: DEFAULT_SCHEMA_VERSION,
        op: payload.operation ?? 'upsert',
        entryId: this.generateEntryId(deviceId),
        deviceId,
        monthKey,
        dateKey: payload.dateKey,
        recordedAt,
        payload: renamedFrom ? payload.entry : this.withRenamedPath(payload),
      }))

      const text = records.map(record => JSON.stringify(record) + '\n').join('')
      if (typeof adapter.append === 'function') {
        await adapter.append(deltaPath, text)
      } else {
        const existing = await adapter.read(deltaPath)
        await adapter.write(deltaPath, `${existing}${text}`)
      }
      for (const record of records) {
        // A rename of a pre-restore row is not a new completion.
        MonthSyncCoordinator.recordAppend(monthKey, JSON.stringify(record),
          renamedFrom ? saved => carriesLatestSave(record, saved) : undefined)
        if (renamedFrom) this.rememberRename(record.dateKey, record.payload as TaskLogEntry, renamedFrom)
      }
      return records.length
    })

    // Propagate error to caller while logging it
    try {
      return await currentWrite
    } catch (err) {
      console.error('[ExecutionLogDeltaWriter] Write failed', monthKey, err)
      throw err
    }
  }

  private rememberRename(dateKey: string, entry: TaskLogEntry, from: string): void {
    const paths = renamedPaths.get(this.plugin) ?? new Map<string, string>()
    renamedPaths.set(this.plugin, paths)
    paths.delete(executionKey(dateKey, entry, entry.taskPath))
    paths.set(executionKey(dateKey, entry, from), entry.taskPath ?? '')
  }

  private withRenamedPath({ dateKey, entry }: ExecutionLogDeltaPayload): ExecutionLogDeltaPayloadEntry {
    const saved = entry as TaskLogEntry
    const paths = renamedPaths.get(this.plugin)
    let renamed = saved.taskPath
    // Ends because each rename drops the key of its new path.
    for (let next = renamed; next; next = paths?.get(executionKey(dateKey, saved, next))) renamed = next
    // With no view open, a note gets its old name back without a rename in the log.
    return renamed !== saved.taskPath && !this.plugin.app.vault.getAbstractFileByPath(saved.taskPath ?? '') ? { ...entry, taskPath: renamed } : entry
  }

  private async ensureDeviceInbox(deviceId: string): Promise<string> {
    const base = this.plugin.pathManager.getLogDataPath()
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
