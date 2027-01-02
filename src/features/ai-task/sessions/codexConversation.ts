/**
 * AI Task - the conversation of a Codex session, from its lines
 *
 * The same updates, in the same order, as codex-acp sends when it replays the
 * session. Only the paginated history keeps every item as it is replayed (its
 * `item_completed` lines); the one before it is left to the agent. An item in
 * a form that is not known leaves a gap. Verified on Codex 0.178.0.
 */

import type { SessionUpdate, ToolCall, ToolCallContent, ToolCallStatus } from '@agentclientprotocol/sdk'
import { GAP, mayHoldWords, orGap, recordAt, recordsAt, shown, stringAt, textChunk, unknownForm, UnknownPlace } from './conversationRecords'
import { isRecord, type JsonRecord } from './jsonLines'

/** Lines that are never part of what is replayed. */
const QUIET_ROWS = new Set<unknown>([
  'compacted', 'response_item', 'token_usage_record', 'turn_context', 'world_state',
])
const QUIET_EVENTS = new Set<unknown>([
  'task_complete', 'task_started', 'thread_settings_applied', 'token_count', 'turn_aborted',
])

/** The adapter leaves out the diff of a file larger than 1 MB. */
const MAX_DIFF_CHARS = 300_000

export function codexUpdates(lines: readonly JsonRecord[]): SessionUpdate[] {
  const [first, ...rows] = lines
  if (first?.['type'] !== 'session_meta') return unknownForm('session_meta')
  const meta = recordAt(first, 'payload')
  if (meta['history_mode'] !== 'paginated') throw new UnknownPlace('history_mode')
  // The start of a fork is in the file of the session it comes from.
  if (Object.keys(meta).some((key) => /fork|parent|inherit/u.test(key) && meta[key])) throw new UnknownPlace('fork')
  // Which items went with the turn that was taken back is not read here.
  if (rows.some(({ type, payload }) => type === 'event_msg' && isRecord(payload) && payload['type'] === 'thread_rolled_back')) unknownForm('thread_rolled_back')

  const seen = new Map<string, string>()
  return rows.flatMap((row) => orGap(() => {
    const { type, payload } = row
    if (QUIET_ROWS.has(type)) return []
    const event = type === 'event_msg' ? recordAt(row, 'payload') : undefined
    if (QUIET_EVENTS.has(event?.['type'])) return []
    if (event?.['type'] !== 'item_completed') return mayHoldWords(payload) ? [GAP] : []
    const item = recordAt(event, 'item')
    const id = stringAt(item, 'id') ?? unknownForm('id')
    const form = JSON.stringify(item)
    const before = seen.get(id)
    if (before !== undefined) return before === form ? [] : [GAP]
    seen.set(id, form)
    return itemUpdates(item, id)
  }))
}

function itemUpdates(item: JsonRecord, toolCallId: string): SessionUpdate[] {
  const call = (facts: Omit<ToolCall, 'toolCallId'>): SessionUpdate[] => [{ sessionUpdate: 'tool_call', toolCallId, ...facts }]
  switch (item['type']) {
    case 'UserMessage':
      return recordsAt(item, 'content').flatMap((part) => orGap(() => saidUpdates(part)))
    case 'AgentMessage':
      return recordsAt(item, 'content').flatMap((part) => orGap(() => {
        const text = part['type'] === 'Text' ? stringAt(part, 'text') : undefined
        // The adapter rewrites the text of either.
        if (text === undefined || /<heartbeat>|codex-file-citation/u.test(text)) return unknownForm('AgentMessage')
        return textChunk('agent_message_chunk', text)
      }))
    case 'Reasoning': {
      const summary = stringsAt(item, 'summary_text')
      return (summary.length > 0 ? summary : stringsAt(item, 'raw_content'))
        .flatMap((text) => textChunk('agent_thought_chunk', text))
    }
    case 'CommandExecution':
      return call({ ...commandFacts(item, toolCallId), status: toolStatus(item) })
    case 'FileChange':
      return call({ kind: 'edit', title: 'Editing files', status: toolStatus(item), content: diffs(recordAt(item, 'changes')) })
    case 'ImageView': {
      const path = localPath(stringAt(item, 'path'))
      return call({
        kind: 'read',
        title: `View Image ${path}`,
        status: 'completed',
        content: [shown({ type: 'resource_link', name: path, uri: path })],
        rawInput: { path },
      })
    }
    case 'WebSearch': {
      const action = recordAt(item, 'action')
      const query = stringAt(action, 'query')
      const { type, query: _query, queries, ...more } = action
      if (type !== 'search' || !query || Object.keys(more).length > 0) return unknownForm('WebSearch')
      return call({
        kind: 'search',
        title: `Web search: ${query}`,
        status: 'completed',
        rawInput: { query: item['query'], action: { type, query, queries: queries ?? null } },
      })
    }
    case 'ContextCompaction':
      return call({ kind: 'think', title: 'Compact conversation', status: 'completed' })
    default:
      return unknownForm(String(item['type']))
  }
}

