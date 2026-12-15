/**
 * LEV-508 Step A: structured execution. Instead of a terminal, the plugin
 * talks to the AI's CLI in its machine-readable mode: it writes each user
 * message as one JSON line and reads the AI's events as JSON lines. That is
 * what lets a bot run unattended, answer a card with --resume, and run
 * "reply-only" (no tools at all, so it cannot write anything).
 *
 * Claude Code is wired end to end. The other three agents' structured
 * commands are listed so the table is complete; their protocols (Codex
 * app-server JSON-RPC, ACP for Antigravity and Cursor) are not driven yet.
 */
import type { AiTaskHost } from '../types'
import type { SpawnedProcessHandle, SpawnProcessRequest } from '../services/NodeProcessGateway'

export type StructuredProtocol = 'claude-stream-json' | 'codex-app-server' | 'acp'

export interface StructuredCommandSpec {
  protocol: StructuredProtocol
  /** Arguments after the binary (and its argv prefix). */
  args(options: StructuredOptions): string[]
  /** Whether this plugin drives the protocol yet. */
  supported: boolean
}

export interface StructuredOptions {
  /** Reply-only: no tools at all — the AI can only answer in text. */
  readOnly?: boolean
  /** Continue an earlier conversation. */
  resumeSessionId?: string
  /** With resume: continue in a copy, leaving the original conversation as it was. */
  forkSession?: boolean
  /** Claude Code validates the final answer against this JSON Schema. */
  jsonSchema?: Record<string, unknown>
  model?: string
  extraArgs?: readonly string[]
}

export const STRUCTURED_COMMANDS: Record<AiTaskHost, StructuredCommandSpec> = {
  claude: {
    protocol: 'claude-stream-json',
    supported: true,
    args: (o) => [
      '-p',
      '--verbose',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      // Reply-only: no built-in tools and no MCP servers, so nothing can be written.
      ...(o.readOnly ? ['--tools', '', '--strict-mcp-config'] : []),
      ...(o.resumeSessionId ? ['--resume', o.resumeSessionId] : []),
      ...(o.resumeSessionId && o.forkSession ? ['--fork-session'] : []),
      ...(o.jsonSchema ? ['--json-schema', JSON.stringify(o.jsonSchema)] : []),
      ...(o.model ? ['--model', o.model] : []),
      ...(o.extraArgs ?? []),
    ],
  },
  codex: {
    protocol: 'codex-app-server',
    supported: false,
    args: () => ['app-server'],
  },
  antigravity: {
    protocol: 'acp',
    supported: false,
    args: () => ['acp'],
  },
  cursor: {
    protocol: 'acp',
    supported: false,
    args: () => ['--disable-auto-update', 'acp'],
  },
}

export type StructuredEvent =
  | { kind: 'session'; sessionId: string }
  | { kind: 'text'; text: string }
  | { kind: 'tool'; name: string }
  | { kind: 'result'; text: string; isError: boolean; sessionId?: string; structured?: unknown }
  | { kind: 'stderr'; text: string }

const STRUCTURED_OUTPUT_TOOL = 'StructuredOutput'

/** One line of Claude Code's stream-json output, as the events the plugin uses. */
export function parseClaudeStructuredLine(line: string): StructuredEvent[] {
  const trimmed = line.trim()
  if (!trimmed.startsWith('{')) return []
  let data: Record<string, unknown>
  try {
    data = JSON.parse(trimmed) as Record<string, unknown>
  } catch {
    return []
  }
  const type = data['type']
  if (type === 'system' && data['subtype'] === 'init' && typeof data['session_id'] === 'string') {
    return [{ kind: 'session', sessionId: data['session_id'] }]
  }
  if (type === 'assistant') {
    const message = data['message'] as { content?: unknown } | undefined
    const content = Array.isArray(message?.content) ? (message.content as Record<string, unknown>[]) : []
    const events: StructuredEvent[] = []
    for (const part of content) {
      if (part['type'] === 'text' && typeof part['text'] === 'string') events.push({ kind: 'text', text: part['text'] })
      // --json-schema answers through a StructuredOutput tool call; that is the answer, not a tool.
      if (part['type'] === 'tool_use' && typeof part['name'] === 'string' && part['name'] !== STRUCTURED_OUTPUT_TOOL) {
        events.push({ kind: 'tool', name: part['name'] })
      }
    }
    return events
  }
  if (type === 'result') {
    return [
      {
        kind: 'result',
        text: typeof data['result'] === 'string' ? data['result'] : '',
        isError: data['is_error'] === true || (typeof data['subtype'] === 'string' && data['subtype'] !== 'success'),
        sessionId: typeof data['session_id'] === 'string' ? data['session_id'] : undefined,
        structured: data['structured_output'],
      },
    ]
  }
  return []
}

/** A user message as Claude Code's stream-json input takes it. */
export function claudeUserMessage(text: string): string {
  return `${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } })}\n`
}

