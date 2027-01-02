/**
 * AI Task - the conversation of a Claude Code session, from its lines
 *
 * The same updates, in the same order, as claude-agent-acp 0.119.0 sends when
 * it replays the session, and a gap for each form that is not known.
 */

import type { PlanEntry, PlanEntryStatus, SessionUpdate } from '@agentclientprotocol/sdk'
import { activeClaudeRows, claudeBlocks, GAP_ROW, type ClaudeRow } from './claudeRows'
import { claudeCall, claudeResult, resultParts, type ClaudeCall } from './claudeTools'
import { GAP, NEXT_MESSAGE, orGap, recordAt, recordsAt, stringAt, textChunk, unknownForm } from './conversationRecords'
import { isRecord, type JsonRecord } from './jsonLines'

export function claudeUpdates(lines: readonly JsonRecord[], cwd: string): SessionUpdate[] {
  const calls = new Map<string, ClaudeCall>()
  const tasks: Tasks = new Map()
  return activeClaudeRows(lines).flatMap((row) => {
    if (row === GAP_ROW) return [GAP]
    const updates = orGap(() => (isHidden(row) ? [] : claudeBlocks(row)).flatMap((block) =>
      orGap(() => (row.type === 'user' ? userUpdates(block, calls, tasks) : replyUpdates(block, calls, cwd)))))
    return row['isSent'] === true ? [NEXT_MESSAGE, ...updates, NEXT_MESSAGE] : updates
  })
}

/** Lines the adapter does not replay. */
function isHidden(row: ClaudeRow): boolean {
  if (row['isMeta'] === true) return true
  const { origin } = row
  if (row.type === 'user') {
    return isRecord(origin) && origin['kind'] === 'task-notification' && origin['subkind'] === undefined
  }
  const blocks = claudeBlocks(row)
  const text = blocks.length === 1 && blocks[0]['type'] === 'text' ? stringAt(blocks[0], 'text') : undefined
  if (row['closesQuietTurn'] === true) return text === '' || text === 'No response requested.' || unknownForm('quiet turn')
  if (recordAt(row, 'message')['model'] !== '<synthetic>' || !/\brun \/login\b/iu.test(text ?? '')) return false
  // A usage limit can name /login too, and is shown.
  return !/limit/iu.test(text ?? '') || unknownForm('login')
}

function userUpdates(block: JsonRecord, calls: Map<string, ClaudeCall>, tasks: Tasks): SessionUpdate[] {
  switch (block['type']) {
    case 'text':
      return textChunk('user_message_chunk', saidText(stringAt(block, 'text') ?? ''))
    case 'image':
    case 'document':
      // The chat shows neither in a message of the user that is replayed.
      return []
    case 'tool_result':
      return resultUpdates(block, calls, tasks)
    default:
      return unknownForm(String(block['type']))
  }
}

function replyUpdates(block: JsonRecord, calls: Map<string, ClaudeCall>, cwd: string): SessionUpdate[] {
  switch (block['type']) {
    case 'text':
      return textChunk('agent_message_chunk', stringAt(block, 'text') ?? '')
    case 'thinking': {
      const text = stringAt(block, 'thinking') ?? ''
      if (text === '') return []
      return textChunk(isNarration(stringAt(block, 'signature') ?? '') ? 'agent_message_chunk' : 'agent_thought_chunk', text)
    }
    case 'redacted_thinking':
    case 'fallback':
      return []
    case 'tool_use': {
      const toolCallId = stringAt(block, 'id') ?? unknownForm('tool_use')
      const call = { name: stringAt(block, 'name') ?? unknownForm('tool_use'), input: recordAt(block, 'input') }
      if (calls.has(toolCallId)) unknownForm('tool_use')
      calls.set(toolCallId, call)
      if (call.name === 'TodoWrite') return [{ sessionUpdate: 'plan', entries: recordsAt(call.input, 'todos').map(todoEntry) }]
      if (isTaskTool(call.name)) return []
      const shownAs = (facts: ReturnType<typeof claudeCall>): SessionUpdate[] => [
        { sessionUpdate: 'tool_call', toolCallId, _meta: { claudeCode: { toolName: call.name } }, status: 'pending', rawInput: call.input, ...facts },
      ]
      return orGap(() => shownAs(claudeCall(call, cwd)), shownAs({ title: call.name || 'Tool', kind: 'other' }))
    }
    default:
      return unknownForm(String(block['type']))
  }
}

function resultUpdates(block: JsonRecord, calls: Map<string, ClaudeCall>, tasks: Tasks): SessionUpdate[] {
  const toolCallId = stringAt(block, 'tool_use_id') ?? unknownForm('tool_result')
  const call = calls.get(toolCallId)
  if (!call || call.name === 'TodoWrite') return []
  if (isTaskTool(call.name)) return block['is_error'] === true ? [] : taskUpdates(call, block, tasks)
  const changed = (facts: ReturnType<typeof claudeResult>): SessionUpdate[] => [
    { sessionUpdate: 'tool_call_update', toolCallId, status: block['is_error'] === true ? 'failed' : 'completed', ...facts },
  ]
  return orGap(() => changed(claudeResult(call, block)), changed({}))
}

