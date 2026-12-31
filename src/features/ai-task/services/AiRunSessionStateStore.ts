/**
 * Device-local persistence for the AI Runs workspace.
 *
 * Active terminal records retain only the authenticated broker session id
 * needed to rebuild their renderer-side handle. Process liveness, PID, and
 * transcript ownership are accepted only after the broker confirms them;
 * this store owns bounded serializable UI/replay state, never the process.
 */

import {
  AI_TASK_HOSTS,
  type AiRunHost,
  type Recovery,
  type Owner,
  type BeforeFirst,
  type CopyRename,
  type KeptCopy,
  type Waiting,
  type AiRunRecord,
  type AiRunStatus,
  type AiRunTurns,
  type AiStreamEvent,
} from '../types'
import { CHAT_THREADS_STORAGE_KEY, ChatThreadStore } from '../chat/ChatThreadStore'
import type { ChatDraft } from '../chat/ChatConversation'
import { EARLIER_RUN_ID_LIMIT, entriesForLastEvents } from './aiRunTurns'
import { CLI_ENDED_AT } from './cliExit'
import { stableTimeoutSource } from '@/utils/stableTimer'

export const AI_RUN_SESSION_STATE_STORAGE_KEY =
  'taskchute-plus.ai-run-session-state.v1'
export const AI_RUN_SESSION_STATE_VERSION = 1 as const
export const AI_RUN_SESSION_MAX_RUNS = 12
export const AI_RUN_SESSION_REPLAY_LIMIT = 128 * 1024
export const AI_RUN_SESSION_EVENT_LIMIT = 400
const EVENT_HEAD_LIMIT = 50
const EVENT_TAIL_LIMIT = AI_RUN_SESSION_EVENT_LIMIT - EVENT_HEAD_LIMIT - 1
export const AI_RUN_SESSION_EVENT_TEXT_LIMIT = 4 * 1024
/**
 * What a chat says is kept whole, as its log note is written from it when
 * Obsidian closed in between; up to this much of a run, newest first.
 */
export const AI_RUN_SESSION_CHAT_TEXT_LIMIT = 128 * 1024
export const AI_RUN_SESSION_SERIALIZED_LIMIT = 2_500_000
/** Shell tab names are short display strings (see ShellTitleTracker). */
export const AI_RUN_SESSION_TERMINAL_TITLE_LIMIT = 1024
export const AI_RUN_SESSION_SAVE_DELAY_MS = 300
/**
 * Lazy tier for terminal-output-driven saves. A busy TUI (spinner frames)
 * produces continuous PTY chunks; snapshotting every run each 300ms just to
 * capture replay churn is wasted main-thread work. Status changes keep the
 * prompt AI_RUN_SESSION_SAVE_DELAY_MS tier, and saveNow/flush still write the
 * complete latest state synchronously regardless of the scheduled tier.
 */
export const AI_RUN_SESSION_SAVE_IDLE_DELAY_MS = 5000

export interface Receipt {
  id: string
  attempt: number
}
export type LocalUser = { kind: 'user-text'; text: string; receipt?: Receipt }

export interface AiRunSessionSnapshot {
  receiptOwner?: Owner
  record: AiRunRecord
  terminalReplay?: string
  extraArgs: string[]
  /**
   * How many events at the end of `record.events` no log note has yet. Not in
   * what a release before LEV-562 saved.
   */
  unloggedEvents?: number
}

interface AiRunSessionState {
  version: typeof AI_RUN_SESSION_STATE_VERSION
  runs: AiRunSessionSnapshot[]
  /** Beside the runs: those of a chat that was stopped are of no run any more. */
  copies?: readonly KeptCopy[]
  renames?: readonly CopyRename[]
}

export interface AiRunSessionStorageBridge {
  loadLocalStorage(key: string): unknown
  saveLocalStorage(key: string, value: unknown): void
}

export interface AiRunSessionTimer {
  setTimeout(handler: () => void, timeoutMs: number): number
  clearTimeout(handle: number): void
  /** Clock for deadline comparison across save tiers; defaults to Date.now. */
  now?(): number
}

declare function require(moduleId: string): unknown

/** Chromium puts what was saved on the disk only seconds later, and up to a minute when it was saved often. */
function putOnDisk(): void {
  try {
    const { remote } = require('electron') as { remote?: { getCurrentWebContents?(): { session?: { flushStorageData?(): void } } } }
    remote?.getCurrentWebContents?.().session?.flushStorageData?.()
  } catch {
    // There is no Electron on a phone. It is on the disk later then.
  }
}

export interface AiRunSessionStateStoreOptions {
  putOnDisk?(): void
  timer?: AiRunSessionTimer
  saveDelayMs?: number
  log?(level: 'warn' | 'debug', ...args: unknown[]): void
}

export type AiRunSessionSnapshotSource =
  | AiRunSessionSnapshot[]
  | (() => AiRunSessionSnapshot[])

const ACTIVE_STATUSES: ReadonlySet<AiRunStatus> = new Set([
  'starting',
  'running',
  'stopping',
])

const VALID_STATUSES: ReadonlySet<AiRunStatus> = new Set([
  ...ACTIVE_STATUSES,
  'interrupted',
  'succeeded',
  'failed',
  'stopped',
])

const defaultTimer: AiRunSessionTimer = {
  ...stableTimeoutSource,
  now: () => Date.now(),
}

/** Shell sessions and every agent's runs are restored; anything else is dropped. */
function isRunHost(value: unknown): value is AiRunHost {
  return value === 'shell' || AI_TASK_HOSTS.some((host) => host === value)
}

