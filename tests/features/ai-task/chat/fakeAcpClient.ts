import type { ContentBlock, SessionConfigOption, SessionUpdate, StopReason } from '@agentclientprotocol/sdk'
import type { QuotaStatusResponse } from '@agentclientprotocol/sdk/unstable'
import { AcpExitError, type AcpClient, type AcpClientEvents, type AcpSignInMethod } from '@/features/ai-task/acp/AcpClient'
import { defaultChatSessionArgs, type AcpLaunch } from '@/features/ai-task/acp/acpAgents'
import type { AcpSetupItem } from '@/features/ai-task/acp/acpSetup'
import { chatLaunchSettings } from '@/features/ai-task/chat/chatLaunchSettings'
import { ChatConversation, type ChatConversationDeps } from '@/features/ai-task/chat/ChatConversation'

export const READY: AcpSetupItem[] = [
  { id: 'cli', state: { kind: 'ok' } },
  { id: 'signIn', state: { kind: 'ok' } },
]

/** The permissions Claude Code and Codex offer. */
const OFFERED = [['default', 'auto', 'acceptEdits', 'plan', 'bypassPermissions'], ['read-only', 'workspace-write', 'agent', 'agent-full-access']]

/** What an agent answers as it opens a past chat again that goes on in Auto. */
export const IN_AUTO = {
  configOptions: [{ id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'auto', options: [{ value: 'auto', name: 'Auto' }] }],
}

/** An agent that answers when the test says so. */
export class FakeAcpClient {
  readonly prompts: ContentBlock[][] = []
  readonly launch: AcpLaunch
  stopped = false
  cancelled = 0
  sessions: string[] = []
  promptCapabilities = { image: true, embeddedContext: true }
  signInMethods: AcpSignInMethod[] = []
  auth: 'authenticated' | 'unauthenticated' | 'unknown' = 'authenticated'
  configOptions: SessionConfigOption[] = []
  /** As Claude Code and Codex do, a chat says which permission it is in when it opens; undefined for an agent that does not. */
  startingMode: string | undefined
  /** What is left of the plan; undefined when the agent cannot say so. */
  quota: QuotaStatusResponse | undefined
  replayed = true
  isRunning = false
  /** Set to make the start or the opening of the conversation fail. */
  failStart: Error | null = null
  failSession: Error | null = null
  /** What it says to a message in the middle of a turn; undefined when it takes none. */
  steering: (() => Promise<boolean>) | undefined
  readonly steered: ContentBlock[][] = []
  private turn: { resolve: (reason: StopReason) => void; reject: (error: Error) => void } | null = null

  constructor(
    { launch, events }: { launch: AcpLaunch; events: AcpClientEvents },
    /** What the agent says of a conversation it opens again. */
    private readonly history: readonly SessionUpdate[] = [],
  ) {
    this.launch = launch
    this.events = events
  }

  readonly events: AcpClientEvents

  async start(): Promise<void> {
    if (this.failStart) throw this.failStart
    this.isRunning = true
  }

  async newSession(): Promise<string> {
    if (this.failSession) throw this.failSession
    this.sessions.push('new')
    this.sayMode()
    return 'session-1'
  }

  /** For a chat it opens again it offers the others, too. */
  sayMode(isPast = false): void {
    const { startingMode: mode } = this
    if (mode && !this.configOptions.some(({ category }) => category === 'mode')) {
      this.configOptions = [...this.configOptions, { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: mode, options: [...new Set([mode, ...(isPast && OFFERED.find((all) => all.includes(mode)) || [])])].map((value) => ({ value, name: value })) }]
    }
    this.events.onConfig?.(this.configOptions)
  }

  async resumeSession(id: string): Promise<{ replayed: boolean }> {
    if (this.failSession) throw this.failSession
    this.sessions.push(id)
    this.sayMode(true)
    if (this.replayed) this.history.forEach((update) => this.events.onUpdate(update))
    return { replayed: this.replayed }
  }

