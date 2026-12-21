import {
  AI_REQUEST_OPS,
  AI_REQUEST_SCOPES,
  type AiRequest,
  type AiRequestParams,
  type AiRequestScope,
  type AiRequestTarget,
} from './aiRequestProtocol'

/** The answer is written to `<requestId>.json`, so nothing that could leave the folder. */
const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/

export function readRequestId(params: AiRequestParams): string | null {
  const requestId = params['requestId']
  return typeof requestId === 'string' && REQUEST_ID_PATTERN.test(requestId)
    ? requestId
    : null
}

export type ParsedAiRequest =
  | { ok: true; request: AiRequest }
  | { ok: false; reason: 'unknown_op' | 'invalid_params'; message: string }

export function parseAiRequest(params: AiRequestParams): ParsedAiRequest {
  const op = params['op']
  if (!isOneOf(AI_REQUEST_OPS, op)) {
    return { ok: false, reason: 'unknown_op', message: `Unknown op: ${op ?? '(missing)'}` }
  }
  const taskId = readValue(params, 'taskId')
  const runId = readValue(params, 'runId')

  switch (op) {
    case 'start-ai':
      if (!taskId) return invalid('start-ai needs taskId.')
      return { ok: true, request: { op, taskId } }
    case 'stop-timer':
    case 'stop-run-timer': {
      if (op === 'stop-timer' && !('runId' in params)) {
        return { ok: true, request: taskId ? { op, taskId } : { op } }
      }
      if (!taskId || !runId) return invalid(`${op} needs taskId and runId.`)
      if (op === 'stop-timer' && !('instanceId' in params) && !('timerStartedAt' in params)) {
        return { ok: true, request: { op: 'stop-run-timer', target: { taskId, runId } } }
      }
      const instanceId = readValue(params, 'instanceId')
      const value = readValue(params, 'timerStartedAt')
      const startedAt = value && parseTimerStart(value)
      if (!instanceId || typeof startedAt !== 'number') return invalid(`${op} needs instanceId and an ISO timerStartedAt.`)
      return { ok: true, request: { op: 'stop-run-timer', target: { taskId, runId, timer: { instanceId, startedAt } } } }
    }
    case 'stop-ai': {
      const target = readTarget(taskId, runId)
      if (target === 'both') return invalid('Give taskId or runId, not both.')
      if (!target) return invalid('stop-ai needs taskId or runId.')
      return { ok: true, request: { op, target } }
    }
    case 'close-ai-tabs': {
      const target = readTarget(taskId, runId)
      if (target === 'both') return invalid('Give taskId or runId, not both.')
      const scope = readScope(params)
      if (!scope) return invalid(`scope must be one of: ${AI_REQUEST_SCOPES.join(', ')}.`)
      return { ok: true, request: target ? { op, target, scope } : { op, scope } }
    }
    case 'ai-status':
      return { ok: true, request: taskId ? { op, taskId } : { op } }
  }
}

function parseTimerStart(value: string): number | undefined {
  const match = /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.exec(value)
  const timestamp = Date.parse(value)
  if (!match || !Number.isFinite(timestamp)) return undefined
  if (new Date(match[1]).toISOString().slice(0, 10) !== match[1]) return undefined
  return timestamp
}

function isOneOf<T extends string>(values: readonly T[], value: string | undefined): value is T {
  return (values as readonly (string | undefined)[]).includes(value)
}

function readValue(params: AiRequestParams, key: string): string | undefined {
  const value = params[key]?.trim()
  return value ? value : undefined
}

function readTarget(
  taskId: string | undefined,
  runId: string | undefined,
): AiRequestTarget | 'both' | null {
  if (taskId && runId) return 'both'
  if (taskId) return { taskId }
  if (runId) return { runId }
  return null
}

function readScope(params: AiRequestParams): AiRequestScope | null {
  const scope = readValue(params, 'scope') ?? 'task'
  return isOneOf(AI_REQUEST_SCOPES, scope) ? scope : null
}

function invalid(message: string): ParsedAiRequest {
  return { ok: false, reason: 'invalid_params', message }
}