function boundedString(value: unknown, maxLength = AI_RUN_SESSION_EVENT_TEXT_LIMIT): string | undefined {
  if (typeof value !== 'string') return undefined
  return value.length <= maxLength ? value : value.slice(value.length - maxLength)
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function finiteInteger(value: unknown): number | undefined {
  const number = finiteNumber(value)
  return number === undefined ? undefined : Math.trunc(number)
}

function cloneSmallJsonValue(value: unknown): unknown {
  if (value === undefined) return undefined
  try {
    const serialized = JSON.stringify(value)
    if (
      serialized === undefined ||
      serialized.length > AI_RUN_SESSION_EVENT_TEXT_LIMIT
    ) {
      return undefined
    }
    return JSON.parse(serialized) as unknown
  } catch {
    return undefined
  }
}

function normalizeEvent(value: unknown): AiStreamEvent | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const event = value as Record<string, unknown>
  switch (event.kind) {
    case 'init':
      return {
        kind: 'init',
        ...(boundedString(event.sessionId) !== undefined
          ? { sessionId: boundedString(event.sessionId) }
          : {}),
        ...(boundedString(event.model) !== undefined
          ? { model: boundedString(event.model) }
          : {}),
      }
    case 'assistant-text':
    case 'user-text':
    case 'stderr':
    case 'raw': {
      const text = boundedString(event.text)
      if (event.kind === 'user-text' && validReceipt(event.receipt) && text !== undefined) {
        const user: LocalUser = { kind: 'user-text', text, receipt: event.receipt }
        return user
      }
      return text === undefined ? null : { kind: event.kind, text, ...(event.kind === 'user-text' && event.request === true ? { request: true } : {}) }
    }
    case 'tool-use': {
      const toolName = boundedString(event.toolName, 512)
      if (toolName === undefined) return null
      const input = cloneSmallJsonValue(event.input)
      return {
        kind: 'tool-use',
        toolName,
        ...(input !== undefined ? { input } : {}),
      }
    }
    case 'tool-result': {
      const text = boundedString(event.text)
      return {
        kind: 'tool-result',
        ...(text !== undefined ? { text } : {}),
        ...(typeof event.isError === 'boolean' ? { isError: event.isError } : {}),
      }
    }
    case 'result': {
      const subtype = boundedString(event.subtype, 512)
      const text = boundedString(event.text)
      const totalCostUsd = finiteNumber(event.totalCostUsd)
      const numTurns = finiteInteger(event.numTurns)
      return {
        kind: 'result',
        isError: event.isError === true,
        ...(subtype !== undefined ? { subtype } : {}),
        ...(totalCostUsd !== undefined ? { totalCostUsd } : {}),
        ...(numTurns !== undefined ? { numTurns } : {}),
        ...(text !== undefined ? { text } : {}),
      }
    }
    case 'elision': {
      const omittedCount = finiteInteger(event.omittedCount)
      if (omittedCount === undefined || omittedCount < 1) return null
      return { kind: 'elision', omittedCount }
    }
    default:
      return null
  }
}

function normalizeEvents(value: unknown, isChat: boolean, requestHeld: boolean): AiStreamEvent[] {
  if (!Array.isArray(value)) return []
  const source: unknown[] = value
  const candidates = source.length <= AI_RUN_SESSION_EVENT_LIMIT
    ? source
    : [
        ...source.slice(0, EVENT_HEAD_LIMIT),
        {
          kind: 'elision',
          omittedCount: source.length - (AI_RUN_SESSION_EVENT_LIMIT - 1),
        },
        ...source.slice(-EVENT_TAIL_LIMIT),
      ]
  const normalized: AiStreamEvent[] = []
  for (const candidate of candidates) {
    const event = normalizeEvent(candidate)
    if (event) normalized.push(event)
  }
  return isChat ? withWholeTexts(normalized, candidates, requestHeld) : normalized
}

function withWholeTexts(events: readonly AiStreamEvent[], sources: readonly unknown[], requestHeld: boolean): AiStreamEvent[] {
  const texts = sources.flatMap((source) => {
    const { kind, text } = (source ?? {}) as { kind?: unknown; text?: unknown }
    return (kind === 'user-text' || kind === 'assistant-text') && typeof text === 'string' ? [text] : []
  })
  let left = AI_RUN_SESSION_CHAT_TEXT_LIMIT
  return events
    .reduceRight<AiStreamEvent[]>((kept, event) => {
      if (event.kind !== 'user-text' && event.kind !== 'assistant-text') return [...kept, event]
      const text = texts.pop() ?? event.text
      // The request that ■ held is still to be sent, as it is.
      const size = requestHeld && event.kind === 'user-text' && event.request ? text.length : Math.min(text.length, Math.max(left, AI_RUN_SESSION_EVENT_TEXT_LIMIT))
      left -= size
      return [...kept, { ...(size < text.length ? {} : event), kind: event.kind, text: size < text.length ? `${text.slice(0, size)}…` : text }]
    }, [])
    .reverse()
}

/** The count once normalizeEvents has shortened a list of `length` events. */
function normalizeUnloggedEvents(value: unknown, length: number): number | undefined {
  const count = finiteInteger(value)
  if (count === undefined || count < 0) return undefined
  return entriesForLastEvents(
    count,
    length > AI_RUN_SESSION_EVENT_LIMIT ? length - (AI_RUN_SESSION_EVENT_LIMIT - 1) : 0,
    EVENT_TAIL_LIMIT,
  )
}

function normalizeTurns(value: unknown): AiRunTurns | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const source = value as Record<string, unknown>
  const runId = boundedString(source.runId, 512)?.trim()
  const startedAt = finiteNumber(source.startedAt)
  if (!runId || startedAt === undefined) return undefined
  const earlierRunIds = (Array.isArray(source.earlierRunIds) ? source.earlierRunIds : [])
    .slice(0, EARLIER_RUN_ID_LIMIT)
    .map((id) => boundedString(id, 512))
    .filter((id): id is string => id !== undefined)
  const note = (source.lastNote ?? {}) as Record<string, unknown>
  const notePath = boundedString(note.path, 8 * 1024)
  const noteRunId = boundedString(note.runId, 512)
  const cli = (source.cli ?? {}) as Record<string, unknown>
  const version = boundedString(cli.version, 512)
  const totalCostUsd = finiteNumber(cli.totalCostUsd)
  return {
    runId,
    startedAt,
    earlierRunIds,
    ...(notePath !== undefined && noteRunId !== undefined
      ? { lastNote: { path: notePath, runId: noteRunId } }
      : {}),
    ...(version !== undefined || totalCostUsd !== undefined
      ? {
          cli: {
            ...(version !== undefined ? { version } : {}),
            ...(totalCostUsd !== undefined ? { totalCostUsd } : {}),
          },
        }
      : {}),
  }
}

/** Its images are too big to be kept here. */
function normalizeUndelivered(value: unknown): ChatDraft | undefined {
  const { text, attachments, hadImages } = (value ?? {}) as Partial<ChatDraft>
  const listed: ChatDraft['attachments'] = Array.isArray(attachments) ? attachments : []
  const notes = listed.filter((each) => each?.kind === 'note' && typeof each.path === 'string' && typeof each.name === 'string')
  return typeof text === 'string' && (text || notes.length > 0) ? { text, attachments: notes, hadImages: hadImages === true || listed.some((each) => each?.kind === 'image') || undefined } : undefined
}