  /** Calls `onEndTurn` as AcpClient does: before what waits for the reply goes on. */
  prompt(blocks: ContentBlock[], onEndTurn?: () => void): Promise<StopReason> {
    if (!this.isRunning) return Promise.reject(new AcpExitError('It has ended', null))
    this.prompts.push(blocks)
    return new Promise((resolve, reject) => {
      this.turn = {
        resolve: (reason) => {
          if (reason === 'end_turn') onEndTurn?.()
          resolve(reason)
        },
        reject,
      }
    })
  }

  get canSteer(): boolean {
    return this.steering !== undefined
  }

  async steer(blocks: ContentBlock[], onTaken: () => void): Promise<boolean> {
    this.steered.push(blocks)
    const isTaken = (await this.steering?.()) ?? false
    if (this.stopped) throw new AcpExitError('It has ended', null)
    if (isTaken) onTaken()
    return isTaken
  }

  cancelTurn(): void {
    this.cancelled += 1
    this.finish('cancelled')
  }

  async setConfigOption(id: string, value: string): Promise<void> {
    this.configOptions = this.configOptions.map((option) =>
      option.id === id ? ({ ...option, currentValue: value } as SessionConfigOption) : option,
    )
    this.events.onConfig?.(this.configOptions)
  }

  async authState(): Promise<'authenticated' | 'unauthenticated' | 'unknown'> {
    return this.auth
  }

  async readQuota(): Promise<QuotaStatusResponse | undefined> {
    return this.quota
  }

  async signIn(): Promise<void> {
    this.auth = 'authenticated'
  }

  cancelSignIn(): void {}

  stop(): void {
    this.stopped = true
    this.isRunning = false
  }

  // --- what the test makes it do ---

  get lastPrompt(): string {
    const block = this.prompts[this.prompts.length - 1]?.[0]
    return block?.type === 'text' ? block.text : ''
  }

  say(text: string): void {
    this.events.onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
  }

  finish(reason: StopReason = 'end_turn'): void {
    this.turn?.resolve(reason)
    this.turn = null
  }

  fail(error: Error): void {
    this.turn?.reject(error)
    this.turn = null
  }

  /** Its process ends by itself. */
  die(message = 'out of memory'): void {
    const error = new AcpExitError(message, 1)
    this.isRunning = false
    this.events.onExit(error)
    this.fail(error)
  }
}

/** The permission a chat asks for when it is new, and is still in when it is opened again. Its agent says so. A new run of a task is not asked here. */
export function startingModeOf({ settings, env, host, sessionId }: Pick<ChatConversationDeps, 'settings' | 'env' | 'host' | 'sessionId'>): string | undefined {
  if (!sessionId && Object.keys(env ?? {}).length) return undefined
  return settings?.mode ?? (sessionId ? chatLaunchSettings(host, defaultChatSessionArgs(host)).mode : undefined)
}

export function fakeConversation(
  overrides: Partial<ChatConversationDeps> & { setUp?: (client: FakeAcpClient) => void; history?: readonly SessionUpdate[] } = {},
): { chat: ChatConversation; clients: FakeAcpClient[] } {
  const { setUp, history, ...deps } = overrides
  const clients: FakeAcpClient[] = []
  const chat = new ChatConversation({
    host: 'claude',
    cwd: '/vault',
    clientVersion: '1.0.0',
    gateway: { spawnProcess: () => { throw new Error('No process in a test') } },
    resolveLaunch: async () => ({ command: 'agent', args: [], env: {} }),
    checkSetup: async () => READY,
    noteUri: (path) => `file:///vault/${path}`,
    readNote: async (path) => `text of ${path}`,
    noticeText: (notice) => (typeof notice === 'string' ? notice : `missing ${notice.missing}`),
    createClient: (options) => {
      const client = new FakeAcpClient(options, history)
      setUp?.(client)
      clients.push(client)
      return client as unknown as AcpClient
    },
    ...deps,
  })
  return { chat, clients }
}
