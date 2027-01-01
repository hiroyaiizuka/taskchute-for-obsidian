/**
 * AI Task - which lines of a Claude Code session are its conversation
 *
 * The lines form a tree by `parentUuid`: a message sent again after a rewind
 * leaves the old branch in the file. The conversation is the branch of the
 * newest line, continued before each compaction. Of the calls of one reply
 * only the last is on that branch; the others are found by the reply's
 * message id. Verified on claude-agent-acp 0.119.0.
 *
 * A name that is not known leaves `GAP_ROW` where it may have said something.
 * A tree that is not whole throws: what was taken back, or said elsewhere, is
 * never shown as part of this conversation.
 */

import { mayHoldWords, unknownForm } from './conversationRecords'
import { isRecord, type JsonRecord } from './jsonLines'

/** Lines that are never part of the conversation. */
const QUIET_ROWS = new Set([
  'agent-name', 'ai-title', 'api-request', 'api-request-blob', 'api-request-route', 'api-request-shape',
  'artifact-autoreact-ledger', 'artifact-comment-monitor', 'atis-latch', 'attribution-snapshot', 'call-started',
  'content-replacement', 'cost-state', 'custom-title', 'data-flow-incomplete', 'data-flow-records', 'denial-counts',
  'derived-from', 'ended-by-model', 'file-history-delta', 'file-history-snapshot', 'frame-link', 'isolation-latch',
  'last-prompt', 'mode', 'permission-mode', 'pr-link',
  'queue-operation', 'relocated', 'session-owner', 'summary', 'tag', 'tools-used', 'worktree-state',
])

/** What Claude Code tells the model beside the conversation. */
const QUIET_ATTACHMENTS = new Set<unknown>([
  'agent_listing_delta', 'already_read_file', 'auto_mode', 'auto_mode_exit', 'auto_mode_rules',
  'batching_reminder_sent', 'command_permissions', 'compact_file_reference', 'credential_org',
  'critical_system_reminder', 'date', 'date_change', 'deferred_tools_delta', 'deferred_tools_record', 'diagnostics',
  'dynamic_skill', 'edited_text_file', 'environment', 'file', 'hook_additional_context', 'hook_blocking_error',
  'hook_cancelled', 'hook_non_blocking_error', 'hook_stopped_continuation', 'hook_success', 'instructions',
  'invoked_skills', 'language', 'mcp_instructions_delta', 'model', 'nested_memory', 'opened_file_in_ide',
  'pdf_reference', 'plan_file_reference', 'plan_mode', 'plan_mode_exit', 'plan_mode_reentry', 'prompt_snapshot',
  'read_truncation_notice', 'relevant_memories', 'remote_session_change', 'sandbox_instructions',
  'selected_lines_in_ide', 'session_context', 'silent_turn_reminder', 'skill_listing', 'skill_mention',
  'task_reminder', 'task_status', 'thinking_drop', 'thinking_stripped', 'todo_reminder', 'total_tokens_reminder',
  'ultra_effort_enter', 'ultra_effort_exit',
])

const QUIET_SYSTEM = new Set<unknown>([
  'api_error', 'away_summary', 'bridge_status', 'compact_boundary', 'informational', 'local_command',
  'model_refusal_fallback', 'permission_retry', 'stop_hook_summary', 'subagent_file_changes', 'turn_duration',
])

export type ClaudeRow = JsonRecord & { type: string; uuid: string }

/** In the place of a line that may have said something. */
export const GAP_ROW: ClaudeRow = { type: 'gap', uuid: '' }

function blocksIn(content: unknown): JsonRecord[] | undefined {
  if (typeof content === 'string') return [{ type: 'text', text: content }]
  return Array.isArray(content) && content.every(isRecord) ? content : undefined
}

export function claudeBlocks(row: JsonRecord): JsonRecord[] {
  const message = row['message']
  return blocksIn(isRecord(message) ? message['content'] : undefined) ?? unknownForm('message')
}

export function isSpeech(row: JsonRecord): boolean {
  return row['type'] === 'user' || row['type'] === 'assistant'
}

function isOfOtherAgent(row: JsonRecord): boolean {
  return row['isSidechain'] === true || Boolean(row['teamName'])
}

/** Whether it is known by its name that a line of the tree says nothing. */
function isQuiet({ type, subtype, attachment }: ClaudeRow): boolean {
  if (type === 'attachment') return isRecord(attachment) && QUIET_ATTACHMENTS.has(attachment['type'])
  return type === 'progress' || (type === 'system' && QUIET_SYSTEM.has(subtype))
}