function normalizeWaiting(value: unknown): Waiting[] | undefined {
  const rows = (Array.isArray(value) ? value : []).flatMap((row: Partial<Waiting> | null): Waiting[] => {
    const draft = normalizeUndelivered({ text: row?.text, attachments: row?.notes })
    if (!row || (!draft && row.hasImage !== true) || !present(row.id) || !positive(row.attempt)) return []
    const notes = draft?.attachments as Waiting['notes']
    return [{ id: row.id, attempt: row.attempt, text: draft?.text ?? '', evidence: row.evidence === 'unknown' ? 'unknown' : 'notDelivered', intent: 'stopped',
      ...(row.hasImage === true ? { hasImage: true } : {}), ...(notes?.length ? { notes } : {}), ...(row.shown === true ? { shown: true } : {}) }]
  })
  return rows.length ? rows : undefined
}

function normalizeRecord(value: unknown): AiRunRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const source = value as Record<string, unknown>
  const id = boundedString(source.id, 512)?.trim()
  const taskPath = boundedString(source.taskPath, 8 * 1024)
  const taskName = boundedString(source.taskName, 2 * 1024)
  const startedAt = finiteNumber(source.startedAt)
  const status = source.status as AiRunStatus
  const host = source.host
  const mode = source.mode
  if (
    !id ||
    taskPath === undefined ||
    taskName === undefined ||
    startedAt === undefined ||
    !VALID_STATUSES.has(status) ||
    !isRunHost(host) ||
    (mode !== 'chat' && mode !== 'terminal' && mode !== 'headless')
  ) {
    return null
  }

  const record: AiRunRecord = {
    id,
    taskPath,
    taskName,
    host,
    status,
    mode,
    startedAt,
    events: normalizeEvents(source.events, mode === 'chat', source.requestHeld === true),
  }

  const origin = source.origin as Partial<NonNullable<AiRunRecord['origin']>> | undefined
  if (mode === 'chat' && present(origin?.bot) && origin.bot.length <= 8192) {
    record.origin = { bot: origin.bot }
    const owner = origin.botOwner
    if (owner && present(owner.id) && owner.id.length <= 512 &&
        typeof owner.createdAt === 'string' && owner.createdAt.length <= 100) {
      record.origin.botOwner = { id: owner.id, createdAt: owner.createdAt }
    }
  }

  const assignString = (key: keyof AiRunRecord, maxLength = 8 * 1024): void => {
    const candidate = boundedString(source[key as string], maxLength)
    if (candidate !== undefined) {
      ;(record as unknown as Record<string, unknown>)[key as string] = candidate
    }
  }
  const assignNumber = (key: keyof AiRunRecord): void => {
    const candidate = finiteNumber(source[key as string])
    if (candidate !== undefined) {
      ;(record as unknown as Record<string, unknown>)[key as string] = candidate
    }
  }

  const turns = mode === 'headless' ? normalizeTurns(source.turns) : undefined
  if (turns) record.turns = turns
  record.undelivered = normalizeUndelivered(source.undelivered)
  record.waiting = normalizeWaiting(source.waiting)
  assignString('taskId')
  assignString('cwd')
  assignString('recipePath')
  assignString('recipeContentHash', 512)
  assignString('promptInstructionsNote')
  assignNumber('promptContextChars')
  if (typeof source.promptContextTruncated === 'boolean') {
    record.promptContextTruncated = source.promptContextTruncated
  }
  if (Array.isArray(source.promptGoalNotes)) {
    const notes = source.promptGoalNotes
      .slice(0, 8)
      .map((note) => boundedString(note, 8 * 1024))
      .filter((note): note is string => note !== undefined)
    if (notes.length > 0) record.promptGoalNotes = notes
  }
  assignString('parentRunId', 512)
  if (source.viewClosed === true) record.viewClosed = true
  if (source.requestHeld === true) record.requestHeld = true
  assignString('instanceId', 512)
  assignString('linkedInstanceId', 512)
  assignString('sessionId', 2 * 1024)
  const terminalSessionId = boundedString(source.terminalSessionId, 256)
  if (
    terminalSessionId === id &&
    /^[A-Za-z0-9._:-]{1,256}$/u.test(terminalSessionId)
  ) {
    record.terminalSessionId = terminalSessionId
  }
  assignString('logNotePath')
  assignString('errorMessage', 8 * 1024)
  if (source.endsWithProcess === true) {
    record.endsWithProcess = true
    assignNumber(CLI_ENDED_AT)
  }
  if (record.host === 'shell' && (source.labelSource === 'name' || source.labelSource === 'program')) {
    record.labelSource = source.labelSource
  }
  // What a shell session's tab says about the program running in it; an
  // ended session runs nothing, so only a live one keeps it.
  if (record.host === 'shell' && ACTIVE_STATUSES.has(record.status)) {
    assignString('terminalTitle', AI_RUN_SESSION_TERMINAL_TITLE_LIMIT)
    assignString('terminalLabel', AI_RUN_SESSION_TERMINAL_TITLE_LIMIT)
  }
  assignNumber('resumedAt')
  assignNumber('replyEndedAt')
  assignNumber('usedAt')
  assignNumber('endedAt')
  assignNumber('exitCode')
  assignNumber('cols')
  assignNumber('rows')
  assignNumber('omittedEventCount')
  if (source.exitCode === null) record.exitCode = null
  if (source.recipeVersion === 1 || source.recipeVersion === 2) {
    record.recipeVersion = source.recipeVersion
  }
  return record
}

function normalizeSnapshot(value: unknown): AiRunSessionSnapshot | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const source = value as Record<string, unknown>
  const record = normalizeRecord(source.record)
  // A stopped run is gone once its view closes, unless terminals opened
  // beside it keep it (viewClosed).
  if (!record || (record.status === 'stopped' && !record.viewClosed)) return null
  const { events } = source.record as { events?: unknown }
  const unloggedEvents = normalizeUnloggedEvents(
    source.unloggedEvents,
    Array.isArray(events) ? events.length : 0,
  )
  const terminalReplay = boundedString(
    source.terminalReplay,
    AI_RUN_SESSION_REPLAY_LIMIT,
  )
  const extraArgs = Array.isArray(source.extraArgs)
    ? source.extraArgs
        .slice(0, 64)
        .map((arg) => boundedString(arg, AI_RUN_SESSION_EVENT_TEXT_LIMIT))
        .filter((arg): arg is string => arg !== undefined)
    : []
  return {
    record,
    ...(validOwner(source.receiptOwner) ? { receiptOwner: source.receiptOwner } : {}),
    ...(terminalReplay !== undefined && terminalReplay.length > 0
      ? { terminalReplay }
      : {}),
    extraArgs,
    ...(unloggedEvents !== undefined ? { unloggedEvents } : {}),
  }
}

