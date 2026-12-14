/**
 * AI Task - Antigravity's stream: `agy -p=PROMPT --output-format stream-json`
 * (event lines `init` / `step_update` / `result`, verified on agy v1.5.29).
 */

import type { AiStreamEvent } from '@/features/ai-task/types'
import {
  EVENT_TEXT_LIMIT,
  asFiniteNumber,
  asString,
  capField,
  capOptionalTextTail,
  capTextTail,
  capToolUseInput,
  flattenSlice,
  isLowSurrogate,
  isRecord,
  rawEvent,
  tryParseRecord,
  unhandledLabel,
  type AiStreamLineParser,
  type UnknownRecord,
} from './StreamJsonParser'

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