/** The lines that are part of the tree, and whether one beside it may have said something. */
function treeRows(lines: readonly JsonRecord[]): { rows: ClaudeRow[]; isMissing: boolean } {
  let isMissing = false
  const rows = lines.filter((row): row is ClaudeRow => {
    const { type, uuid } = row
    if (typeof type !== 'string') return unknownForm('type')
    if (QUIET_ROWS.has(type)) return false
    if (typeof uuid === 'string') return true
    if (isSpeech(row)) return unknownForm('uuid')
    if (type !== 'progress' && (mayHoldWords(row) || mayHoldWords(row['attachment']))) isMissing = true
    return false
  })
  if (new Set(rows.map((row) => row.uuid)).size !== rows.length) unknownForm('uuid')
  return { rows, isMissing }
}

function idsIn(row: JsonRecord, type: 'tool_use' | 'tool_result'): unknown[] {
  const { message } = row
  if (!isSpeech(row) || !isRecord(message)) return []
  const key = type === 'tool_use' ? 'id' : 'tool_use_id'
  return (blocksIn(message['content']) ?? []).filter((block) => block['type'] === type).map((block) => block[key])
}

function replyId(row: JsonRecord | undefined): string | undefined {
  const message = row?.['type'] === 'assistant' ? row['message'] : undefined
  const id = isRecord(message) ? message['id'] : undefined
  return typeof id === 'string' ? id : undefined
}

function byTime(a: JsonRecord, b: JsonRecord): number {
  return String(a['timestamp']).localeCompare(String(b['timestamp']))
}

/** The lines of the conversation, oldest first. */
export function activeClaudeRows(lines: readonly JsonRecord[]): ClaudeRow[] {
  const { rows, isMissing } = treeRows(lines)
  const own = rows.filter((row) => !isOfOtherAgent(row) && row.type !== 'progress')
  const newest = own.filter(isSpeech).pop()
  if (!newest) return own.some((row) => !isQuiet(row) && mayHoldWords(wordsIn(row))) || isMissing ? [GAP_ROW] : []

  const parentOf = parentFinder(rows)
  const parents = new Set(own.map((row) => row['parentUuid']))
  let end = own.filter((row) => !parents.has(row.uuid)).pop()
  while (end && !isSpeech(end)) end = parentOf(end)
  if (!end || answersEarlierTurn(end, parentOf(end), own)) return unknownForm('end')

  const branch: ClaudeRow[] = []
  const taken = new Set<string>()
  for (let row: ClaudeRow | undefined = end; row; row = parentOf(row)) {
    if (taken.has(row.uuid) || isOfOtherAgent(row)) unknownForm('parentUuid')
    if (row.type === 'system' && row['subtype'] === 'compact_boundary') {
      const next = branch.filter(isSpeech).pop()
      if (next?.['isCompactSummary'] !== true) unknownForm('compact_boundary')
    }
    taken.add(row.uuid)
    branch.push(row)
  }
  // Lines that name one before them that is not in the file.
  const cuts = new Set(branch.reverse().filter((row, index) =>
    (typeof row['parentUuid'] === 'string' && row['parentUuid'] !== branch[index - 1]?.uuid) || (index === 0 && row['subtype'] === 'compact_boundary')))
  const whole = withParallelCalls(branch, own, taken)
  // Something newer than the branch: the end is not where it was looked for.
  if (!taken.has(newest.uuid)) unknownForm('branch')
  // Something taken back before a cut: what it goes on from is not certain.
  const isWhole = (cut: ClaudeRow) => own.slice(0, own.indexOf(cut)).every((row) => !isSpeech(row) || taken.has(row.uuid))
  if (![...cuts].every(isWhole)) unknownForm('parentUuid')

  const shown = withWhatWasSent([...whole.flatMap((row) => (cuts.has(row) ? [GAP_ROW, row] : [row])), ...behind(end, own)])
  return isMissing ? [...shown, GAP_ROW] : shown
}

/** The lines after a message at the end of a branch that are not messages themselves. */
function behind(message: ClaudeRow, own: readonly ClaudeRow[]): ClaudeRow[] {
  const reached = new Set<unknown>([message.uuid])
  return own.filter((row) => !isSpeech(row) && reached.has(row['parentUuid']) && reached.add(row.uuid))
}

/** What a line that is no message holds its words in. */
function wordsIn(row: ClaudeRow): JsonRecord {
  const { attachment } = row
  return isRecord(attachment) ? attachment : row
}

/** Only the messages: what was sent while the agent worked is one where it was sent, and a line that may say something a gap. */
function withWhatWasSent(rows: readonly ClaudeRow[]): ClaudeRow[] {
  const known = new Set<unknown>(rows.filter(isSpeech).map((row) => row.uuid))
  return rows.flatMap((row, index) => {
    // Calls the desktop app runs itself: which of them show depends on more than the line.
    if (isSpeech(row)) return row['isVirtual'] === true || row['hostHiddenToolUseIds'] || row['ranByToolUseId'] ? [GAP_ROW] : [row]
    if (row === GAP_ROW) return [row]
    const words = wordsIn(row)
    const isSent = words['type'] === 'queued_command'
    if (isQuiet(row) || !(isSent || mayHoldWords(words))) return []
    const origin = isRecord(words['origin']) ? words['origin']['kind'] : undefined
    const content = words['prompt']
    if (isSent) {
      if (words['isMeta'] === true || words['commandMode'] === 'task-notification' || origin === 'task-notification') return []
      const ids = [words['source_uuid'], words['delivery_id']].filter((id) => typeof id === 'string')
      if (ids.some((id) => known.has(id))) return []
      for (const id of ids) known.add(id)
    }
    if (isSaidNext(words, rows.slice(index + 1))) return []
    const isOfUser = isSent && words['commandMode'] === 'prompt' && origin === 'human' && !words['forwardedIntent']
    return [isOfUser && blocksIn(content) ? { type: 'user', uuid: row.uuid, isSent, message: { role: 'user', content } } : GAP_ROW]
  })
}