function isCriticalSnapshot(snapshot: AiRunSessionSnapshot): boolean {
  return ACTIVE_STATUSES.has(snapshot.record.status) || !!snapshot.record.waiting
}

function normalizeSnapshots(value: unknown): AiRunSessionSnapshot[] {
  if (!Array.isArray(value)) return []
  const critical: AiRunSessionSnapshot[] = []
  const history: AiRunSessionSnapshot[] = []
  const seen = new Set<string>()
  // Do not slice before normalization: a long-running task may be older than
  // many completed/shell history entries, and matters more than all of them.
  for (const candidate of value) {
    const snapshot = normalizeSnapshot(candidate)
    if (!snapshot || seen.has(snapshot.record.id)) continue
    seen.add(snapshot.record.id)
    if (isCriticalSnapshot(snapshot)) critical.push(snapshot)
    else history.push(snapshot)
  }
  const historySlots = Math.max(0, AI_RUN_SESSION_MAX_RUNS - critical.length)
  return [
    ...critical,
    ...(historySlots > 0 ? history.slice(-historySlots) : []),
  ]
}

function fitStateToSerializedLimit(
  snapshots: AiRunSessionSnapshot[],
  copies: readonly KeptCopy[],
  renames: readonly CopyRename[],
): AiRunSessionState {
  const state: AiRunSessionState = {
    version: AI_RUN_SESSION_STATE_VERSION,
    runs: normalizeSnapshots(snapshots),
    ...(copies.length ? { copies } : {}),
    ...(renames.length ? { renames } : {}),
  }
  // Capacity pressure evicts disposable finished history first. Active
  // records are never shifted out: a restart would lose their chats. Each
  // snapshot is serialized once and evictions adjust a running total, so
  // shedding N snapshots no longer re-stringifies the whole state N times.
  const wrapperLength = JSON.stringify({
    ...state,
    runs: [],
  }).length
  const snapshotLengths = state.runs.map(
    (snapshot) => JSON.stringify(snapshot).length,
  )
  let estimatedLength =
    wrapperLength +
    snapshotLengths.reduce((sum, length) => sum + length, 0) +
    Math.max(0, snapshotLengths.length - 1)
  while (estimatedLength > AI_RUN_SESSION_SERIALIZED_LIMIT) {
    const disposableIndex = state.runs.findIndex(
      (snapshot) => !isCriticalSnapshot(snapshot),
    )
    if (disposableIndex < 0) break
    state.runs.splice(disposableIndex, 1)
    const [evictedLength] = snapshotLengths.splice(disposableIndex, 1)
    estimatedLength -=
      (evictedLength ?? 0) + (snapshotLengths.length > 0 ? 1 : 0)
  }
  let serialized = JSON.stringify(state)
  // Correction loop for an estimate miss; the running total is exact for
  // plain JSON data, so this should never iterate.
  while (serialized.length > AI_RUN_SESSION_SERIALIZED_LIMIT) {
    const disposableIndex = state.runs.findIndex(
      (snapshot) => !isCriticalSnapshot(snapshot),
    )
    if (disposableIndex < 0) break
    state.runs.splice(disposableIndex, 1)
    serialized = JSON.stringify(state)
  }

  if (serialized.length > AI_RUN_SESSION_SERIALIZED_LIMIT) {
    // Keep process/task identity + marker, but shed replayable bulk from every
    // critical record. This preserves recovery correctness even when output
    // from multiple live CLIs exceeded the normal local-storage budget.
    for (const snapshot of state.runs) {
      snapshot.record.events = []
      snapshot.terminalReplay = undefined
      snapshot.extraArgs = []
    }
    serialized = JSON.stringify(state)
  }

  if (serialized.length > AI_RUN_SESSION_SERIALIZED_LIMIT) {
    // Last-resort metadata compaction. Fields required to identify and reset
    // the TaskChute instance remain exact; optional display/session metadata
    // is dropped. In realistic use this is far below the storage limit.
    for (const snapshot of state.runs) {
      const record = snapshot.record
      snapshot.record = {
        id: record.id,
        taskPath: record.taskPath,
        ...(record.taskId !== undefined ? { taskId: record.taskId } : {}),
        taskName: record.taskName,
        host: record.host,
        status: record.status,
        mode: record.mode,
        startedAt: record.startedAt,
        ...(record.instanceId ? { instanceId: record.instanceId } : {}),
        ...(record.undelivered ? { undelivered: record.undelivered } : {}),
        ...(record.waiting ? { waiting: record.waiting } : {}),
        ...(record.linkedInstanceId ? { linkedInstanceId: record.linkedInstanceId } : {}),
        ...(record.turns
          ? {
              turns: {
                runId: record.turns.runId,
                startedAt: record.turns.startedAt,
                earlierRunIds: [],
              },
            }
          : {}),
        events: [],
      }
    }
  }
  return state
}

const RECOVERY_KEY = 'taskchute-plus.ai-chat-recovery.v1'
/** What waited in chats that had no conversation of their AI yet. */
const INITIAL_KEY = RECOVERY_KEY + '.before'

function botStep(before: BeforeFirst, after: BeforeFirst): boolean {
  const { rows, revision } = before
  const next = after.rows
  if (before.draft !== after.draft) return JSON.stringify({ ...before, revision: revision + 1, draft: after.draft }) === JSON.stringify(after)
  if (JSON.stringify({ ...before, revision: revision + 1, rows: next }) !== JSON.stringify(after)) return false
  if (next.length + 1 === rows.length) {
    const index = rows.findIndex((row, i) => row.id !== next[i]?.id)
    return JSON.stringify(rows.filter((_, i) => i !== index)) === JSON.stringify(next)
  }
  // One more submission while a Bot is opening. Earlier rows cannot be rewritten.
  const added = next[rows.length]
  if (added) return next.length === rows.length + 1 && added.intent === 'closed' && added.attempt === 1 &&
    added.evidence === 'notDelivered' && JSON.stringify(rows) === JSON.stringify(next.slice(0, -1))
  let changes = 0
  for (const [i, row] of rows.entries()) {
    const changed = next[i]
    if (JSON.stringify(row) === JSON.stringify(changed)) continue
    if (!changed || ++changes > 1 || changed.attempt !== row.attempt + 1 ||
        changed.evidence !== 'unknown' || changed.intent !== 'unverified' ||
        JSON.stringify({ ...row, attempt: changed.attempt, evidence: changed.evidence, intent: changed.intent }) !== JSON.stringify(changed)) return false
  }
  return changes === 1 && rows.length === next.length
}

