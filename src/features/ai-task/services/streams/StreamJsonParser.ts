/**
 * AI Task - stream-json line parsers
 *
 * Converts one JSONL line from a headless CLI into zero or more
 * AiStreamEvents. Both parsers are defensive by design: JSON.parse failures,
 * non-object payloads, and unknown event shapes degrade to a `raw` event so
 * nothing in the stream is ever lost, and the parsers never throw.
 */

import type { AiStreamEvent } from '@/features/ai-task/types'

/**
 * Maximum characters of text stored per event. Longer payloads keep the tail
 * slice (progress/results live there; the session store also tail-slices)
 * behind a short truncation marker, so events stay bounded in memory and DOM.
 */
export const EVENT_TEXT_LIMIT = 16 * 1024

/**
 * Maximum events emitted from one JSONL record. A hostile assistant payload
 * can put hundreds of thousands of content blocks in a single valid line;
 * materializing all of them would bypass the run-level buffer cap and block
 * the renderer before the events ever reach it.
 *
 * One slot is reserved for an elision event when the record overflows.
 */
export const EVENTS_PER_LINE_LIMIT = 256

type UnknownRecord = Record<string, unknown>

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * Copy a slice into a fresh flat allocation. V8 represents
 * String.prototype.slice results as SlicedString views that retain the
 * ENTIRE parent string, so storing a 16KB slice of a multi-megabyte payload
 * in the long-lived event buffer would pin the whole payload in the heap.
 * The JSON round-trip materializes a fresh flat string in every JS engine,
 * losslessly (including lone surrogates). It deliberately runs for short
 * strings too: a tiny slice can otherwise pin a multi-megabyte parent.
 */
function flattenSlice(slice: string): string {
  return JSON.parse(JSON.stringify(slice)) as string
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}

function capTextTail(text: string): string {
  if (text.length <= EVENT_TEXT_LIMIT) return flattenSlice(text)
  let start = text.length - EVENT_TEXT_LIMIT
  // Never start on the low half of a surrogate pair the cut split.
  if (isLowSurrogate(text.charCodeAt(start))) start += 1
  const tail = flattenSlice(text.slice(start))
  return `…[+${text.length - tail.length} chars truncated]\n${tail}`
}

function capOptionalTextTail(text: string | undefined): string | undefined {
  return text === undefined ? undefined : capTextTail(text)
}

/**
 * Bound + flatten event text created outside this parser (e.g. dispatcher
 * stderr lines), so no event-creation site can bypass EVENT_TEXT_LIMIT.
 */
export function capEventText(text: string): string {
  return capTextTail(text)
}

/**
 * Identifier-ish fields (sessionId, model, toolName, subtype) are tiny in
 * every legitimate payload; anything longer is garbage that would otherwise
 * sit uncapped in the event buffer. Truncate hard (no marker) and flatten.
 */
export const EVENT_FIELD_LIMIT = 512

function capField(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  if (value.length <= EVENT_FIELD_LIMIT) return flattenSlice(value)
  let end = EVENT_FIELD_LIMIT
  if (isHighSurrogate(value.charCodeAt(end - 1))) end -= 1
  return flattenSlice(value.slice(0, end))
}

/**
 * Replace an oversized tool-use input with a bounded serialized preview
 * string (head slice; tool inputs carry their signal up front). Small inputs
 * pass through untouched so downstream JSON handling keeps working.
 */
function capToolUseInput(input: unknown): unknown {
  if (input === undefined) return undefined
  let serialized: string | undefined
  try {
    serialized = JSON.stringify(input)
  } catch {
    return '[tool input omitted: serialization failed]'
  }
  if (serialized === undefined) {
    return '[tool input omitted: not JSON-serializable]'
  }
  if (serialized.length <= EVENT_TEXT_LIMIT) {
    // Parsed JSON values can contain short SlicedStrings backed by the full
    // multi-megabyte JSONL line. Reparse the bounded serialization so no
    // string reachable from the event retains that parent allocation.
    try {
      return JSON.parse(serialized) as unknown
    } catch {
      return '[tool input omitted: serialization could not be materialized]'
    }
  }
  let end = EVENT_TEXT_LIMIT
  // Never end on the high half of a surrogate pair the cut split.
  if (isHighSurrogate(serialized.charCodeAt(end - 1))) end -= 1
  const head = flattenSlice(serialized.slice(0, end))
  return `${head}…[+${serialized.length - head.length} chars truncated]`
}

