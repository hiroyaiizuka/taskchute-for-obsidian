import type { TaskLogEntry, TaskLogSnapshot } from '@/types/ExecutionLog';
import type { ExecutionLogDeltaRecord } from './ExecutionLogDeltaWriter';

export interface EntryOrderKey {
  recordedAt: string;
  deviceId: string;
  entryId: string;
}

export interface IdentityOperationState extends EntryOrderKey {
  op: 'upsert' | 'delete';
}

export interface MonthSnapshotSource {
  monthKey: string;
  snapshot: TaskLogSnapshot;
  hasMetaInRaw: boolean;
}

export interface DeltaFileSource {
  filePath: string;
  monthKey: string;
  deviceId: string;
  isArchived: boolean;
  records: ExecutionLogDeltaRecord[];
}

export interface EffectiveRenameTarget {
  dateKey: string;
  entry: TaskLogEntry;
}

interface EffectiveEntryState {
  alive: boolean;
  dateKey: string;
  entry: TaskLogEntry | null;
  order: EntryOrderKey;
}

interface PendingDeltaItem {
  record: ExecutionLogDeltaRecord;
  payload: TaskLogEntry;
  key: string;
  order: IdentityOperationState;
  seq: number;
}

function normalizeInstanceId(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function buildExecutionEntryKey(dateKey: string, entry: TaskLogEntry): string {
  const instanceId = normalizeInstanceId(entry.instanceId);
  if (instanceId) {
    return `${dateKey}::instance::${instanceId}`;
  }
  const taskId = typeof entry.taskId === 'string' ? entry.taskId.trim() : '';
  const startTime = typeof entry.startTime === 'string' ? entry.startTime : '';
  const stopTime = typeof entry.stopTime === 'string' ? entry.stopTime : '';
  const recordedAt = typeof entry.recordedAt === 'string' ? entry.recordedAt : '';
  if (taskId && (startTime || stopTime || recordedAt)) {
    return `${dateKey}::task::${taskId}::${startTime}::${stopTime}::${recordedAt}`;
  }
  const title = typeof entry.taskTitle === 'string' ? entry.taskTitle : '';
  if (title) {
    return `${dateKey}::title::${title}`;
  }
  return `${dateKey}::payload::${JSON.stringify(entry)}`;
}

function compareEntryOrder(a: EntryOrderKey, b: EntryOrderKey): number {
  if (a.recordedAt !== b.recordedAt) {
    return a.recordedAt < b.recordedAt ? -1 : 1;
  }
  if (a.deviceId !== b.deviceId) {
    return a.deviceId < b.deviceId ? -1 : 1;
  }
  if (a.entryId !== b.entryId) {
    return a.entryId < b.entryId ? -1 : 1;
  }
  return 0;
}

function compareIdentityOperationOrder(
  a: IdentityOperationState,
  b: IdentityOperationState,
): number {
  const order = compareEntryOrder(a, b);
  if (order !== 0) {
    return order;
  }
  if (a.op === b.op) {
    return 0;
  }
  // Same tie-breaking as LogReconciler: delete beats upsert to prevent resurrection.
  return a.op === 'delete' ? 1 : -1;
}

function orderKeyFromSnapshotEntry(entry: TaskLogEntry): EntryOrderKey {
  return {
    recordedAt: typeof entry.recordedAt === 'string' ? entry.recordedAt : '',
    deviceId: typeof entry.deviceId === 'string' ? entry.deviceId : '',
    entryId: typeof entry.entryId === 'string' ? entry.entryId : '',
  };
}

function operationStateFromRecord(record: ExecutionLogDeltaRecord): IdentityOperationState {
  return {
    op: record.op === 'delete' ? 'delete' : 'upsert',
    recordedAt: typeof record.recordedAt === 'string' ? record.recordedAt : '',
    deviceId: typeof record.deviceId === 'string' ? record.deviceId : '',
    entryId: typeof record.entryId === 'string' ? record.entryId : '',
  };
}

export function parseDeltaFilePath(filePath: string): {
  monthKey: string;
  deviceId: string;
  isArchived: boolean;
} {
  const segments = filePath.replace(/\\/g, '/').split('/');
  const fileName = segments[segments.length - 1] ?? '';
  const deviceId = segments.length >= 2 ? (segments[segments.length - 2] ?? '') : '';
  const isArchived = fileName.endsWith('.archived.jsonl');
  const monthKey = isArchived
    ? fileName.replace(/\.archived\.jsonl$/, '')
    : fileName.replace(/\.jsonl$/, '');
  return { monthKey, deviceId, isArchived };
}

export function resolveEffectiveRenameTargetsForMonth(
  snapshotSource: MonthSnapshotSource | undefined,
  deltaFiles: DeltaFileSource[],
  normalizedOld: string,
): EffectiveRenameTarget[] {
  const effectiveMap = new Map<string, EffectiveEntryState>();

  if (snapshotSource) {
    for (const [dateKey, entries] of Object.entries(snapshotSource.snapshot.taskExecutions)) {
      if (!dateKey || !Array.isArray(entries) || entries.length === 0) {
        continue;
      }
      for (const entry of entries) {
        if (!entry || typeof entry !== 'object') {
          continue;
        }
        const key = buildExecutionEntryKey(dateKey, entry);
        const order = orderKeyFromSnapshotEntry(entry);
        const existing = effectiveMap.get(key);
        if (!existing || compareEntryOrder(order, existing.order) >= 0) {
          effectiveMap.set(key, {
            alive: true,
            dateKey,
            entry: { ...entry },
            order,
          });
        }
      }
    }
  }

  const devicesWithNormalDelta = new Set<string>();
  for (const file of deltaFiles) {
    if (!file.isArchived) {
      devicesWithNormalDelta.add(file.deviceId);
    }
  }

  const latestIdentityOps = new Map<string, IdentityOperationState>();
  const latestProcessedUpsertOrder = new Map<string, EntryOrderKey>();
  const pendingRecords: PendingDeltaItem[] = [];
  let seq = 0;

  for (const file of deltaFiles) {
    if (file.isArchived && snapshotSource && devicesWithNormalDelta.has(file.deviceId)) {
      // Archived file is superseded when snapshot and a normal delta exist for the same device.
      continue;
    }

    let startIndex = 0;
    if (!file.isArchived && snapshotSource) {
      const meta = snapshotSource.snapshot.meta;
      const storedCursor =
        meta?.processedCursor && typeof meta.processedCursor[file.deviceId] === 'number'
          ? meta.processedCursor[file.deviceId]
          : undefined;
      const currentRevision =
        snapshotSource.hasMetaInRaw && typeof meta?.revision === 'number'
          ? meta.revision
          : undefined;
      const storedRevision = meta?.cursorSnapshotRevision?.[file.deviceId];
      // Keep storedCursor when CSR is unset (freshly built month or post-legacy migration); only replay on explicit mismatch.
      const hasExplicitRevisionMismatch =
        storedRevision !== undefined &&
        currentRevision !== undefined &&
        storedRevision !== currentRevision;

      if (
        storedCursor === undefined ||
        storedCursor > file.records.length ||
        hasExplicitRevisionMismatch
      ) {
        startIndex = 0;
      } else {
        startIndex = Math.max(0, storedCursor);
      }
    }

    for (let i = 0; i < file.records.length; i += 1) {
      const record = file.records[i];
      if (!record || typeof record !== 'object') {
        continue;
      }
      const op = record.op ?? 'upsert';
      if (op !== 'upsert' && op !== 'delete') {
        continue;
      }
      if (!record.dateKey || typeof record.dateKey !== 'string') {
        continue;
      }
      const rawPayload = record.payload;
      if (!rawPayload || typeof rawPayload !== 'object') {
        continue;
      }
      const payload = rawPayload as TaskLogEntry;
      if (op === 'delete' && !normalizeInstanceId(payload.instanceId)) {
        continue;
      }

      const key = buildExecutionEntryKey(record.dateKey, payload);
      const order = operationStateFromRecord(record);

      const currentLatest = latestIdentityOps.get(key);
      if (!currentLatest || compareIdentityOperationOrder(order, currentLatest) > 0) {
        latestIdentityOps.set(key, order);
      }

      if (i < startIndex) {
        if (op === 'upsert') {
          const currentProcessed = latestProcessedUpsertOrder.get(key);
          if (!currentProcessed || compareEntryOrder(order, currentProcessed) > 0) {
            latestProcessedUpsertOrder.set(key, order);
          }
        }
        continue;
      }

      pendingRecords.push({
        record,
        payload,
        key,
        order,
        seq,
      });
      seq += 1;
    }
  }

  // Upgrade snapshot entry order from already-processed deltas so older synced deltas
  // cannot revert entries whose snapshot payload retained an earlier recordedAt.
  for (const [key, processedOrder] of latestProcessedUpsertOrder.entries()) {
    const existing = effectiveMap.get(key);
    if (existing && existing.alive && compareEntryOrder(processedOrder, existing.order) > 0) {
      existing.order = processedOrder;
    }
  }

  pendingRecords.sort((a, b) => {
    const orderCmp = compareIdentityOperationOrder(a.order, b.order);
    if (orderCmp !== 0) {
      return orderCmp;
    }
    return a.seq - b.seq;
  });

  for (const item of pendingRecords) {
    const { record, payload, key, order } = item;
    const latestOp = latestIdentityOps.get(key);

    if (order.op === 'delete') {
      const existing = effectiveMap.get(key);
      if (!existing || compareEntryOrder(order, existing.order) >= 0) {
        effectiveMap.set(key, {
          alive: false,
          dateKey: record.dateKey,
          entry: null,
          order,
        });
      }
      continue;
    }

    if (
      latestOp &&
      latestOp.op === 'delete' &&
      compareIdentityOperationOrder(order, latestOp) < 0
    ) {
      continue;
    }

    const existing = effectiveMap.get(key);
    if (!existing) {
      effectiveMap.set(key, {
        alive: true,
        dateKey: record.dateKey,
        entry: { ...payload },
        order,
      });
      continue;
    }

    const cmp = compareEntryOrder(order, existing.order);
    if (cmp < 0) {
      continue;
    }
    if (!existing.alive) {
      if (cmp === 0) {
        continue;
      }
      effectiveMap.set(key, {
        alive: true,
        dateKey: record.dateKey,
        entry: { ...payload },
        order,
      });
      continue;
    }

    effectiveMap.set(key, {
      alive: true,
      dateKey: record.dateKey,
      entry: {
        ...existing.entry,
        ...payload,
      },
      order,
    });
  }

  const targets: EffectiveRenameTarget[] = [];
  for (const state of effectiveMap.values()) {
    if (!state.alive || !state.entry) {
      continue;
    }
    if (state.entry.taskPath !== normalizedOld) {
      continue;
    }
    targets.push({
      dateKey: state.dateKey,
      entry: state.entry,
    });
  }
  return targets;
}