function plainInitial(e: BeforeFirst): boolean {
  return e.unissued === true && e.owner.surface === 'right' && !e.owner.bot && e.rows.some(r => r.hasImage === false)
}

function validTrial(e: BeforeFirst): boolean {
  const reserved = e.rows.filter(r => r.intent === 'unverified').length
  return plainInitial(e) && positive(e.revision) && reserved <= 1 &&
    (e.targetRun === undefined || (present(e.targetRun) && e.targetRun !== e.owner.runId && reserved === 1)) &&
    // One with an image is never sent from here, and holds up no other.
    e.rows.every(r => typeof r.hasImage === 'boolean' && (!r.hasImage || r.intent === 'closed') && (
      (r.evidence === 'notDelivered' && (r.intent === 'closed' ? r.attempt === 1 :
        r.intent === 'cancelled' && r.attempt >= 2)) ||
      (r.evidence === 'unknown' && r.intent === 'unverified' && r.attempt >= 2)))
}

function trialStep(previous: BeforeFirst, next?: BeforeFirst): boolean {
  if (!next) return !!previous.targetRun
  if (previous.targetRun) return false
  const pending = previous.rows.find(r => r.intent === 'unverified')
  const expected = { ...previous, revision: previous.revision + 1 }
  if (next.targetRun) {
    if (!pending) return false
    expected.targetRun = next.targetRun
  } else {
    const id = pending?.id ?? next.rows.find(r => r.intent === 'unverified')?.id
    if (!id) return false
    expected.rows = previous.rows.map(r => r.id !== id ? r : pending
      ? { ...r, evidence: 'notDelivered', intent: 'cancelled' }
      : { ...r, attempt: r.attempt + 1, evidence: 'unknown', intent: 'unverified' })
  }
  return JSON.stringify(expected) === JSON.stringify(next)
}

type Deleted = { runId: string; sessionId?: string; revision: number }
type LocalEntry = Recovery | Deleted
const present = (s: unknown): s is string => typeof s === 'string' && s.trim().length > 0
const positive = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0

function validReceipt(value: unknown): value is Receipt {
  return exact(value, ['id', 'attempt']) && present(value.id) && positive(value.attempt)
}

function validOwner(o: unknown): o is Owner {
  return exact(o, ['runId','tabId','host','surface','bot','project','sessionId','taskPath','taskId']) &&
    present(o.runId) && o.tabId === o.runId && AI_TASK_HOSTS.some(h => h === o.host) &&
    [o.bot,o.project,o.sessionId,o.taskPath,o.taskId].every(v => v === undefined || present(v)) &&
    !!o.taskPath === !!o.taskId && o.surface === (o.bot ? 'bot' : 'right')
}

function exact(value: unknown, names: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(k => names.includes(k))
}

function validEntry(entry: unknown): entry is LocalEntry {
  if (exact(entry, ['runId', 'sessionId', 'revision'])) return present(entry.runId) && positive(entry.revision) && entry.revision > 1 &&
    (entry.sessionId === undefined || present(entry.sessionId))
  if (!exact(entry, ['owner', 'revision', 'rows', 'draft', 'place', 'blank', 'draftHadAttachments']) || !positive(entry.revision) ||
      (entry.blank !== undefined && entry.blank !== true) ||
      (entry.draftHadAttachments !== undefined && (typeof entry.draftHadAttachments !== 'boolean' || !entry.draft)) ||
      (entry.draft !== undefined && typeof entry.draft !== 'string')) return false
  // An incomplete pair may still be read and preserved beside unrelated copies.
  if (entry.place !== undefined && (!exact(entry.place, ['folder', 'cwd']) ||
      Object.values(entry.place).some(v => typeof v !== 'string'))) return false
  const {owner, rows} = entry
  return validOwner(owner) && Array.isArray(rows) && rows.every((r: unknown) =>
    exact(r, ['id','text','attempt','evidence','intent','hasImage','taskPrompt','notes','unconfirmed','stopped']) &&
    [r.unconfirmed, r.stopped].every(v => v === undefined || v === true) &&
    (r.taskPrompt === undefined || (!!owner.taskPath && typeof r.taskPrompt === 'boolean')) &&
    (r.hasImage === undefined || typeof r.hasImage === 'boolean') &&
    (r.notes === undefined || (Array.isArray(r.notes) && r.notes.length > 0 && r.notes.every((n: unknown) => exact(n, ['kind','path','name','folder']) &&
      n.kind === 'note' && present(n.path) && typeof n.name === 'string' && (n.folder === undefined || n.folder === true)))) &&
    present(r.id) && positive(r.attempt) && (present(r.text) || (r.text === '' && (r.hasImage === true || !!r.notes || r.taskPrompt === true))) &&
    ['queued','unknown','notDelivered','authRefused'].some(v => v === r.evidence) &&
    ['closed','stopped','cancelled','unverified'].some(v => v === r.intent)) &&
    new Set(rows.map((r: {id:string}) => r.id)).size === rows.length
}

/** A chat gets a new number from its AI when the person signs in, and what waits in each of the two is of that one only. */
export function copyKey({ runId, sessionId }: { runId: string; sessionId?: string }): string {
  return JSON.stringify([runId, sessionId])
}

function entryKey(entry: LocalEntry): string {
  return copyKey('owner' in entry ? entry.owner : entry)
}

/**
 * Synchronous local-storage boundary with coalesced writes. Storage failures
 * are contained: the manager keeps its in-memory runs even when persistence
 * is temporarily unavailable or the device quota is exhausted.
 */
export class AiRunSessionStateStore {
  private readonly timer: AiRunSessionTimer
  private readonly saveDelayMs: number
  private pendingSource: AiRunSessionSnapshotSource | null = null
  private pendingTimer: number | null = null
  /** Absolute deadline of pendingTimer; only meaningful while it is armed. */
  private pendingDeadline = 0

  constructor(
    private readonly storage: AiRunSessionStorageBridge,
    private readonly options: AiRunSessionStateStoreOptions = {},
  ) {
    this.timer = options.timer ?? defaultTimer
    this.saveDelayMs = Number.isFinite(options.saveDelayMs)
      ? Math.max(0, Math.round(options.saveDelayMs ?? AI_RUN_SESSION_SAVE_DELAY_MS))
      : AI_RUN_SESSION_SAVE_DELAY_MS
  }