/** Whether the messages before the next reply say the same. */
function isSaidNext(words: JsonRecord, next: readonly ClaudeRow[]): boolean {
  const textsIn = (content: unknown) =>
    (blocksIn(content) ?? []).flatMap(({ text }) => (typeof text === 'string' && text.trim() !== '' ? [text.trim()] : []))
  const reply = next.findIndex((row) => row.type === 'assistant')
  const said = new Set((reply < 0 ? next : next.slice(0, reply))
    .flatMap(({ type, message }) => (type === 'user' && isRecord(message) ? textsIn(message['content']) : [])))
  return [words['prompt'], words['content']].map(textsIn).some((texts) => texts.length > 0 && texts.every((text) => said.has(text)))
}

function parentFinder(rows: readonly ClaudeRow[]): (row: ClaudeRow) => ClaudeRow | undefined {
  const places = new Map<unknown, number>(rows.map((row, index) => [row.uuid, index]))
  const start = rows.findIndex((row) => isSpeech(row) && !isOfOtherAgent(row))
  return (row) => {
    const missing = (what: string) => {
      const place = places.get(row.uuid) ?? 0
      // Nothing was said before it in the file: it is where the conversation begins.
      if (place <= start) return undefined
      // Not the user but Claude Code goes on after it was cut off: from where it was.
      if (row['isMeta'] !== true || typeof row['parentUuid'] !== 'string') return unknownForm(what)
      return rows.slice(0, place).filter((other) => !isOfOtherAgent(other) && other.type !== 'progress').pop()
    }
    const parent = row['parentUuid']
    if (typeof parent === 'string') return rows[places.get(parent) ?? -1] ?? missing('parentUuid')
    if (row['subtype'] !== 'compact_boundary') return undefined
    const before = places.get(row['logicalParentUuid'])
    if (before !== undefined) return rows[before]
    const metadata = row['compactMetadata']
    const kept = isRecord(metadata) ? metadata['preservedSegment'] : undefined
    const tail = places.get(isRecord(kept) ? kept['tailUuid'] : undefined)
    return tail !== undefined && tail < (places.get(row.uuid) ?? 0) ? rows[tail] : missing('compact_boundary')
  }
}

/** Whether `row` is the result of a call that something newer was said after. */
function answersEarlierTurn(row: ClaudeRow, call: ClaudeRow | undefined, own: readonly ClaudeRow[]): boolean {
  if (!call || idsIn(row, 'tool_result').length === 0) return false
  return own
    .slice(own.indexOf(call) + 1, own.indexOf(row))
    .some((other) =>
      other.type === 'user'
        ? idsIn(other, 'tool_result').length === 0
        : other.type === 'assistant' && replyId(other) !== replyId(call))
}

/** Puts the calls of a reply that are not on the branch, and their results, after the reply's last line on it. */
function withParallelCalls(branch: readonly ClaudeRow[], own: readonly ClaudeRow[], taken: Set<string>): ClaudeRow[] {
  const replies = new Map<string, ClaudeRow[]>()
  const results = new Map<unknown, ClaudeRow>()
  for (const row of own) {
    const id = replyId(row)
    if (id !== undefined) replies.set(id, [...(replies.get(id) ?? []), row])
    for (const call of idsIn(row, 'tool_result')) {
      if (results.has(call)) unknownForm('tool_result')
      results.set(call, row)
    }
  }
  const last = new Map(branch.map((row) => [replyId(row), row]))
  return branch.flatMap((row) => {
    const id = replyId(row)
    if (id === undefined || last.get(id) !== row) return [row]
    const parts = replies.get(id) ?? []
    const calls = parts.filter((part) => !taken.has(part.uuid)).sort(byTime)
    for (const call of calls) taken.add(call.uuid)
    const answers: ClaudeRow[] = []
    for (const call of parts.flatMap((part) => idsIn(part, 'tool_use'))) {
      const answer = results.get(call)
      if (!answer || taken.has(answer.uuid)) continue
      taken.add(answer.uuid)
      answers.push(answer)
    }
    return [row, ...calls, ...answers.sort(byTime).flatMap((answer) => [answer, ...behind(answer, own)])]
  })
}
