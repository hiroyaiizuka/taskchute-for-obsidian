/**
 * One agent process and the conversation with it over ACP. The plugin is the
 * client: it answers the agent's permission requests and receives what
 * happens in the conversation. Nothing here knows how any of it is shown.
 */

import type {
  AgentCapabilities,
  AuthMethod,
  AuthStatusResponse,
  ContentBlock,
  InitializeResponse,
  LoadSessionResponse,
  NewSessionResponse,
  PromptCapabilities,
  PromptResponse,
  RequestPermissionOutcome,
  RequestPermissionRequest,
  SessionConfigOption,
  SessionNotification,
  SessionUpdate,
  SetSessionConfigOptionResponse,
  StopReason,
} from '@agentclientprotocol/sdk'
import type { AgentCapabilities as UnstableCapabilities, QuotaStatusResponse } from '@agentclientprotocol/sdk/unstable'
import { stableTimeoutSource } from '@/utils/stableTimer'
import type { ProcessGateway, SpawnedProcessHandle } from '../services/NodeProcessGateway'
import { manualModeForNewChat, type AcpLaunch } from './acpAgents'
import { AcpConnection, AcpRequestError } from './AcpConnection'

const PROTOCOL_VERSION = 1
/** Not of the protocol itself: Claude's and Codex's adapters offer it. */
const STEER_METHOD = '_session/steering'
const AUTH_REQUIRED = -32000
/** Not every agent uses the code for a missing sign-in. */
const AUTH_MESSAGE = /api key is missing|not logged in|failed to authenticate/iu
const STDERR_KEEP = 4_000
/** How long an agent told to stop has before it is killed. */
const STOP_GRACE_MS = 3_000

function promptStopReason(answer: PromptResponse, sessionId: string): StopReason | undefined {
  if (!answer || typeof answer !== 'object' || Array.isArray(answer) ||
      ('sessionId' in answer && answer.sessionId !== sessionId) ||
      (answer._meta != null && (typeof answer._meta !== 'object' || Array.isArray(answer._meta)))) return
  const { stopReason } = answer
  if (['end_turn', 'cancelled', 'refusal', 'max_tokens', 'max_turn_requests'].includes(stopReason)) return stopReason
}

export interface AcpClientEvents {
  onUpdate(update: SessionUpdate): void
  /** `signal` aborts when the question is over without an answer: the turn was stopped, or the agent withdrew it. */
  onPermission(request: RequestPermissionRequest, signal: AbortSignal): Promise<RequestPermissionOutcome>
  /** The agent ended without being told to. */
  onExit(error: AcpExitError): void
  onConfig?(options: SessionConfigOption[], changedMode?: string): void
  /** What is left of the account's plan changed. */
  onQuota?(status: QuotaStatusResponse): void
}

/** A sign-in that a button can start: it opens the browser and needs no typing. */
export interface AcpSignInMethod {
  id: string
  name: string
  /** For a sign-in that is a command of the agent; others go through `authenticate`. */
  command?: { args: string[]; env: Record<string, string> }
}

export class AcpAuthRequiredError extends Error {
  constructor(
    message: string,
    readonly methods: readonly AcpSignInMethod[],
    readonly refused = true,
  ) {
    super(message)
    this.name = 'AcpAuthRequiredError'
  }
}

export class AcpSignInCancelledError extends Error {
  constructor() {
    super('The sign-in was cancelled')
    this.name = 'AcpSignInCancelledError'
  }
}

/** The agent's process ended, or never started. `message` is what it said last. */
export class AcpExitError extends Error {
  constructor(
    message: string,
    readonly code: number | null,
  ) {
    super(message)
    this.name = 'AcpExitError'
  }
}

export interface AcpClientOptions {
  launch: AcpLaunch
  cwd: string
  clientVersion: string
  gateway: Pick<ProcessGateway, 'spawnProcess'>
  events: AcpClientEvents
}

/** Its specification is not final: an agent of another version may answer in another shape. */
function isQuotaStatus(value: unknown): value is QuotaStatusResponse {
  const pools = (value as Partial<QuotaStatusResponse> | null | undefined)?.pools
  return Array.isArray(pools) && pools.every((pool) => typeof pool?.poolId === 'string' && Array.isArray(pool.meters))
}