  private recoveryEntries(): LocalEntry[] | undefined {
    const raw = this.storage.loadLocalStorage(RECOVERY_KEY)
    if (raw == null) return []
    if (!Array.isArray(raw) || !raw.every(validEntry) || new Set(raw.map(entryKey)).size !== raw.length) return
    return JSON.parse(JSON.stringify(raw)) as LocalEntry[]
  }

  readClosed(): LocalEntry[] | undefined {
    try {
      return this.recoveryEntries()
    } catch {
      return undefined
    }
  }

  writeClosed(value: Recovery | Deleted): 'saved' | 'unsaved' | 'unavailable' {
    let entries: LocalEntry[] | undefined
    try {
      entries = this.recoveryEntries()
    } catch {
      return 'unavailable'
    }
    if (!entries || !validEntry(value) || ('owner' in value && value.place &&
        (!value.owner.sessionId || !present(value.place.folder) || !present(value.place.cwd)))) return 'unavailable'
    const index = entries.findIndex(e => entryKey(e) === entryKey(value))
    const prev = entries[index]
    if (prev && value.revision === 1 && JSON.stringify(prev) === JSON.stringify(value)) return 'saved'
    if (prev && (value.revision !== prev.revision + 1 || (!('owner' in prev) && !('owner' in value)) ||
        ('owner' in prev && 'owner' in value && (JSON.stringify(prev.owner) !== JSON.stringify(value.owner) ||
          (prev.draft && value.draft && prev.draftHadAttachments !== value.draftHadAttachments && !value.draftHadAttachments) ||
          (prev.place && (prev.place.folder !== value.place?.folder || prev.place.cwd !== value.place.cwd)))))) return 'unavailable'
    if (!prev && (!('owner' in value) || value.revision !== 1)) return 'unavailable'
    const before = JSON.stringify(entries)
    entries[index < 0 ? entries.length : index] = value
    try {
      const written = JSON.stringify(entries)
      if (JSON.stringify(this.recoveryEntries()) !== before) return 'unavailable'
      this.storage.saveLocalStorage(RECOVERY_KEY, JSON.parse(written))
      return JSON.stringify(this.recoveryEntries()) === written ? 'saved' : 'unsaved'
    } catch {
      return 'unsaved'
    }
  }

  /** A note was renamed: what is kept of its chats goes with it. */
  moveCopies(move: <T extends Recovery | BeforeFirst>(copy: T) => T): false | void {
    const closed = this.readClosed() ?? []
    const first = this.readBeforeFirst() ?? []
    const next = closed.map(e => 'owner' in e ? move(e) : e)
    let isMoved = true
    try {
      if (JSON.stringify(next) !== JSON.stringify(closed)) this.storage.saveLocalStorage(RECOVERY_KEY, next)
    } catch { isMoved = false }
    if (JSON.stringify(first.map(move)) !== JSON.stringify(first) && this.writeInitial(first, first.map(move)) !== 'saved') isMoved = false
    return isMoved ? undefined : false
  }

  private validInitial(raw: unknown): raw is BeforeFirst[] {
      return Array.isArray(raw) && raw.every((e: BeforeFirst) =>
        exact(e, ['owner','revision','rows','botId','botCreatedAt','draft','unissued','targetRun','cwd']) &&
        (e.cwd === undefined || present(e.cwd)) &&
        (e.draft === undefined || typeof e.draft === 'string') &&
        (e.botCreatedAt === undefined || (!!e.owner?.bot && present(e.botCreatedAt))) &&
        exact(e.owner,['runId','tabId','host','surface','project','bot','sessionId','taskPath','taskId']) &&
        (!e.owner.taskPath || (e.unissued && !e.owner.bot && e.owner.surface === 'right')) &&
        present(e.owner.tabId) && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(e.owner.tabId) && e.owner.tabId !== e.owner.runId &&
        (e.unissued === true ? e.owner.sessionId === undefined : e.unissued === undefined && present(e.owner.sessionId)) &&
        (e.owner.bot ? present(e.botId) : e.botId === undefined) &&
        validEntry({ revision:1, owner:{ ...e.owner, tabId:e.owner.runId }, rows:e.rows }) &&
        (e.owner.surface === 'bot' && e.unissued ?
          positive(e.revision) && !e.targetRun && (!!e.rows.length || !!e.draft) &&
          e.rows.every(r => typeof r.hasImage === 'boolean' && (r.evidence === 'unknown' ||
            (r.evidence === 'notDelivered' && !r.unconfirmed && r.intent !== 'unverified'))) :
        e.rows.length && (plainInitial(e) ? validTrial(e) :
        (e.targetRun === undefined || (e.revision === 3 && present(e.targetRun))) &&
        (e.revision === 1 || (e.unissued && (e.revision === 2 || (e.revision === 3 && e.targetRun)))) &&
        e.rows.filter(r=>r.intent==='unverified').length === (e.revision === 1 ? 0 : 1) &&
        e.rows.every(r => typeof r.hasImage === 'boolean' && (
          (r.evidence === 'notDelivered' && r.intent === 'closed' && r.attempt === 1) ||
          (!r.hasImage && r.evidence === 'unknown' && r.intent === 'unverified' && r.attempt === 2))))))
  }

  readBeforeFirst(): BeforeFirst[] | undefined {
    try {
      const all = this.storage.loadLocalStorage(INITIAL_KEY) ?? []
      if (!this.validInitial(all) ||
          new Set(all.map(e => e.owner.runId)).size !== all.length ||
          new Set(all.map(e => e.owner.tabId)).size !== all.length) return
      return JSON.parse(JSON.stringify(all)) as BeforeFirst[]
    } catch { return }
  }

  isTrialBeforeFirst(value: BeforeFirst): boolean {
    return plainInitial(value) && this.readBeforeFirst()?.some(e => JSON.stringify(e) === JSON.stringify(value)) === true
  }

  private writeInitial(before: BeforeFirst[], entries: BeforeFirst[]) {
    try {
      const written = JSON.stringify(entries)
      if (JSON.stringify(this.readBeforeFirst()) !== JSON.stringify(before)) return 'unavailable'
      this.storage.saveLocalStorage(INITIAL_KEY, JSON.parse(written))
      return JSON.stringify(this.readBeforeFirst()) === written ? 'saved' : 'unsaved'
    } catch { return 'unsaved' }
  }