function saidUpdates(part: JsonRecord): SessionUpdate[] {
  switch (part['type']) {
    case 'text': {
      const text = stringAt(part, 'text') ?? ''
      // The adapter rewrites the text of either.
      if (/^\s*# Files (?:pasted|mentioned) by the user:|<send_user_message_question_reply>/u.test(text)) {
        return unknownForm('UserMessage')
      }
      return textChunk('user_message_chunk', text)
    }
    case 'image':
      // The chat shows no image in a message of the user that is replayed.
      return /^data:image\/[\w.+-]+;base64,/iu.test(stringAt(part, 'image_url') ?? '') ? [] : unknownForm('image')
    default:
      return unknownForm(String(part['type']))
  }
}

function stringsAt(item: JsonRecord, key: string): string[] {
  const value = item[key]
  return Array.isArray(value) && value.every((each): each is string => typeof each === 'string') ? value : unknownForm(key)
}

function toolStatus(item: JsonRecord): ToolCallStatus {
  switch (item['status']) {
    case 'completed':
      return 'completed'
    case 'in_progress':
      return 'in_progress'
    case 'failed':
    case 'declined':
      return 'failed'
    default:
      return unknownForm('status')
  }
}

/** Codex names files by URL. */
function localPath(value: string | undefined): string {
  if (value?.startsWith('/')) return value
  return value && /^file:\/\/\/(?![A-Za-z]:)/u.test(value) ? decodeURIComponent(value.slice('file://'.length)) : unknownForm('path')
}

function commandFacts(item: JsonRecord, terminalId: string): Pick<ToolCall, 'kind' | 'title' | 'content'> {
  const parsed = recordsAt(item, 'parsed_cmd')
  const only = parsed.length === 1 ? parsed[0] : undefined
  const path = only && stringAt(only, 'path')
  switch (only?.['type']) {
    case 'read': {
      if (!path || path.split('/').some((part) => part === '.' || part === '..' || part === '~')) return unknownForm('read')
      const file = path.startsWith('/') ? path : `${localPath(stringAt(item, 'cwd'))}/${path}`
      return { kind: 'read', title: `Read file '${file}'` }
    }
    case 'list_files':
      return { kind: 'read', title: path ? `List files in '${path}'` : 'List files' }
    case 'search': {
      const query = stringAt(only, 'query')
      if (!query) return { kind: 'search', title: path ? `Search in '${path}'` : 'Search' }
      return { kind: 'search', title: `Search for '${query}'${path ? ` in ${path}` : ''}` }
    }
    case 'unknown':
    case undefined:
      return {
        kind: 'execute',
        title: only ? withoutShell(stringAt(only, 'cmd') ?? unknownForm('cmd')) : shellScript(stringsAt(item, 'command')),
        content: [{ type: 'terminal', terminalId }],
      }
    default:
      return unknownForm(String(only?.['type']))
  }
}