interface LineEventAccumulator {
  events: AiStreamEvent[]
  omittedCount: number
}

function appendLineEvent(
  accumulator: LineEventAccumulator,
  createEvent: () => AiStreamEvent,
): void {
  if (accumulator.events.length < EVENTS_PER_LINE_LIMIT - 1) {
    accumulator.events.push(createEvent())
    return
  }
  accumulator.omittedCount += 1
}

function finishLineEvents(accumulator: LineEventAccumulator): AiStreamEvent[] {
  if (accumulator.omittedCount > 0) {
    accumulator.events.push({
      kind: 'elision',
      omittedCount: accumulator.omittedCount,
    })
  }
  return accumulator.events
}

function rawEvent(line: string): AiStreamEvent[] {
  return [{ kind: 'raw', text: capTextTail(line) }]
}

/**
 * A line whose envelope parsed but whose `type` (and `subtype`) this parser
 * does not render. Only the discriminators survive: dumping the whole line
 * floods the pane and the log note with payloads that carry nothing readable
 * (Claude's `system` subtypes such as `api_retry` are the common case), while
 * the type name is enough to tell what was skipped.
 */
function unhandledLabel(label: string): AiStreamEvent[] {
  return [{ kind: 'raw', text: `[unhandled] ${label}` }]
}

function unhandledEvent(payload: UnknownRecord): AiStreamEvent[] {
  const type = capField(asString(payload['type'])) ?? 'unknown'
  const subtype = capField(asString(payload['subtype']))
  return unhandledLabel(subtype === undefined ? type : `${type}/${subtype}`)
}