  saveBeforeFirst(entry: BeforeFirst): 'saved' | 'unsaved' | 'unavailable' {
    const before = this.readBeforeFirst()
    if (!before || !this.validInitial([entry])) return 'unavailable'
    const conflict = before.find(e =>
      e.owner.runId === entry.owner.runId || e.owner.tabId === entry.owner.tabId)
    if (conflict) return JSON.stringify(conflict) === JSON.stringify(entry) ? 'saved' : 'unavailable'
    if (entry.revision !== 1 || (entry.owner.surface !== 'bot' && entry.rows.some(r => r.intent !== 'closed'))) return 'unavailable'
    return this.writeInitial(before, [...before, entry])
  }

  // Only the manager still holding the original reservation can settle an unlinked attempt.
  private readonly reservations = new WeakMap<BeforeFirst, { snapshot: string; cancelling: boolean }>()

  changeBeforeFirst(previous: BeforeFirst, next?: BeforeFirst): boolean {
    const snapshot = JSON.stringify(previous)
    const active = this.reservations.get(previous)
    if (active) {
      if (active.snapshot !== snapshot || !next || !this.validInitial([next]) || !trialStep(previous, next)) return false
      // Commit the choice before storage access. A failed cancellation cannot revive a late link.
      if (!next.targetRun) active.cancelling = true
      else if (active.cancelling) return false
    }
    const before = this.readBeforeFirst()
    if (!before) return false
    const index = before.findIndex(e => JSON.stringify(e) === snapshot)
    if (index < 0 || (next && (next.revision !== previous.revision + 1 ||
        JSON.stringify(next.owner) !== JSON.stringify(previous.owner)))) return false
    if (next && previous.owner.surface === 'bot' && !botStep(previous, next)) return false
    const pending = !previous.targetRun && previous.rows.some(r => r.intent === 'unverified')
    const plain = plainInitial(previous)
    const after = before.slice()
    after.splice(index, 1, ...(next ? [next] : []))
    if (!this.validInitial(after)) return false
    if (plain && !active && (pending || !trialStep(previous, next))) return false
    if (this.writeInitial(before, after) !== 'saved') return false
    if (plain) {
      this.reservations.delete(previous)
      if (next && !next.targetRun && next.rows.some(r => r.intent === 'unverified')) {
        this.reservations.set(next, { snapshot: JSON.stringify(next), cancelling: false })
      }
    }
    return true
  }

  absentThread(owner: Owner): boolean {
    try {
      const value = this.storage.loadLocalStorage(CHAT_THREADS_STORAGE_KEY) as {version?:number;threads?:unknown[]} | null
      return value == null || (value.version === 1 && Array.isArray(value.threads) &&
        value.threads.every(t => !!t && typeof t === 'object' && 'host' in t && 'sessionId' in t && 'id' in t &&
          t.id !== owner.runId && (t.host !== owner.host || t.sessionId !== owner.sessionId)))
    } catch { return false }
  }

  matchesRun(record: AiRunRecord): boolean {
    // Fresh read without moving this writer's conflict-detection baseline.
    const matches = new AiRunSessionStateStore(this.storage).load().filter(s => s.record.id === record.id)
    const saved = matches[0]?.record
    return matches.length === 1 && !!saved && saved.host === record.host && saved.mode === record.mode &&
      saved.status === record.status && saved.sessionId === record.sessionId && saved.taskPath === record.taskPath &&
      saved.taskId === record.taskId && saved.startedAt === record.startedAt && !saved.viewClosed
  }

  matchesThread(owner: Owner): boolean {
    if (!owner.sessionId) return false
    const t = new ChatThreadStore(this.storage).find(owner.host, owner.sessionId)
    return !!t && t.id === owner.runId && t.task === owner.taskPath &&
      t.project === owner.project && t.bot === owner.bot
  }

  // An output claim is a veto, never permission to erase a body or to infer a reply.
  canOfferRetry(owner: Owner, row: Receipt): boolean {
    if (!this.matchesThread(owner)) return false
    const same = (r: Receipt) => r.id === row.id && r.attempt === row.attempt
    try {
      for (const sink of ['log', 'learn']) {
        const claim = this.storage.loadLocalStorage(RECOVERY_KEY + '.' + sink + '.' + owner.runId)
        if (claim == null) continue
        if (!exact(claim, ['state','receipts']) || (claim.state !== 'pending' && claim.state !== 'done') ||
            !Array.isArray(claim.receipts) || !claim.receipts.every(validReceipt) || claim.receipts.some(same)) return false
      }
      const reader = new AiRunSessionStateStore(this.storage)
      const runs = reader.load()
      return !reader.unreadable && !runs.some(({ record, receiptOwner }) =>
        record.id === owner.runId && record.host === owner.host && record.sessionId === owner.sessionId &&
        receiptOwner?.runId === owner.runId && receiptOwner.sessionId === owner.sessionId &&
        receiptOwner.host === owner.host && receiptOwner.project === owner.project && receiptOwner.bot === owner.bot &&
        receiptOwner.taskId === owner.taskId && receiptOwner.taskPath === owner.taskPath &&
        record.events.some(event => {
          const receipt = event.kind === 'user-text' && (event as LocalUser).receipt
          return receipt && same(receipt)
        }))
    } catch { return false }
  }

  // A crash after claiming a batch leaves it pending, never an automatic retry.
  claimOutput(owner: Owner, sink: 'log' | 'learn', receipts: readonly Receipt[]): (() => boolean) | undefined {
    if (!validOwner(owner) || !this.matchesThread(owner) || !receipts.length ||
        !receipts.every(validReceipt) || new Set(receipts.map(r => r.id)).size !== receipts.length) return
    const key = RECOVERY_KEY + '.' + sink + '.' + owner.runId
    const read = () => this.storage.loadLocalStorage(key)
    try {
      const previous = read()
      if (previous != null) {
        if (sink !== 'learn' || !exact(previous, ['state','receipts']) || previous.state !== 'done' ||
            !Array.isArray(previous.receipts) || !previous.receipts.every(validReceipt) ||
            previous.receipts.some(old => receipts.some(r => r.id === old.id))) return
        receipts = [...previous.receipts, ...receipts]
      }
      const pending = { receipts, state: 'pending' }
      const owns = () => JSON.stringify(read()) === JSON.stringify(pending)
      if (JSON.stringify(read()) !== JSON.stringify(previous)) return
      this.storage.saveLocalStorage(key, pending)
      if (!owns()) return
      return () => {
        try {
          if (!owns() || !this.matchesThread(owner)) return false
          const done = { receipts, state: 'done' }
          this.storage.saveLocalStorage(key, done)
          return JSON.stringify(read()) === JSON.stringify(done)
        } catch { return false }
      }
    } catch { return }
  }