const SHELL = /^(?:\/(?:[^\s/]+\/)*)?(?:bash|zsh|sh)\s+(?:-[lc]+\s+)?/u
const SHELL_AND_FLAG = /^(?:\/(?:[^\s/]+\/)*)?(?:bash|zsh|sh) -[lc]+$/u
/** Has to be in quotes, whatever else is around it. */
const NEEDS_QUOTES = /[\s'"\\$`^!|&;<>()*?]/u

/**
 * The title of a script given to a shell. Codex writes the command in one
 * line, and the adapter takes the quotes off again only where one pair holds
 * the whole script.
 */
function shellScript([shell, flag, script, ...more]: readonly string[]): string {
  if (!SHELL_AND_FLAG.test(`${shell} ${flag}`) || !script || script.startsWith('-') || more.length > 0) return unknownForm('command')
  const parts: string[] = []
  for (let rest = script; rest !== ''; rest = rest.slice(parts[parts.length - 1].length)) {
    const single = /^\^?[^'\\^]*/u.exec(rest)?.[0] ?? ''
    const double = /^[^$`!^]*/u.exec(rest)?.[0] ?? ''
    parts.push(single.length >= double.length ? single : double)
  }
  if (parts.length === 1) return script
  return parts.map((part) => {
    if (!NEEDS_QUOTES.test(part)) return unknownForm('command')
    return /^\^?[^'\\^]*$/u.test(part) ? `'${part}'` : `"${part.replace(/["\\]/gu, '\\$&')}"`
  }).join('')
}

/** `command` without the shell it is given to. */
function withoutShell(command: string): string {
  const script = command.replace(SHELL, '')
  if (script === command || script.startsWith('-')) return command
  if (/^'[^']*'$/u.test(script)) return script.slice(1, -1)
  return /^"(?:[^"\\]|\\[^])*"$/u.test(script) ? script.slice(1, -1).replace(/\\(?:\n|([$`"\\]))/gu, '$1') : script
}

function diffs(changes: JsonRecord): ToolCallContent[] {
  const files = Object.keys(changes)
  // In what order the files of one change are replayed is not known.
  if (files.some((file, index) => index > 0 && file < files[index - 1])) unknownForm('changes')
  return files.flatMap((path): ToolCallContent[] => {
    const change = recordAt(changes, path)
    const text = stringAt(change, change['type'] === 'update' ? 'unified_diff' : 'content')
    if (text === undefined || text.length > MAX_DIFF_CHARS) return unknownForm('change')
    switch (change['type']) {
      case 'add':
        return [{ type: 'diff', path, oldText: null, newText: text }]
      case 'delete':
        return [{ type: 'diff', path, oldText: text, newText: '' }]
      case 'update': {
        const target = stringAt(change, 'move_path')
        if (target && text === '') return [{ type: 'diff', path: target, oldText: '', newText: '' }]
        return hunks(text).map((hunk) => ({ type: 'diff', path: target ?? path, ...hunk }))
      }
      default:
        return unknownForm('change')
    }
  })
}

/** The text before and after of each hunk of a unified diff. */
function hunks(diff: string): Array<{ oldText: string; newText: string }> {
  const found: Array<{ oldText: string; newText: string }> = []
  const lines = diff.split('\n')
  if (lines.pop() !== '') unknownForm('diff')
  let left = { old: 0, new: 0 }
  let last = ''
  for (const line of lines) {
    const hunk = found[found.length - 1]
    if (line.startsWith('\\') && hunk) {
      // "No newline at end of file", said of the line before.
      if (last !== '+') hunk.oldText = hunk.oldText.slice(0, -1)
      if (last !== '-') hunk.newText = hunk.newText.slice(0, -1)
      continue
    }
    if (left.old === 0 && left.new === 0) {
      const head = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/u.exec(line) ?? unknownForm('diff')
      left = { old: Number(head[1] ?? 1), new: Number(head[2] ?? 1) }
      found.push({ oldText: '', newText: '' })
      continue
    }
    const sign = line[0]
    if (sign !== ' ' && sign !== '-' && sign !== '+') return unknownForm('diff')
    last = sign
    if (sign !== '+') {
      hunk.oldText += `${line.slice(1)}\n`
      left.old -= 1
    }
    if (sign !== '-') {
      hunk.newText += `${line.slice(1)}\n`
      left.new -= 1
    }
    if (left.old < 0 || left.new < 0) unknownForm('diff')
  }
  return found.length > 0 && left.old === 0 && left.new === 0 ? found : unknownForm('diff')
}