export interface StructuredGateway {
  getBaseEnv(): Record<string, string | undefined>
  spawnProcess(request: SpawnProcessRequest): SpawnedProcessHandle
}

export interface StructuredLaunch {
  binaryPath: string
  binaryArgsPrefix?: readonly string[]
  binaryEnvPatch?: Readonly<Record<string, string | undefined>>
}

export interface StructuredTurnResult {
  text: string
  isError: boolean
  sessionId?: string
  structured?: unknown
  tools: string[]
}

/**
 * One conversation with Claude Code in stream-json: send() a message, and
 * the promise settles with that turn's result. The process stays up between
 * turns, so a follow-up keeps the context; close() ends it.
 */
export class ClaudeStructuredSession {
  private readonly handle: SpawnedProcessHandle
  private buffer = ''
  private pending: { resolve(r: StructuredTurnResult): void; reject(e: Error): void; texts: string[]; tools: string[] } | null = null
  private exited = false
  private stderr = ''
  sessionId: string | undefined
  private readonly listeners: ((event: StructuredEvent) => void)[] = []

  constructor(gateway: StructuredGateway, launch: StructuredLaunch, cwd: string, options: StructuredOptions = {}) {
    const env = { ...gateway.getBaseEnv(), ...(launch.binaryEnvPatch ?? {}) }
    this.sessionId = options.resumeSessionId
    this.handle = gateway.spawnProcess({
      command: launch.binaryPath,
      args: [...(launch.binaryArgsPrefix ?? []), ...STRUCTURED_COMMANDS.claude.args(options)],
      cwd,
      env,
      stdinMode: 'pipe',
    })
    this.handle.onStdout((chunk) => this.onStdout(chunk))
    this.handle.onStderr((chunk) => {
      this.stderr = (this.stderr + chunk).slice(-4000)
    })
    this.handle.onLaunchError?.((error) => this.fail(new Error(`Could not start Claude Code: ${error.message}`)))
    this.handle.onExit((code) => {
      this.exited = true
      this.fail(new Error(`Claude Code ended (${code ?? 'signal'})${this.stderr ? `: ${this.stderr.trim().slice(-400)}` : ''}`))
    })
  }

  onEvent(listener: (event: StructuredEvent) => void): void {
    this.listeners.push(listener)
  }

  send(text: string): Promise<StructuredTurnResult> {
    if (this.exited) return Promise.reject(new Error('Claude Code is not running'))
    if (this.pending) return Promise.reject(new Error('A turn is already running'))
    if (!this.handle.writeStdin) return Promise.reject(new Error('No stdin'))
    const promise = new Promise<StructuredTurnResult>((resolve, reject) => {
      this.pending = { resolve, reject, texts: [], tools: [] }
    })
    this.handle.writeStdin(claudeUserMessage(text))
    return promise
  }

  close(): void {
    if (!this.exited) this.handle.kill('SIGTERM')
  }

  private onStdout(chunk: string): void {
    this.buffer += chunk
    let index = this.buffer.indexOf('\n')
    while (index >= 0) {
      const line = this.buffer.slice(0, index)
      this.buffer = this.buffer.slice(index + 1)
      for (const event of parseClaudeStructuredLine(line)) this.emit(event)
      index = this.buffer.indexOf('\n')
    }
  }

  private emit(event: StructuredEvent): void {
    if (event.kind === 'session') this.sessionId = event.sessionId
    for (const listener of this.listeners) listener(event)
    const pending = this.pending
    if (!pending) return
    if (event.kind === 'text') pending.texts.push(event.text)
    if (event.kind === 'tool') pending.tools.push(event.name)
    if (event.kind === 'result') {
      this.pending = null
      if (event.sessionId) this.sessionId = event.sessionId
      pending.resolve({
        text: event.text || pending.texts.join('\n'),
        isError: event.isError,
        sessionId: this.sessionId,
        structured: event.structured,
        tools: pending.tools,
      })
    }
  }

  private fail(error: Error): void {
    const pending = this.pending
    this.pending = null
    pending?.reject(error)
  }
}

/**
 * The JSON an AI answered with: the structured output when the CLI gave one,
 * otherwise the reply text with any ``` fence around it taken off.
 */
export function extractJsonReply(result: Pick<StructuredTurnResult, 'text' | 'structured'>): unknown {
  if (result.structured !== undefined && result.structured !== null) return result.structured
  let text = result.text.trim()
  const fence = /^```[a-zA-Z]*\s*\n([\s\S]*?)\n?```\s*$/u.exec(text)
  if (fence?.[1] !== undefined) text = fence[1].trim()
  if (!text.startsWith('{') && !text.startsWith('[')) {
    const start = text.search(/[{[]/u)
    if (start < 0) throw new Error('The reply has no JSON')
    text = text.slice(start)
  }
  return JSON.parse(text) as unknown
}