function tryParseRecord(line: string): UnknownRecord | null {
  try {
    const parsed: unknown = JSON.parse(line)
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// Claude Code: `claude -p PROMPT --output-format stream-json --verbose`
// ---------------------------------------------------------------------------

/**
 * `null` means the envelope is malformed (no `message.content` array), so the
 * caller degrades to a full `raw` dump. An empty array means the message was
 * well formed and simply held nothing this parser renders — Claude emits an
 * assistant message carrying only a `thinking` block every turn, and dumping
 * those raw buried the pane under signed base64.
 */
function parseClaudeAssistant(payload: UnknownRecord): AiStreamEvent[] | null {
  const message = payload['message']
  if (!isRecord(message)) return null
  const content = message['content']
  if (!Array.isArray(content)) return null

  const accumulator: LineEventAccumulator = { events: [], omittedCount: 0 }
  for (const block of content) {
    if (!isRecord(block)) continue
    if (block['type'] === 'text') {
      const text = asString(block['text'])
      if (text !== undefined) {
        appendLineEvent(accumulator, () => ({
          kind: 'assistant-text',
          text: capTextTail(text),
        }))
      }
      continue
    }
    if (block['type'] === 'tool_use') {
      appendLineEvent(accumulator, () => ({
        kind: 'tool-use',
        toolName: capField(asString(block['name'])) ?? 'unknown',
        input: capToolUseInput(block['input']),
      }))
    }
  }
  return finishLineEvents(accumulator)
}

function extractToolResultText(content: unknown): string | undefined {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return undefined
  const parts: string[] = []
  for (const item of content) {
    if (isRecord(item) && item['type'] === 'text') {
      const text = asString(item['text'])
      if (text !== undefined) parts.push(text)
    }
  }
  return parts.length > 0 ? parts.join('\n') : undefined
}

/** Same null-vs-empty contract as parseClaudeAssistant. */
function parseClaudeUser(payload: UnknownRecord): AiStreamEvent[] | null {
  const message = payload['message']
  if (!isRecord(message)) return null
  const content = message['content']
  if (!Array.isArray(content)) return null

  const accumulator: LineEventAccumulator = { events: [], omittedCount: 0 }
  for (const block of content) {
    if (!isRecord(block) || block['type'] !== 'tool_result') continue
    appendLineEvent(accumulator, () => ({
      kind: 'tool-result',
      text: capOptionalTextTail(extractToolResultText(block['content'])),
      isError: block['is_error'] === true,
    }))
  }
  return finishLineEvents(accumulator)
}

/**
 * Parse one line of Claude Code stream-json output.
 * Returns [] for blank lines and for well-formed messages that carry nothing
 * to render. A line that does not parse as JSON degrades to a full `raw`
 * dump; a recognized envelope this parser does not handle degrades to the
 * short `[unhandled] type/subtype` marker instead.
 */
export function parseClaudeLine(line: string): AiStreamEvent[] {
  if (line.trim().length === 0) return []
  const payload = tryParseRecord(line)
  if (!payload) return rawEvent(line)

  const type = payload['type']
  if (type === 'system' && payload['subtype'] === 'init') {
    return [
      {
        kind: 'init',
        sessionId: capField(asString(payload['session_id'])),
        model: capField(asString(payload['model'])),
      },
    ]
  }
  if (type === 'assistant') {
    return parseClaudeAssistant(payload) ?? rawEvent(line)
  }
  if (type === 'user') {
    return parseClaudeUser(payload) ?? rawEvent(line)
  }
  if (type === 'result') {
    return [
      {
        kind: 'result',
        subtype: capField(asString(payload['subtype'])),
        isError: payload['is_error'] === true,
        totalCostUsd: asFiniteNumber(payload['total_cost_usd']),
        numTurns: asFiniteNumber(payload['num_turns']),
        text: capOptionalTextTail(asString(payload['result'])),
      },
    ]
  }
  return unhandledEvent(payload)
}

// ---------------------------------------------------------------------------
// Codex: `codex exec --json PROMPT`
// ---------------------------------------------------------------------------

function parseCodexCompletedItem(
  payload: UnknownRecord,
  line: string,
): AiStreamEvent[] {
  const item = payload['item']
  if (!isRecord(item)) return rawEvent(line)
  const itemType = asString(item['item_type']) ?? asString(item['type'])

  if (itemType === 'agent_message') {
    const text = asString(item['text'])
    if (text !== undefined) {
      return [{ kind: 'assistant-text', text: capTextTail(text) }]
    }
    return rawEvent(line)
  }
  if (itemType === 'command_execution') {
    const events: AiStreamEvent[] = [
      {
        kind: 'tool-use',
        toolName: 'command_execution',
        input: capToolUseInput(item['command']),
      },
    ]
    const output = asString(item['aggregated_output'])
    if (output !== undefined) {
      const exitCode = asFiniteNumber(item['exit_code'])
      events.push({
        kind: 'tool-result',
        text: capTextTail(output),
        isError: exitCode !== undefined && exitCode !== 0,
      })
    }
    return events
  }
  return unhandledLabel(`item.completed/${capField(itemType) ?? 'unknown'}`)
}

/**
 * A bare session/thread UUID line some codex builds print before the JSONL
 * stream starts. Recognized so it can surface as an init event (and enable
 * resume follow-ups) instead of degrading to raw noise.
 */
const BARE_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Parse one line of Codex `exec --json` output.
 * Returns [] for blank lines and ignored lifecycle events;
 * falls back to a raw event for anything unrecognized.
 */
export function parseCodexLine(line: string): AiStreamEvent[] {
  const trimmed = line.trim()
  if (trimmed.length === 0) return []
  const payload = tryParseRecord(line)
  if (!payload) {
    if (BARE_UUID_PATTERN.test(trimmed)) {
      return [{ kind: 'init', sessionId: capField(trimmed), model: undefined }]
    }
    return rawEvent(line)
  }

  const type = payload['type']
  if (type === 'thread.started') {
    return [
      {
        kind: 'init',
        sessionId: capField(asString(payload['thread_id']) ?? asString(payload['session_id'])),
        model: capField(asString(payload['model'])),
      },
    ]
  }
  if (type === 'turn.started' || type === 'item.started' || type === 'item.updated') {
    return []
  }
  if (type === 'item.completed') {
    return parseCodexCompletedItem(payload, line)
  }
  if (type === 'turn.completed') {
    return [{ kind: 'result', subtype: 'turn.completed', isError: false }]
  }
  if (type === 'turn.failed') {
    const error = payload['error']
    return [
      {
        kind: 'result',
        subtype: 'turn.failed',
        isError: true,
        text: capOptionalTextTail(
          isRecord(error) ? asString(error['message']) : asString(error),
        ),
      },
    ]
  }
  if (type === 'error') {
    return [
      {
        kind: 'result',
        subtype: 'error',
        isError: true,
        text: capOptionalTextTail(asString(payload['message'])),
      },
    ]
  }
  return unhandledEvent(payload)
}

// ---------------------------------------------------------------------------
// Cursor: `cursor-agent -p --output-format stream-json --trust -- PROMPT`
// ---------------------------------------------------------------------------

const CURSOR_TOOL_SUFFIX = 'ToolCall'

/**
 * A Cursor tool call is `{ "<name>ToolCall": { args, result? } }` next to
 * bookkeeping fields. Returns the tool's name (`shell`, `read`, …) and body.
 */
function cursorToolCall(payload: UnknownRecord): { name: string; body: UnknownRecord } | null {
  const toolCall = payload['tool_call']
  if (!isRecord(toolCall)) return null
  for (const [key, value] of Object.entries(toolCall)) {
    if (!key.endsWith(CURSOR_TOOL_SUFFIX) || !isRecord(value)) continue
    return { name: key.slice(0, -CURSOR_TOOL_SUFFIX.length) || key, body: value }
  }
  return null
}

/** A finished tool's output: a shell's output, a read file's content; failed unless it reports success. */
function cursorToolResult(body: UnknownRecord): AiStreamEvent {
  const result = body['result']
  const success = isRecord(result) ? result['success'] : undefined
  if (!isRecord(success)) {
    // In manual mode a headless run cannot ask, so Cursor refuses the command.
    const rejected = isRecord(result) ? result['rejected'] : undefined
    if (isRecord(rejected)) {
      const reason = asString(rejected['reason'])
      const command = asString(rejected['command']) ?? ''
      return { kind: 'tool-result', text: capTextTail(`Rejected: ${command}${reason ? ` (${reason})` : ''}`), isError: true }
    }
    const failure = isRecord(result) ? (result['error'] ?? result['failure']) : undefined
    const message = isRecord(failure) ? asString(failure['message']) ?? asString(failure['error']) : asString(failure)
    return { kind: 'tool-result', text: capOptionalTextTail(message), isError: true }
  }
  const output =
    asString(success['interleavedOutput']) ||
    [asString(success['stdout']), asString(success['stderr'])].filter((part) => part).join('\n') ||
    asString(success['content'])
  const exitCode = asFiniteNumber(success['exitCode'])
  return {
    kind: 'tool-result',
    text: capOptionalTextTail(output || undefined),
    isError: exitCode !== undefined && exitCode !== 0,
  }
}

/**
 * Parse one line of Cursor stream-json output. Its envelopes follow Claude
 * Code's (`system/init`, `assistant`, `result`), with tool calls as their own
 * `tool_call` started/completed lines. Thinking deltas and the echo of the
 * prompt (`user`) carry nothing to render.
 */
export function parseCursorLine(line: string): AiStreamEvent[] {
  if (line.trim().length === 0) return []
  const payload = tryParseRecord(line)
  if (!payload) return rawEvent(line)

  const type = payload['type']
  if (type === 'system' && payload['subtype'] === 'init') {
    return [
      {
        kind: 'init',
        sessionId: capField(asString(payload['session_id'])),
        model: capField(asString(payload['model'])),
      },
    ]
  }
  if (type === 'thinking' || type === 'user') return []
  if (type === 'assistant') {
    return parseClaudeAssistant(payload) ?? rawEvent(line)
  }
  if (type === 'tool_call') {
    const call = cursorToolCall(payload)
    if (!call) return unhandledEvent(payload)
    if (payload['subtype'] === 'started') {
      return [{ kind: 'tool-use', toolName: capField(call.name) ?? 'unknown', input: capToolUseInput(call.body['args']) }]
    }
    if (payload['subtype'] === 'completed') return [cursorToolResult(call.body)]
    return unhandledEvent(payload)
  }
  if (type === 'result') {
    return [
      {
        kind: 'result',
        subtype: capField(asString(payload['subtype'])),
        isError: payload['is_error'] === true,
        text: capOptionalTextTail(asString(payload['result'])),
      },
    ]
  }
  return unhandledEvent(payload)
}

// ---------------------------------------------------------------------------
// Antigravity: `agy -p PROMPT --output-format stream-json`
// ---------------------------------------------------------------------------

/** Run-scoped stateful stream-json line parser (optional flush on EOF). */
export interface AiStreamLineParser {
  parseLine(line: string): AiStreamEvent[]
  flush?(): AiStreamEvent[]
}

function stripSingleTrailingNewline(text: string): string {
  return text.replace(/\r?\n$/u, '')
}

function parseAntigravityToolStep(step: UnknownRecord): AiStreamEvent[] {
  const state = asString(step['state'])
  const toolInfo = isRecord(step['tool_info']) ? step['tool_info'] : undefined
  const toolName = asString(step['tool_name']) ?? asString(toolInfo?.['name'])
  if (state === 'ACTIVE') {
    return [
      {
        kind: 'tool-use',
        toolName: capField(toolName) ?? 'unknown',
        input: capToolUseInput(toolInfo?.['parameters']),
      },
    ]
  }
  if (
    state === 'DONE' ||
    state === 'ERROR' ||
    state === 'FAILED' ||
    state === 'CANCELED' ||
    state === 'CANCELLED'
  ) {
    const errorText = asString(toolInfo?.['error'])
    const outputText = asString(toolInfo?.['output'])
    const isError = state !== 'DONE' || (errorText !== undefined && errorText.length > 0)
    const text = isError
      ? (errorText !== undefined && errorText.length > 0 ? errorText : outputText)
      : outputText
    return [
      {
        kind: 'tool-result',
        text: capOptionalTextTail(text),
        isError,
      },
    ]
  }
  return unhandledLabel(`step_update/tool/${capField(state) ?? 'unknown'}`)
}

function parseAntigravityNonAgentPayload(
  payload: UnknownRecord,
  line: string,
): AiStreamEvent[] {
  const event = asString(payload['event'])
  if (event === 'init') {
    const init = isRecord(payload['init']) ? payload['init'] : undefined
    return [
      {
        kind: 'init',
        sessionId: capField(
          asString(payload['conversation_id']) ?? asString(init?.['conversation_id']),
        ),
        model: capField(asString(init?.['model']) ?? asString(payload['model'])),
      },
    ]
  }
  if (event === 'step_update') {
    const step = payload['step_update']
    if (!isRecord(step)) return rawEvent(line)
    const stepType = asString(step['step_type'])
    if (stepType === 'user_input' || stepType === 'thinking') {
      return []
    }
    if (stepType === 'tool') {
      return parseAntigravityToolStep(step)
    }
    return unhandledLabel(`step_update/${capField(stepType) ?? 'unknown'}`)
  }
  if (event === 'result') {
    const result = payload['result']
    if (!isRecord(result)) return rawEvent(line)
    const status = asString(result['status'])
    const errorText = asString(result['error'])
    const response = asString(result['response'])
    const isError =
      status !== 'SUCCESS' || (errorText !== undefined && errorText.length > 0)
    const text = isError
      ? (errorText !== undefined && errorText.length > 0 ? errorText : response)
      : response
    return [
      {
        kind: 'result',
        subtype: capField(status?.toLowerCase()),
        isError,
        numTurns: asFiniteNumber(result['num_turns']),
        text: capOptionalTextTail(text),
      },
    ]
  }
  const label = capField(event) ?? capField(asString(payload['type'])) ?? 'unknown'
  return unhandledLabel(label)
}

/**
 * Create a run-scoped parser for Antigravity (`agy -p PROMPT --output-format
 * stream-json`). Verified on agy v1.5.28: one `agent_response` step emits
 * multiple `ACTIVE` `step_update` lines carrying token-level `text_delta`
 * chunks (including standalone spaces or newlines), followed by a `DONE` line.
 * This parser coalesces deltas within the same `agent_response` step into a
 * single bounded `assistant-text` event and flushes on step completion, step
 * change, any other event, or process exit (`flush()`).
 */
export function createAntigravityStreamParser(): AiStreamLineParser {
  let activeStepIndex: number | null = null
  let buffer = ''
  let truncatedChars = 0

  const appendDelta = (delta: string): void => {
    if (delta.length === 0) return
    if (delta.length > EVENT_TEXT_LIMIT) {
      let start = delta.length - EVENT_TEXT_LIMIT
      if (isLowSurrogate(delta.charCodeAt(start))) start += 1
      truncatedChars += buffer.length + start
      buffer = flattenSlice(delta.slice(start))
      return
    }
    const combined = buffer + delta
    if (combined.length <= EVENT_TEXT_LIMIT) {
      buffer = flattenSlice(combined)
      return
    }
    let cut = combined.length - EVENT_TEXT_LIMIT
    if (isLowSurrogate(combined.charCodeAt(cut))) cut += 1
    truncatedChars += cut
    buffer = flattenSlice(combined.slice(cut))
  }

  const flushBuffered = (): AiStreamEvent[] => {
    if (activeStepIndex === null && buffer.length === 0 && truncatedChars === 0) {
      return []
    }
    const raw = buffer
    const dropped = truncatedChars
    activeStepIndex = null
    buffer = ''
    truncatedChars = 0

    const stripped = stripSingleTrailingNewline(raw)
    if (dropped === 0 && stripped.trim().length === 0) {
      return []
    }
    const flat = flattenSlice(stripped)
    const text =
      dropped > 0
        ? `…[+${dropped} chars truncated]\n${flat}`
        : flat
    return [{ kind: 'assistant-text', text }]
  }

  return {
    parseLine(line: string): AiStreamEvent[] {
      if (line.trim().length === 0) return []
      const payload = tryParseRecord(line)
      if (!payload) return [...flushBuffered(), ...rawEvent(line)]

      if (payload['event'] === 'step_update') {
        const step = payload['step_update']
        if (isRecord(step) && asString(step['step_type']) === 'agent_response') {
          const stepIndex = asFiniteNumber(step['step_index']) ?? -1
          const state = asString(step['state'])
          const rawDelta = asString(step['text_delta'])
          const events: AiStreamEvent[] = []
          if (activeStepIndex !== null && activeStepIndex !== stepIndex) {
            events.push(...flushBuffered())
          }
          activeStepIndex = stepIndex
          if (rawDelta !== undefined) {
            appendDelta(rawDelta)
          } else if (
            buffer.length === 0 &&
            truncatedChars === 0 &&
            state !== 'ACTIVE'
          ) {
            const fallback = asString(step['content']) ?? asString(step['text'])
            if (fallback !== undefined) appendDelta(fallback)
          }
          if (state !== undefined && state !== 'ACTIVE') {
            events.push(...flushBuffered())
          }
          return events
        }
      }

      return [...flushBuffered(), ...parseAntigravityNonAgentPayload(payload, line)]
    },

    flush(): AiStreamEvent[] {
      return flushBuffered()
    },
  }
}

/**
 * Parse one standalone line of Antigravity (`agy -p PROMPT --output-format
 * stream-json`) output. For multi-chunk streaming runs, prefer
 * `createAntigravityStreamParser()`.
 */
export function parseAntigravityLine(line: string): AiStreamEvent[] {
  if (line.trim().length === 0) return []
  const payload = tryParseRecord(line)
  if (!payload) return rawEvent(line)

  if (payload['event'] === 'step_update') {
    const step = payload['step_update']
    if (isRecord(step) && asString(step['step_type']) === 'agent_response') {
      const state = asString(step['state'])
      const text =
        asString(step['text_delta']) ??
        (state !== 'ACTIVE'
          ? (asString(step['content']) ?? asString(step['text']))
          : undefined)
      if (text === undefined) return []
      const stripped = stripSingleTrailingNewline(text)
      if (stripped.trim().length === 0) return []
      return [{ kind: 'assistant-text', text: capTextTail(stripped) }]
    }
  }

  return parseAntigravityNonAgentPayload(payload, line)
}