  private unreadable = false
  private lastState?: string
  private lastKept = ''
  private diskTimer?: number
  /** Saved with the runs, and read with them. */
  copies: readonly KeptCopy[] = []
  renames: readonly CopyRename[] = []

  load(): AiRunSessionSnapshot[] {
    try {
      const value = this.storage.loadLocalStorage(AI_RUN_SESSION_STATE_STORAGE_KEY)
      this.unreadable = value != null
      this.lastState = JSON.stringify(value ?? null)
      if (!value || typeof value !== 'object' || Array.isArray(value)) return []
      const state = value as { version?: unknown; runs?: unknown; copies?: unknown; renames?: unknown }
      if (state.version !== AI_RUN_SESSION_STATE_VERSION || !Array.isArray(state.runs)) return []
      const runs = normalizeSnapshots(state.runs)
      this.copies = (Array.isArray(state.copies) ? state.copies as KeptCopy[] : []).filter(each =>
        present(each?.runId) && !!each.copy?.owner && Array.isArray(each.copy.rows))
      this.renames = (Array.isArray(state.renames) ? state.renames as CopyRename[] : []).filter(each =>
        present(each?.from) && present(each.to) && Array.isArray(each.runIds))
      this.unreadable = false
      return runs
    } catch (error) {
      this.unreadable = true
      this.options.log?.('warn', '[AiRunSessionStateStore] Failed to load state', error)
      return []
    }
  }

  /**
   * Coalesce a save. `delayMs` selects the tier (default
   * AI_RUN_SESSION_SAVE_DELAY_MS; pass AI_RUN_SESSION_SAVE_IDLE_DELAY_MS for
   * output-driven churn) with MIN-DEADLINE-WINS semantics: an earlier
   * request's armed deadline is never extended, and a later request with an
   * earlier deadline re-arms the timer sooner. The latest source always wins
   * regardless of which tier armed the timer.
   */
  scheduleSave(source: AiRunSessionSnapshotSource, delayMs?: number): void {
    // Keep a lazy provider when the caller's snapshot includes a large xterm
    // replay. Repeated PTY chunks then replace one cheap closure instead of
    // joining/cloning the whole buffer before the throttle window expires.
    this.pendingSource = source
    const delay =
      delayMs !== undefined && Number.isFinite(delayMs)
        ? Math.max(0, Math.round(delayMs))
        : this.saveDelayMs
    const deadline = this.now() + delay
    if (this.pendingTimer !== null) {
      if (deadline >= this.pendingDeadline) return
      try {
        this.timer.clearTimeout(this.pendingTimer)
      } catch {
        // Re-armed below; a late duplicate fire flushes an empty queue.
      }
      this.pendingTimer = null
    }
    try {
      this.pendingDeadline = deadline
      this.pendingTimer = this.timer.setTimeout(() => {
        this.pendingTimer = null
        this.flush()
      }, delay)
    } catch (error) {
      this.options.log?.('warn', '[AiRunSessionStateStore] Save timer failed', error)
      this.saveSourceNow(source)
    }
  }

  /** Whether it is on this device now. */
  saveNow(snapshots: AiRunSessionSnapshot[]): boolean {
    if (this.pendingTimer !== null) {
      try {
        this.timer.clearTimeout(this.pendingTimer)
      } catch {
        // The current snapshot is still written below.
      }
      this.pendingTimer = null
    }
    this.pendingSource = null
    try {
      if (this.unreadable) {
        this.options.log?.('warn', '[AiRunSessionStateStore] Write skipped after a failed read')
        return false
      }
      if (this.lastState !== undefined) {
        const current = this.storage.loadLocalStorage(AI_RUN_SESSION_STATE_STORAGE_KEY)
        if (JSON.stringify(current ?? null) !== this.lastState) {
          this.options.log?.('warn', '[AiRunSessionStateStore] Write skipped after another writer changed the state')
          return false
        }
      }
      const next = fitStateToSerializedLimit(snapshots, this.copies, this.renames)
      this.storage.saveLocalStorage(AI_RUN_SESSION_STATE_STORAGE_KEY, next)
      const written = JSON.stringify(next)
      if (this.lastState !== undefined) this.lastState = written
      const kept = JSON.stringify([next.copies, next.runs.map(({ record }) => record.waiting)])
      if (kept !== this.lastKept && /"(id|runId)"/.test(kept + this.lastKept)) this.putOnDiskSoon()
      this.lastKept = kept
      // What the person wrote is only said to be kept once it was read back.
      return !(next.copies || next.runs.some(({ record }) => record.waiting)) ||
        JSON.stringify(this.storage.loadLocalStorage(AI_RUN_SESSION_STATE_STORAGE_KEY)) === written
    } catch (error) {
      this.options.log?.('warn', '[AiRunSessionStateStore] Failed to save state', error)
      return false
    }
  }

  /**
   * Obsidian may be ended by force: a message that its AI got must not come back as one it did not.
   * What goes from here to a box or a copy is saved there in the same moment, so all of it is put down after that.
   */
  private putOnDiskSoon(): void {
    this.diskTimer ??= this.timer.setTimeout(() => {
      this.diskTimer = undefined
      ;(this.options.putOnDisk ?? putOnDisk)()
    }, 0)
  }

  flush(): void {
    if (this.pendingTimer !== null) {
      try {
        this.timer.clearTimeout(this.pendingTimer)
      } catch {
        // The pending snapshot is still written below.
      }
      this.pendingTimer = null
    }
    const source = this.pendingSource
    this.pendingSource = null
    if (source) this.saveSourceNow(source)
  }

  private now(): number {
    return this.timer.now?.() ?? Date.now()
  }

  private saveSourceNow(source: AiRunSessionSnapshotSource): void {
    try {
      const snapshots = typeof source === 'function' ? source() : source
      this.saveNow(snapshots)
    } catch (error) {
      this.options.log?.(
        'warn',
        '[AiRunSessionStateStore] Failed to create state snapshot',
        error,
      )
    }
  }
}

export function wasActiveBeforeRestore(status: AiRunStatus): boolean {
  return ACTIVE_STATUSES.has(status)
}