export class AcpClient {
  private process: SpawnedProcessHandle | null = null
  private connection: AcpConnection | null = null
  private signingIn: AbortController | null = null
  private stderr = ''
  private stopping = false
  private sessionId: string | null = null
  private sessionRevision = 0
  private protocolConfirmed = false
  private manualMode?: SessionConfigOption
  private confirmedModeRevision = 0
  private configRevision = 0
  /** While a conversation is being opened: what arrived about others than the current one. */
  private early: SessionNotification[] | null = null
  private readonly openPermissions = new Set<AbortController>()
  /** The turn was told to stop but has not ended yet. */
  private cancelling = false
  /** Messages the agent has not finished answering. */
  private turns = 0
  private capabilities: AgentCapabilities & Pick<UnstableCapabilities, 'quota'> = {}
  private methods: AcpSignInMethod[] = []
  private steers = false
  /** The settings of the session, such as its model. */
  configOptions: SessionConfigOption[] = []
  agentVersion: string | undefined

  constructor(private readonly options: AcpClientOptions) {}

  get currentSessionId(): string | null {
    return this.sessionId
  }

  get isRunning(): boolean {
    return this.connection !== null
  }

  /** What a message may hold besides text. */
  get promptCapabilities(): PromptCapabilities {
    return this.capabilities.promptCapabilities ?? {}
  }

  get signInMethods(): readonly AcpSignInMethod[] {
    return this.methods
  }

  get canResume(): boolean {
    return Boolean(this.capabilities.loadSession || this.capabilities.sessionCapabilities?.resume)
  }

  /** Whether it takes a message in the middle of a turn. */
  get canSteer(): boolean {
    return this.steers
  }

