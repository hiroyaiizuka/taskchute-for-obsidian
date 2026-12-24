/**
 * AI Task - which lines of a Claude Code session are its conversation
 *
 * The lines form a tree by `parentUuid`: a message sent again after a rewind
 * leaves the old branch in the file. The conversation is the branch of the
 * newest line, continued before each compaction. Of the calls of one reply
 * only the last is on that branch; the others are found by the reply's
 * message id. Verified on claude-agent-acp 0.119.0.
 */

import { unknownForm } from './conversationRecords'
import { isRecord, type JsonRecord } from './jsonLines'

/** Lines that are never part of the conversation. */
const QUIET_ROWS = new Set([
  'agent-name', 'ai-title', 'api-request', 'api-request-blob', 'api-request-route', 'api-request-shape', 'atis-latch',
  'attribution-snapshot', 'call-started', 'content-replacement', 'cost-state', 'custom-title', 'ended-by-model',
  'file-history-delta', 'file-history-snapshot', 'isolation-latch', 'last-prompt', 'mode', 'permission-mode', 'pr-link',
  'queue-operation', 'relocated', 'session-owner', 'summary', 'tag', 'tools-used', 'worktree-state',
])

/** What Claude Code tells the model beside the conversation. */
const QUIET_ATTACHMENTS = new Set<unknown>([
  'agent_listing_delta', 'already_read_file', 'auto_mode', 'auto_mode_exit', 'command_permissions',
  'compact_file_reference', 'critical_system_reminder', 'date', 'date_change', 'deferred_tools_delta',
  'deferred_tools_record', 'diagnostics', 'dynamic_skill', 'edited_text_file', 'environment', 'file',
  'hook_additional_context', 'hook_blocking_error', 'hook_non_blocking_error', 'hook_stopped_continuation',
  'hook_success', 'invoked_skills', 'mcp_instructions_delta', 'model', 'nested_memory', 'opened_file_in_ide',
  'plan_file_reference', 'plan_mode', 'plan_mode_exit', 'plan_mode_reentry', 'prompt_snapshot', 'relevant_memories',
  'remote_session_change', 'selected_lines_in_ide', 'session_context', 'skill_listing', 'task_reminder',
  'todo_reminder', 'ultra_effort_enter', 'ultra_effort_exit',
])

const QUIET_SYSTEM = new Set<unknown>([
  'api_error', 'away_summary', 'bridge_status', 'compact_boundary', 'informational', 'local_command',
  'model_refusal_fallback', 'permission_retry', 'stop_hook_summary', 'subagent_file_changes', 'turn_duration',
])

export type ClaudeRow = JsonRecord & { type: string; uuid: string }

export function claudeBlocks(row: JsonRecord): JsonRecord[] {
  const message = row['message']
  const content = isRecord(message) ? message['content'] : undefined
  if (typeof content === 'string') return [{ type: 'text', text: content }]
  return Array.isArray(content) && content.every(isRecord) ? content : unknownForm('message')
}

export function isSpeech(row: JsonRecord): boolean {
  return row['type'] === 'user' || row['type'] === 'assistant'
}

function isOfOtherAgent(row: JsonRecord): boolean {
  return row['isSidechain'] === true || Boolean(row['teamName'])
}

function isQuiet(row: JsonRecord): boolean {
  const type = row['type']
  if (typeof type !== 'string') return unknownForm('type')
  const { attachment } = row
  switch (type) {
    case 'user':
    case 'assistant':
      return false
    case 'attachment':
      return isRecord(attachment) && QUIET_ATTACHMENTS.has(attachment['type']) ? false : unknownForm('attachment')
    case 'system':
      return QUIET_SYSTEM.has(row['subtype']) ? false : unknownForm('system')
    case 'progress':
      return row['uuid'] === undefined
    default:
      return QUIET_ROWS.has(type) || unknownForm(type)
  }
}

/** The lines that are part of the tree. */
function treeRows(lines: readonly JsonRecord[]): ClaudeRow[] {
  const rows = lines.filter((row): row is ClaudeRow => {
    if (isQuiet(row)) return false
    // Calls the desktop app runs itself: which of them show depends on more than the line.
    if (row['isVirtual'] === true || row['hostHiddenToolUseIds'] || row['ranByToolUseId']) unknownForm('virtual line')
    return typeof row['uuid'] === 'string' || unknownForm('uuid')
  })
  if (new Set(rows.map((row) => row.uuid)).size !== rows.length) unknownForm('uuid')
  return rows
}

function idsIn(row: JsonRecord, type: 'tool_use' | 'tool_result'): unknown[] {
  if (!isSpeech(row)) return []
  const key = type === 'tool_use' ? 'id' : 'tool_use_id'
  return claudeBlocks(row).filter((block) => block['type'] === type).map((block) => block[key])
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
  const rows = treeRows(lines)
  const own = rows.filter((row) => !isOfOtherAgent(row) && row.type !== 'progress')
  const newest = own.filter(isSpeech).pop()
  if (!newest) return []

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
  const whole = withParallelCalls(branch.reverse(), own, taken)
  // Something newer than the branch: the end is not where it was looked for.
  return taken.has(newest.uuid) ? whole : unknownForm('branch')
}

function parentFinder(rows: readonly ClaudeRow[]): (row: ClaudeRow) => ClaudeRow | undefined {
  const places = new Map<unknown, number>(rows.map((row, index) => [row.uuid, index]))
  return (row) => {
    const parent = row['parentUuid']
    if (typeof parent === 'string') return rows[places.get(parent) ?? unknownForm('parentUuid')]
    if (row['subtype'] !== 'compact_boundary') return undefined
    const before = places.get(row['logicalParentUuid'])
    if (before !== undefined) return rows[before]
    const metadata = row['compactMetadata']
    const kept = isRecord(metadata) ? metadata['preservedSegment'] : undefined
    const tail = places.get(isRecord(kept) ? kept['tailUuid'] : undefined)
    return tail !== undefined && tail < (places.get(row.uuid) ?? 0) ? rows[tail] : unknownForm('compact_boundary')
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
    return [row, ...calls, ...answers.sort(byTime)]
  })
}