/** Tags Claude Code puts around what a slash command left behind, and around notes for the model. */
const TAGS = [
  'command-name', 'command-message', 'command-args', 'local-command-stdout', 'local-command-stderr',
  'system-reminder', 'task-notification',
]
const TAGGED = new RegExp(`<(${TAGS.join('|')})>[^]*?</\\1>`, 'gu')
/** Commands of the terminal that say nothing in a chat. */
const QUIET_COMMANDS = new Set(['/compact', '/context', '/extra-usage', '/heapdump', '/mcp', '/model', '/status', '/usage'])

/** What the user said in a message, or the command they gave. */
function saidText(text: string): string {
  const said = text.replace(TAGGED, '')
  if (said.trim() !== '') return said
  const inTag = (tag: string) => new RegExp(`<${tag}>([^]*?)</${tag}>`, 'u').exec(text)?.[1].trim()
  if (inTag('local-command-stdout') !== undefined || inTag('local-command-stderr') !== undefined) return ''
  const name = inTag('command-name')
  if (!name?.startsWith('/') || QUIET_COMMANDS.has(name.split(' ', 1)[0])) return ''
  return [name, inTag('command-args')].filter(Boolean).join(' ')
}

/** Whether a thought is told to the user as part of the reply: its signature says so, in fields 2, 1, 8 of a protobuf. */
function isNarration(signature: string): boolean {
  let bytes: Uint8Array = Uint8Array.from(window.atob(signature), (char) => char.charCodeAt(0))
  for (const field of [2, 1, 8]) bytes = protobufField(bytes, field)
  return String.fromCharCode(...bytes.subarray(0, 32)) === 'narration'
}

/** The first field `field` of a message that has a length; empty when there is none. */
function protobufField(message: Uint8Array, field: number): Uint8Array {
  let at = 0
  const number = () => {
    let value = 0
    for (let scale = 1; at < message.length; scale *= 128) {
      const byte = message[at++]
      value += (byte & 127) * scale
      if (byte < 128) break
    }
    return value
  }
  while (at < message.length) {
    const key = number()
    if (key % 8 === 0) number()
    else if (key % 8 !== 2) break
    else {
      const length = number()
      if (key >> 3 === field) return message.subarray(at, at + length)
      at += length
    }
  }
  return new Uint8Array()
}

interface Task {
  subject: string
  status: PlanEntryStatus
  activeForm?: string
}

type Tasks = Map<string, Task>

function isTaskTool(name: string): boolean {
  return name === 'TaskCreate' || name === 'TaskUpdate' || name === 'TaskList' || name === 'TaskGet'
}

function planStatus(status: string | undefined): PlanEntryStatus {
  return status === 'pending' || status === 'in_progress' || status === 'completed' ? status : unknownForm('status')
}

function planEntry({ subject, status, activeForm }: Task): PlanEntry {
  return { content: status === 'in_progress' && activeForm ? activeForm : subject, status, priority: 'medium' }
}

function todoEntry(todo: JsonRecord): PlanEntry {
  return planEntry({
    subject: stringAt(todo, 'content') ?? unknownForm('todo'),
    status: planStatus(stringAt(todo, 'status')),
    activeForm: stringAt(todo, 'activeForm'),
  })
}

/** Changes `tasks` as the call did; the whole list is the plan. */
function taskUpdates({ name, input }: ClaudeCall, result: JsonRecord, tasks: Tasks): SessionUpdate[] {
  const said = resultParts(result).map((part) => stringAt(part, 'text') ?? unknownForm('text')).join('\n').trim()
  if (said.startsWith('{')) unknownForm(name)
  switch (name) {
    case 'TaskCreate': {
      const [, id, subject] = /^Task #(\S+) created successfully: (.+)$/u.exec(said) ?? unknownForm(name)
      tasks.set(id, { subject, status: 'pending', activeForm: stringAt(input, 'activeForm') })
      break
    }
    case 'TaskUpdate': {
      if (/^Task #\S+ not found$/u.test(said) || said === 'Failed to delete task') return []
      const id = stringAt(input, 'taskId') ?? unknownForm(name)
      const known = tasks.get(id)
      const status = stringAt(input, 'status') ?? known?.status ?? 'pending'
      const subject = stringAt(input, 'subject') ?? known?.subject
      if (status === 'deleted') tasks.delete(id)
      else if (subject) {
        tasks.set(id, { subject, status: planStatus(status), activeForm: stringAt(input, 'activeForm') ?? known?.activeForm })
      }
      break
    }
    case 'TaskList': {
      const listed = said === 'No tasks found' ? [] : said.split('\n').map((line): [string, Task] => {
        const [, id, status, rest] = /^#(\S+) \[(\w+)\] (.+)$/u.exec(line) ?? unknownForm(name)
        const subject = rest.replace(/(?!^) \[blocked by #[^,\]]+(?:, #[^,\]]+)*\]$/u, '').replace(/(?!^) \([^()]*\)$/u, '')
        return [id, { subject, status: planStatus(status), activeForm: tasks.get(id)?.activeForm }]
      })
      tasks.clear()
      for (const [id, task] of listed) tasks.set(id, task)
      break
    }
    default:
      return []
  }
  return [{ sessionUpdate: 'plan', entries: [...tasks.values()].map(planEntry) }]
}