  /** Starts the process and agrees on the protocol. No conversation is open yet. */
  async start(): Promise<void> {
    if (this.process) throw new Error('The agent is already started')
    const process = this.spawn([], {})
    const connection = new AcpConnection((line) => process.writeStdin?.(line), {
      onRequest: (method, params, signal) =>
        method === 'session/request_permission'
          ? this.askPermission(params as RequestPermissionRequest, signal)
          : undefined,
      onNotification: (method, params) => {
        if (method === 'session/update') this.receiveUpdate(params as SessionNotification)
        else if (method === 'quota/status_update' && !this.stopping && isQuotaStatus(params)) this.options.events.onQuota?.(params)
      },
    })
    this.process = process
    this.connection = connection
    let launchError: string | undefined
    process.onLaunchError?.((error) => {
      launchError = error.message
    })
    process.onStderr((text) => {
      this.stderr = (this.stderr + text).slice(-STDERR_KEEP)
    })
    process.onStdout((text) => connection.receive(text))
    process.onExit((code) => {
      const error = new AcpExitError(launchError ?? this.stderr.trim(), code)
      connection.close(error)
      this.settlePermissions()
      if (this.process !== process) return
      this.process = null
      this.connection = null
      if (!this.stopping) this.options.events.onExit(error)
    })

    const agent = await connection.request<InitializeResponse>('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        auth: { terminal: true },
      },
      clientInfo: { name: 'taskchute-plus', version: this.options.clientVersion },
    })
    this.protocolConfirmed = agent.protocolVersion === PROTOCOL_VERSION
    this.capabilities = agent.agentCapabilities ?? {}
    this.methods = signInMethods(agent.authMethods ?? [])
    this.agentVersion = agent.agentInfo?.version
    this.steers = (agent._meta?.['steering'] as { supported?: unknown } | undefined)?.supported === true
  }

  /** Whether the agent is signed in, for one that can say so. */
  async authState(): Promise<'authenticated' | 'unauthenticated' | 'unknown'> {
    if (!this.capabilities.auth?.status) return 'unknown'
    const { state } = await this.request<AuthStatusResponse>('auth/status', {})
    if (state === 'authenticated' || state === 'not_required') return 'authenticated'
    return state === 'unauthenticated' ? 'unauthenticated' : 'unknown'
  }

  /**
   * What is left of the account's plan; undefined for an agent that cannot say
   * so. Claude Code only knows once a conversation is open: before that, there
   * is nothing in it.
   */
  async readQuota(): Promise<QuotaStatusResponse | undefined> {
    if (!this.capabilities.quota) return undefined
    const status = await this.request<unknown>('quota/status', {})
    return isQuotaStatus(status) ? status : undefined
  }

  /** Runs a sign-in until the browser is done with it. Fails with AcpSignInCancelledError when cancelled. */
  async signIn(method: AcpSignInMethod): Promise<void> {
    this.cancelSignIn()
    const cancelled = new AbortController()
    this.signingIn = cancelled
    try {
      await (method.command
        ? this.runSignIn(method.command, cancelled.signal)
        : this.request('authenticate', { methodId: method.id }, cancelled.signal))
    } finally {
      if (this.signingIn === cancelled) this.signingIn = null
    }
  }

  cancelSignIn(): void {
    this.signingIn?.abort(new AcpSignInCancelledError())
    this.signingIn = null
  }

  private async runSignIn(command: NonNullable<AcpSignInMethod['command']>, signal: AbortSignal): Promise<void> {
    const process = this.spawn(command.args, command.env)
    let output = ''
    const collect = (text: string): void => {
      output = (output + text).slice(-STDERR_KEEP)
    }
    process.onStdout(collect)
    process.onStderr(collect)
    await new Promise<void>((resolve, reject) => {
      signal.addEventListener('abort', () => {
        process.kill('SIGTERM')
        reject(signal.reason as Error)
      })
      process.onExit((code) => {
        if (code === 0) resolve()
        else reject(new AcpExitError(readableEnd(output), code))
      })
    })
  }

  /** Opens a new conversation. The one before is ended once this one is there. */
  /** `meta` is what only this agent understands. */
  async newSession(meta?: Readonly<Record<string, unknown>>): Promise<string> {
    return this.openSession(async () => {
      const session = await this.request<NewSessionResponse>('session/new', {
        cwd: this.options.cwd,
        mcpServers: [],
        ...(meta ? { _meta: meta } : {}),
      })
      return { id: session.sessionId, configOptions: session.configOptions, manualMode: manualModeForNewChat(this.options.launch) }
    })
  }

  /**
   * Goes on with an earlier conversation, ending the one before. `replayed`
   * tells whether the agent sent what was said in it, through `onUpdate`,
   * before this resolved.
   */
  async resumeSession(sessionId: string, meta?: Readonly<Record<string, unknown>>, keepManualMode = false): Promise<{ replayed: boolean }> {
    const replayed = Boolean(this.capabilities.loadSession)
    await this.openSession(async () => {
      const session = await this.request<LoadSessionResponse | null>(
        replayed ? 'session/load' : 'session/resume',
        { sessionId, cwd: this.options.cwd, mcpServers: [], ...(meta ? { _meta: meta } : {}) },
      )
      const manualMode = keepManualMode ? manualModeForNewChat(this.options.launch) : undefined
      return { id: sessionId, configOptions: session?.configOptions, manualMode }
    })
    return { replayed }
  }

  /** Until `open` is done, the conversation before goes on as it was. */
  private async openSession(
    open: () => Promise<{ id: string; configOptions?: SessionConfigOption[] | null; manualMode?: SessionConfigOption }>,
  ): Promise<string> {
    const early: SessionNotification[] = []
    this.early = early
    try {
      const { id, configOptions, manualMode } = await open()
      if (this.sessionId !== null && this.sessionId !== id) this.leaveSession(this.sessionId)
      this.sessionRevision += 1
      this.sessionId = id
      this.manualMode = manualMode
      this.setConfig(configOptions ?? (manualMode ? [] : undefined))
      this.early = null
      for (const update of early) this.receiveUpdate(update)
      return id
    } finally {
      this.early = null
    }
  }

  private leaveSession(sessionId: string): void {
    if (this.turns > 0) this.cancelTurn()
    this.cancelling = false
    if (!this.capabilities.sessionCapabilities?.close) return
    // It is out of sight either way.
    this.request('session/close', { sessionId }).catch(() => undefined)
  }

  /** Sends a message; resolves when the agent has finished its turn. */
  async prompt(prompt: ContentBlock[], onEndTurn?: () => void): Promise<StopReason> {
    const sessionId = this.requireSession()
    const { connection, sessionRevision } = this
    const current = () => this.connection === connection &&
      this.sessionRevision === sessionRevision && this.sessionId === sessionId && !!sessionId && !this.stopping
    this.cancelling = false
    this.turns += 1
    try {
      // A process can exit after its answer, before the awaiting caller runs.
      let reason: StopReason | undefined
      await this.request<PromptResponse>('session/prompt', { sessionId, prompt }, undefined, (answer) => {
        reason = promptStopReason(answer, sessionId)
        if (reason === 'end_turn' && this.protocolConfirmed && current() && !this.cancelling) onEndTurn?.()
      })
      if (!reason) throw new Error('Invalid session/prompt result')
      return reason
    } catch (error) {
      if (error instanceof AcpAuthRequiredError) {
        if (!current()) throw new Error('Unmatched session/prompt error')
        if (!this.protocolConfirmed) throw new AcpAuthRequiredError(error.message, error.methods, false)
      }
      // Only an answer for this session says that the message got there.
      if (error instanceof AcpRequestError && (!current() || !this.protocolConfirmed)) throw new Error(error.message)
      throw error
    } finally {
      this.turns -= 1
      if (this.turns === 0) this.cancelling = false
    }
  }

  /**
   * Hands a message over to the turn that is running, which reads it at its next
   * step and does not stop for it. False when no turn is running any more: the
   * message is not taken then. `onTaken` runs before anything said after it.
   */
  async steer(prompt: ContentBlock[], onTaken: () => void): Promise<boolean> {
    const params = { sessionId: this.requireSession(), prompt, _meta: { steering: { idleBehavior: 'promptRequired' } } }
    const isTaken = ({ outcome }: { outcome: string }): boolean => outcome !== 'promptRequired'
    return isTaken(await this.request<{ outcome: string }>(STEER_METHOD, params, undefined, (answer) => isTaken(answer) && onTaken()))
  }

  /** Ends the current turn; `prompt` then resolves with 'cancelled'. */
  cancelTurn(): void {
    if (!this.connection || this.sessionId === null) return
    this.cancelling = this.turns > 0
    this.connection.notify('session/cancel', { sessionId: this.sessionId })
    this.settlePermissions()
  }

  async setConfigOption(configId: string, value: string | boolean, observeMode?: (mode: string | undefined) => void): Promise<void> {
    const sessionId = this.requireSession()
    if (this.manualMode?.id === configId && this.manualMode.currentValue === value) return
    const changesMode = this.configOptions.some((option) => option.id === configId && option.category === 'mode')
    const revision = ++this.configRevision
    const { configOptions } = await this.request<SetSessionConfigOptionResponse>('session/set_config_option', {
      sessionId,
      configId,
      ...(typeof value === 'boolean' ? { type: 'boolean', value } : { value }),
    })
    if (sessionId !== this.sessionId) return
    // A concurrent change can disagree with this response even if its snapshot is superseded below.
    if (observeMode) {
      const mode = configOptions?.find((option) => option.category === 'mode')
      observeMode(mode?.type === 'select' ? mode.currentValue : undefined)
    }
    if (!configOptions) return
    // Even a model change can confirm a mode. A later request alone may still be refused.
    if (revision > this.confirmedModeRevision) {
      if (configOptions.some((option) => option.category === 'mode')) this.confirmedModeRevision = revision
      if (changesMode) this.setConfig(configOptions)
      else this.updateConfig(configOptions)
    } else if (!changesMode) {
      // A delayed response for another setting may include a superseded permission mode.
      const mode = this.configOptions.find((option) => option.category === 'mode')
      const others = configOptions.filter((option) => option.category !== 'mode')
      this.setConfig(mode && mode !== this.manualMode ? [...others, mode] : others)
    }
  }

  /** Ends the process. Nothing is reported through the events after this. */
  stop(): void {
    this.stopping = true
    this.cancelSignIn()
    const process = this.process
    this.process = null
    this.connection?.close(new AcpExitError('', null))
    this.connection = null
    this.settlePermissions()
    if (!process) return
    process.kill('SIGTERM')
    const timer = stableTimeoutSource.setTimeout(() => process.kill('SIGKILL'), STOP_GRACE_MS)
    process.onExit(() => stableTimeoutSource.clearTimeout(timer))
  }

  private spawn(args: string[], env: Record<string, string>): SpawnedProcessHandle {
    const { launch, cwd, gateway } = this.options
    return gateway.spawnProcess({
      command: launch.command,
      args: [...launch.args, ...args],
      cwd,
      env: { ...launch.env, ...env },
      // A sign-in command too: some give up when their input is closed.
      stdinMode: 'pipe',
    })
  }

  private receiveUpdate(notification: SessionNotification): void {
    if (this.stopping) return
    if (notification.sessionId !== this.sessionId) {
      this.early?.push(notification)
      return
    }
    const { update } = notification
    if (update.sessionUpdate === 'config_option_update') this.updateConfig(update.configOptions, true)
    this.options.events.onUpdate(update)
  }

  private updateConfig(options: SessionConfigOption[], notification = false): void {
    const mode = options.find((option) => option.category === 'mode')
    const previous = this.configOptions.find((option) => option.category === 'mode')
    const changedMode = previous?.type === 'select' && previous !== this.manualMode &&
      mode?.type === 'select' && mode.currentValue !== previous.currentValue ? mode.currentValue : undefined
    if (notification && changedMode !== undefined) this.confirmedModeRevision = ++this.configRevision
    this.setConfig(options, changedMode)
  }

  private async askPermission(
    request: RequestPermissionRequest,
    withdrawn: AbortSignal,
  ): Promise<{ outcome: RequestPermissionOutcome }> {
    const cancelled: RequestPermissionOutcome = { outcome: 'cancelled' }
    if (this.cancelling || request.sessionId !== this.sessionId) return { outcome: cancelled }
    const over = new AbortController()
    // The agent waits for an answer also after its turn was cancelled.
    const settled = new Promise<RequestPermissionOutcome>((resolve) => {
      over.signal.addEventListener('abort', () => resolve(cancelled))
    })
    withdrawn.addEventListener('abort', () => over.abort())
    this.openPermissions.add(over)
    try {
      return { outcome: await Promise.race([this.options.events.onPermission(request, over.signal), settled]) }
    } finally {
      this.openPermissions.delete(over)
    }
  }

  private settlePermissions(): void {
    for (const permission of this.openPermissions) permission.abort()
  }

  private setConfig(options: SessionConfigOption[] | null | undefined, changedMode?: string): void {
    if (!options) return
    // An agent can report its own mode after session/new. From then on it owns the setting.
    if (options.some((option) => option.category === 'mode' || option.id === 'mode')) this.manualMode = undefined
    this.configOptions = this.manualMode ? [...options, this.manualMode] : options
    this.options.events.onConfig?.(this.configOptions, changedMode)
  }

  private async request<T>(method: string, params: unknown, signal?: AbortSignal, onAnswer?: (answer: T) => void): Promise<T> {
    if (!this.connection) throw new AcpExitError('', null)
    try {
      return await this.connection.request<T>(method, params, signal, onAnswer)
    } catch (error) {
      if (error instanceof AcpRequestError && (error.code === AUTH_REQUIRED || AUTH_MESSAGE.test(error.message))) {
        throw new AcpAuthRequiredError(error.message, this.methods, error.code === AUTH_REQUIRED)
      }
      throw error
    }
  }

  private requireSession(): string {
    if (this.sessionId === null) throw new Error('No conversation is open')
    return this.sessionId
  }
}

/** The sign-ins a button can run. An API key or a gateway would have to be typed. */
function signInMethods(methods: readonly AuthMethod[]): AcpSignInMethod[] {
  return methods.flatMap((method): AcpSignInMethod[] => {
    if (method._meta && ('api-key' in method._meta || 'gateway' in method._meta)) return []
    if (/api key/iu.test(`${method.name} ${method.description ?? ''}`)) return []
    const { id, name } = method
    // On a remote machine Claude's adapter offers its full screen CLI instead of a login command.
    if ('type' in method && method.type === 'terminal' && !method.args?.some((arg) => arg.includes('login'))) return []
    return 'type' in method && method.type === 'terminal'
      ? [{ id, name, command: { args: method.args ?? [], env: method.env ?? {} } }]
      : [{ id, name }]
  })
}

const TERMINAL_COLOURS = new RegExp(`${String.fromCharCode(0x1b)}\\[[0-9;?]*[A-Za-z]`, 'gu')

/** The last lines of a command's output, without colours and one-time links. */
function readableEnd(output: string): string {
  return output
    .replace(TERMINAL_COLOURS, '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/https?:\/\//u.test(line))
    .slice(-4)
    .join('\n')
}
