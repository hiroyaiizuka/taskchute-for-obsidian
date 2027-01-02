import { type App, Notice, type WorkspaceLeaf } from 'obsidian'
import type { SessionConfigOption } from '@agentclientprotocol/sdk'
import { AcpAuthRequiredError, AcpClient } from '@/features/ai-task/acp/AcpClient'
import { resolveAcpLaunch } from '@/features/ai-task/acp/acpAgents'
import { isSafeAiModelId } from '@/features/ai-task/config/AiTaskAdvancedOptions'
import { decodeAiTaskArgs, leavesExecMode } from '@/features/ai-task/config/AiTaskArgsCodec'
import { defaultChatSessionArgs } from '@/features/ai-task/acp/acpAgents'
import { ChatConversation } from '@/features/ai-task/chat/ChatConversation'
import { chatLaunchSettings } from '@/features/ai-task/chat/chatLaunchSettings'
import { chatAgentName, chatNoticeText } from '@/features/ai-task/chat/chatWording'
import type { SharedChatStore } from '@/features/ai-task/chat/SharedChatStore'
import { AgentSessionHistory } from '@/features/ai-task/sessions/AgentSessionHistory'
import { SessionArchiveStore } from '@/features/ai-task/sessions/SessionArchiveStore'
import type { SpawnedProcessHandle } from '@/features/ai-task/services/NodeProcessGateway'
import type { AiTaskHost } from '@/features/ai-task/types'
import { ChatView, type ChatViewHost } from '@/features/ai-task/ui/chat/ChatView'
import { BotRunner } from '@/features/bot/BotRunner'
import type { BotPlugin } from '@/features/bot/BotService'
import { BotStore } from '@/features/bot/BotStore'
import { BOT_WORDS_STORAGE_KEY } from '@/features/bot/BotWords'
import { defaultAiLaunch } from '@/features/goal/defaultAiLaunch'
import { Device, shareBotWords, taskFile } from '@tests/features/ai-task/aiRunTurnsHarness'
import { memorySessionFs } from '@tests/features/ai-task/sessions/memorySessionFs'
import { BotVault } from '@tests/features/bot/botVault'
import { setObsidianLanguage } from '@tests/utils/locale'
import { READY } from './fakeAcpClient'
import { list, settle } from './chatPane'
import { showConfirmModal } from '@/ui/modals/ConfirmModal'

const mockMenu = new Map<string, () => void>()

jest.mock('obsidian', () => {
  const base = jest
    .requireActual<typeof import('./chatPane')>('./chatPane')
    .fakeObsidian(jest.requireActual<Record<string, unknown>>('obsidian'))
  class Menu {
    constructor() {
      mockMenu.clear()
    }
    addItem(fill: (item: unknown) => void): this {
      let title = ''
      const item = {
        setTitle: (text: string) => ((title = text), item),
        setIcon: () => item,
        setChecked: () => item,
        setIsLabel: () => item,
        onClick: (press: () => void) => (mockMenu.set(title, press), item),
      }
      fill(item)
      return this
    }
    addSeparator = (): this => this
    showAtPosition = (): this => this
  }
  return {
    ...base,
    Menu,
    stringifyYaml: (value: unknown) =>
      jest.requireActual<{ stringify: (value: unknown) => string }>('yaml').stringify(value),
  }
})
jest.mock('@/features/ai-task/ui/chat/ChatList', () =>
  jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeChatList(),
)
jest.mock('@/features/ai-task/ui/TerminalViewAdapter', () =>
  jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeTerminalScreen(),
)
jest.mock('@/ui/modals/ConfirmModal', () => ({ showConfirmModal: jest.fn() }))
jest.mock('@/features/log/services/ExecutionLogService', () => ({ ExecutionLogService: jest.fn() }))
jest.mock('@/features/bot/botDigest', () => ({
  readBotDigest: async () => ({
    text: '',
    targets: new Map([['T1', { kind: 'task', hasDay: true, key: 'Course' }]]),
  }),
}))

function select(id: string, currentValue: string, choices: Record<string, string>): SessionConfigOption {
  return {
    id, category: id, name: id === 'mode' ? 'Mode' : 'Model', type: 'select', currentValue,
    options: Object.entries(choices).map(([value, name]) => ({ value, name })),
  }
}

function initialOptionsFor(host: AiTaskHost): SessionConfigOption[] | undefined {
  switch (host) {
    case 'claude': return [
      select('model', 'sonnet', { sonnet: 'Sonnet', opus: 'Opus' }),
      select('mode', 'default', { default: 'Manual', auto: 'Auto', plan: 'Plan', bypassPermissions: 'Bypass permissions', edits: 'Accept edits' }),
    ]
    case 'codex': return [
      select('mode', 'workspace-write', {
        'read-only': 'Read-only', 'workspace-write': 'Workspace access', agent: 'Auto review', 'agent-full-access': 'Full access',
      }),
    ]
    case 'antigravity': return [select('model', 'carbon', { carbon: 'Carbon', neon: 'Neon' })]
    case 'cursor': return undefined // No configOptions at all.
  }
}

interface AcpPeerOptions {
  signIn?: { ready: boolean }
  expireFirstPrompt?: boolean
  firstConfig?: 'hold' | 'refuse'
  askPermissionOnPrompt?: boolean
  replyText?: string
  startInAuto?: boolean
  noAuto?: boolean
  newWithoutMode?: boolean
  ignoreMode?: boolean
  startsIn?: string
  images?: boolean
  note?: Promise<string>
  loadInAuto?: boolean
  loadWithoutEdits?: boolean
  loadWithoutMode?: boolean
  currentModelId?: string
  history?: string[]
  refuseFirstLoad?: boolean
  refuseNew?: boolean
  modeByModel?: Record<string, string>
  holdReopen?: 'initialize' | 'session/load'
  effort?: boolean
}

/** Only the process is simulated. RPCs pass through the real AcpClient and ChatConversation. */
class FakeAcpPeer {
  readonly setConfigCalls: { configId: string; value: string }[] = []
  readonly permissionAnswers: unknown[] = []
  readonly opened: string[] = []
  readonly prompts: unknown[] = []
  readonly receivedModels: unknown[] = []
  readonly receivedEfforts: unknown[] = []
  ignoreMode = false
  ignoreModel = false
  meta: unknown
  private write: (chunk: string) => void = () => undefined
  private options: SessionConfigOption[] | undefined
  private promptId?: number
  disconnect: () => void = () => undefined
  successfulPrompts = 0
  requireSignIn = false
  holdNextConfig = false
  delayNextMode = false
  applyMode!: () => void
  releaseConfig!: () => void
  releaseOpening!: () => void
  rejectNextConfig = false
  requireConfigSignIn = false
  releaseRejection!: () => void

  get mode() {
    return this.options?.find((option) => option.category === 'mode')?.currentValue
  }

  constructor(readonly host: AiTaskHost, private readonly config: AcpPeerOptions) {
    this.holdNextConfig = config.firstConfig === 'hold'
    this.rejectNextConfig = config.firstConfig === 'refuse'
    this.ignoreMode = !!config.ignoreMode
    this.options = initialOptionsFor(host)
    if (config.currentModelId && this.options) {
      this.options[0] = select('model', config.currentModelId, { [config.currentModelId]: config.currentModelId })
    }
    if (config.effort) this.options?.push(select('thought_level', 'low', { low: 'Low', high: 'High' }))
    const mode = this.options?.find((option) => option.category === 'mode')
    if (mode?.type === 'select' && config.startsIn) mode.currentValue = config.startsIn
    if (config.newWithoutMode) this.options = this.options?.filter((option) => option !== mode)
    if (mode?.type === 'select' && config.noAuto) mode.options = [{ value: 'default', name: 'Manual' }]
  }

  private send(payload: object): void {
    this.write(JSON.stringify({ jsonrpc: '2.0', ...payload }) + '\n')
  }

  private update(update: object): void {
    this.send({ method: 'session/update', params: { sessionId: 'session', update } })
  }

  offerMode(): void {
    this.options = [select('mode', 'plan', { plan: 'Plan', manual: 'Manual' })]
    this.update({ sessionUpdate: 'config_option_update', configOptions: this.options })
  }

  restoreMode(): void {
    this.options?.push(select('mode', 'auto', { default: 'Manual', auto: 'Auto' }))
    this.reportMode('auto')
  }

  reportMode(value: string): void {
    const mode = this.options?.find((option) => option.category === 'mode')
    if (mode?.type !== 'select') throw new Error('Missing mode')
    mode.currentValue = value
    this.update({ sessionUpdate: 'config_option_update', configOptions: this.options })
  }

  private reply(): void {
    const text = this.config.replyText
    if (text) this.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
    this.send({ id: this.promptId, result: { stopReason: 'end_turn' } })
  }

  readonly handle: SpawnedProcessHandle = {
    onStdout: (listener) => { this.write = listener },
    onStderr: () => undefined,
    onExit: (listener) => { this.disconnect = () => listener(1, null) },
    kill: () => undefined,
    writeStdin: (line) => {
      const { id, method, params, result } = JSON.parse(line) as {
        id?: number; method?: string; params: { _meta?: unknown; configId: string; value: string; prompt?: unknown }; result?: unknown
      }
      if (id === undefined) return
      const opened = (response: object) => {
        if (method && method === this.config.holdReopen) this.releaseOpening = () => this.send(response)
        else this.send(response)
      }
      switch (method) {
        case 'initialize':
          if (this.config.signIn) return opened({ id, result: {
            protocolVersion: 1, agentCapabilities: { loadSession: true, auth: { status: true } },
            authMethods: [{ id: 'mock', name: 'Mock sign in' }],
          } })
          return opened({ id, result: { protocolVersion: 1, agentCapabilities: {
            loadSession: true, promptCapabilities: { image: !!this.config.images, embeddedContext: !!this.config.note },
          } } })
        case 'auth/status':
          return this.send({ id, result: { state: this.config.signIn?.ready ? 'authenticated' : 'unauthenticated' } })
        case 'authenticate':
          if (!this.config.signIn) throw new Error('Unexpected sign-in')
          this.config.signIn.ready = true
          return this.send({ id, result: {} })
        case 'session/new':
        case 'session/load':
          this.opened.push(method)
          this.meta = params._meta
          if (method === 'session/new' && this.config.refuseNew) {
            this.config.refuseNew = false
            return this.send({ id, error: { code: -32603, message: 'Internal error' } })
          }
          if (method === 'session/load' && this.config.refuseFirstLoad) {
            this.config.refuseFirstLoad = false
            return this.send({ id, error: { code: -32602, message: 'Load refused' } })
          }
          if (method === 'session/load') {
            if (this.config.loadWithoutMode) this.options = this.options?.filter((entry) => entry.category !== 'mode')
            if (this.config.loadWithoutEdits) {
              const mode = this.options?.find((entry) => entry.category === 'mode')
              if (mode?.type === 'select') mode.options = [{ value: 'default', name: 'Manual' }, { value: 'auto', name: 'Auto' }]
            }
            for (const text of this.config.history ?? []) {
              this.update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text } })
              this.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Reply' } })
            }
          }
          if (method === 'session/new' ? this.config.startInAuto : this.config.loadInAuto) {
            const mode = this.options?.find((option) => option.category === 'mode')
            if (mode?.type === 'select') mode.currentValue = 'auto'
          }
          return opened({ id, result: { sessionId: 'session', configOptions: this.options } })
        case 'session/set_config_option': {
          const { configId, value } = params
          this.setConfigCalls.push({ configId, value })
          if (this.rejectNextConfig) {
            this.rejectNextConfig = false
            this.releaseRejection = () => {
              if (this.requireConfigSignIn && this.config.signIn) {
                this.config.signIn.ready = false
                return this.send({ id, error: { code: -32000, message: 'Authentication required' } })
              }
              this.send({ id, error: { code: -32602, message: 'Mode refused' } })
            }
            return
          }
          const option = this.options?.find((entry) => entry.id === configId)
          if (option?.type !== 'select' || !option.options.some((entry) => 'value' in entry && entry.value === value)) {
            return this.send({ id, error: { code: -32602, message: 'Unknown option' } })
          }
          if (configId === 'mode' && this.delayNextMode) {
            this.delayNextMode = false
            this.applyMode = () => {
              option.currentValue = value
              const configOptions = this.options?.map((entry) => ({ ...entry }))
              this.releaseConfig = () => this.send({ id, result: { configOptions } })
            }
            return
          }
          if (!(configId === 'model' && this.ignoreModel || configId === 'mode' && this.ignoreMode)) option.currentValue = value
          const modelMode = configId === 'model' ? this.config.modeByModel?.[value] : undefined
          if (modelMode) {
            const mode = this.options?.find((item) => item.category === 'mode')
            if (mode?.type === 'select') mode.currentValue = modelMode
          }
          if (this.holdNextConfig) {
            this.holdNextConfig = false
            const configOptions = this.options?.map((entry) => ({ ...entry }))
            this.releaseConfig = () => this.send({ id, result: { configOptions } })
            return
          }
          return this.send({ id, result: { configOptions: this.options } })
        }
        case 'session/prompt':
          this.receivedModels.push(this.options?.find((option) => option.category === 'model')?.currentValue)
          this.receivedEfforts.push(this.options?.find((option) => option.category === 'thought_level')?.currentValue)
          this.prompts.push({ prompt: params.prompt, mode: this.mode })
          this.promptId = id
          if (this.requireSignIn && this.config.signIn) {
            this.config.signIn.ready = false
            return this.send({ id, error: { code: -32000, message: 'Authentication required' } })
          }
          this.successfulPrompts++
          if (!this.config.askPermissionOnPrompt) return this.reply()
          return this.send({ id: 500, method: 'session/request_permission', params: {
            sessionId: 'session', toolCall: { toolCallId: 'tool-1', title: 'Edit notes.md' },
            options: [
              { optionId: 'allow', name: 'Yes', kind: 'allow_once' },
              { optionId: 'reject', name: 'No', kind: 'reject_once' },
            ],
          } })
        case undefined:
          this.permissionAnswers.push(result)
          this.reply()
      }
    },
  }
}

function createRealAcpHarness(peerConfig: AcpPeerOptions = {}) {
  const peers: FakeAcpPeer[] = []
  const device = new Device()
  device.mode = 'chat'
  const window = device.openWindow()
  const memory = memorySessionFs('/home/u', {})
  window.deps.sessionHistory = new AgentSessionHistory(memory.fs, new Map(), new SessionArchiveStore({}))
  window.deps.chatOriginProvider = {
    getOrigin: () => ({}),
    getInstructions: async () => null,
    getMemory: async () => null,
    getGoalPath: async () => [],
    getBotInstructions: async (room) => `Bot instructions for ${room}`,
  }
  window.deps.chat = {
    quietFolder: () => '/tmp/quiet',
    checkSetup: async () => READY,
    signIn: async () => undefined,
    createConversation: (options) => {
      const gateway = {
        getBaseEnv: () => ({ PATH: '/usr/bin' }),
        getPlatform: () => 'darwin',
        isFile: async () => true,
        execCapture: async () => ({ code: 0, stdout: '22.22.1\n', stderr: '', timedOut: false }),
        spawnProcess: () => {
          const peer = new FakeAcpPeer(options.host, peers.length ? peerConfig : { ...peerConfig, holdReopen: undefined })
          peer.requireSignIn = !!peerConfig.expireFirstPrompt && !peers.length
          peers.push(peer)
          return peer.handle
        },
      }
      const locator = {
        resolve: async (id: string) => ({
          executable: `/bin/${id}`,
          argvPrefix: [],
          envPatch: {},
          source: 'path' as const,
          packageManager: 'unknown' as const,
          resolvedAt: 0,
          pathFingerprint: '',
          requiredFiles: [],
        }),
      }
      return new ChatConversation({
        ...options,
        clientVersion: '3.2.0',
        gateway,
        resolveLaunch: () =>
          resolveAcpLaunch(options.host, {
            locator,
            gateway,
            hasCodexOverride: () => false,
          }),
        checkSetup: async () => READY,
        noteUri: (path) => `file:///vault/${path}`,
        readNote: async (path) => peerConfig.note ?? `text of ${path}`,
        noticeText: (notice) => chatNoticeText(options.host, notice),
      })
    },
  }
  const { manager } = window
  const stored = new Map<string, unknown>()
  const app = {
    vault: { adapter: {} },
    metadataCache: { on: () => () => undefined },
    workspace: {
      on: () => ({}),
      offref: () => undefined,
      getMostRecentLeaf: () => null,
      iterateAllLeaves: () => undefined,
      getLeavesOfType: () => [],
    },
    loadLocalStorage: (key: string) => stored.get(key) ?? null,
    saveLocalStorage: (key: string, value: unknown) => void stored.set(key, value),
  } as unknown as App
  shareBotWords(app, window.deps)

  const views: ChatView[] = []
  const openView = async (options: { defaultHost?: AiTaskHost; bot?: { id: string; room: string; host?: AiTaskHost | null } } = {}) => {
    const defaultHost = options.defaultHost ?? 'claude'
    const host: ChatViewHost = {
      app,
      recordsFolder: () => 'TaskChute/Log',
      manager: () => manager,
      settings: () =>
        ({
          aiTaskDefaultHost: defaultHost,
          aiTaskEnabledHosts: ['claude', 'codex', 'cursor', 'antigravity'],
        }) as ReturnType<ChatViewHost['settings']>,
      ...(options.bot
        ? {
            bots: () => ({
              name: () => 'Coach',
              host: () => options.bot?.host ?? undefined,
              lastRun: () => '',
              drawBlock: () => undefined,
            }),
          }
        : {}),
      resumeTask: async () => undefined,
      stop: async ({ id }) => manager.stopRun(id),
      openSettings: () => undefined,
      projects: () => [{ path: 'Projects/Alpha.md', name: 'Alpha' }],
      projectName: (path) => (path === 'Projects/Alpha.md' ? 'Alpha' : undefined),
      goalName: () => undefined,
      startGoalChat: () => undefined,
      createProject: () => undefined,
      openNote: () => undefined,
      editProject: () => undefined,
      sharedChats: () =>
        ({ list: () => [], onChange: () => () => undefined }) as unknown as SharedChatStore,
    }
    const view = new ChatView(
      { app } as unknown as WorkspaceLeaf,
      host,
      options.bot ? { id: options.bot.id, room: options.bot.room } : undefined,
    )
    views.push(view)
    await view.onOpen()
    await settle()
    return view
  }

  const cleanup = async (): Promise<void> => {
    for (const view of views.splice(0)) {
      await view.onClose()
      view.unload()
    }
    manager.dispose()
  }

  return { device, manager, peers, peerConfig, openView, cleanup }
}

const pickerLabels = (view: ChatView): string[] =>
  Array.from(view.contentEl.querySelectorAll('.ai-chat__pickers .ai-chat__picker'), (button) => button.textContent ?? '')

const WARNING = 'Delivery unconfirmed. Resending may create a duplicate.'
const unconfirmed = (text: string) => ({ text, isHeld: true, deliveryWarning: WARNING })
/** "Send now" beside the message, or "Resend" and agreeing that it may arrive twice. */
async function sendOne(chat: ChatConversation, text: string): Promise<void> {
  const draft = chat.queue.find((queued) => queued.text === text)
  if (!draft) throw new Error(`"${text}" does not wait`)
  if (!draft.deliveryWarning) await chat.sendNow(draft.id)
  else {
    const delivery = chat.deliveries.find((each) => each.text === text && each.evidence === 'unknown')
    const choice = delivery && chat.prepareResend(delivery, chat, () => true)
    if (!choice?.confirmDuplicate) throw new Error(`"${text}" cannot be sent again`)
    void choice.confirmDuplicate()
  }
  await settle()
}
const noticeTexts = (chat: ChatConversation | undefined): string[] =>
  (chat?.items ?? []).flatMap((item) => (item.kind === 'notice' ? [item.text] : []))

const harnesses: ReturnType<typeof createRealAcpHarness>[] = []
function setup(options?: AcpPeerOptions) {
  const harness = createRealAcpHarness(options)
  harnesses.push(harness)
  return harness
}

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['Date'] })
})

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.cleanup()
  jest.useRealTimers()
  setObsidianLanguage('en')
  document.body.empty()
})

async function typeBeforeSending(view: ChatView): Promise<void> {
  await settle(100)
  const input = view.contentEl.querySelector<HTMLTextAreaElement>('.ai-chat__input')!
  input.value = 'Draft'
  input.dispatchEvent(new Event('input'))
  await settle(100)
}

async function openChat(host: AiTaskHost, surface = 'right sidebar + menu', config: AcpPeerOptions = {}) {
  const { openView, peers, manager } = setup({ askPermissionOnPrompt: true, ...config })
  const bot = surface === 'bot + chat' ? { id: 'coach', room: 'Bots/Coach', host } : undefined
  const view = await openView({ defaultHost: host, bot })
  if (bot) {
    view.contentEl.querySelector<HTMLElement>('[data-focus="new"]')!.click()
    mockMenu.get(chatAgentName(host))!()
    await settle(100)
    expect(peers).toHaveLength(0)
    expect(manager.getRuns()).toHaveLength(0)
  } else if (surface === 'project + chat') {
    list().createIn('Projects/Alpha.md')
  } else {
    view.contentEl.querySelector<HTMLElement>('.ai-chat__new')!.click()
    mockMenu.get(chatAgentName(host))!()
  }
  await typeBeforeSending(view)
  expect(peers).toHaveLength(1)
  expect(peers[0].host).toBe(host)
  const [run] = manager.getRuns()
  expect(run.origin?.bot).toBe(bot?.room)
  expect(run.origin?.project).toBe(surface === 'project + chat' ? 'Projects/Alpha.md' : undefined)
  const chat = manager.getConversation(run.id)!
  expect(chat.items.filter((item) => item.kind === 'user').map(item => item.text)).toEqual([])
  if (!config.noAuto) expect(noticeTexts(chat)).toEqual([])
  return { chat, view, peer: peers[0], peers, manager }
}

describe.each(['en', 'ja'] as const)('locale %s', (locale) => {
  beforeEach(() => setObsidianLanguage(locale))
  describe.each(['right sidebar + menu', 'project + chat', 'bot + chat'])('%s', (surface) => {
    test.each([
      ['claude', 'auto', 'Auto', '自動'],
      ['codex', 'agent', 'Auto review', '自動で確認'],
    ] as const)('starts %s in ACP mode %s', async (host, value, english, japanese) => {
      const { view, peer } = await openChat(host, surface)
      expect(peer.setConfigCalls).toEqual([{ configId: 'mode', value }])
      expect(pickerLabels(view)).toContain(locale === 'ja' ? japanese : english)
    })

    test.each(['antigravity', 'cursor'] as const)('shows Manual without a warning or RPC on %s', async (host) => {
      const { chat, view, peer } = await openChat(host, surface)
      const label = locale === 'ja' ? '毎回確認（固定）' : 'Manual (fixed)'
      expect(pickerLabels(view)).toContain(label)
      await chat.setOption('mode', 'manual')
      expect(peer.setConfigCalls).toEqual([])
      expect(noticeTexts(chat)).toEqual([])
      if (host === 'antigravity') {
        await chat.setOption('model', 'neon')
        await settle(100)
        expect(peer.setConfigCalls).toEqual([{ configId: 'model', value: 'neon' }])
        expect(pickerLabels(view)).toContain(label)
      }
    })
  })
})

test.each(['antigravity', 'cursor'] as const)('%s waits for permission and honors a later real mode', async (host) => {
  const { chat, view, peer } = await openChat(host)
  chat.send({ text: 'Edit my note', attachments: [] })
  await settle()
  expect(chat.needsUser).toBe(true)
  expect(peer.permissionAnswers).toEqual([])
  chat.answer(chat.items.find((item) => item.kind === 'permission')!.id, 'allow')
  await settle()
  expect(peer.permissionAnswers).toEqual([{ outcome: { outcome: 'selected', optionId: 'allow' } }])
  peer.offerMode()
  await settle(100)
  expect(pickerLabels(view)).toContain('Plan')
  expect(pickerLabels(view)).not.toContain('Manual')
  await chat.setOption('mode', 'manual')
  expect(peer.setConfigCalls).toEqual([{ configId: 'mode', value: 'manual' }])
})

async function chooseModeWithSlash(view: ChatView, label: string): Promise<void> {
  const input = view.contentEl.querySelector<HTMLTextAreaElement>('.ai-chat__input')!
  input.value = '/モード'
  input.setSelectionRange(input.value.length, input.value.length)
  input.dispatchEvent(new Event('input'))
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  const menu = view.contentEl.querySelector<HTMLElement>('.ai-chat__slash:not(.is-hidden)')!
  const rows = menu.querySelectorAll<HTMLElement>('.ai-chat__slash-row')
  const choice = Array.from(rows).find((el) => el.textContent === label)!
  choice.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
  await settle(100)
  if (label === '確認なし' || label === 'フルアクセス') {
    document.querySelector<HTMLButtonElement>('.ai-chat-mode__actions .mod-warning')!.click()
    await settle(100)
  }
  expect(menu.classList.contains('is-hidden')).toBe(true)
  expect(input.value).toBe('')
}

async function sendAndAnswer(chat: ChatConversation): Promise<void> {
  chat.send({ text: 'Edit', attachments: [] })
  await settle()
  chat.answer(chat.items.find((item) => item.kind === 'permission')!.id, 'allow')
  await settle()
}

async function reconnect({ peer, peers, chat }: Awaited<ReturnType<typeof openChat>>): Promise<FakeAcpPeer> {
  peer.disconnect()
  await settle()
  expect(chat.phase.kind).toBe('interrupted')
  chat.goOn('Continue')
  await settle(100)
  expect(peers[1].opened).toEqual(['session/load'])
  expect(noticeTexts(chat)).toEqual([])
  return peers[1]
}

test.each(['cursor', 'antigravity'] as const)('reselecting Manual via slash on %s gives no warning after reconnect', async (host) => {
  setObsidianLanguage('ja')
  const opened = await openChat(host)
  const { view, peer, chat } = opened
  await chooseModeWithSlash(view, '毎回確認')
  expect(peer.setConfigCalls).toEqual([])
  await sendAndAnswer(chat)
  expect((await reconnect(opened)).setConfigCalls).toEqual([])
  expect(pickerLabels(view)).toContain('毎回確認（固定）')
})

test.each([false, true])('Claude keeps the Manual decision reported after planning on reconnect (loadInAuto=%s)', async (loadInAuto) => {
  const opened = await openChat('claude', 'right sidebar + menu', { loadInAuto })
  const { chat, peer, view } = opened
  expect(pickerLabels(view)).toContain('Auto')
  peer.reportMode('plan')
  await sendAndAnswer(chat)
  peer.reportMode('default')
  await settle(100)
  expect(pickerLabels(view)).toContain('Manual')
  expect((await reconnect(opened)).setConfigCalls).toEqual(loadInAuto ? [{ configId: 'mode', value: 'default' }] : [])
  expect(pickerLabels(view)).toContain('Manual')
})

test.each(['bypassPermissions', 'plan'])('a stale permission response cannot undo a newer Manual notification (%s)', async (value) => {
  const opened = await openChat('claude')
  const { peer, chat, view } = opened
  await sendAndAnswer(chat)
  peer.holdNextConfig = true
  const pending = chat.setOption('mode', value)
  peer.reportMode('default')
  peer.releaseConfig()
  await pending
  await settle(100)
  expect(pickerLabels(view)).toContain('Manual')
  expect((await reconnect(opened)).setConfigCalls).toEqual([])
})

async function openAutoTask(loadInAuto: boolean, interrupt = false) {
  const { device, manager, peers, openView } = setup({
    replyText: 'Done.', loadInAuto, askPermissionOnPrompt: interrupt, holdReopen: interrupt ? 'session/load' : undefined,
  })
  const file = taskFile('TaskChute/Task/Auto.md')
  device.frontmatter.set(file.path, { ai_task: true, ai_task_host: 'claude', ai_task_args: '--permission-mode auto' })
  const run = await manager.startRun(file, { mode: 'chat' })
  const view = await openView()
  view.openRun(run.id)
  await settle(100)
  return { view, chat: manager.getConversation(run.id)!, peers }
}

function openModePicker(view: ChatView): void {
  const button = view.contentEl.querySelector<HTMLButtonElement>('.ai-chat-mode__trigger')!
  if (button.getAttribute('aria-expanded') === 'true') button.click()
  button.click()
}

function modeChoice(name: string): () => void {
  const rows = document.querySelectorAll<HTMLButtonElement>('.ai-chat-mode__row')
  const row = Array.from(rows).find(button => button.firstElementChild?.firstElementChild?.textContent === name)!
  if (name === 'Bypass permissions' && row.getAttribute('aria-pressed') !== 'true') {
    row.click()
    const confirm = document.querySelector<HTMLButtonElement>('.ai-chat-mode__actions .mod-warning')!
    return () => confirm.click()
  }
  return () => row.click()
}

function pickMode(view: ChatView, value: string): void {
  openModePicker(view)
  modeChoice(value)()
}

test('a Bot starts the first prompt in Manual selected before sending', async () => {
  const { view, peer } = await openChat('claude', 'bot + chat')
  expect(peer.prompts).toHaveLength(0)
  pickMode(view, 'Manual')
  await settle(100)
  expect(pickerLabels(view)).toContain('Manual')
  view.contentEl.querySelector<HTMLTextAreaElement>('.ai-chat__input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
  await settle(100)
  expect(peer.prompts).toEqual([expect.objectContaining({ mode: 'default' })])
})

async function drawPickers(view: ChatView): Promise<void> {
  await settle()
  while (view['drawTimer'] !== undefined) await jest.advanceTimersToNextTimerAsync()
}

describe.each([false, true])('new Claude chat (signIn=%s)', (signIn) => {
  test.each(['before reply', 'same menu after reply', 'fresh menu after reply'])(
    'sends the first message in Manual picked %s', async (when) => {
      const { chat, view, peers } = await openChat('claude', 'right sidebar + menu', {
        firstConfig: 'hold', signIn: signIn ? { ready: false } : undefined,
      })
      if (signIn) {
        expect(chat.phase).toMatchObject({ kind: 'signIn', state: 'choosing' })
        view.contentEl.querySelector<HTMLButtonElement>('.is-sign-in .ai-chat__card-buttons button.mod-cta')!.click()
        await drawPickers(view)
        expect(peers).toHaveLength(2)
      }
      const peer = peers[peers.length - 1]
      expect(chat.phase).toMatchObject(signIn ? { kind: 'signIn', state: 'checking' } : { kind: 'opening' })
      expect(peer.opened).toEqual(['session/new'])
      expect(peer.setConfigCalls).toEqual([{ configId: 'mode', value: 'auto' }])
      const auto = peer.releaseConfig
      const pending = pickerLabels(view)
      if (when === 'fresh menu after reply') {
        auto()
        await drawPickers(view)
      }
      openModePicker(view)
      const manual = modeChoice('Manual')
      if (when === 'same menu after reply') {
        auto()
        await drawPickers(view)
      }
      peer.delayNextMode = true
      manual()
      await drawPickers(view)
      view.contentEl.querySelector<HTMLButtonElement>('.ai-chat__send')!.click()
      await drawPickers(view)
      expect(peer.prompts).toEqual([])
      if (when === 'before reply') {
        auto()
        await drawPickers(view)
        expect(peer.prompts).toEqual([])
      }
      expect(peer.mode).toBe('auto')
      peer.applyMode()
      await drawPickers(view)
      expect(peer.prompts).toEqual([])
      peer.releaseConfig()
      await drawPickers(view)
      expect(peer.prompts).toEqual([{ mode: 'default', prompt: [{ type: 'text', text: 'Draft' }] }])
      expect(peer.setConfigCalls).toEqual([{ configId: 'mode', value: 'auto' }, { configId: 'mode', value: 'default' }])
      if (when !== 'fresh menu after reply') expect(pending).toContain('Pending: Auto')
      expect(pickerLabels(view)).toContain('Manual')
      expect(noticeTexts(chat)).toEqual([])
    },
  )
})

test('new Claude chat shows the actual mode when Auto is refused', async () => {
  const { view, peer, chat } = await openChat('claude', 'right sidebar + menu', { firstConfig: 'refuse' })
  expect(peer.setConfigCalls).toEqual([{ configId: 'mode', value: 'auto' }])
  peer.releaseRejection()
  await drawPickers(view)
  expect(peer.mode).toBe('default')
  expect(pickerLabels(view)).toContain('Manual')
  expect(noticeTexts(chat)).toEqual([chatNoticeText('claude', { missing: 'mode' })])
})

describe('conflicting permission reports', () => {
  test('an earlier model request must settle before sending with a newer restriction', async () => {
    const { chat, peer } = await openChat('claude')
    peer.holdNextConfig = true
    const pending = chat.setOption('model', 'opus')
    await chat.setOption('mode', 'default')
    chat.send({ text: 'Waiting', attachments: [] })
    await settle()
    expect(peer.prompts).toEqual([])
    peer.releaseConfig()
    await pending
    await settle()
    expect(peer.prompts).toEqual([{ mode: 'default', prompt: [{ type: 'text', text: 'Waiting' }] }])
  })

  describe.each([false, true])('Manual applied last = %s', (manualAppliedLast) => {
    test.each(['model first', 'model last', 'notification'])('requires a new choice with %s', async (order) => {
      const { chat, view, peer } = await openChat('claude', 'right sidebar + menu', {
        askPermissionOnPrompt: false, modeByModel: manualAppliedLast ? { opus: 'default' } : undefined,
      })
      await chat.setOption('mode', 'default')
      peer.delayNextMode = true
      void chat.setOption('mode', 'bypassPermissions')
      chat.send({ text: 'Waiting', attachments: [] })
      if (manualAppliedLast) peer.applyMode()
      let mode = peer.releaseConfig
      if (order === 'notification') peer.reportMode('default')
      else {
        peer.holdNextConfig = true
        chat.setWantedSettings({ model: 'opus' })
      }
      const model = peer.releaseConfig
      if (order === 'model first') model()
      await settle()
      expect(peer.prompts).toEqual([])
      if (!manualAppliedLast) {
        peer.applyMode()
        mode = peer.releaseConfig
      }
      mode()
      await settle()
      if (order === 'model last') {
        expect(peer.prompts).toEqual([])
        model()
      }
      await drawPickers(view)
      expect(peer.mode).toBe(manualAppliedLast ? 'default' : 'bypassPermissions')
      chat.sendQueued()
      chat.send({ text: 'New', attachments: [] })
      await drawPickers(view)
      expect(peer.prompts).toEqual([])
      expect(pickerLabels(view)).toContain('Permissions: Unconfirmed — select again')
      expect(chat.queue).toMatchObject([{ text: 'Waiting', isHeld: true }, { text: 'New', isHeld: true }])
      peer.holdNextConfig = true
      pickMode(view, 'Manual')
      chat.sendQueued()
      await settle()
      expect(peer.prompts).toEqual([])
      peer.releaseConfig()
      await drawPickers(view)
      expect(pickerLabels(view)).toContain('Manual')
      expect(peer.prompts).toEqual([])
      expect(peer.setConfigCalls.filter((entry) => entry.value === 'bypassPermissions')).toHaveLength(1)
      chat.send({ text: 'Fresh', attachments: [] })
      await settle()
      expect(peer.prompts).toHaveLength(1)
      chat.sendQueued()
      await settle()
      expect(peer.prompts).toEqual(['Fresh', 'Waiting', 'New'].map((text) => ({ mode: 'default', prompt: [{ type: 'text', text }] })))
    })
  })

  test('checks a changed Manual notification even if Bypass actually applied later', async () => {
    const { chat, view, peer } = await openChat('claude')
    peer.delayNextMode = true
    const pending = chat.setOption('mode', 'bypassPermissions')
    peer.reportMode('default')
    chat.send({ text: 'Waiting', attachments: [] })
    peer.applyMode()
    peer.releaseConfig()
    await pending
    await drawPickers(view)
    expect(peer.setConfigCalls.at(-1)).toEqual({ configId: 'mode', value: 'default' })
    expect(peer.mode).toBe('default')
    expect(pickerLabels(view)).toContain('Manual')
    expect(peer.prompts).toEqual([])
    chat.sendQueued()
    await settle()
    expect(peer.prompts).toEqual([{ mode: 'default', prompt: [{ type: 'text', text: 'Waiting' }] }])
  })

  test('a refusal and reconnect cannot unlock an ambiguous change or repeat Bypass', async () => {
    const { chat, view, peer, peers } = await openChat('claude', 'right sidebar + menu', { askPermissionOnPrompt: false })
    await chat.setOption('mode', 'default')
    peer.holdNextConfig = true
    chat.setWantedSettings({ model: 'opus' })
    void chat.setOption('mode', 'bypassPermissions')
    chat.send({ text: 'Waiting', attachments: [] })
    await settle()
    expect(peer.prompts).toEqual([])
    peer.releaseConfig()
    await drawPickers(view)
    expect(pickerLabels(view)).toContain('Permissions: Unconfirmed — select again')
    peer.rejectNextConfig = true
    pickMode(view, 'Manual')
    peer.releaseRejection()
    await settle()
    chat.sendQueued()
    await settle()
    expect(peer.prompts).toEqual([])
    peer.disconnect()
    await settle()
    chat.goOn('Continue')
    await drawPickers(view)
    const next = peers[1]
    expect(next.setConfigCalls).not.toContainEqual({ configId: 'mode', value: 'bypassPermissions' })
    chat.sendQueued()
    await settle()
    expect(next.prompts).toEqual([])
    pickMode(view, 'Manual')
    await settle()
    expect(next.prompts).toEqual([])
    chat.sendQueued()
    await settle()
    expect(next.prompts).toEqual([{ mode: 'default', prompt: [{ type: 'text', text: 'Waiting' }] }])
  })

  test.each(['success first', 'refusal first', 'disconnect'])('distinguishes refusal from an interrupted later selection (%s)', async (order) => {
    const { chat, peer, peers, view } = await openChat('claude')
    chat.send({ text: 'Work', attachments: [] })
    await drawPickers(view)
    peer.holdNextConfig = true
    pickMode(view, 'Accept edits')
    await drawPickers(view)
    const first = peer.releaseConfig
    peer.rejectNextConfig = true
    pickMode(view, 'Bypass permissions')
    if (order === 'refusal first') peer.releaseRejection()
    await settle()
    first()
    await settle()
    if (order === 'success first') peer.releaseRejection()
    await settle()
    peer.disconnect()
    await settle()
    chat.goOn('Continue')
    await settle()
    if (order === 'disconnect') {
      expect(peers[1].prompts).toEqual([])
      expect(peers[1].setConfigCalls).toEqual([])
      await drawPickers(view)
      pickMode(view, 'Accept edits')
      await settle()
      expect(peers[1].prompts).toEqual([])
      chat.send({ text: 'Continue', attachments: [] })
      await settle()
    }
    expect(peers[1].prompts).toEqual([{ mode: 'edits', prompt: [{ type: 'text', text: 'Continue' }] }])
  })

  test('CLI lookup failure keeps ordinary messages eligible while a refused one stays held', async () => {
    const { chat, peer, peers } = await openChat('claude', 'right sidebar + menu', { askPermissionOnPrompt: false })
    await chat.setOption('mode', 'default')
    peer.rejectNextConfig = true
    chat.setWantedSettings({ model: 'opus' })
    chat.send({ text: 'Held', attachments: [] })
    peer.releaseRejection()
    await settle()
    peer.disconnect()
    await settle()
    jest.spyOn(chat['deps'], 'resolveLaunch').mockRejectedValueOnce(new Error('CLI missing'))
    jest.spyOn(chat['deps'], 'checkSetup').mockResolvedValueOnce([{ id: 'cli', state: { kind: 'missing' } }])
    chat.goOn('Continue')
    for (const text of ['A', 'B']) chat.send({ text, attachments: [] })
    await settle()
    expect(chat.phase.kind).toBe('setup')
    await chat.recheckSetup()
    await settle()
    expect(peers[1].prompts).toEqual(['A', 'B'].map((text) => ({ mode: 'default', prompt: [{ type: 'text', text }] })))
    expect(chat.queue).toMatchObject([{ text: 'Held', isHeld: true }])
  })
})

async function leaveModeUnconfirmed(chat: ChatConversation, peer: FakeAcpPeer) {
  await chat.setOption('mode', 'default')
  peer.delayNextMode = true
  const pending = chat.setOption('mode', 'bypassPermissions')
  peer.reportMode('default')
  peer.applyMode()
  peer.releaseConfig()
  await pending
}

test('confirms the offline selection on the new connection without releasing held messages', async () => {
  const { chat, peer, peers, view } = await openChat('claude', 'right sidebar + menu', {
    askPermissionOnPrompt: false, loadInAuto: true,
  })
  const send = (text: string) => chat.send({ text, attachments: [] })
  send('Work')
  await settle()
  await leaveModeUnconfirmed(chat, peer)
  send('Held')
  peer.disconnect()
  await drawPickers(view)
  pickMode(view, 'Manual')
  chat.goOn('Continue')
  await drawPickers(view)
  expect(pickerLabels(view)).toContain('Manual')
  send('Fresh')
  await settle()
  expect(peers[1].prompts).toHaveLength(1)
  chat.sendQueued()
  await settle()
  expect(peers[1].prompts).toEqual(['Fresh', 'Held'].map((text) => ({ mode: 'default', prompt: [{ type: 'text', text }] })))
})

test.each(['sign-in', 'load failure'])('keeps an offline Manual selection through %s without releasing held messages', async (reason) => {
  const signIn = { ready: true }
  const { chat, peer, peers, view } = await openChat('claude', 'right sidebar + menu', {
    askPermissionOnPrompt: false, loadInAuto: true, signIn, refuseFirstLoad: reason === 'load failure',
  })
  const send = (text: string) => chat.send({ text, attachments: [] })
  send('Work')
  await settle()
  await leaveModeUnconfirmed(chat, peer)
  send('Held')
  peer.disconnect()
  await drawPickers(view)
  pickMode(view, 'Manual')
  signIn.ready = reason !== 'sign-in'
  send('A')
  chat.goOn('Continue')
  await settle()
  send('B')
  expect(peers[1].prompts).toEqual([])
  if (reason === 'sign-in') {
    if (chat.phase.kind !== 'signIn') throw new Error('Expected sign-in')
    await chat.signIn(chat.phase.methods[0])
  } else {
    expect(chat.phase.kind).toBe('interrupted')
    chat.goOn('Continue')
  }
  await drawPickers(view)
  expect(pickerLabels(view)).toContain('Manual')
  const prompt = (text: string) => ({ mode: 'default', prompt: [{ type: 'text', text }] })
  expect(peers[2].prompts).toEqual(['A', 'B'].map(prompt))
  send('Fresh')
  await settle()
  expect(peers[2].prompts).toEqual(['A', 'B', 'Fresh'].map(prompt))
  chat.sendQueued()
  await settle()
  expect(peers[2].prompts).toEqual(['A', 'B', 'Fresh', 'Held'].map(prompt))
})

describe('permission recovery after a connection change', () => {
  const manual = (text: string) => ({ mode: 'default', prompt: [{ type: 'text', text }] })

  test.each([
    'auto plan edits', 'auto edits plan', 'edits auto plan',
    'plan auto edits', 'plan edits auto', 'edits plan auto',
    'model pending', 'model cut', 'model conflict',
  ])(
    'keeps the only successful choice across two later refusals (%s)', async (order) => {
      const { chat, peer, peers, view } = await openChat('claude', 'right sidebar + menu', { holdReopen: 'session/load' })
      await chat.setOption('mode', 'bypassPermissions')
      chat.send({ text: 'Work', attachments: [] })
      await drawPickers(view)
      peer.delayNextMode = true
      pickMode(view, 'Auto')
      await drawPickers(view)
      peer.rejectNextConfig = true
      pickMode(view, 'Plan')
      const plan = peer.releaseRejection
      await drawPickers(view)
      const model = order.startsWith('model')
      const conflict = order === 'model conflict'
      const blocked = order === 'model cut' || conflict
      let modelReply: (() => void) | undefined
      if (!conflict) peer.applyMode()
      const auto = peer.releaseConfig
      if (model) {
        // A model applied before Auto returns a conflicting snapshot of Bypass.
        peer.holdNextConfig = true
        chat.setWantedSettings({ model: 'opus' })
        modelReply = peer.releaseConfig
        if (conflict) {
          peer.applyMode()
          peer.releaseConfig()
        } else auto()
        await settle()
        plan()
        await drawPickers(view)
      }
      peer.rejectNextConfig = true
      pickMode(view, 'Accept edits')
      expect(peer.setConfigCalls.filter((call) => call.configId === 'mode').slice(-3).map((call) => call.value))
        .toEqual(['auto', 'plan', 'edits'])
      chat.send({ text: 'Waiting', attachments: [] })
      const replies: Record<string, () => void> = { auto, plan, edits: peer.releaseRejection }
      for (const key of model ? ['edits'] : order.split(' ')) {
        replies[key]()
        await settle()
      }
      if (order !== 'model cut') modelReply?.()
      await settle()
      expect(peer.mode).toBe('auto')
      expect(chat.queue).toMatchObject([{ text: 'Waiting', isHeld: true }])
      peer.disconnect()
      await settle()
      chat.goOn('Continue')
      await drawPickers(view)
      if (order === 'model cut') modelReply?.()
      const next = peers[1]
      next['config'].askPermissionOnPrompt = false
      next.releaseOpening()
      await drawPickers(view)
      expect(next.setConfigCalls.filter((call) => call.configId === 'mode').map((call) => call.value))
        .toEqual(blocked ? [] : ['auto'])
      if (blocked) {
        chat.sendQueued()
        await settle()
        expect(next.prompts).toEqual([])
        pickMode(view, 'Manual')
        await settle()
      }
      const received = blocked ? [] : ['Continue']
      const prompt = (text: string) => ({ ...manual(text), mode: blocked ? 'default' : 'auto' })
      expect(next.prompts).toEqual(received.map(prompt))
      chat.send({ text: 'Fresh', attachments: [] })
      await settle()
      expect(next.prompts).toEqual([...received, 'Fresh'].map(prompt))
      chat.sendQueued()
      await settle()
      expect(next.prompts).toEqual([...received, 'Fresh', 'Waiting'].map(prompt))
    },
  )

  test.each(['auto first', 'first Plan refused first', 'slash repeat', 'late Auto'])(
    'restores Auto after both Plan requests are refused (%s)', async (order) => {
      const slash = order === 'slash repeat'
      if (slash) setObsidianLanguage('ja')
      const { chat, peer, peers, view } = await openChat('claude', 'right sidebar + menu', { holdReopen: 'session/load' })
      await chat.setOption('mode', 'bypassPermissions')
      chat.send({ text: 'Work', attachments: [] })
      await settle()
      peer.delayNextMode = true
      void chat.setOption('mode', 'auto')
      const refuse = (mode: string) => {
        peer.rejectNextConfig = true
        void chat.setOption('mode', mode)
        return peer.releaseRejection
      }
      const first = refuse('plan')
      const edits = slash ? undefined : refuse('edits')
      peer.rejectNextConfig = true
      if (slash) await chooseModeWithSlash(view, '計画')
      else void chat.setOption('mode', 'plan')
      const second = peer.releaseRejection
      expect(peer.setConfigCalls.slice(2).map(({ value }) => value))
        .toEqual(slash ? ['auto', 'plan', 'plan'] : ['auto', 'plan', 'edits', 'plan'])
      chat.send({ text: 'Waiting', attachments: [] })
      peer.applyMode()
      const replies = order === 'first Plan refused first' ? [first, second] : [second, first]
      if (edits) replies.push(edits)
      if (order === 'late Auto') replies.push(peer.releaseConfig)
      else replies.unshift(peer.releaseConfig)
      for (const reply of replies) {
        reply()
        await settle()
      }
      expect(peer.mode).toBe('auto')
      expect(chat.queue).toMatchObject([{ text: 'Waiting', isHeld: true }])
      peer.disconnect()
      await settle()
      chat.goOn('Continue')
      await settle()
      const next = peers[1]
      next['config'].askPermissionOnPrompt = false
      next.releaseOpening()
      await settle()
      expect(next.setConfigCalls.map(({ value }) => value)).toEqual(['auto'])
      const auto = (text: string) => ({ ...manual(text), mode: 'auto' })
      expect(next.prompts).toEqual([auto('Continue')])
      chat.sendQueued()
      await settle()
      expect(next.prompts).toEqual([auto('Continue'), auto('Waiting')])
    },
  )

  for (const mode of ['auto', 'edits']) {
    test.each(['abc', 'acb', 'bac', 'bca', 'cab', 'cba'])(
      `restores ${mode} chosen between two refused Plans (reply order %s)`, async (order) => {
        const { chat, peer, peers } = await openChat('claude', 'right sidebar + menu', { holdReopen: 'session/load' })
        await chat.setOption('mode', 'bypassPermissions')
        chat.send({ text: 'Work', attachments: [] })
        await settle()
        const refusePlan = () => {
          peer.rejectNextConfig = true
          void chat.setOption('mode', 'plan')
          return peer.releaseRejection
        }
        const first = refusePlan()
        peer.delayNextMode = true
        void chat.setOption('mode', mode)
        const second = refusePlan()
        expect(peer.setConfigCalls.slice(2).map(({ value }) => value)).toEqual(['plan', mode, 'plan'])
        chat.send({ text: 'Waiting', attachments: [] })
        peer.applyMode()
        const replies: Record<string, () => void> = { a: first, b: peer.releaseConfig, c: second }
        for (const key of order) {
          replies[key]()
          await settle()
        }
        expect(peer.mode).toBe(mode)
        expect(chat.queue).toMatchObject([{ text: 'Waiting', isHeld: true }])
        peer.disconnect()
        await settle()
        chat.goOn('Continue')
        await settle()
        const next = peers[1]
        next['config'].askPermissionOnPrompt = false
        next.releaseOpening()
        await settle()
        expect(next.setConfigCalls.map(({ value }) => value)).toEqual([mode])
        const received = (text: string) => ({ ...manual(text), mode })
        expect(next.prompts).toEqual([received('Continue')])
        chat.sendQueued()
        await settle()
        expect(next.prompts).toEqual(['Continue', 'Waiting'].map(received))
      },
    )
  }

  test.each(['edits first', 'Plan first', 'auth', 'changed mode', 'removed choice'])(
    'keeps the previous mode only after two explicit refusals (%s)', async (order) => {
      const signIn = { ready: true }
      const { chat, peer, peers, view } = await openChat('claude', 'right sidebar + menu', { signIn })
      chat.send({ text: 'Work', attachments: [] })
      await drawPickers(view)
      peer.rejectNextConfig = true
      pickMode(view, 'Accept edits')
      const edits = peer.releaseRejection
      await drawPickers(view)
      peer.rejectNextConfig = true
      pickMode(view, 'Plan')
      const plan = peer.releaseRejection
      expect(peer.setConfigCalls.slice(-2).map((call) => call.value)).toEqual(['edits', 'plan'])
      chat.send({ text: 'Waiting', attachments: [] })
      if (order === 'changed mode') peer.reportMode('default')
      if (order === 'removed choice') {
        peer['options'] = [select('mode', 'auto', { default: 'Manual', plan: 'Plan' })]
        peer.reportMode('auto')
      }
      for (const reply of order === 'Plan first' ? [plan, edits] : [edits, plan]) {
        peer.requireConfigSignIn = order === 'auth' && reply === edits
        reply()
        await settle()
      }
      signIn.ready = true
      expect(chat.queue).toMatchObject([{ text: 'Waiting', isHeld: true }])
      peer.disconnect()
      await settle()
      chat.goOn('Continue')
      await drawPickers(view)
      const next = peers[1]
      const confirmed = order.endsWith('first')
      expect(next.setConfigCalls.map((call) => call.value)).toEqual(confirmed ? ['auto'] : [])
      expect(next.prompts).toEqual(confirmed ? [{ ...manual('Continue'), mode: 'auto' }] : [])
      expect(chat.queue).toMatchObject([unconfirmed('Work'), { text: 'Waiting', isHeld: true }])
    },
  )

  test.each(['success first', 'refusal first', 'changed value', 'removed choice', 'two successes'])(
    'a refused Plan restores only an unambiguous earlier choice (%s)', async (order) => {
      const { chat, peer, peers, view } = await openChat('claude', 'right sidebar + menu', { holdReopen: 'session/load' })
      await chat.setOption('mode', 'bypassPermissions')
      chat.send({ text: 'Work', attachments: [] })
      await drawPickers(view)
      peer.holdNextConfig = true
      pickMode(view, 'Accept edits')
      const edits = peer.releaseConfig
      await drawPickers(view)
      if (order === 'two successes') {
        peer.holdNextConfig = true
        pickMode(view, 'Auto')
        await drawPickers(view)
      }
      peer.rejectNextConfig = true
      pickMode(view, 'Plan')
      chat.send({ text: 'Waiting', attachments: [] })
      if (order === 'refusal first') {
        peer.releaseRejection()
        await settle()
      }
      edits()
      await settle()
      if (order === 'two successes') peer.releaseConfig()
      if (order === 'changed value') peer.reportMode('auto')
      if (order === 'removed choice') {
        peer['options'] = [select('mode', 'edits', { default: 'Manual', auto: 'Auto' })]
        peer.reportMode('edits')
      }
      await settle()
      if (order !== 'refusal first') peer.releaseRejection()
      await settle()
      expect(noticeTexts(chat)).toContain('Mode refused')
      expect(chat.queue).toMatchObject([{ text: 'Waiting', isHeld: true }])
      peer.disconnect()
      await settle()
      chat.goOn('Continue')
      await settle()
      const next = peers[1]
      next['config'].askPermissionOnPrompt = false
      next.releaseOpening()
      await drawPickers(view)
      const confirmed = order === 'success first' || order === 'refusal first'
      expect(next.setConfigCalls.map(({ value }) => value)).toEqual(confirmed ? ['edits'] : [])
      if (!confirmed) {
        expect(pickerLabels(view)).toContain('Permissions: Unconfirmed — select again')
        chat.sendQueued()
        await settle()
        expect(next.prompts).toEqual([])
        pickMode(view, 'Manual')
        await settle()
      }
      const received = confirmed ? ['Continue'] : []
      const prompt = (text: string) => ({ ...manual(text), mode: confirmed ? 'edits' : 'default' })
      expect(next.prompts).toEqual(received.map(prompt))
      chat.send({ text: 'Fresh', attachments: [] })
      await settle()
      expect(next.prompts).toEqual([...received, 'Fresh'].map(prompt))
      chat.sendQueued()
      await settle()
      expect(next.prompts).toEqual([...received, 'Fresh', 'Waiting'].map(prompt))
    },
  )

  test.each(['Bypass permissions', 'Plan'])('a refused %s cannot settle an earlier write on exit', async (last) => {
    const { chat, peer, peers, view } = await openChat('claude')
    chat.send({ text: 'Work', attachments: [] })
    await drawPickers(view)
    peer.delayNextMode = true
    pickMode(view, 'Accept edits')
    await drawPickers(view)
    peer.rejectNextConfig = true
    pickMode(view, last)
    chat.send({ text: 'Waiting', attachments: [] })
    peer.releaseRejection()
    await settle()
    if (last === 'Plan') peer.applyMode()
    peer.disconnect()
    await settle()
    chat.goOn('Continue')
    await drawPickers(view)
    const next = peers[1]
    expect(next.prompts).toEqual([])
    expect(next.setConfigCalls).toEqual([])
    expect(pickerLabels(view)).toContain('Permissions: Unconfirmed — select again')
    next['config'].askPermissionOnPrompt = false
    chat.send({ text: 'New', attachments: [] })
    chat.sendQueued()
    next.holdNextConfig = true
    pickMode(view, 'Manual')
    if (last === 'Plan') peer.releaseConfig()
    await settle()
    expect(next.prompts).toEqual([])
    next.releaseConfig()
    await settle()
    chat.send({ text: 'After', attachments: [] })
    await settle()
    expect(next.prompts).toEqual([manual('After')])
    chat.sendQueued()
    await settle()
    expect(next.prompts).toEqual(['After', 'Waiting', 'New'].map(manual))
  })

  test('an accepted mode still awaiting a model report survives a later refusal as unconfirmed', async () => {
    const { chat, peer, peers, view } = await openChat('claude')
    chat.send({ text: 'Work', attachments: [] })
    await settle()
    peer.holdNextConfig = true
    chat.setWantedSettings({ model: 'opus' })
    await drawPickers(view)
    pickMode(view, 'Accept edits')
    await drawPickers(view)
    expect(peer.mode).toBe('edits')
    peer.rejectNextConfig = true
    pickMode(view, 'Bypass permissions')
    chat.send({ text: 'Waiting', attachments: [] })
    peer.releaseRejection()
    await settle()
    peer.disconnect()
    await settle()
    chat.goOn('Continue')
    await drawPickers(view)
    const next = peers[1]
    expect(next.prompts).toEqual([])
    expect(next.setConfigCalls).toEqual([{ configId: 'model', value: 'opus' }])
    expect(pickerLabels(view)).toContain('Permissions: Unconfirmed — select again')
    next['config'].askPermissionOnPrompt = false
    chat.send({ text: 'New', attachments: [] })
    chat.sendQueued()
    next.holdNextConfig = true
    pickMode(view, 'Manual')
    peer.releaseConfig()
    await settle()
    expect(next.prompts).toEqual([])
    next.releaseConfig()
    await settle()
    chat.send({ text: 'After', attachments: [] })
    await settle()
    expect(next.prompts).toEqual([manual('After')])
    chat.sendQueued()
    await settle()
    expect(next.prompts).toEqual(['After', 'Waiting', 'New'].map(manual))
    expect(next.receivedModels).toEqual(['opus', 'opus', 'opus'])
  })

  test('a pending model alone does not turn a permission refusal into an unknown write', async () => {
    const { chat, peer, peers } = await openChat('claude')
    chat.send({ text: 'Work', attachments: [] })
    await settle()
    peer.holdNextConfig = true
    chat.setWantedSettings({ model: 'opus' })
    peer.rejectNextConfig = true
    void chat.setOption('mode', 'bypassPermissions')
    peer.releaseRejection()
    await settle()
    peer.disconnect()
    await settle()
    chat.goOn('Continue')
    await settle()
    expect(peers[1].prompts).toEqual([{ mode: 'auto', prompt: [{ type: 'text', text: 'Continue' }] }])
    expect(peers[1].receivedModels).toEqual(['opus'])
  })

  test.each(['completed', 'same text', 'preparing', 'login reply', 'refused'])(
    'keeps delivery separate from a setting sign-in request (%s)', async (route) => {
      const signIn = { ready: true }
      const { chat, peer, peers, manager } = await openChat('claude', 'right sidebar + menu', { signIn })
      const preparing = route === 'preparing'
      const login = route === 'login reply'
      const repeated = route === 'same text'
      let release!: () => void
      if (preparing) {
        const wait = new Promise<void>((resolve) => { release = resolve })
        const prepare = chat['toPrompt'].bind(chat)
        chat['toPrompt'] = async (...args) => {
          await wait
          return prepare(...args)
        }
      }
      await chat.setOption('mode', 'bypassPermissions')
      const draft = { text: 'Work', attachments: [] }
      chat.send(draft)
      await settle()
      const first = { ...manual('Work'), mode: 'bypassPermissions' }
      expect(peer.prompts).toEqual(preparing ? [] : [first])
      peer.holdNextConfig = true
      void chat.setOption('mode', 'auto')
      peer.rejectNextConfig = true
      void chat.setOption('mode', 'plan')
      const refusePlan = peer.releaseRejection
      peer.rejectNextConfig = true
      void chat.setOption('mode', 'edits')
      if (repeated) chat.send({ ...draft })
      peer.releaseConfig()
      await settle()
      refusePlan()
      await settle()
      peer.requireConfigSignIn = route !== 'refused'
      peer.releaseRejection()
      await settle()
      if (login) peer['config'].replyText = 'Please run /login'
      if (preparing) release()
      else chat.answer(chat.items.find((item) => item.kind === 'permission')!.id, 'allow')
      await settle()
      peer['config'].askPermissionOnPrompt = false
      if (login) {
        if (chat.phase.kind !== 'signIn') throw new Error('Expected sign-in')
        peer['config'].replyText = undefined
        await chat.signIn(chat.phase.methods[0])
        await settle()
        expect(noticeTexts(chat)).toContain(WARNING)
      }
      const held = preparing || repeated || login
      expect(chat.queue).toMatchObject(held ? [{ text: 'Work', isHeld: true }] : [])
      expect(chat.items.filter((item) => item.kind === 'user')).toHaveLength(1)
      const next = peers[peers.length - 1]
      next['config'].askPermissionOnPrompt = false
      await chat.setOption('mode', 'default')
      const original = preparing || login ? [] : [first]
      expect(next.prompts).toEqual(original)
      if (login) await sendOne(chat, 'Work')
      else chat.sendQueued()
      await settle()
      expect(next.prompts).toEqual(held ? [...original, manual('Work')] : original)
      const recorded = manager.getRuns()[0].events.flatMap((event) => event.kind === 'user-text' ? [event.text] : [])
      expect(recorded).toEqual(repeated ? ['Work', 'Work'] : ['Work'])
    },
  )

  test.each(['auth error', 'login reply'])('a skipped Continue cannot replace a later draft after %s', async (reason) => {
    const signIn = { ready: true }
    const { chat, peer, peers, manager } = await openChat('claude', 'right sidebar + menu', { signIn })
    chat.send({ text: 'Work', attachments: [] })
    await settle()
    peer.holdNextConfig = true
    void chat.setOption('mode', 'edits')
    peer.disconnect()
    await settle()
    chat.goOn('Continue')
    await settle()
    expect(peers[1].prompts).toEqual([])
    await chat.setOption('mode', 'default')
    const config = peers[1]['config']
    config.askPermissionOnPrompt = false
    config.refuseFirstLoad = true
    if (reason === 'auth error') peers[1].requireSignIn = true
    else {
      config.replyText = 'Please run /login'
      signIn.ready = false
    }
    chat.send({ text: 'A', attachments: [] })
    await settle()
    expect(peers[1].prompts).toEqual([manual('A')])
    if (chat.phase.kind !== 'signIn') throw new Error('Expected sign-in')
    config.replyText = undefined
    await chat.signIn(chat.phase.methods[0])
    await settle()
    expect(chat.phase.kind).toBe('interrupted')
    chat.goOn('Continue')
    await settle()
    expect(peers[2].prompts).toEqual([])
    if (reason === 'login reply') {
      expect(peers[3].prompts).toEqual([])
      expect(noticeTexts(chat)).toContain(WARNING)
      expect(chat.queue).toMatchObject([unconfirmed('A'), unconfirmed('Work')])
      await sendOne(chat, 'A')
    }
    expect(peers[3].prompts).toEqual([manual('A')])
    expect(chat.items.filter((item) => item.kind === 'user' && item.text === 'A')).toHaveLength(1)
    config.askPermissionOnPrompt = true
    chat.send({ text: 'Next', attachments: [] })
    await settle()
    peers[3].disconnect()
    await settle()
    config.askPermissionOnPrompt = false
    chat.goOn('Continue')
    await settle()
    expect(peers[4].prompts).toEqual([manual('Continue')])
    const recorded = manager.getRuns()[0].events.flatMap((event) => event.kind === 'user-text' ? [event.text] : [])
    expect(recorded).toEqual(['Work', 'A', 'Next', 'Continue'])
  })

  async function interruptedWithoutModes(options: AcpPeerOptions = {}) {
    const { chat, peer, peers } = await openChat('claude', 'right sidebar + menu', {
      askPermissionOnPrompt: false, loadWithoutMode: true, ...options,
    })
    chat.send({ text: 'First', attachments: [] })
    await settle()
    peer.disconnect()
    await settle()
    await chat.setOption('mode', 'edits')
    chat.send({ text: 'Waiting', attachments: [] })
    for (let i = 0; i < 2; i++) {
      chat.goOn('Continue')
      await settle()
      expect(chat.phase.kind).toBe('interrupted')
    }
    return { chat, next: peers[2], peers }
  }

  test.each(['opus', 'opus[1m]'])('an effort-only pick keeps the resolved current model %s', async (currentOpusId) => {
    const { chat, next, peers } = await interruptedWithoutModes({ effort: true, currentModelId: currentOpusId })
    chat.setWantedSettings({ model: 'opus', modelSource: 'current', thought_level: 'high', effortSource: 'explicit' })
    next['config'].loadWithoutMode = false
    chat.goOn('Continue')
    await settle()
    const restored = peers[3]
    expect(restored.setConfigCalls).toEqual([{ configId: 'thought_level', value: 'high' }])
    await chat.setOption('mode', 'default')
    expect(restored.prompts).toEqual([])
    chat.send({ text: 'Fresh', attachments: [] })
    await settle()
    expect(restored.prompts).toEqual([manual('Fresh')])
    chat.sendQueued()
    await settle()
    expect(restored.prompts).toEqual(['Fresh', 'Waiting'].map(manual))
    expect(restored.receivedModels).toEqual([currentOpusId, currentOpusId])
  })

  test('a match on another model field cannot confirm the model used for sending', async () => {
    const { chat, next } = await interruptedWithoutModes({ effort: true })
    chat.setWantedSettings({ model: 'opus', modelSource: 'current', thought_level: 'high', effortSource: 'explicit' })
    next['options'] = [
      select('model', 'sonnet', { sonnet: 'Sonnet' }),
      { ...select('model', 'opus[1m]', { 'opus[1m]': 'Opus' }), id: 'secondary' },
      select('thought_level', 'low', { low: 'Low', high: 'High' }),
    ]
    next.restoreMode()
    await settle()
    await chat.setOption('mode', 'default')
    chat.send({ text: 'Fresh', attachments: [] })
    chat.sendQueued()
    await settle()
    expect(next.prompts).toEqual([])
    expect(chat.queue.map(({ text }) => text)).toEqual(['Waiting', 'Fresh'])
  })

  test.each(['refusal', 'mismatch'])('the first interrupted slash pick blocks the old model after %s', async (failure) => {
    const { chat, next } = await interruptedWithoutModes()
    next.rejectNextConfig = failure === 'refusal'
    next.ignoreModel = failure === 'mismatch'
    void chat.setOption('model', 'opus')
    await settle()
    expect(next.setConfigCalls).toEqual([])
    next.restoreMode()
    await settle()
    expect(next.setConfigCalls).toEqual([{ configId: 'model', value: 'opus' }])
    if (failure === 'refusal') next.releaseRejection()
    await settle()
    chat.send({ text: 'Early', attachments: [] })
    chat.sendQueued()
    await settle()
    expect(next.prompts).toEqual([])
    await chat.setOption('mode', 'default')
    chat.send({ text: 'Blocked', attachments: [] })
    chat.sendQueued()
    await settle()
    expect(next.prompts).toEqual([])

    next.ignoreModel = false
    await chat.setOption('model', 'opus')
    await settle()
    expect(next.prompts).toEqual([])
    chat.send({ text: 'Fresh', attachments: [] })
    await settle()
    expect(next.prompts).toEqual([manual('Fresh')])
    chat.sendQueued()
    await settle()
    const expected = ['Fresh', 'Waiting', 'Early', 'Blocked']
    expect(next.prompts).toEqual(expected.map(manual))
    expect(next.receivedModels).toEqual(expected.map(() => 'opus'))
  })

  test.each(['current', 'pending', 'unavailable', 'unsupported'])('a recovery slash pick respects %s effort', async (source) => {
    const currentModelId = source === 'unsupported' ? 'haiku' : undefined
    const { chat, next, peers } = await interruptedWithoutModes({ effort: true, currentModelId })
    if (source === 'current') {
      chat.setWantedSettings({ model: 'opus' })
      next.ignoreModel = true
      next.restoreMode()
      await settle()
      next.ignoreModel = false
      await chat.setOption('thought_level', 'high')
    } else {
      chat.setWantedSettings({ model: 'sonnet', thought_level: 'high', effortSource: 'explicit' })
      if (source === 'unavailable') {
        next['options'] = next['options']?.map((option) =>
          option.category === 'thought_level' ? select('thought_level', 'low', { low: 'Low' }) : option)
      }
    }
    await chat.setOption('model', currentModelId ?? 'opus')
    if (source !== 'current') next.restoreMode()
    await settle()
    await chat.setOption('mode', 'default')
    chat.send({ text: 'Fresh', attachments: [] })
    await settle()
    if (source === 'unavailable' || source === 'unsupported') {
      chat.sendQueued()
      await settle()
      expect(next.prompts).toEqual([])
      expect(noticeTexts(chat)).toContain('The selected effort is unavailable. Choose another effort.')
      expect(chat.queue.map(({ text }) => text)).toEqual(['Waiting', 'Fresh'])
      return
    }
    expect(next.prompts).toEqual([manual('Fresh')])
    chat.sendQueued()
    await settle()
    expect(next.prompts).toEqual(['Fresh', 'Waiting'].map(manual))
    expect(next.receivedModels).toEqual(['opus', 'opus'])
    expect(next.receivedEfforts).toEqual(['high', 'high'])

    next['config'].loadWithoutMode = false
    next.disconnect()
    await settle()
    chat.goOn('Continue')
    await settle()
    chat.send({ text: 'Reopened', attachments: [] })
    await settle()
    expect(peers[3].prompts).toEqual([manual('Reopened')])
    expect(peers[3].receivedModels).toEqual(['opus'])
    expect(peers[3].receivedEfforts).toEqual(['high'])
  })

  test.each(['refusal', 'mismatch'])('a slash model pick after %s waits for confirmation', async (failure) => {
    const { chat, next } = await interruptedWithoutModes()
    chat.setWantedSettings({ model: 'opus' })
    next.rejectNextConfig = failure === 'refusal'
    next.ignoreModel = failure === 'mismatch'
    next.restoreMode()
    await settle()
    expect(next.setConfigCalls).toEqual([{ configId: 'model', value: 'opus' }])
    if (failure === 'refusal') next.releaseRejection()
    await settle()
    await chat.setOption('mode', 'default')
    next.ignoreModel = false
    next.holdNextConfig = true
    void chat.setOption('model', 'opus')
    await settle()
    expect(next.setConfigCalls.at(-1)).toEqual({ configId: 'model', value: 'opus' })
    chat.send({ text: 'Fresh', attachments: [] })
    chat.sendQueued()
    await settle()
    expect(next.prompts).toEqual([])
    next.releaseConfig()
    await settle()
    expect(next.prompts).toEqual([manual('Fresh')])
    chat.sendQueued()
    await settle()
    expect(next.prompts).toEqual(['Fresh', 'Waiting'].map(manual))
    expect(next.receivedModels).toEqual(['opus', 'opus'])
  })

  test('an older slash response cannot release a newer model selection', async () => {
    const { chat, next } = await interruptedWithoutModes()
    chat.setWantedSettings({ model: 'opus' })
    next.ignoreModel = true
    next.restoreMode()
    await settle()
    await chat.setOption('mode', 'default')
    next.ignoreModel = false
    next.holdNextConfig = true
    void chat.setOption('model', 'opus')
    await settle()
    const releaseOpus = next.releaseConfig
    void chat.setOption('model', 'sonnet')
    next.holdNextConfig = true
    chat.send({ text: 'Fresh', attachments: [] })
    releaseOpus()
    await settle()
    expect(next.setConfigCalls.at(-1)).toEqual({ configId: 'model', value: 'sonnet' })
    chat.sendQueued()
    await settle()
    expect(next.prompts).toEqual([])
    next.releaseConfig()
    await settle()
    expect(next.prompts).toEqual([manual('Fresh')])
    chat.sendQueued()
    await settle()
    expect(next.prompts).toEqual(['Fresh', 'Waiting'].map(manual))
    expect(next.receivedModels).toEqual(['sonnet', 'sonnet'])
  })

  test.each(['success', 'refusal', 'mismatch', 'newer pick'])('checks the pending model on a mode notification (%s)', async (result) => {
    const { chat, peer, peers, view } = await openChat('claude', 'right sidebar + menu', {
      askPermissionOnPrompt: false, loadWithoutMode: true,
    })
    chat.send({ text: 'First', attachments: [] })
    await settle()
    peer.disconnect()
    await settle()
    await chat.setOption('mode', 'edits')
    chat.send({ text: 'Waiting', attachments: [] })
    for (let i = 0; i < 2; i++) {
      chat.goOn('Continue')
      await drawPickers(view)
      expect(chat.phase.kind).toBe('interrupted')
    }
    const next = peers[2]
    const pickModel = async (model: string) => {
      view.contentEl.querySelector<HTMLButtonElement>('.ai-chat-model-picker__trigger')!.click()
      document.querySelector<HTMLButtonElement>(`[data-model-id="${model}"]`)!.click()
      await settle()
    }
    await pickModel('opus')
    next.rejectNextConfig = result === 'refusal'
    next.ignoreModel = result === 'mismatch'
    next.holdNextConfig = result !== 'refusal'
    next.restoreMode()
    await drawPickers(view)
    expect(next.setConfigCalls).toEqual([{ configId: 'model', value: 'opus' }])
    const finish = result === 'refusal' ? next.releaseRejection : next.releaseConfig
    if (result === 'newer pick') await pickModel('sonnet')
    pickMode(view, 'Manual')
    await settle()
    chat.sendQueued()
    await settle()
    expect(next.prompts).toEqual([])
    finish()
    await drawPickers(view)
    const failed = result === 'refusal' || result === 'mismatch'
    if (failed) {
      chat.send({ text: 'Blocked', attachments: [] })
      chat.sendQueued()
      await settle()
      expect(next.prompts).toEqual([])
      next.ignoreModel = false
      await pickModel('opus')
      expect(next.prompts).toEqual([])
    }
    chat.send({ text: 'Fresh', attachments: [] })
    await settle()
    expect(next.prompts).toEqual([manual('Fresh')])
    chat.sendQueued()
    await settle()
    const expected = failed ? ['Fresh', 'Waiting', 'Blocked'] : ['Fresh', 'Waiting']
    expect(next.prompts).toEqual(expected.map(manual))
    expect(next.receivedModels).toEqual(expected.map(() => result === 'newer pick' ? 'sonnet' : 'opus'))
  })

  describe.each(['working', 'signIn'])('in %s', (phase) => {
    test.each(['before apply', 'before reply', 'after notification'])(
      'holds sends until a fresh selection (%s)', async (stage) => {
        const signedOut = phase === 'signIn'
        const { chat, peer, peers, view } = await openChat('claude', 'right sidebar + menu', { signIn: { ready: true } })
        peer.requireSignIn = signedOut
        chat.send({ text: 'Original', attachments: [] })
        await drawPickers(view)
        expect(chat.phase.kind).toBe(signedOut ? 'signIn' : 'working')
        peer.delayNextMode = true
        pickMode(view, 'Accept edits')
        if (stage !== 'before apply') peer.applyMode()
        if (stage === 'after notification') peer.reportMode('edits')
        chat.send({ text: 'Waiting', attachments: [] })
        await settle()
        expect(peer.mode).toBe(stage === 'before apply' ? 'auto' : 'edits')
        if (chat.phase.kind === 'signIn') await chat.signIn(chat.phase.methods[0])
        else {
          peer.disconnect()
          await settle()
          chat.goOn('Continue')
        }
        await drawPickers(view)
        const next = peers[1]
        expect(next.prompts).toEqual([])
        expect(next.setConfigCalls).toEqual([])
        expect(pickerLabels(view)).toContain('Permissions: Unconfirmed — select again')
        chat.send({ text: 'New', attachments: [] })
        chat.sendQueued()
        next.holdNextConfig = true
        pickMode(view, 'Manual')
        if (stage === 'before apply') peer.applyMode()
        peer.releaseConfig()
        chat.sendQueued()
        await settle()
        expect(next.prompts).toEqual([])
        next.releaseConfig()
        await drawPickers(view)
        expect(pickerLabels(view)).toContain('Manual')
        expect(next.prompts).toEqual([])
        next['config'].askPermissionOnPrompt = false
        chat.sendQueued()
        await settle()
        const texts = signedOut ? ['Original', 'Waiting', 'New'] : ['Waiting', 'New']
        expect(next.prompts).toEqual(texts.map(manual))
        expect(chat.queue).toMatchObject(signedOut ? [] : [unconfirmed('Original')])
      },
    )
  })

  test('a delivery warning stays with its draft and never consumes a later Continue', async () => {
    const signIn = { ready: true }
    const { chat, peers } = await openChat('claude', 'right sidebar + menu', {
      signIn, replyText: 'Please run /login', askPermissionOnPrompt: false, holdReopen: 'initialize',
    })
    signIn.ready = false
    chat.send({ text: 'Original', attachments: [] })
    await settle()
    if (chat.phase.kind !== 'signIn') throw new Error('Expected sign-in')
    const login = chat.signIn(chat.phase.methods[0])
    await settle()
    const next = peers[1]
    next.rejectNextConfig = true
    await chat.setOption('mode', 'edits')
    next.releaseOpening()
    await settle()
    next.releaseRejection()
    await login
    next['config'].holdReopen = undefined
    next['config'].replyText = undefined
    chat.goOn('Continue')
    await settle()
    expect(noticeTexts(chat)).toContain(WARNING)
    expect(peers.slice(1).flatMap((p) => p.prompts)).toEqual([])
    await chat.setOption('mode', 'default')
    peers[2]['config'].askPermissionOnPrompt = true
    chat.send({ text: 'Work', attachments: [] })
    await settle()
    peers[2].disconnect()
    await settle()
    peers[2]['config'].askPermissionOnPrompt = false
    chat.goOn('Continue')
    await settle()
    expect(peers[3].prompts).toEqual([manual('Continue')])
    expect(noticeTexts(chat).filter((text) => text === WARNING)).toHaveLength(2)
    expect(chat.queue).toMatchObject([unconfirmed('Work'), unconfirmed('Original')])
    await sendOne(chat, 'Original')
    expect(peers[3].prompts).toEqual([manual('Continue'), manual('Original')])
    expect(chat.items.filter((item) => item.kind === 'user' && item.text === 'Original')).toHaveLength(1)
  })

  test('missing mode keeps manual recovery available until choices return', async () => {
    const { chat, peer, peers, view } = await openChat('claude', 'right sidebar + menu', {
      askPermissionOnPrompt: false, loadWithoutMode: true,
    })
    chat.send({ text: 'First', attachments: [] })
    await settle()
    peer.disconnect()
    await settle()
    await chat.setOption('mode', 'edits')
    chat.send({ text: 'Waiting', attachments: [] })
    for (const count of [2, 3]) {
      chat.goOn('Continue')
      await settle()
      chat.sendQueued()
      await settle()
      expect(peers).toHaveLength(count)
      expect(chat.phase).toMatchObject({ kind: 'interrupted', message: 'Mode: Unconfirmed — select again' })
      expect(peers.slice(1).flatMap((p) => p.prompts)).toEqual([])
    }
    peers[2]['config'].loadWithoutMode = false
    chat.goOn('Continue')
    await drawPickers(view)
    chat.sendQueued()
    await settle()
    expect(peers[3].prompts).toEqual([])
    pickMode(view, 'Manual')
    await settle()
    expect(peers[3].prompts).toEqual([])
    chat.sendQueued()
    await settle()
    expect(peers[3].prompts).toEqual([manual('Waiting')])
  })
})

test('asks before retrying a sign-in reply with unknown delivery', async () => {
  const signIn = { ready: true }
  const { chat, peers } = await openChat('claude', 'right sidebar + menu', {
    signIn, replyText: 'Please run /login', askPermissionOnPrompt: false,
  })
  signIn.ready = false
  chat.send({ text: 'Uncertain', attachments: [] })
  await settle()
  if (chat.phase.kind !== 'signIn') throw new Error('Expected sign-in')
  await chat.signIn(chat.phase.methods[0])
  await settle()
  expect(peers.map((peer) => peer.prompts.length)).toEqual([1, 0])
  expect(noticeTexts(chat)).toContain(WARNING)
  expect(chat.queue).toMatchObject([unconfirmed('Uncertain')])
  chat.sendQueued()
  await settle()
  expect(peers[1].prompts).toEqual([])
  await sendOne(chat, 'Uncertain')
  expect(peers[1].prompts).toEqual([{ mode: 'auto', prompt: [{ type: 'text', text: 'Uncertain' }] }])
  expect(chat.items.filter((item) => item.kind === 'user')).toHaveLength(1)
})

test.each(['task', 'user', 'user choosing before sign-in'])('keeps the signed-out %s message for one explicit resend without logging it twice', async (kind) => {
  const config = { signIn: { ready: true }, expireFirstPrompt: true, askPermissionOnPrompt: false }
  const text = 'Do the thing'
  const draft = { text, attachments: [] }
  const { manager, device, peers, openView } = setup(config)
  if (kind === 'task') {
    const file = taskFile('TaskChute/Task/Example.md')
    device.frontmatter.set(file.path, { ai_task: true, ai_task_host: 'claude', ai_task_args: '--permission-mode auto' })
    await manager.startRun(file, { mode: 'chat' })
  } else {
    const view = await openView()
    view.contentEl.querySelector<HTMLElement>('.ai-chat__new')!.click()
    mockMenu.get(chatAgentName('claude'))!()
    await typeBeforeSending(view)
    manager.getConversation(manager.getRuns()[0].id)!.send(draft)
  }
  await settle()
  const chat = manager.getConversation(manager.getRuns()[0].id)!
  if (chat.phase.kind !== 'signIn') throw new Error('Expected sign-in')
  await leaveModeUnconfirmed(chat, peers[0])
  if (kind === 'user choosing before sign-in') await chat.setOption('mode', 'default')
  await chat.signIn(chat.phase.methods[0])
  await settle()
  if (kind !== 'user choosing before sign-in') await chat.setOption('mode', 'default')
  expect(chat.queue).toMatchObject([{ text, isHeld: true }])
  expect(peers.map((peer) => peer.prompts.length)).toEqual([1, 0])
  chat.sendQueued()
  await settle()
  const displayed = () => chat.items.filter((item) => item.kind === 'user' && item.text === text)
  const recorded = () => manager.getRuns()[0].events.filter((event) => event.kind === 'user-text' && event.text === text)
  expect(peers.map((peer) => peer.successfulPrompts)).toEqual([0, 1])
  expect(peers[1].prompts).toEqual([{ mode: 'default', prompt: [{ type: 'text', text }] }])
  expect(displayed()).toHaveLength(1)
  expect(recorded()).toHaveLength(1)
  chat.send(draft)
  await settle()
  expect(displayed()).toHaveLength(2)
  expect(recorded()).toHaveLength(2)
  expect(peers[1].successfulPrompts).toBe(2)
})

test.each(['replay', 'replay with original', 'viewed', 'viewed with original', 'late transfer'])('records a transferred resend in the new run once (%s)', async (route) => {
  const config = { signIn: { ready: true }, replyText: 'Reply', askPermissionOnPrompt: false, history: ['History'] }
  const { chat, peer, peers } = await openChat('claude', 'right sidebar + menu', config)
  const { manager } = harnesses[0]
  const source = manager.getRuns()[0]
  const draft = { text: 'Original', attachments: [] }
  chat.send({ ...draft, text: 'History' })
  await settle()
  peer.requireSignIn = true
  chat.send(draft)
  await settle()
  if (chat.phase.kind !== 'signIn') throw new Error('Expected sign-in')
  await leaveModeUnconfirmed(chat, peer)
  await chat.signIn(chat.phase.methods[0])
  await settle()
  await chat.setOption('mode', 'default')
  manager.stopRun(source.id)
  await settle()
  if (route.endsWith('with original')) config.history.push(draft.text)
  if (route.startsWith('viewed')) {
    const session = { host: 'claude' as const, sessionId: 'session', cwd: '/vault' }
    manager.viewConversation(session, {
      session: { ...session, id: session.sessionId, path: '/tmp/history' }, version: '1',
      items: config.history.flatMap((text, i) => [
        { kind: 'user' as const, id: 2 * i, text, attachments: [] },
        { kind: 'reply' as const, id: 2 * i + 1, text: 'Reply' },
      ]),
    })
    jest.spyOn(manager.getSessionHistory()!.history, 'recordVersion').mockResolvedValue('1')
  }
  const run = await manager.resumeAgentSession({ host: 'claude', sessionId: 'session', cwd: '/vault', name: 'Resume' })
  const dest = manager.getConversation(run.id)!
  if (route === 'late transfer') await settle()
  dest.takeQueue(chat)
  dest.send({ ...draft, text: 'New' })
  await settle()
  expect(peers[2].successfulPrompts).toBe(1)
  const count = () => [
    dest.items.filter((item) => item.kind === 'user' && item.text === draft.text).length,
    run.events.filter((event) => event.kind === 'user-text' && event.text === draft.text).length,
  ]
  const prompt = (text: string) => ({ mode: 'default', prompt: [{ type: 'text', text }] })
  await sendOne(dest, 'Original')
  expect(count()).toEqual([1, 1])
  expect(peers[2].prompts).toEqual(['New', 'Original'].map(prompt))
  dest.send(draft)
  await settle()
  expect(count()).toEqual([2, 2])
  expect(peers[2].prompts).toEqual(['New', 'Original', 'Original'].map(prompt))
  expect(peers[2].successfulPrompts).toBe(3)
  expect(source.events.filter((event) => event.kind === 'user-text' && event.text === draft.text)).toHaveLength(1)
})

describe('simultaneous model and permission changes', () => {
  const draft = { text: 'Both', attachments: [] }
  const prompt = (text: string) => ({ mode: 'default', prompt: [{ type: 'text', text }] })
  const settings = ['model', 'mode'] as const
  type Setting = typeof settings[number]

  test.each(['model first', 'mode first', 'mode last'])('keeps A before B while effort also changes (%s)', async (order) => {
    const { chat, peer } = await openChat('claude', 'right sidebar + menu', { askPermissionOnPrompt: false, effort: true })
    peer.holdNextConfig = true
    chat.setWantedSettings({ model: 'opus', thought_level: 'high' })
    const model = peer.releaseConfig
    chat.send({ text: 'A', attachments: [] })
    peer.holdNextConfig = true
    void chat.setOption('mode', 'default')
    const mode = peer.releaseConfig
    chat.send({ text: 'B', attachments: [] })
    if (order === 'mode first') mode()
    await settle()
    expect(peer.prompts).toEqual([])
    peer.holdNextConfig = true
    model()
    await settle()
    expect(peer.setConfigCalls.at(-1)).toEqual({ configId: 'thought_level', value: 'high' })
    const effort = peer.releaseConfig
    if (order === 'model first') mode()
    if (order === 'mode last') effort()
    await settle()
    expect(peer.prompts).toEqual([])
    if (order === 'mode last') mode()
    else effort()
    await settle()
    expect(peer.prompts).toEqual([prompt('A'), prompt('B')])
    expect(chat.queue).toEqual([])
  })

  async function startChanges(first: Setting, refused?: Setting) {
    const opened = await openChat('claude', 'right sidebar + menu', { askPermissionOnPrompt: false })
    const { chat, peer } = opened
    const request = (category: Setting) => {
      peer.holdNextConfig = refused !== category
      peer.rejectNextConfig = refused === category
      if (category === 'model') chat.setWantedSettings({ model: 'opus' })
      else void chat.setOption('mode', 'default')
      return refused === category ? peer.releaseRejection : peer.releaseConfig
    }
    const second = first === 'model' ? 'mode' : 'model'
    const replies = { [first]: request(first), [second]: request(second) }
    expect(replies.model).not.toBe(replies.mode)
    chat.send(draft)
    await settle()
    expect(peer.prompts).toEqual([])
    return { ...opened, replies }
  }

  async function checkHeldMessage(chat: ChatConversation, peer: FakeAcpPeer) {
    expect(peer.prompts).toEqual([])
    expect(chat.queue).toMatchObject([{ ...draft, isHeld: true }])
    chat.send({ text: 'Fresh', attachments: [] })
    chat.send({ text: 'Waiting', attachments: [] })
    await settle()
    expect(chat.phase.kind).toBe('idle')
    expect(peer.prompts).toEqual([prompt('Fresh'), prompt('Waiting')])
    expect(chat.queue).toMatchObject([{ ...draft, isHeld: true }])
    chat.sendQueued()
    await settle()
    expect(peer.prompts).toEqual([prompt('Fresh'), prompt('Waiting'), prompt('Both')])
    expect(chat.queue).toEqual([])
  }

  describe.each(settings)('first request %s', (firstRequest) => {
    describe.each(settings)('first response %s', (firstResponse) => {
      test.each(['none', ...settings] as const)('refused %s', async (refused) => {
        const { chat, peer, replies } = await startChanges(firstRequest, refused === 'none' ? undefined : refused)
        replies[firstResponse]()
        await settle()
        expect(peer.prompts).toEqual([])
        replies[firstResponse === 'model' ? 'mode' : 'model']()
        await settle()
        if (refused === 'none') {
          expect(peer.prompts).toEqual([prompt('Both')])
          expect(chat.queue).toEqual([])
          return
        }
        expect(peer.prompts).toEqual([])
        if (refused === 'mode') await chat.setOption('mode', 'default')
        await checkHeldMessage(chat, peer)
      })
    })
  })

  test.each(['neither', ...settings] as const)('disconnect after confirming %s holds the message until resend', async (confirmed) => {
    const { chat, peer, peers, replies } = await startChanges('model')
    if (confirmed !== 'neither') replies[confirmed]()
    await settle()
    expect(peer.prompts).toEqual([])
    peer.disconnect()
    await settle()
    chat.goOn('Continue')
    await settle()
    expect(peers[1].prompts).toEqual([])
    for (const key of settings) if (key !== confirmed) replies[key]()
    await settle()
    expect(peer.prompts).toEqual([])
    await checkHeldMessage(chat, peers[1])
  })
})

test('a task that is started anew asks its first instruction once, and takes over only what the person wrote', async () => {
  const { device, manager, peers } = setup({ signIn: { ready: true }, expireFirstPrompt: true })
  const file = taskFile('TaskChute/Task/Example.md')
  device.frontmatter.set(file.path, { ai_task: true, ai_task_host: 'claude', ai_task_args: '--permission-mode auto' })
  const source = await manager.startRun(file, { mode: 'chat' })
  const chat = manager.getConversation(source.id)!
  await settle()
  if (chat.phase.kind !== 'signIn') throw new Error('Expected sign-in')
  await leaveModeUnconfirmed(chat, peers[0])
  await chat.signIn(chat.phase.methods[0])
  await settle()
  chat.send({ text: 'Keep it short.', attachments: [] })
  manager.stopRun(source.id)
  await settle()
  expect(chat.sessionId).toBeUndefined()
  expect(chat.queue).toMatchObject([{ text: 'Do the thing', isHeld: true }, { text: 'Keep it short.', isHeld: true }])
  const run = await manager.startRun(file, { mode: 'chat' })
  const dest = manager.getConversation(run.id)!
  dest.takeQueue(chat)
  await settle()
  expect(dest.queue).toMatchObject([{ text: 'Keep it short.', isHeld: true }])
  expect(dest.queue).toHaveLength(1)
  expect(peers.map((p) => p.successfulPrompts)).toEqual([0, 0, 1])
  await sendOne(dest, 'Keep it short.')
  expect(peers[2].successfulPrompts).toBe(2)
  expect(dest.items.filter((item) => item.kind === 'user' && item.text === 'Do the thing')).toHaveLength(1)
  expect(run.events.filter((event) => event.kind === 'user-text' && event.text === 'Do the thing')).toHaveLength(1)
})

test.each(['conversation', 'connection', 'choices', 'stricter selection'])('a stale mode menu cannot grant Bypass after changing %s', async (change) => {
  const opened = await openChat('claude', 'right sidebar + menu', { askPermissionOnPrompt: false })
  const { view, chat, peer, peers } = opened
  chat.send({ text: 'First', attachments: [] })
  await drawPickers(view)
  openModePicker(view)
  const bypass = modeChoice('Bypass permissions')
  if (change === 'conversation') view.openNew({ host: 'claude' })
  if (change === 'connection') await reconnect(opened)
  if (change === 'choices') peer.offerMode()
  if (change === 'stricter selection') await chat.setOption('mode', 'default')
  await drawPickers(view)
  bypass()
  await settle()
  expect(peers.flatMap((p) => p.setConfigCalls).map((call) => call.value)).not.toContain('bypassPermissions')
})

test('a stale menu cannot replace a newer Plan restriction with Manual', async () => {
  const { view, chat, peer } = await openChat('claude', 'right sidebar + menu', { askPermissionOnPrompt: false })
  openModePicker(view)
  const manual = modeChoice('Manual')
  await chat.setOption('mode', 'plan')
  manual()
  chat.send({ text: 'After Plan', attachments: [] })
  await settle()
  expect(peer.setConfigCalls.map(({ value }) => value)).toEqual(['auto', 'plan'])
  expect(peer.prompts).toEqual([{ mode: 'plan', prompt: [{ type: 'text', text: 'After Plan' }] }])
})

test('an open menu can still restrict the same chat after the process exits', async () => {
  const { view, peer, peers, chat } = await openChat('claude', 'right sidebar + menu', { askPermissionOnPrompt: false, startInAuto: true })
  openModePicker(view)
  const manual = modeChoice('Manual')
  peer.disconnect()
  manual()
  await drawPickers(view)
  expect(pickerLabels(view)).toContain('Pending: Manual')
  chat.send({ text: 'After exit', attachments: [] })
  chat.goOn('Continue')
  await settle()
  expect(peers[1].prompts).toEqual([{ mode: 'default', prompt: [{ type: 'text', text: 'After exit' }] }])
})

test('a refusal does not supersede a Plan click from the pending menu', async () => {
  const { view, peer, chat } = await openChat('claude')
  await chat.setOption('mode', 'default')
  await drawPickers(view)
  peer.rejectNextConfig = true
  pickMode(view, 'Bypass permissions')
  await drawPickers(view)
  openModePicker(view)
  const plan = modeChoice('Plan')
  peer.releaseRejection()
  await drawPickers(view)
  plan()
  chat.send({ text: 'After refusal', attachments: [] })
  await settle()
  expect(peer.prompts).toEqual([{ mode: 'plan', prompt: [{ type: 'text', text: 'After refusal' }] }])
})

test.each(['before sign-in', 'on sign-in card'])('applies the first request for a choice made %s once before sending', async (when) => {
  const signIn = { ready: true }
  const { chat, peer, peers, view } = await openChat('claude', 'right sidebar + menu', {
    signIn, askPermissionOnPrompt: false, holdReopen: 'session/load',
  })
  const card = when === 'on sign-in card'
  if (card) await chat.setOption('mode', 'default')
  chat.send({ text: 'First', attachments: [] })
  await settle()
  peer.disconnect()
  await drawPickers(view)
  if (!card) pickMode(view, 'Accept edits')
  chat.send({ text: 'Waiting', attachments: [] })
  signIn.ready = false
  chat.goOn('Continue')
  await drawPickers(view)
  expect(peers[1].setConfigCalls).toEqual([])
  if (chat.phase.kind !== 'signIn') throw new Error('Expected sign-in')
  if (card) pickMode(view, 'Bypass permissions')
  void chat.signIn(chat.phase.methods[0])
  await settle()
  const mode = card ? 'bypassPermissions' : 'edits'
  const next = peers[2]
  next.holdNextConfig = true
  next.releaseOpening()
  await settle()
  expect(next.setConfigCalls).toEqual([{ configId: 'mode', value: mode }])
  expect(next.prompts).toEqual([])
  next.releaseConfig()
  await settle()
  expect(next.prompts).toEqual([{ mode, prompt: [{ type: 'text', text: 'Waiting' }] }])
})

test.each(['exit', 'applied', 'auth', 'refused', 'removed'])('asks for a new choice after an unconfirmed opening selection (%s)', async (failure) => {
  const signIn = { ready: true }
  const { chat, peer, peers, view } = await openChat('claude', 'right sidebar + menu', {
    signIn, askPermissionOnPrompt: false, holdReopen: 'session/load', loadInAuto: true, loadWithoutEdits: failure === 'removed',
  })
  chat.send({ text: 'First', attachments: [] })
  await settle()
  peer.disconnect()
  await drawPickers(view)
  pickMode(view, 'Accept edits')
  chat.send({ text: 'Waiting', attachments: [] })
  chat.goOn('Continue')
  await settle()
  const next = peers[1]
  next.rejectNextConfig = failure === 'auth' || failure === 'refused'
  next.requireConfigSignIn = failure === 'auth'
  next.delayNextMode = failure === 'exit' || failure === 'applied'
  next.releaseOpening()
  await settle()
  if (failure === 'applied') next.applyMode()
  if (failure === 'exit' || failure === 'applied') next.disconnect()
  if (failure === 'auth' || failure === 'refused') next.releaseRejection()
  await drawPickers(view)
  expect(pickerLabels(view)).toContain('Permissions: Unconfirmed — select again')
  expect(noticeTexts(chat)).not.toContain(chatNoticeText('claude', { missing: 'mode' }))
  expect(next.prompts).toEqual([])
  if (chat.phase.kind === 'interrupted') chat.goOn('Continue')
  if (chat.phase.kind === 'signIn') void chat.signIn(chat.phase.methods[0])
  await settle()
  peers[2]?.releaseOpening()
  if (failure === 'applied') next.releaseConfig()
  await drawPickers(view)
  const active = peers.at(-1)!
  expect(chat.phase.kind).toBe('idle')
  expect(peers.slice(1).flatMap((p) => p.setConfigCalls.map(({ value }) => value))).toEqual(failure === 'removed' ? [] : ['edits'])
  chat.sendQueued()
  chat.send({ text: 'Held', attachments: [] })
  await settle()
  expect(active.prompts).toEqual([])
  pickMode(view, 'Manual')
  await settle()
  expect(active.prompts).toEqual([])
  expect(chat.queue.map((entry) => entry.isHeld)).toEqual([true, true])
  chat.sendQueued()
  await settle()
  expect(active.prompts).toEqual(['Waiting', 'Held'].map((text) => ({ mode: 'default', prompt: [{ type: 'text', text }] })))
})

test.each(['exit', 'refusal'])('distinguishes process exit from effort refusal while verifying Manual (%s)', async (failure) => {
  const config: AcpPeerOptions = { effort: true, firstConfig: 'hold', startInAuto: true, modeByModel: { opus: 'default' } }
  const { device, manager, peers } = setup(config)
  const file = taskFile('TaskChute/Task/Example.md')
  device.frontmatter.set(file.path, { ai_task: true, ai_task_host: 'claude', ai_task_args: '--model opus --permission-mode auto' })
  const run = await manager.startRun(file, { mode: 'chat' })
  const chat = manager.getConversation(run.id)!
  await settle()
  const peer = peers[0]
  await chat.setOption('mode', 'default')
  peer.rejectNextConfig = true
  void chat.setOption('thought_level', 'high')
  chat.send({ text: 'Waiting', attachments: [] })
  peer.releaseConfig()
  await settle()
  expect(peer.prompts).toEqual([])
  expect(chat.phase.kind).toBe('opening')
  if (failure === 'exit') peer.disconnect()
  else peer.releaseRejection()
  await settle()
  const expected = ['Do the thing', 'Waiting'].map((text) => ({ mode: 'default', prompt: [{ type: 'text', text }] }))
  if (failure === 'refusal') {
    expect(peer.prompts).toEqual(expected)
    return
  }
  expect(chat.phase.kind).toBe('interrupted')
  config.firstConfig = undefined
  chat.goOn('Continue')
  await settle()
  peer.releaseRejection()
  await settle()
  expect(peer.prompts).toEqual([])
  expect(peers[1].prompts).toEqual(expected.slice(0, 1))
  chat.sendQueued()
  await settle()
  expect(peers[1].prompts).toEqual(expected)
})

describe('live permission change', () => {
  const draft = { text: 'Wait for Manual', attachments: [] }
  const prompt = { mode: 'default', prompt: [{ type: 'text', text: draft.text }] }

  test('checks the mode again when the message was already being prepared', async () => {
    const { chat, peer } = await openChat('claude')
    chat.send(draft)
    peer.delayNextMode = true
    const pending = chat.setOption('mode', 'default')
    await settle()
    expect(peer.prompts).toEqual([])
    peer.applyMode()
    peer.releaseConfig()
    await pending
    await settle()
    expect(peer.prompts).toEqual([prompt])
    expect(chat.items.filter((item) => item.kind === 'user')).toHaveLength(1)
  })

  test('finishes the previous opening write before applying the latest selection', async () => {
    const { chat, peer, view } = await openChat('claude', 'right sidebar + menu', { firstConfig: 'hold' })
    const auto = peer.releaseConfig
    pickMode(view, 'Bypass permissions')
    await drawPickers(view)
    peer.delayNextMode = true
    pickMode(view, 'Manual')
    chat.send(draft)
    await settle()
    expect(peer.setConfigCalls.map(({ value }) => value)).toEqual(['auto'])
    auto()
    await settle()
    expect(peer.setConfigCalls.map(({ value }) => value)).toEqual(['auto', 'default'])
    expect(peer.prompts).toEqual([])
    peer.applyMode()
    peer.releaseConfig()
    await settle()
    expect(peer.prompts).toEqual([prompt])
  })

  test.each([
    'Manual first', 'Bypass first', 'before redraw', 'menu opened before redraw',
    'recheck refused', 'pick Plan during recheck', 'disconnect during recheck',
    'before redraw: recheck refused', 'before redraw: pick Plan during recheck', 'before redraw: disconnect during recheck',
  ])(
    'waits for both mode requests and verifies the restriction (%s)', async (order) => {
      const { chat, peer, peers, view } = await openChat('claude', 'right sidebar + menu', { askPermissionOnPrompt: false })
      await chat.setOption('mode', 'default')
      peer.rejectNextConfig = true
      chat.setWantedSettings({ model: 'opus' })
      chat.send({ ...draft, text: 'Held' })
      peer.releaseRejection()
      await drawPickers(view)
      peer.delayNextMode = true
      pickMode(view, 'Bypass permissions')
      if (!order.includes('redraw')) await drawPickers(view)
      const bypass = peer.applyMode
      peer.delayNextMode = true
      openModePicker(view)
      const select = modeChoice('Manual')
      if (order === 'menu opened before redraw') await drawPickers(view)
      select()
      chat.send(draft)
      const manual = peer.applyMode
      expect(peer.setConfigCalls.at(-1)?.value).toBe('default')
      const apply = (change: () => void) => {
        change()
        return peer.releaseConfig
      }
      const older = order === 'Bypass first' ? apply(bypass) : undefined
      const latest = apply(manual)
      const late = older ?? apply(bypass)
      latest()
      await settle()
      chat.sendQueued()
      await settle()
      expect(peer.prompts).toEqual([])
      peer.rejectNextConfig = order.endsWith('recheck refused')
      peer.holdNextConfig = !peer.rejectNextConfig
      late()
      await settle()
      expect(peer.prompts).toEqual([])
      expect(peer.setConfigCalls.slice(-2).map(({ value }) => value)).toEqual(['default', 'default'])
      const recheck = peer.releaseConfig
      if (order.endsWith('recheck refused')) {
        peer.releaseRejection()
        await drawPickers(view)
        expect(pickerLabels(view)).toContain('Permissions: Unconfirmed — select again')
        chat.send({ ...draft, text: 'Fresh' })
        chat.sendQueued()
        await settle()
        expect(peer.prompts).toEqual([])
        return
      }
      if (order.endsWith('disconnect during recheck')) {
        peer.disconnect()
        await settle()
        chat.goOn('Continue')
        await settle()
        recheck()
        await settle()
        expect(peers.flatMap((item) => item.prompts)).toEqual([])
        expect(chat.queue.map(({ isHeld }) => isHeld)).toEqual([true, true])
        return
      }
      const plan = order.endsWith('pick Plan during recheck')
      if (plan) await chat.setOption('mode', 'plan')
      expect(peer.prompts).toEqual([])
      recheck()
      await settle()
      const mode = plan ? 'plan' : 'default'
      expect(peer.prompts).toEqual([{ ...prompt, mode }])
      expect(chat.queue).toMatchObject([{ text: 'Held', isHeld: true }])
      chat.sendQueued()
      await settle()
      expect(peer.prompts).toEqual([{ ...prompt, mode }, { mode, prompt: [{ type: 'text', text: 'Held' }] }])
    },
  )

  test.each(['deferred', 'third refused first', 'check refused first', 'check refused last'])(
    'a refused Plan cannot clear a permission conflict (%s)', async (order) => {
      const { chat, peer, view } = await openChat('claude', 'right sidebar + menu', { askPermissionOnPrompt: false })
      await chat.setOption('mode', 'default')
      peer.delayNextMode = true
      void chat.setOption('mode', 'bypassPermissions')
      const bypass = peer.applyMode
      peer.delayNextMode = true
      void chat.setOption('mode', 'default')
      peer.applyMode()
      const manualReply = peer.releaseConfig
      bypass()
      const bypassReply = peer.releaseConfig
      const check = order.startsWith('check')
      if (check) {
        chat.send(draft)
        peer.rejectNextConfig = true
      }
      if (order !== 'third refused first') {
        manualReply()
        bypassReply()
        await settle()
      }
      const rejectCheck = peer.releaseRejection
      peer.rejectNextConfig = true
      void chat.setOption('mode', 'plan')
      if (!check) chat.send(draft)
      if (order === 'check refused first') rejectCheck()
      peer.releaseRejection()
      await settle()
      chat.sendQueued()
      if (order === 'check refused last') rejectCheck()
      if (order === 'third refused first') {
        manualReply()
        bypassReply()
      }
      await drawPickers(view)
      expect(peer.mode).toBe('bypassPermissions')
      chat.send({ ...draft, text: 'Fresh' })
      chat.sendQueued()
      await settle()
      expect(peer.prompts).toEqual([])
      expect(pickerLabels(view)).toContain('Permissions: Unconfirmed — select again')
      pickMode(view, 'Manual')
      await settle()
      expect(peer.prompts).toEqual([])
      chat.sendQueued()
      await settle()
      expect(peer.prompts).toEqual([prompt, { mode: 'default', prompt: [{ type: 'text', text: 'Fresh' }] }])
    },
  )

  test('refusing a restriction recheck after a model change blocks fresh sends and retries', async () => {
    const { chat, peer, view } = await openChat('claude')
    peer.holdNextConfig = true
    chat.setWantedSettings({ model: 'opus' })
    await chat.setOption('mode', 'default')
    chat.send(draft)
    peer.rejectNextConfig = true
    peer.releaseConfig()
    await settle()
    peer.releaseRejection()
    await drawPickers(view)
    chat.send({ ...draft, text: 'Fresh' })
    chat.sendQueued()
    await settle()
    expect(peer.prompts).toEqual([])
    expect(pickerLabels(view)).toContain('Permissions: Unconfirmed — select again')
  })

  test.each(['old first', 'new first'])('only the last selection can release the message (%s)', async (order) => {
    const { chat, peer } = await openChat('claude')
    peer.holdNextConfig = true
    const older = chat.setOption('mode', 'plan')
    const plan = peer.releaseConfig
    chat.send(draft)
    peer.delayNextMode = true
    const newer = chat.setOption('mode', 'default')
    chat.sendQueued()
    if (order === 'old first') {
      plan()
      await older
    }
    await settle()
    expect(peer.prompts).toEqual([])
    peer.applyMode()
    peer.releaseConfig()
    await newer
    await settle()
    if (order === 'new first') {
      expect(peer.prompts).toEqual([])
      plan()
      await older
    }
    await settle()
    expect(chat.queue).toEqual([])
    expect(peer.prompts).toEqual([prompt])
  })

  test.each(['refused', 'disconnected'])('keeps the message until explicit resend when %s', async (reason) => {
    const { chat, peer, peers } = await openChat('claude')
    peer.rejectNextConfig = reason === 'refused'
    peer.delayNextMode = reason === 'disconnected'
    const pending = chat.setOption('mode', 'default')
    chat.send(draft)
    await settle()
    expect(peer.prompts).toEqual([])
    if (reason === 'refused') peer.releaseRejection()
    else peer.disconnect()
    await pending
    await settle()
    expect(chat.queue).toMatchObject([{ ...draft, isHeld: true }])
    if (reason === 'disconnected') {
      chat.goOn('Continue')
      await settle()
      peer.applyMode()
      peer.releaseConfig()
    } else {
      expect(noticeTexts(chat)).toContain('Mode refused')
    }
    const current = peers[peers.length - 1]
    if (reason === 'refused') await chat.setOption('mode', 'default')
    await settle()
    expect(peers.flatMap((p) => p.prompts)).toEqual([])
    expect(chat.queue).toMatchObject([{ ...draft, isHeld: true }])
    chat.sendQueued()
    await settle()
    expect(current.prompts).toEqual([prompt])
    expect(chat.queue).toEqual([])
  })

  test.each(['success first', 'refusal first', 'later Plan notification'])('restores the confirmed mode after Bypass fails (%s)', async (order) => {
    const { chat, view, peer, peers } = await openChat('claude')
    chat.send({ text: 'Work', attachments: [] })
    await settle()
    peer.holdNextConfig = true
    pickMode(view, 'Manual')
    await drawPickers(view)
    peer.rejectNextConfig = true
    pickMode(view, 'Bypass permissions')
    await drawPickers(view)
    const replies = [peer.releaseConfig, peer.releaseRejection]
    if (order === 'refusal first') replies.reverse()
    for (const reply of replies) {
      reply()
      await drawPickers(view)
    }
    expect(noticeTexts(chat)).toContain('Mode refused')
    expect(pickerLabels(view)).toContain('Manual')
    if (order === 'later Plan notification') {
      peer.reportMode('plan')
      await drawPickers(view)
      expect(pickerLabels(view)).toContain('Plan')
    }
    peer.disconnect()
    await settle()
    chat.goOn('Continue')
    await settle()
    expect(peers[1].prompts).toEqual(order === 'later Plan notification' ? [{ ...manualContinue[0], mode: 'plan' }] : manualContinue)
  })

  test.each(['not applied', 'no response', 'refused'])('rechecks Manual before Continue when %s', async (when) => {
    const { chat, peer, peers } = await openChat('claude', 'right sidebar + menu', { loadInAuto: true })
    chat.send({ text: 'Work', attachments: [] })
    await settle()
    peer.delayNextMode = when === 'not applied'
    peer.holdNextConfig = when === 'no response'
    peer.rejectNextConfig = when === 'refused'
    void chat.setOption('mode', 'default')
    await settle()
    if (when === 'refused') peer.releaseRejection()
    await settle()
    peer.disconnect()
    await settle()
    chat.goOn('Continue')
    await settle()
    expect(peers[1].setConfigCalls).toEqual([{ configId: 'mode', value: 'default' }])
    expect(peers[1].prompts).toEqual(manualContinue)
  })

  test.each(['pending', 'confirmed'])('a refused Manual retry cannot send Continue or a queued message (%s)', async (state) => {
    const { chat, peer, peers } = await openChat('claude', 'right sidebar + menu', {
      loadInAuto: true, holdReopen: 'session/load',
    })
    chat.send({ text: 'Work', attachments: [] })
    await settle()
    peer.delayNextMode = state === 'pending'
    void chat.setOption('mode', 'default')
    await settle()
    chat.send(draft)
    await settle()
    peer.disconnect()
    await settle()
    chat.goOn('Continue')
    await settle()
    const next = peers[1]
    next.rejectNextConfig = true
    next.releaseOpening()
    await settle()
    expect(next.setConfigCalls).toEqual([{ configId: 'mode', value: 'default' }])
    next.releaseRejection()
    await settle()
    if (state === 'pending') {
      peer.applyMode()
      peer.releaseConfig()
    }
    await settle()
    expect(next.prompts).toEqual([])
    expect(chat.phase.kind).toBe('interrupted')
    expect(noticeTexts(chat)).not.toContain(chatNoticeText('claude', { missing: 'mode' }))
    expect(chat.queue).toMatchObject([unconfirmed('Work'), { ...draft, isHeld: true }])
  })

  test.each(['refused', 'disconnected'])('does not replay an unconfirmed Bypass choice when %s', async (when) => {
    const { chat, peer, peers, view } = await openChat('claude', 'right sidebar + menu', { holdReopen: 'session/load' })
    await chat.setOption('mode', 'default')
    chat.send({ text: 'Work', attachments: [] })
    await settle()
    peer.disconnect()
    await drawPickers(view)
    pickMode(view, 'Bypass permissions')
    chat.goOn('Continue')
    await settle()
    const next = peers[1]
    next.rejectNextConfig = when === 'refused'
    next.delayNextMode = when === 'disconnected'
    next.releaseOpening()
    await settle()
    expect(next.setConfigCalls).toEqual([{ configId: 'mode', value: 'bypassPermissions' }])
    if (when === 'refused') next.releaseRejection()
    else next.disconnect()
    await settle()
    expect(next.prompts).toEqual([])
    chat.goOn('Continue')
    await settle()
    peers[2].releaseOpening()
    await drawPickers(view)
    expect(peers[2].setConfigCalls).toEqual([])
    expect(peers[2].prompts).toEqual([])
    expect(pickerLabels(view)).toContain('Permissions: Unconfirmed — select again')
    pickMode(view, 'Manual')
    await settle()
    expect(peers[2].prompts).toEqual([])
    chat.send({ text: 'Continue', attachments: [] })
    await settle()
    expect(peers[2].prompts).toEqual(manualContinue)
  })

  test('the picker can undo pending Bypass before sending', async () => {
    const { chat, view, peer } = await openChat('claude')
    await chat.setOption('mode', 'default')
    await drawPickers(view)
    peer.holdNextConfig = true
    pickMode(view, 'Bypass permissions')
    await drawPickers(view)
    const bypass = peer.releaseConfig
    peer.delayNextMode = true
    pickMode(view, 'Manual')
    chat.send(draft)
    bypass()
    await settle()
    expect(peer.prompts).toEqual([])
    expect(peer.setConfigCalls.at(-1)).toEqual({ configId: 'mode', value: 'default' })
    peer.applyMode()
    peer.releaseConfig()
    await settle()
    expect(peer.prompts).toEqual([prompt])
  })

  test('the picker can undo Auto after stopping the opening chat', async () => {
    const { chat, peer, peers, view } = await openChat('claude', 'right sidebar + menu', { firstConfig: 'hold' })
    chat.send(draft)
    chat.stopReply()
    await drawPickers(view)
    expect(pickerLabels(view)).toContain('Permissions: Connection failed')
    pickMode(view, 'Manual')
    chat.goOn('Continue')
    await settle()
    expect(peers.flatMap((each) => each.prompts)).toEqual([])
    await sendOne(chat, draft.text)
    expect(peer.prompts).toEqual([])
    expect(peers[1].prompts).toEqual([prompt])
  })

  test.each(['refused', 'disconnected', 'disconnected before Auto'])('holds the opening message when Manual is %s', async (when) => {
    const { chat, peer, peers, view } = await openChat('claude', 'right sidebar + menu', { firstConfig: 'hold' })
    const auto = peer.releaseConfig
    peer.rejectNextConfig = when === 'refused'
    peer.delayNextMode = when !== 'refused'
    pickMode(view, 'Manual')
    chat.send(draft)
    if (when !== 'disconnected before Auto') auto()
    await settle()
    expect(peer.prompts).toEqual([])
    if (when === 'refused') peer.releaseRejection()
    else peer.disconnect()
    await settle()
    expect(chat.phase.kind).toBe('interrupted')
    expect(chat.queue).toMatchObject([{ ...draft, isHeld: true }])
    chat.goOn('Continue')
    await settle()
    expect(peers.flatMap((p) => p.prompts)).toEqual([])
    chat.sendQueued()
    await settle()
    expect(peers[1].prompts).toEqual([prompt])
  })

  test('another conversation can send while this one waits', async () => {
    const { chat, peer } = await openChat('claude')
    const other = await openChat('claude')
    peer.delayNextMode = true
    const pending = chat.setOption('mode', 'default')
    chat.send(draft)
    other.chat.send({ text: 'Other', attachments: [] })
    await settle()
    expect(other.peer.prompts).toEqual([{ mode: 'auto', prompt: [{ type: 'text', text: 'Other' }] }])
    expect(peer.prompts).toEqual([])
    peer.applyMode()
    peer.releaseConfig()
    await pending
    await settle()
    expect(peer.prompts).toEqual([prompt])
  })

  test('a reply finishing during the change cannot release the next message early', async () => {
    const { chat, peer } = await openChat('claude')
    chat.send({ text: 'First', attachments: [] })
    await settle()
    chat.send(draft)
    const client = chat['client']!
    jest.spyOn(client, 'canSteer', 'get').mockReturnValue(true)
    const steer = jest.spyOn(client, 'steer').mockResolvedValue(true)
    expect(chat.canSendNow(draft)).toBe(true)
    peer.delayNextMode = true
    const pending = chat.setOption('mode', 'default')
    await chat.sendNow(chat.queue[0].id)
    expect(steer).not.toHaveBeenCalled()
    chat.answer(chat.items.find((item) => item.kind === 'permission')!.id, 'allow')
    await settle()
    expect(peer.prompts).toHaveLength(1)
    peer.applyMode()
    peer.releaseConfig()
    await pending
    await settle()
    expect(peer.prompts.slice(1)).toEqual([prompt])
  })

  test('a stale success cannot release a message after the latest choice was refused', async () => {
    const { chat, peer } = await openChat('claude')
    peer.holdNextConfig = true
    const older = chat.setOption('mode', 'plan')
    peer.rejectNextConfig = true
    const newer = chat.setOption('mode', 'default')
    chat.send(draft)
    peer.releaseRejection()
    await newer
    peer.releaseConfig()
    await older
    await settle()
    expect(chat.queue).toMatchObject([{ ...draft, isHeld: true }])
    expect(peer.prompts).toEqual([])
  })
})

const manualContinue = [{ mode: 'default', prompt: [{ type: 'text', text: 'Continue' }] }]

describe('permission choices during recovery', () => {
  const work = { text: 'Work', attachments: [] }
  const planContinue = [{ ...manualContinue[0], mode: 'plan' }]

  async function notifiedPlanAfterManualRefusal(withEdits = false) {
    const opened = await openChat('claude', 'right sidebar + menu', { loadInAuto: true })
    const { chat, peer, view } = opened
    chat.send(work)
    await drawPickers(view)
    peer.rejectNextConfig = true
    pickMode(view, 'Manual')
    await drawPickers(view)
    chat.send({ text: 'Waiting', attachments: [] })
    peer.releaseRejection()
    await drawPickers(view)
    openModePicker(view)
    const stale = modeChoice('Plan')
    if (withEdits) {
      peer['options'] = [select('mode', 'auto', { default: 'Manual', auto: 'Auto', plan: 'Plan', acceptEdits: 'Accept edits' })]
    }
    peer.reportMode('plan')
    await drawPickers(view)
    expect(pickerLabels(view)).toContain('Plan')
    stale()
    expect(peer.setConfigCalls.map(({ value }) => value)).toEqual(['auto', 'default'])
    openModePicker(view)
    return { ...opened, choosePlan: modeChoice('Plan') }
  }

  test.each([
    ['Auto', 'Plan first'], ['Auto', 'refusal first'], ['Auto', 'late application'],
    ['Accept edits', 'Plan first'], ['Accept edits', 'refusal first'], ['Accept edits', 'late application'],
    ['Manual', 'Plan first'], ['Manual', 'refusal first'], ['Auto', 'removed choice'], ['Auto', 'changed mode'],
  ])('restores the confirmed choice after reselecting Plan and refusing %s (%s)', async (label, order) => {
    const { chat, peer, peers, view, choosePlan } = await notifiedPlanAfterManualRefusal(label === 'Accept edits')
    peer.delayNextMode = true
    choosePlan()
    await drawPickers(view)
    peer.rejectNextConfig = true
    pickMode(view, label)
    const later = label === 'Auto' ? 'auto' : label === 'Manual' ? 'default' : 'acceptEdits'
    expect(peer.setConfigCalls.map(({ value }) => value)).toEqual(['auto', 'default', 'plan', later])
    if (order !== 'late application') peer.applyMode()
    const refusalFirst = order === 'refusal first' || order === 'late application'
    if (refusalFirst) peer.releaseRejection()
    else peer.releaseConfig()
    await settle()
    if (order === 'removed choice') {
      peer['options'] = [select('mode', 'plan', { default: 'Manual', auto: 'Auto' })]
      peer.reportMode('plan')
    }
    if (order === 'changed mode') peer.reportMode('auto')
    if (order === 'late application') peer.applyMode()
    if (refusalFirst) peer.releaseConfig()
    else peer.releaseRejection()
    await settle()
    peer.disconnect()
    await settle()
    chat.goOn('Continue')
    await settle()
    const manual = label === 'Manual' || order === 'removed choice' || order === 'changed mode'
    expect(peers[1].setConfigCalls).toEqual([{ configId: 'mode', value: manual ? 'default' : 'plan' }])
    expect(peers[1].prompts).toEqual(manual ? manualContinue : planContinue)
    expect(chat.queue).toMatchObject([unconfirmed('Work'), { text: 'Waiting', isHeld: true }])
  })

  test.each(['confirmed', 'refused', 'disconnected', 'conflict'])(
    'checks a notified Plan chosen after Manual was refused (%s)', async (result) => {
      const { chat, peer, peers, view, choosePlan } = await notifiedPlanAfterManualRefusal()
      peer.rejectNextConfig = result === 'refused'
      peer.holdNextConfig = result !== 'refused'
      choosePlan()
      choosePlan()
      await drawPickers(view)
      pickMode(view, 'Plan')
      expect(peer.setConfigCalls.map(({ value }) => value)).toEqual(['auto', 'default', 'plan'])
      if (result === 'conflict') peer.reportMode('auto')
      if (result === 'refused') peer.releaseRejection()
      else if (result !== 'disconnected') peer.releaseConfig()
      await settle()
      peer.disconnect()
      await settle()
      chat.goOn('Continue')
      await settle()
      if (result === 'disconnected') peer.releaseConfig()
      await settle()
      const mode = result === 'confirmed' ? 'plan' : 'default'
      expect(peers[1].setConfigCalls).toEqual([{ configId: 'mode', value: mode }])
      expect(peers[1].prompts).toEqual(mode === 'plan' ? planContinue : manualContinue)
      expect(chat.queue).toMatchObject([unconfirmed('Work'), { text: 'Waiting', isHeld: true }])
    },
  )

  test.each(['conversation', 'connection', 'new choice', 'choices', 'new notification', 'menu'])(
    'discards an old checked Plan menu after a change of %s', async (change) => {
      const { chat, peer, peers, view, choosePlan } = await notifiedPlanAfterManualRefusal()
      if (change === 'conversation') view.openNew({ host: 'claude' })
      if (change === 'connection') peer.disconnect()
      if (change === 'new choice') pickMode(view, 'Auto')
      if (change === 'choices') {
        peer['options'] = [select('mode', 'plan', { default: 'Manual', auto: 'Auto' })]
        peer.reportMode('plan')
      }
      if (change === 'new notification') peer.reportMode('auto')
      if (change === 'menu') openModePicker(view)
      await drawPickers(view)
      choosePlan()
      await settle()
      if (change === 'connection') chat.goOn('Continue')
      await settle()
      expect(peers.flatMap((p) => p.setConfigCalls).map(({ value }) => value)).not.toContain('plan')
    },
  )

  test.each(['confirmed', 'refused'])('waits for an interrupted Plan choice to be %s on the new connection', async (result) => {
    const { chat, peer, peers } = await openChat('claude', 'right sidebar + menu', { holdReopen: 'session/load', loadInAuto: true })
    chat.send(work)
    await settle()
    peer.delayNextMode = true
    void chat.setOption('mode', 'plan')
    peer.disconnect()
    await settle()
    chat.goOn('Continue')
    await settle()
    const next = peers[1]
    next.holdNextConfig = result === 'confirmed'
    next.rejectNextConfig = result === 'refused'
    next.releaseOpening()
    await settle()
    peer.applyMode()
    peer.releaseConfig()
    await settle()
    expect(next.prompts).toEqual([])
    expect(next.setConfigCalls).toEqual([{ configId: 'mode', value: 'plan' }])
    if (result === 'confirmed') next.releaseConfig()
    else next.releaseRejection()
    await settle()
    expect(next.prompts).toEqual(result === 'confirmed' ? planContinue : [])
    if (result === 'refused') expect(chat.phase.kind).toBe('interrupted')
  })

  test.each([
    ['plan', 'bypassPermissions', 'success first'], ['plan', 'bypassPermissions', 'refusal first'],
    ['default', 'plan', 'success first'], ['default', 'plan', 'refusal first'],
    ['plan', 'default', 'success first'], ['plan', 'default', 'refusal first'],
  ])('resumes after %s succeeds and %s is refused (%s)', async (accepted, refused, order) => {
    const { chat, peer, peers } = await openChat('claude')
    chat.send(work)
    await settle()
    peer.holdNextConfig = true
    void chat.setOption('mode', accepted)
    peer.rejectNextConfig = true
    void chat.setOption('mode', refused)
    const replies = [peer.releaseConfig, peer.releaseRejection]
    if (order === 'refusal first') replies.reverse()
    for (const reply of replies) {
      reply()
      await settle()
    }
    peer.disconnect()
    await settle()
    chat.goOn('Continue')
    await settle()
    expect(peers[1].prompts).toEqual(refused === 'bypassPermissions' ? planContinue : manualContinue)
  })

  test.each([false, true])('a Plan choice at sign-in applies before retrying the original message (later Bypass refused=%s)', async (refused) => {
    const { chat, peer, peers, view } = await openChat('claude', 'right sidebar + menu', { signIn: { ready: true } })
    peer.requireSignIn = true
    chat.send(work)
    await drawPickers(view)
    if (chat.phase.kind !== 'signIn') throw new Error('Expected sign-in')
    pickMode(view, 'Plan')
    await drawPickers(view)
    expect(peer.mode).toBe('plan')
    if (refused) {
      peer.rejectNextConfig = true
      pickMode(view, 'Bypass permissions')
      peer.releaseRejection()
      await drawPickers(view)
    }
    await chat.signIn(chat.phase.methods[0])
    await settle()
    expect(peers[1].prompts).toEqual([{ mode: 'plan', prompt: [{ type: 'text', text: 'Work' }] }])
  })

  test('can undo Bypass in the picker while the CLI is missing', async () => {
    const { chat, peer, view, peers } = await openChat('claude', 'right sidebar + menu', { askPermissionOnPrompt: false })
    await chat.setOption('mode', 'default')
    chat.send(work)
    await settle()
    peer.disconnect()
    await settle()
    jest.spyOn(chat['deps'], 'resolveLaunch').mockRejectedValueOnce(new Error('CLI missing'))
    jest.spyOn(chat['deps'], 'checkSetup').mockResolvedValueOnce([{ id: 'cli', state: { kind: 'missing' } }])
    chat.goOn('Continue')
    await drawPickers(view)
    expect(chat.phase.kind).toBe('setup')
    pickMode(view, 'Bypass permissions')
    await drawPickers(view)
    expect(pickerLabels(view)).toContain('Pending: Bypass permissions')
    pickMode(view, 'Manual')
    await drawPickers(view)
    expect(pickerLabels(view)).toContain('Pending: Manual')
    chat.send(work)
    await chat.recheckSetup()
    await settle()
    expect(peers[1].prompts).toEqual([{ mode: 'default', prompt: [{ type: 'text', text: 'Work' }] }])
  })

  test('a failed sign-in check keeps ordinary messages eligible and a refused message held', async () => {
    const signIn = { ready: true }
    const { chat, peer, peers } = await openChat('claude', 'right sidebar + menu', {
      askPermissionOnPrompt: false, signIn, loadInAuto: true,
    })
    await chat.setOption('mode', 'default')
    chat.send(work)
    await settle()
    peer.rejectNextConfig = true
    chat.setWantedSettings({ model: 'opus' })
    chat.send({ text: 'Held', attachments: [] })
    peer.releaseRejection()
    await settle()
    peer.disconnect()
    await settle()
    signIn.ready = false
    chat.goOn('Continue')
    await settle()
    chat.setWantedSettings({ model: 'opus' })
    for (const text of ['A', 'B']) chat.send({ text, attachments: [] })
    await chat.recheckSignIn()
    expect(chat.phase).toMatchObject({ kind: 'signIn', problem: { kind: 'stillSignedOut' } })
    expect(chat.queue).toMatchObject([{ text: 'Held', isHeld: true }, { text: 'A', isHeld: false }, { text: 'B', isHeld: false }])
    signIn.ready = true
    await chat.recheckSignIn()
    await settle()
    const next = peers[3]
    const prompt = (text: string) => ({ mode: 'default', prompt: [{ type: 'text', text }] })
    expect(next.setConfigCalls).toEqual([{ configId: 'model', value: 'opus' }, { configId: 'mode', value: 'default' }])
    expect(next.prompts).toEqual([prompt('A'), prompt('B')])
    expect(chat.queue).toMatchObject([{ text: 'Held', isHeld: true }])
    chat.sendQueued()
    await settle()
    expect(next.prompts).toEqual([prompt('A'), prompt('B'), prompt('Held')])
  })
})

describe.each(['new + chat', 'existing task'])('%s', (source) => {
  test.each(['offline', 'loading'])('can undo Bypass in the same picker while %s', async (when) => {
    const task = source === 'existing task'
    const { chat, view, peers } = task
      ? await openAutoTask(false, true)
      : await openChat('claude', 'right sidebar + menu', { holdReopen: 'session/load' })
    pickMode(view, 'Manual')
    if (!task) chat.send({ text: 'Edit', attachments: [] })
    await drawPickers(view)
    expect(chat.phase.kind).toBe('working')
    peers[0].disconnect()
    await settle()
    expect(chat.phase.kind).toBe('interrupted')
    if (when === 'loading') chat.goOn('Continue')
    await drawPickers(view)
    expect(peers[1]?.opened).toEqual(when === 'loading' ? ['session/load'] : undefined)
    expect(pickerLabels(view)).toContain(when === 'loading' ? 'Permissions: Connecting…' : 'Permissions: Connection failed')
    pickMode(view, 'Bypass permissions')
    await drawPickers(view)
    const pending = pickerLabels(view)
    pickMode(view, 'Manual')
    await drawPickers(view)
    if (when === 'offline') chat.goOn('Continue')
    await settle()
    peers[1].releaseOpening()
    await settle()
    expect(peers[1].prompts).toEqual(manualContinue)
    expect(peers[1].setConfigCalls).toEqual([])
    expect(pending).toContain('Pending: Bypass permissions')
    expect(noticeTexts(chat)).toEqual([WARNING])
  })

  test.each([
    ['disconnected', false], ['disconnected', true],
    ['preparing to reconnect', false], ['preparing to reconnect', true],
  ] as const)('keeps Manual picked while %s (loadInAuto=%s)', async (when, loadInAuto) => {
    const task = source === 'existing task'
    const { view, chat, peers } = task
      ? await openAutoTask(loadInAuto)
      : await openChat('claude', 'right sidebar + menu', { startInAuto: true, loadInAuto })
    if (!task) await sendAndAnswer(chat)
    peers[0].disconnect()
    await settle(100)
    expect(chat.phase.kind).toBe('interrupted')
    if (when === 'preparing to reconnect') {
      chat.goOn('Continue')
      expect(chat.phase.kind).toBe('opening')
      expect(peers).toHaveLength(1)
    }
    expect(pickerLabels(view)).toContain('Permissions: Connection failed')
    pickMode(view, 'Manual')
    await settle(100)
    if (when === 'disconnected') chat.goOn('Continue')
    await settle(100)
    expect(peers[1].opened).toEqual(['session/load'])
    expect(peers[1].setConfigCalls).toEqual(loadInAuto ? [{ configId: 'mode', value: 'default' }] : [])
    expect(pickerLabels(view)).toContain('Manual')
    expect(noticeTexts(chat)).toEqual([])
  })
})

describe.each(['initialize', 'session/load'] as const)('waiting for %s on reconnect', (holdReopen) => {
  test.each([false, true])('applies Manual before sending Continue (loadInAuto=%s)', async (loadInAuto) => {
    const { chat, view, peers, peer } = await openChat('claude', 'right sidebar + menu', {
      startInAuto: true, loadInAuto, holdReopen,
    })
    chat.send({ text: 'Edit', attachments: [] })
    await settle()
    expect(chat.phase.kind).toBe('working')
    peer.disconnect()
    await settle()
    chat.goOn('Continue')
    await settle(100)
    expect(chat.phase.kind).toBe('opening')
    expect(peers).toHaveLength(2)
    const next = peers[1]
    expect(next.opened).toEqual(holdReopen === 'initialize' ? [] : ['session/load'])
    expect(chat['client']?.currentSessionId).toBeNull()
    expect(pickerLabels(view)).toContain('Permissions: Connecting…')
    pickMode(view, 'Manual')
    await settle(100)
    expect(next.setConfigCalls).toEqual([])
    const notices = noticeTexts(chat)
    next.holdNextConfig = loadInAuto
    next.releaseOpening()
    await settle(100)
    if (loadInAuto) {
      expect(next.prompts).toEqual([])
      next.releaseConfig()
      await settle(100)
    }
    expect(chat['client']?.currentSessionId).toBe('session')
    expect({ notices, calls: next.setConfigCalls, sent: next.prompts }).toEqual({
      notices: [WARNING],
      calls: loadInAuto ? [{ configId: 'mode', value: 'default' }] : [],
      sent: [{ mode: 'default', prompt: [{ type: 'text', text: 'Continue' }] }],
    })
    expect(pickerLabels(view)).toContain('Manual')
  })
})

test.each(['model first', 'mode first'])('waits for Manual during model restoration (%s)', async (order) => {
  setObsidianLanguage('ja')
  const { chat, view, peer, peers } = await openChat('claude', 'right sidebar + menu', { holdReopen: 'session/load' })
  await chat.setOption('model', 'opus')
  chat.send({ text: 'Edit', attachments: [] })
  await settle()
  peer.disconnect()
  await settle()
  chat.goOn('Continue')
  await settle()
  const next = peers[1]
  next.holdNextConfig = true
  next.releaseOpening()
  await drawPickers(view)
  expect(next.setConfigCalls).toEqual([{ configId: 'model', value: 'opus' }])
  const model = next.releaseConfig
  next.holdNextConfig = true
  await chooseModeWithSlash(view, '毎回確認')
  const mode = next.releaseConfig
  expect(mode).not.toBe(model)
  const [first, second] = order === 'model first' ? [model, mode] : [mode, model]
  first()
  await settle()
  expect(next.prompts).toEqual([])
  second()
  await settle()
  expect(next.prompts).toEqual(manualContinue)
  expect(next.setConfigCalls).toEqual([{ configId: 'model', value: 'opus' }, { configId: 'mode', value: 'default' }])
})

test.each(['exit', 'auth'])('keeps the initial instruction held through a failed restriction recheck (%s)', async (failure) => {
  const config: AcpPeerOptions = {
    signIn: { ready: true }, startInAuto: true, firstConfig: 'hold', modeByModel: { opus: 'auto' },
  }
  const { device, manager, peers } = setup(config)
  const file = taskFile('TaskChute/Task/Example.md')
  device.frontmatter.set(file.path, { ai_task: true, ai_task_host: 'claude', ai_task_args: '--model opus --permission-mode auto' })
  const run = await manager.startRun(file, { mode: 'chat' })
  const chat = manager.getConversation(run.id)!
  await settle()
  const peer = peers[0]
  await chat.setOption('mode', 'default')
  chat.send({ text: 'Waiting', attachments: [] })
  peer.rejectNextConfig = true
  peer.requireConfigSignIn = failure === 'auth'
  peer.releaseConfig()
  await settle()
  expect(peer.setConfigCalls.map(({ value }) => value)).toEqual(['opus', 'default', 'default'])
  if (failure === 'exit') peer.disconnect()
  else peer.releaseRejection()
  await settle()
  expect(peer.prompts).toEqual([])
  expect(chat.phase.kind).toBe(failure === 'exit' ? 'interrupted' : 'signIn')
  config.firstConfig = undefined
  if (chat.phase.kind === 'signIn') await chat.signIn(chat.phase.methods[0])
  else chat.goOn('Continue')
  await settle()
  if (failure === 'exit') peer.releaseRejection()
  await settle()
  expect(chat.phase.kind).toBe('idle')
  expect(peers[1].mode).toBe('default')
  expect(peers[1].prompts).toEqual([])
  expect(chat.queue.map((entry) => entry.isHeld)).toEqual([true, true])
  chat.send({ text: 'Fresh', attachments: [] })
  await settle()
  expect(peers[1].successfulPrompts).toBe(1)
  chat.sendQueued()
  await settle()
  expect(peers[1].prompts).toEqual(['Fresh', 'Do the thing', 'Waiting'].map((text) => ({ mode: 'default', prompt: [{ type: 'text', text }] })))
})

test.each(['confirmed', 'refused'])('rechecks Manual after a conflicting model restore (%s)', async (outcome) => {
  const { chat, peer, peers } = await openChat('claude', 'right sidebar + menu', {
    holdReopen: 'session/load', loadInAuto: true, modeByModel: { opus: 'auto' },
  })
  await chat.setOption('model', 'opus')
  chat.send({ text: 'Work', attachments: [] })
  await settle()
  peer.disconnect()
  await settle()
  chat.goOn('Continue')
  await settle()
  const next = peers[1]
  next.holdNextConfig = true
  next.releaseOpening()
  await settle()
  const modelReply = next.releaseConfig
  await chat.setOption('mode', 'default')
  next.holdNextConfig = outcome === 'confirmed'
  next.rejectNextConfig = outcome === 'refused'
  modelReply()
  await settle()
  expect(next.prompts).toEqual([])
  expect(next.setConfigCalls.map(({ value }) => value)).toEqual(['opus', 'default', 'default'])
  if (outcome === 'confirmed') next.releaseConfig()
  else next.releaseRejection()
  await settle()
  chat.sendQueued()
  await settle()
  expect(next.prompts).toEqual(outcome === 'confirmed' ? manualContinue : [])
})

test.each(['confirmed', 'refused'])('Manual selected during the Auto restore is %s before Continue', async (outcome) => {
  if (outcome === 'refused') setObsidianLanguage('ja')
  const { chat, view, peer, peers } = await openChat('claude', 'right sidebar + menu', { holdReopen: 'session/load' })
  chat.send({ text: 'Edit', attachments: [] })
  await settle()
  peer.disconnect()
  await settle()
  chat.goOn('Continue')
  await settle()
  const next = peers[1]
  next.holdNextConfig = true
  next.releaseOpening()
  await drawPickers(view)
  expect(next.setConfigCalls).toEqual([{ configId: 'mode', value: 'auto' }])
  const auto = next.releaseConfig
  next.rejectNextConfig = outcome === 'refused'
  next.holdNextConfig = !next.rejectNextConfig
  if (outcome === 'refused') await chooseModeWithSlash(view, '毎回確認')
  else pickMode(view, 'Manual')
  auto()
  await settle()
  expect(next.prompts).toEqual([])
  if (outcome === 'refused') {
    next.releaseRejection()
    await settle()
    expect(next.prompts).toEqual([])
    expect(chat.phase.kind).toBe('interrupted')
    expect(noticeTexts(chat)).toContain('Mode refused')
  } else {
    next.releaseConfig()
    await settle()
    expect(next.prompts).toEqual(manualContinue)
  }
})

test.each(['success first', 'refusal first'])('a refused second mode keeps the successful first mode (%s)', async (order) => {
  const { chat, peer, view } = await openChat('claude')
  await sendAndAnswer(chat)
  await chat.setOption('mode', 'default')
  peer.holdNextConfig = true
  const first = chat.setOption('mode', 'auto')
  peer.rejectNextConfig = true
  const second = chat.setOption('mode', 'default')
  if (order === 'success first') {
    peer.releaseConfig()
    await first
    peer.releaseRejection()
  } else {
    peer.releaseRejection()
    await second
    peer.releaseConfig()
  }
  await Promise.all([first, second])
  await settle(100)
  expect(noticeTexts(chat)).toContain('Mode refused')
  expect(peer.mode).toBe('auto')
  expect(pickerLabels(view)).toContain('Auto')
})

test('a model response alone changes Auto to Manual across reconnect', async () => {
  const opened = await openChat('claude', 'right sidebar + menu', { startInAuto: true, modeByModel: { opus: 'default' } })
  const { chat, view } = opened
  expect(pickerLabels(view)).toContain('Auto')
  await sendAndAnswer(chat)
  await chat.setOption('model', 'opus')
  await chat.setOption('model', 'sonnet')
  await settle(100)
  expect(pickerLabels(view)).toContain('Manual')
  expect((await reconnect(opened)).setConfigCalls).toEqual([])
  expect(pickerLabels(view)).toContain('Manual')
})

test.each([
  ['mode', 'plan', 'success first'], ['mode', 'plan', 'refusal first'],
  ['thought_level', 'high', 'success first'], ['thought_level', 'high', 'refusal first'],
])('keeps the model response mode when %s=%s is refused (%s)', async (id, value, order) => {
  const { chat, view, peer, peers } = await openChat('claude', 'right sidebar + menu', { effort: true })
  peer['config'].modeByModel = { opus: 'default' }
  peer.holdNextConfig = true
  const model = chat.setOption('model', 'opus')
  peer.rejectNextConfig = true
  const later = chat.setOption(id, value)
  if (order === 'success first') {
    peer.releaseConfig()
    await model
    peer.releaseRejection()
  } else {
    peer.releaseRejection()
    await later
    peer.releaseConfig()
  }
  await Promise.all([model, later])
  await drawPickers(view)
  expect(peer.mode).toBe('default')
  expect(noticeTexts(chat)).toContain('Mode refused')
  const labels = pickerLabels(view)
  chat.send({ text: 'Edit', attachments: [] })
  await settle()
  peer.disconnect()
  await settle()
  chat.goOn('Continue')
  await settle()
  expect(peers[1].prompts).toEqual(manualContinue)
  expect(labels).toContain('Manual')
})

test('a newer explicit mode wins over a delayed model response with another mode', async () => {
  const opened = await openChat('claude', 'right sidebar + menu', { modeByModel: { opus: 'plan' } })
  const { chat, peer, view } = opened
  await sendAndAnswer(chat)
  peer.holdNextConfig = true
  const pending = chat.setOption('model', 'opus')
  await chat.setOption('mode', 'default')
  peer.releaseConfig()
  await pending
  await settle(100)
  expect(pickerLabels(view)).toContain('Pending: Manual')
  expect((await reconnect(opened)).setConfigCalls).toEqual([
    { configId: 'model', value: 'opus' },
    { configId: 'mode', value: 'default' },
  ])
  expect(pickerLabels(view)).toContain('Manual')
})

test('an older model response cannot replace the mode of a newer response', async () => {
  const { chat, peer, view } = await openChat('claude', 'right sidebar + menu', {
    modeByModel: { opus: 'auto', sonnet: 'default' },
  })
  await chat.setOption('mode', 'default')
  peer.holdNextConfig = true
  const pending = chat.setOption('model', 'opus')
  await chat.setOption('model', 'sonnet')
  peer.releaseConfig()
  await pending
  await settle(100)
  expect(pickerLabels(view)).toContain('Manual')
})

test('a delayed model response can change the model without restoring its earlier mode', async () => {
  const opened = await openChat('claude')
  const { peer, chat, view } = opened
  await sendAndAnswer(chat)
  peer.holdNextConfig = true
  const pending = chat.setOption('model', 'opus')
  peer.reportMode('default')
  peer.releaseConfig()
  await pending
  await settle(100)
  expect(pickerLabels(view)).toContain('Manual')
  expect(chat.options.find((option) => option.category === 'model')?.currentValue).toBe('opus')
  expect((await reconnect(opened)).setConfigCalls).toEqual([{ configId: 'model', value: 'opus' }])
})

test('slash can select Manual again while bypass permissions is in flight', async () => {
  setObsidianLanguage('ja')
  const opened = await openChat('claude')
  const { peer, view, chat } = opened
  await sendAndAnswer(chat)
  await chooseModeWithSlash(view, '毎回確認')
  peer.holdNextConfig = true
  await chooseModeWithSlash(view, '確認なし')
  expect(pickerLabels(view)).toContain('反映待ち：確認なし')
  await chooseModeWithSlash(view, '毎回確認')
  peer.releaseConfig()
  await settle(100)
  expect(peer.setConfigCalls).toEqual(['auto', 'default', 'bypassPermissions', 'default'].map((value) => ({ configId: 'mode', value })))
  expect(pickerLabels(view)).toContain('反映待ち：毎回確認')
  expect((await reconnect(opened)).setConfigCalls).toEqual([])
})

test('a load snapshot does not replace a real mode choice', async () => {
  const opened = await openChat('claude')
  await sendAndAnswer(opened.chat)
  await opened.chat.setOption('mode', 'plan')
  expect((await reconnect(opened)).setConfigCalls).toEqual([{ configId: 'mode', value: 'plan' }])
})

test('Claude without Auto keeps its own mode and warns', async () => {
  const { chat, view, peer } = await openChat('claude', 'right sidebar + menu', { noAuto: true })
  expect(noticeTexts(chat)).toEqual([chatNoticeText('claude', { missing: 'mode' })])
  expect(pickerLabels(view)).toContain('Manual (fixed)')
  expect(peer.setConfigCalls).toEqual([])
})

test.each([
  ['claude', '毎回確認', '確認なし', 'default', 'bypassPermissions', 'codex'],
  ['codex', '作業フォルダへのアクセス', 'フルアクセス', 'workspace-write', 'agent-full-access', 'claude'],
] as const)('%s changes mode by picker and slash menu independently of a second chat', async (host, manual, skip, first, second, other) => {
  setObsidianLanguage('ja')
  const { chat, view, peer, peers } = await openChat(host)
  pickMode(view, manual)
  await settle(100)
  expect(pickerLabels(view)).toContain(manual)
  await chooseModeWithSlash(view, skip)
  expect(pickerLabels(view)).toContain(skip)
  expect(peer.setConfigCalls.slice(1)).toEqual([first, second].map((value) => ({ configId: 'mode', value })))
  chat.send({ text: 'Keep this chat open', attachments: [] })
  await settle()
  view.openNew({ host: other })
  await typeBeforeSending(view)
  expect(peers[1].setConfigCalls).toEqual([{ configId: 'mode', value: other === 'claude' ? 'auto' : 'agent' }])
  expect(chat.options.find((option) => option.category === 'mode')?.currentValue).toBe(second)
})

test.each([
  ['claude', 'default', { claudeCode: { options: { tools: [], strictMcpConfig: true, persistSession: false } } }],
  ['codex', 'read-only', undefined],
] as const)('BotRunner lookAround and tidyUp stay read-only on %s', async (host, value, meta) => {
  const vault = new BotVault()
  const store = new BotStore(vault.app, vault.paths)
  const bot = { ...await store.create('Course', []), host }
  for (const kind of ['look', 'memory']) {
    const { peers, manager } = setup({
      startInAuto: host === 'claude', askPermissionOnPrompt: true,
      replyText: kind === 'look' ? '{"cards":[],"suggestions":[],"report":"All quiet."}' : '{"memory":"Updated."}',
    })
    const runner = new BotRunner({
      app: vault.app,
      settings: { aiTaskEnabled: true, activeRunnerMachineId: 'here', aiTaskDefaultHost: host, aiTaskEnabledHosts: ['claude', 'codex'] },
      licenseManager: { isActive: () => true },
      bots: { store },
      aiTaskManager: manager,
    } as unknown as BotPlugin, store)
    runner['machineId'] = 'here'
    await runner.run(bot, bot.jobs.find((job) => job.kind === kind)!)
    expect(peers).toHaveLength(1)
    expect(peers[0].host).toBe(host)
    expect(peers[0].meta).toEqual(meta)
    expect(peers[0].setConfigCalls).toEqual([{ configId: 'mode', value }])
    expect(peers[0].permissionAnswers).toEqual([{ outcome: { outcome: 'selected', optionId: 'reject' } }])
  }
})

test.each(['claude', 'codex', 'antigravity', 'cursor'] as const)('legacy %s notes leave their mode alone', async (host) => {
  const decoded = decodeAiTaskArgs(host, [], isSafeAiModelId)
  expect(leavesExecMode(host, decoded)).toBe(host === 'claude')
  expect(chatLaunchSettings(host, [])).toEqual(host === 'codex' ? { mode: 'workspace-write' } : {})
  const { device, manager, peers } = setup({ replyText: 'Done.' })
  const file = taskFile('TaskChute/Task/Legacy.md')
  device.frontmatter.set(file.path, { ai_task: true, ai_task_host: host, ai_task_args: host === 'claude' ? '--model opus' : '' })
  const run = await manager.startRun(file, { mode: 'chat' })
  await settle()
  expect(peers[0].host).toBe(host)
  expect(peers[0].setConfigCalls).toEqual(host === 'claude' ? [{ configId: 'model', value: 'opus' }] : [])
  expect(manager.getConversation(run.id)?.options).toEqual(initialOptionsFor(host)?.map((option) =>
    host === 'claude' && option.id === 'model' ? { ...option, currentValue: 'opus' } : option) ?? [])
})

test.each(['notification', 'model response'])('a legacy task with no requested mode does not replay a %s on reconnect', async (source) => {
  const { device, manager, peers } = setup({ replyText: 'Done.', modeByModel: { opus: 'auto' } })
  const file = taskFile('TaskChute/Task/Legacy.md')
  device.frontmatter.set(file.path, { ai_task: true, ai_task_host: 'claude' })
  const run = await manager.startRun(file, { mode: 'chat' })
  await settle()
  const chat = manager.getConversation(run.id)!
  if (source === 'notification') peers[0].reportMode('auto')
  else {
    await chat.setOption('model', 'opus')
    await chat.setOption('model', 'sonnet')
  }
  peers[0].disconnect()
  await settle()
  chat.goOn('Continue')
  await settle()
  expect(peers[1].opened).toEqual(['session/load'])
  expect(peers[1].setConfigCalls).toEqual([])
})

test.each([
  ['antigravity', '--dangerously-skip-permissions'],
  ['cursor', '--force'],
] as const)('%s tasks with skip permission never claim to ask manually', async (host, args) => {
  const { device, manager, peers } = setup({ askPermissionOnPrompt: true, replyText: 'Done.' })
  const file = taskFile('TaskChute/Task/Explicit.md')
  device.frontmatter.set(file.path, { ai_task: true, ai_task_host: host, ai_task_args: args })
  const run = await manager.startRun(file, { mode: 'chat', allowSkipPermissions: true })
  await settle()
  expect(peers[0].permissionAnswers).toEqual([{ outcome: { outcome: 'selected', optionId: 'allow' } }])
  expect(manager.getConversation(run.id)!.options.some((option) => option.category === 'mode')).toBe(false)
})

test.each(['antigravity', 'cursor'] as const)('resuming %s does not invent a mode', async (host) => {
  const { manager, peers } = setup()
  const run = await manager.resumeAgentSession({ host, cwd: '/vault', name: 'Past', sessionId: 'session' })
  await settle()
  expect(peers[0].opened).toEqual(['session/load'])
  expect(peers[0].setConfigCalls).toEqual([])
  expect(manager.getConversation(run.id)!.options).toEqual(initialOptionsFor(host) ?? [])
})

test.each(['antigravity', 'cursor'] as const)('taskless goal chats on %s still ask before acting', async (host) => {
  const { manager, peers } = setup({ askPermissionOnPrompt: true })
  const launch = defaultAiLaunch({ aiTaskDefaultHost: host, aiTaskEnabledHosts: [host] })
  const run = await manager.startAgentSession({ host: launch.host, extraArgs: launch.args, cwd: '/vault', name: 'Goal', prompt: 'Edit' })
  await settle()
  const chat = manager.getConversation(run.id)!
  expect(chat.options.find((option) => option.category === 'mode')?.currentValue).toBe('manual')
  expect(chat.needsUser).toBe(true)
  expect(peers[0].permissionAnswers).toEqual([])
  expect(peers[0].setConfigCalls).toEqual([])
})

test('a confirmed full access choice is never replayed on another connection', async () => {
  const opened = await openChat('claude')
  await opened.chat.setOption('mode', 'bypassPermissions')
  await sendAndAnswer(opened.chat)
  expect(opened.peer.mode).toBe('bypassPermissions')
  const next = await reconnect(opened)
  expect(next.setConfigCalls).toEqual([])
  expect(next.mode).toBe('default')
})

test('permission changes show pending without a checked choice until the agent confirms', async () => {
  const { chat, view, peer } = await openChat('claude', 'bot + chat')
  peer.holdNextConfig = true
  void chat.setOption('mode', 'default')
  await drawPickers(view)
  expect(pickerLabels(view)).toContain('Pending: Manual')
  openModePicker(view)
  expect(document.querySelector('.ai-chat-mode__row[aria-pressed="true"]')).toBeNull()
  peer.releaseConfig()
  await drawPickers(view)
  expect(pickerLabels(view)).toContain('Manual')
})

test('changing permissions from a working Bot leaves the prompt and permission card with the user', async () => {
  const { chat, peer, view } = await openChat('claude', 'bot + chat')
  view.contentEl.querySelector<HTMLButtonElement>('.ai-chat__send')!.click()
  await drawPickers(view)
  expect(chat.needsUser).toBe(true)
  openModePicker(view)
  const allow = modeChoice('Bypass permissions')
  expect(peer.setConfigCalls.map(call => call.value)).toEqual(['auto'])
  allow()
  await drawPickers(view)
  expect(peer.setConfigCalls.map(call => call.value)).toEqual(['auto', 'bypassPermissions'])
  expect(chat.phase.kind).toBe('working')
  expect(chat.needsUser).toBe(true)
  expect(peer.permissionAnswers).toEqual([])
  expect(peer.prompts).toEqual([{ mode: 'auto', prompt: [
    { type: 'text', text: 'Draft' },
    { type: 'text', text: '\n\n<taskchute-context>\nBot instructions for Bots/Coach\n</taskchute-context>' },
  ] }])
})

test('a stopped task offers only a connection and applies Manual after connecting before sending', async () => {
  const { device, manager, peers, openView } = setup({ loadInAuto: true, replyText: 'Done.', holdReopen: 'session/load' })
  const file = taskFile('TaskChute/Task/Stopped.md')
  Object.assign(manager['deps'].app.vault, { getAbstractFileByPath: (path: string) => path === file.path ? file : null })
  device.frontmatter.set(file.path, { ai_task: true, ai_task_host: 'claude', ai_task_args: '--permission-mode auto' })
  const run = await manager.startRun(file, { mode: 'chat' })
  const view = await openView()
  const resume = jest.spyOn(view['host'], 'resumeTask').mockImplementation(async chat => {
    const session = { prompt: '', cwd: chat.cwd, resumeSessionId: chat.sessionId }
    const prepared = await manager.prepareSessionRun(file, { host: chat.host, modelId: '', effort: 'automatic', mode: 'brainstorm', session })
    return (await manager.startPreparedRun(prepared, {})).id
  })
  view.openRun(run.id)
  await drawPickers(view)
  expect(peers[0].successfulPrompts).toBe(1)
  manager.stopRun(run.id)
  await drawPickers(view)
  expect(view['conversation']?.phase.kind).toBe('ended')
  const input = view.contentEl.querySelector<HTMLTextAreaElement>('.ai-chat__input')!
  input.value = '/mode'
  input.dispatchEvent(new Event('input'))
  const settings = Array.from(view.contentEl.querySelectorAll('.ai-chat__slash-row'), row => row.textContent)
  input.value = 'Next'
  input.dispatchEvent(new Event('input'))
  openModePicker(view)
  expect({
    permissions: document.querySelectorAll('.ai-chat-mode__row').length,
    slash: settings.includes('Mode'),
  }).toEqual({ permissions: 0, slash: false })
  expect(peers).toHaveLength(1)
  const connect = document.querySelector<HTMLButtonElement>('.ai-chat-mode__actions button')!
  expect(connect.textContent).toBe('Connect to check')
  connect.click()
  await drawPickers(view)
  peers[1].releaseOpening()
  await drawPickers(view)
  expect(peers[1].prompts).toEqual([])
  expect(input.value).toBe('Next')
  expect(pickerLabels(view)).toContain('Auto')
  peers[1].holdNextConfig = true
  pickMode(view, 'Manual')
  view.contentEl.querySelector<HTMLButtonElement>('.ai-chat__send')!.click()
  await drawPickers(view)
  expect(peers[1].setConfigCalls).toEqual([{ configId: 'mode', value: 'default' }])
  expect(peers[1].prompts).toEqual([])
  expect(resume).not.toHaveBeenCalled()
  expect(Array.from(view.contentEl.querySelectorAll('.ai-chat__user-text'), row => row.textContent)).toContain('Next')
  peers[1].releaseConfig()
  await drawPickers(view)
  expect(resume).toHaveBeenCalledTimes(1)
  peers[2].holdNextConfig = true
  peers[2].releaseOpening()
  await drawPickers(view)
  expect(peers[2].setConfigCalls).toEqual([{ configId: 'mode', value: 'default' }])
  expect(peers.slice(1).flatMap(peer => peer.prompts)).toEqual([])
  peers[2].releaseConfig()
  await drawPickers(view)
  expect(peers[1].prompts).toEqual([])
  expect(peers[2].prompts).toEqual([{ mode: 'default', prompt: [{ type: 'text', text: 'Next' }] }])
  expect(peers.flatMap(peer => peer.prompts)).toHaveLength(2)
})

test('an interrupted chat only reapplies the same full access after a fresh confirmation', async () => {
  const { chat, view, peers, peer } = await openChat('claude', 'right sidebar + menu', {
    askPermissionOnPrompt: false, holdReopen: 'session/load',
  })
  pickMode(view, 'Bypass permissions')
  await drawPickers(view)
  chat.send({ text: 'First', attachments: [] })
  await drawPickers(view)
  expect(peer.prompts[0]).toHaveProperty('mode', 'bypassPermissions')
  peer.disconnect()
  await drawPickers(view)
  expect(chat.phase.kind).toBe('interrupted')
  openModePicker(view)
  expect(document.querySelector('.ai-chat-mode__row[aria-pressed="true"]')).toBeNull()
  const allow = modeChoice('Bypass permissions')
  expect(peers).toHaveLength(1)
  allow()
  await drawPickers(view)
  expect(pickerLabels(view)).toContain('Pending: Bypass permissions')
  chat.send({ text: 'Second', attachments: [] })
  chat.goOn('Continue')
  await drawPickers(view)
  peers[1].holdNextConfig = true
  peers[1].releaseOpening()
  await drawPickers(view)
  expect(peers[1].setConfigCalls).toEqual([{ configId: 'mode', value: 'bypassPermissions' }])
  expect(peers[1].prompts).toEqual([])
  peers[1].releaseConfig()
  await drawPickers(view)
  expect(peers[1].prompts).toEqual([{ mode: 'bypassPermissions', prompt: [{ type: 'text', text: 'Second' }] }])
})

test('a task keeps its initial full access through sign-in only until a prompt arrives', async () => {
  const { device, manager, peers } = setup({ signIn: { ready: true }, expireFirstPrompt: true, replyText: 'Done.' })
  const file = taskFile('TaskChute/Task/Initial.md')
  device.frontmatter.set(file.path, { ai_task: true, ai_task_host: 'claude', ai_task_args: '--dangerously-skip-permissions' })
  const run = await manager.startRun(file, { mode: 'chat', allowSkipPermissions: true })
  await settle()
  const chat = manager.getConversation(run.id)!
  expect(peers[0].successfulPrompts).toBe(0)
  expect(peers[0].prompts[0]).toHaveProperty('mode', 'bypassPermissions')
  if (chat.phase.kind !== 'signIn') throw new Error('Expected sign-in')
  await chat.signIn(chat.phase.methods[0])
  await settle()
  expect(peers[1].setConfigCalls).toEqual([{ configId: 'mode', value: 'bypassPermissions' }])
  expect(peers[1].prompts).toEqual(peers[0].prompts)
  expect(peers[1].successfulPrompts).toBe(1)
  peers[1].disconnect()
  await settle()
  chat.goOn('Continue')
  await settle()
  expect(peers[2].setConfigCalls).toEqual([])
  expect(peers[2].mode).toBe('default')
})

test.each([
  ['cursor', '--force', 'en', 'Bypass permissions (fixed)'],
  ['antigravity', '--dangerously-skip-permissions', 'ja', '確認なし（固定）'],
] as const)('%s tasks with automatic approvals display a fixed permission without offering changes', async (host, args, language, label) => {
  setObsidianLanguage(language)
  const { device, manager, peers, openView } = setup({ askPermissionOnPrompt: true, replyText: 'Done.' })
  const file = taskFile('TaskChute/Task/Approved.md')
  device.frontmatter.set(file.path, { ai_task: true, ai_task_host: host, ai_task_args: args })
  const run = await manager.startRun(file, { mode: 'chat', allowSkipPermissions: true })
  const view = await openView({ defaultHost: host })
  view.openRun(run.id)
  await drawPickers(view)
  expect(peers[0].permissionAnswers).toEqual([{ outcome: { outcome: 'selected', optionId: 'allow' } }])
  const button = view.contentEl.querySelector<HTMLButtonElement>('.ai-chat-mode__trigger')!
  expect(button.textContent).toBe(label)
  expect(button.getAttribute('aria-disabled')).toBe('true')
  button.click()
  expect(document.querySelector('.ai-chat-mode')).toBeNull()
  expect(peers[0].setConfigCalls).toEqual([])
})

async function checkedTaskWindow(host: 'claude' | 'codex') {
  const { device, manager, peers, openView } = setup({ replyText: 'Done.', holdReopen: 'session/load' })
  const file = taskFile('TaskChute/Task/Checked.md')
  Object.assign(manager['deps'].app.vault, { getAbstractFileByPath: (path: string) => path === file.path ? file : null })
  device.frontmatter.set(file.path, { ai_task: true, ai_task_host: host })
  const run = await manager.startRun(file, { mode: 'chat' })
  const view = await openView({ defaultHost: host })
  const resume = jest.spyOn(view['host'], 'resumeTask').mockImplementation(async chat => {
    const session = { prompt: '', cwd: chat.cwd, resumeSessionId: chat.sessionId }
    const prepared = await manager.prepareSessionRun(file, { host: chat.host, modelId: '', effort: 'automatic', mode: 'brainstorm', session })
    return (await manager.startPreparedRun(prepared, {})).id
  })
  view.openRun(run.id)
  await drawPickers(view)
  manager.stopRun(run.id)
  await drawPickers(view)
  openModePicker(view)
  document.querySelector<HTMLButtonElement>('.ai-chat-mode__actions button')!.click()
  await drawPickers(view)
  const open = async (peer: FakeAcpPeer, missing = false) => {
    if (host === 'claude') {
      const modes: Record<string, string> = { default: 'Manual' }
      if (!missing) Object.assign(modes, { auto: 'Auto', acceptEdits: 'Accept edits', bypassPermissions: 'Bypass permissions' })
      peer['options']![1] = select('mode', 'default', modes)
    }
    peer.releaseOpening()
    await drawPickers(view)
  }
  await open(peers[1])
  const input = view.contentEl.querySelector<HTMLTextAreaElement>('.ai-chat__input')!
  const send = async () => {
    jest.mocked(Notice).mockClear()
    input.value = 'Next'
    input.dispatchEvent(new Event('input'))
    view.contentEl.querySelector<HTMLButtonElement>('.ai-chat__send')!.click()
    await drawPickers(view)
    expect(resume).toHaveBeenCalledTimes(1)
  }
  return { view, peers, input, open, send, manager, file, device }
}

test.each([
  ['claude', 'Auto', 'auto', 'apply'],
  ['claude', 'Accept edits', 'acceptEdits', 'apply'],
  ['claude', 'Bypass permissions', 'bypassPermissions', 'apply'],
  ['codex', 'Auto review', 'agent', 'apply'],
  ['codex', 'Full access', 'agent-full-access', 'apply'],
  ['claude', 'Auto', 'auto', 'missing'],
  ['claude', 'Auto', 'auto', 'refused'],
  ['claude', 'Bypass permissions', 'bypassPermissions', 'refused'],
  ['claude', 'Bypass permissions', 'bypassPermissions', 'mismatch'],
] as const)('the task receives the permission selected in the check window (%s %s %s %s)', async (host, label, value, outcome) => {
  const { view, peers, input, open, send } = await checkedTaskWindow(host)
  openModePicker(view)
  const rows = Array.from(document.querySelectorAll<HTMLButtonElement>('.ai-chat-mode__row'))
  rows.find(row => row.firstElementChild?.firstElementChild?.textContent === label)!.click()
  if (value === 'bypassPermissions' || value === 'agent-full-access') {
    expect(peers[1].setConfigCalls).toEqual([])
    document.querySelector<HTMLButtonElement>('.ai-chat-mode__actions .mod-warning')!.click()
  }
  await drawPickers(view)
  const request = [{ configId: 'mode', value }]
  expect(peers[1].setConfigCalls).toEqual(request)
  expect(pickerLabels(view)).toContain(label)
  await send()
  peers[2].ignoreMode = outcome === 'mismatch'
  peers[2].holdNextConfig = true
  peers[2].rejectNextConfig = outcome === 'refused'
  await open(peers[2], outcome === 'missing')
  expect(peers[2].setConfigCalls).toEqual(outcome === 'missing' ? [] : request)
  expect(peers.slice(1).flatMap(peer => peer.prompts)).toEqual([])
  if (outcome === 'refused') peers[2].releaseRejection()
  if (outcome === 'apply' || outcome === 'mismatch') peers[2].releaseConfig()
  await drawPickers(view)
  expect(peers[1].prompts).toEqual([])
  if (outcome === 'apply') {
    expect(peers[2].prompts).toEqual([{ mode: value, prompt: [{ type: 'text', text: 'Next' }] }])
  } else {
    expect(peers[2].prompts).toEqual([])
    expect(input.value).toBe('Next')
    expect(Notice).toHaveBeenCalledWith('Permissions: Unconfirmed — select again')
  }
})

test.each(['back', 'close', 'replace'])('a cancelled or replaced full-access choice does not reach the resumed task (%s)', async action => {
  const { view, peers, send, open } = await checkedTaskWindow('claude')
  openModePicker(view)
  const allow = modeChoice('Bypass permissions')
  if (action === 'replace') {
    allow()
    await drawPickers(view)
    pickMode(view, 'Accept edits')
  } else {
    if (action === 'back') document.querySelector<HTMLButtonElement>('.ai-chat-mode__actions button')!.click()
    document.querySelector<HTMLButtonElement>('.ai-chat-mode__header button')!.click()
    allow()
  }
  await drawPickers(view)
  const replace = action === 'replace'
  expect(peers[1].setConfigCalls.map(call => call.value)).toEqual(replace ? ['bypassPermissions', 'acceptEdits'] : [])
  await send()
  await open(peers[2])
  expect(peers[2].setConfigCalls.map(call => call.value)).toEqual(replace ? ['acceptEdits'] : [])
  expect(peers[2].prompts).toEqual([{ mode: replace ? 'acceptEdits' : 'default', prompt: [{ type: 'text', text: 'Next' }] }])
})

test('the confirmed permission stays with one task handoff and expires when the task is reopened', async () => {
  const { view, peers, send, open, manager, file, device } = await checkedTaskWindow('claude')
  pickMode(view, 'Bypass permissions')
  await drawPickers(view)
  await send()
  await open(peers[2])
  expect(peers[2].prompts).toEqual([{ mode: 'bypassPermissions', prompt: [{ type: 'text', text: 'Next' }] }])
  manager.stopRun(manager.getActiveRunForTask(file.path)!.id)
  await drawPickers(view)
  openModePicker(view)
  document.querySelector<HTMLButtonElement>('.ai-chat-mode__actions button')!.click()
  await drawPickers(view)
  await open(peers[3])
  expect(peers[3].setConfigCalls).toEqual([])
  expect(pickerLabels(view)).toContain('Manual')
  const other = taskFile('TaskChute/Task/Other.md')
  device.frontmatter.set(other.path, { ai_task: true, ai_task_host: 'claude' })
  await manager.startRun(other, { mode: 'chat' })
  await drawPickers(view)
  expect(peers[4].setConfigCalls).toEqual([])
  expect(peers[4].mode).toBe('default')
  const launch = defaultAiLaunch(view['host'].settings())
  await manager.startAgentSession({ host: launch.host, extraArgs: launch.args, cwd: '/vault', name: 'New', prompt: 'Start' })
  await drawPickers(view)
  expect(peers[5].setConfigCalls).toEqual([{ configId: 'mode', value: 'auto' }])
  expect(peers[5].mode).toBe('auto')
})

test.each(['stopped', 'unknown'])('a task does not restore full access after sign-in when the first delivery is %s', async reason => {
  const { manager, peers, device } = setup({ signIn: { ready: true }, replyText: 'Done.' })
  const file = taskFile('TaskChute/Task/Welcome.md')
  device.frontmatter.set(file.path, { ai_task: true, ai_task_host: 'claude', ai_task_args: '--dangerously-skip-permissions' })
  let refuse!: () => void
  const prompt = jest.spyOn(AcpClient.prototype, 'prompt').mockImplementationOnce(function (this: AcpClient) {
    return new Promise((_, reject) => {
      refuse = () => reject(new AcpAuthRequiredError('Sign in', this.signInMethods, reason === 'stopped'))
    })
  })
  const run = await manager.startRun(file, { mode: 'chat', allowSkipPermissions: true })
  await settle()
  const chat = manager.getConversation(run.id)!
  expect(peers[0].mode).toBe('bypassPermissions')
  prompt.mockRestore()
  if (reason === 'stopped') chat.stopReply()
  refuse()
  await settle()
  if (chat.phase.kind !== 'signIn') throw new Error('Expected sign-in')
  await chat.signIn(chat.phase.methods[0])
  await settle()
  expect(peers[1].prompts).toEqual([])
  expect(peers[1].setConfigCalls).toEqual([])
  expect(peers[1].mode).toBe('default')
  expect(chat.queue).toHaveLength(1)
  if (reason === 'stopped') await sendOne(chat, chat.queue[0].text)
  else chat.send({ text: 'Next', attachments: [] })
  await settle()
  expect(peers[1].prompts).toEqual([expect.objectContaining({ mode: 'default' })])
})

test('full access confirmed again during sign-in waits for the new connection before sending', async () => {
  const { chat, peer, peers, view } = await openChat('claude', 'right sidebar + menu', {
    askPermissionOnPrompt: false, signIn: { ready: true }, replyText: 'Done.', holdReopen: 'session/load',
  })
  pickMode(view, 'Bypass permissions')
  await drawPickers(view)
  chat.send({ text: 'First', attachments: [] })
  await drawPickers(view)
  peer.requireSignIn = true
  chat.send({ text: 'Second', attachments: [] })
  await drawPickers(view)
  if (chat.phase.kind !== 'signIn') throw new Error('Expected sign-in')
  const before = peer.setConfigCalls.length
  pickMode(view, 'Bypass permissions')
  await drawPickers(view)
  expect(peer.setConfigCalls).toHaveLength(before)
  expect(pickerLabels(view)).toContain('Pending: Bypass permissions')
  const signIn = chat.signIn(chat.phase.methods[0])
  await drawPickers(view)
  peers[1].holdNextConfig = true
  peers[1].releaseOpening()
  await drawPickers(view)
  expect(peers[1].setConfigCalls).toEqual([{ configId: 'mode', value: 'bypassPermissions' }])
  expect(peers[1].prompts).toEqual([])
  peers[1].releaseConfig()
  await signIn
  await drawPickers(view)
  expect(peers[1].prompts).toEqual([{ mode: 'bypassPermissions', prompt: [{ type: 'text', text: 'Second' }] }])
})

test.each([['cursor', '--force'], ['antigravity', '--dangerously-skip-permissions']] as const)(
  'a real permission from %s takes precedence over fixed approval while changing and after a mismatch', async (host, args) => {
    const { device, manager, peers, openView } = setup({ replyText: 'Done.' })
    const file = taskFile('TaskChute/Task/List.md')
    device.frontmatter.set(file.path, { ai_task: true, ai_task_host: host, ai_task_args: args })
    const run = await manager.startRun(file, { mode: 'chat', allowSkipPermissions: true })
    const view = await openView({ defaultHost: host })
    view.openRun(run.id)
    await drawPickers(view)
    const peer = peers[0]
    const chat = manager.getConversation(run.id)!
    const label = () => view.contentEl.querySelector('.ai-chat-mode__trigger')!.textContent
    expect(label()).toBe('Bypass permissions (fixed)')
    peer.offerMode()
    await drawPickers(view)
    const reported = label()
    peer.holdNextConfig = true
    peer.ignoreMode = true
    const change = chat.setOption('mode', 'manual')
    await drawPickers(view)
    const pending = label()
    peer.releaseConfig()
    await change
    await drawPickers(view)
    expect([reported, pending, label()]).toEqual(['Bypass permissions · Plan', 'Pending: Manual', 'Permissions: Unconfirmed — select again'])
  },
)

const signInModes = { default: 'Manual', acceptEdits: 'Accept edits', plan: 'Plan', auto: 'Auto', bypassPermissions: 'Bypass permissions' }

async function fullAccessSignIn() {
  const { chat, peer, peers, view } = await openChat('claude', 'right sidebar + menu', {
    askPermissionOnPrompt: false, signIn: { ready: true }, replyText: 'Done.', holdReopen: 'session/load',
  })
  peer['options']![1] = select('mode', 'auto', signInModes)
  peer.reportMode('auto')
  await drawPickers(view)
  pickMode(view, 'Bypass permissions')
  await drawPickers(view)
  chat.send({ text: 'First', attachments: [] })
  await drawPickers(view)
  expect(peer.prompts).toEqual([expect.objectContaining({ mode: 'bypassPermissions' })])
  peer.requireSignIn = true
  chat.send({ text: 'Second', attachments: [] })
  await drawPickers(view)
  return { chat, peer, peers, view }
}

describe.each(Object.entries(signInModes))('last choice during sign-in: %s', (value, label) => {
  test.each(['never', 'refused', 'late', 'early'])('only the last confirmation can grant full access (%s)', async answer => {
    const { chat, peer, peers, view } = await fullAccessSignIn()
    if (chat.phase.kind !== 'signIn') throw new Error('Expected sign-in')
    pickMode(view, 'Bypass permissions')
    await drawPickers(view)
    expect(pickerLabels(view)).toContain('Pending: Bypass permissions')

    const full = value === 'bypassPermissions'
    const respond = (client: FakeAcpPeer) => {
      client.rejectNextConfig = answer === 'refused'
      client.holdNextConfig = answer === 'never' || answer === 'late'
    }
    if (!full) respond(peer)
    pickMode(view, label)
    await drawPickers(view)
    if (answer !== 'early' || full) expect(pickerLabels(view)).toContain(`Pending: ${label}`)
    if (!full && answer === 'refused') {
      peer.releaseRejection()
      await drawPickers(view)
    }
    const signedIn = chat.signIn(chat.phase.methods[0])
    await drawPickers(view)
    const next = peers[1]
    next['options']![1] = select('mode', 'default', signInModes)
    if (full) respond(next)
    next.releaseOpening()
    await drawPickers(view)
    if (full && answer === 'refused') next.releaseRejection()
    if (full && answer === 'late') next.releaseConfig()
    if (!full || answer !== 'never') await signedIn
    if (!full && answer === 'late') peer.releaseConfig()
    await drawPickers(view)

    const sent = next.prompts
    const waiting = [...chat.queue, chat['unsent']].filter(row => row?.text === 'Second')
    expect(sent.length + waiting.length).toBe(1)
    if (full && (answer === 'refused' || answer === 'never')) expect(sent).toEqual([])
    if ((value === 'auto' || value === 'acceptEdits') && answer !== 'early') {
      expect(pickerLabels(view)).toContain('Permissions: Unconfirmed — select again')
      expect(chat.queue.map(row => row.text)).toEqual(['Second'])
    }
    if (sent.length || (full && (answer === 'early' || answer === 'late'))) {
      expect(sent).toEqual([{ mode: value, prompt: [{ type: 'text', text: 'Second' }] }])
    }
    expect(next.setConfigCalls.filter(call => call.value === 'bypassPermissions')).toHaveLength(full ? 1 : 0)
  })
})

const signInChoices = Object.entries(signInModes)
const pendingOrders = signInChoices.flatMap(first => [
  [first],
  ...signInChoices.flatMap(second => [[first, second], ...signInChoices.map(third => [first, second, third])]),
])

test.each(pendingOrders.map(order => ({ name: order.map(([value]) => value).join(' → '), order })))(
  'pending choices during sign-in: $name', async ({ order }) => {
    const { chat, peer, peers, view } = await fullAccessSignIn()
    if (chat.phase.kind !== 'signIn') throw new Error('Expected sign-in')
    const shown = []
    for (const [, label] of order) {
      peer.holdNextConfig = true
      pickMode(view, label)
      await drawPickers(view)
      shown.push(pickerLabels(view).find(text => text.startsWith('Pending:')))
    }
    const signedIn = chat.signIn(chat.phase.methods[0])
    await drawPickers(view)
    const next = peers[1]
    next['options']![1] = select('mode', 'default', signInModes)
    next.releaseOpening()
    await signedIn
    await drawPickers(view)

    const full = order.at(-1)![0] === 'bypassPermissions'
    expect(next.setConfigCalls.filter(call => call.value === 'bypassPermissions')).toHaveLength(full ? 1 : 0)
    const sentWithFullAccess = expect.objectContaining({ mode: 'bypassPermissions' })
    if (full) expect(next.prompts).toEqual([sentWithFullAccess])
    else expect(next.prompts).not.toContainEqual(sentWithFullAccess)
    expect(next.prompts.length + [...chat.queue, chat['unsent']].filter(row => row?.text === 'Second').length).toBe(1)
    expect(shown).toEqual(order.map(([, label]) => `Pending: ${label}`))
  },
)

test('a late permission reply cannot override a newer choice during sign-in', async () => {
  const { chat, peer, peers, view } = await fullAccessSignIn()
  if (chat.phase.kind !== 'signIn') throw new Error('Expected sign-in')
  peer.holdNextConfig = true
  pickMode(view, 'Auto')
  await drawPickers(view)
  const earlier = peer.releaseConfig
  pickMode(view, 'Bypass permissions')
  await drawPickers(view)
  expect(pickerLabels(view)).toContain('Pending: Bypass permissions')
  pickMode(view, 'Manual')
  await drawPickers(view)
  expect(pickerLabels(view)).toContain('Pending: Manual')
  earlier()
  await drawPickers(view)
  const signedIn = chat.signIn(chat.phase.methods[0])
  await drawPickers(view)
  const next = peers[1]
  next['options']![1] = select('mode', 'auto', signInModes)
  next.releaseOpening()
  await signedIn
  await drawPickers(view)
  expect(next.setConfigCalls.map(call => call.value)).toEqual(['default'])
  expect(next.prompts).toEqual([{ mode: 'default', prompt: [{ type: 'text', text: 'Second' }] }])
})

describe.each(['sidebar', 'project', 'bot'])('a new %s chat before it connects', (surface) => {
  const openNew = async (host: AiTaskHost) => {
    const { openView, peers } = setup()
    const view = await openView({ defaultHost: host, bot: surface === 'bot' ? { id: 'coach', room: 'Bots/Coach', host } : undefined })
    if (surface === 'bot') {
      view.contentEl.querySelector<HTMLElement>('[data-focus="new"]')!.click()
      mockMenu.get(chatAgentName(host))!()
    } else if (surface === 'project') list().createIn('Projects/Alpha.md')
    await settle(100)
    expect(peers).toHaveLength(0)
    return { view, peers }
  }

  test.each([
    ['claude', 'auto', 'en', 'Auto'],
    ['claude', 'auto', 'ja', '自動'],
    ['codex', 'agent', 'en', 'Auto review'],
    ['codex', 'agent', 'ja', '自動で確認'],
  ] as const)('shows the permission %s then starts in (%s, %s)', async (host, value, locale, label) => {
    setObsidianLanguage(locale)
    const { view, peers } = await openNew(host)
    expect(pickerLabels(view)).toContain(label)
    await typeBeforeSending(view)
    expect(pickerLabels(view)).toContain(label)
    view.contentEl.querySelector<HTMLButtonElement>('.ai-chat__send')!.click()
    await settle(100)
    expect(peers[0].prompts).toEqual([expect.objectContaining({ mode: value })])
  })

  test.each(['cursor', 'antigravity'] as const)('shows that %s asks, which has no other permission', async (host) => {
    const { view } = await openNew(host)
    expect(pickerLabels(view)).toContain('Manual (fixed)')
  })
})

describe.each(['sidebar', 'project', 'bot'])('a message written in a new %s chat that showed Auto', (surface) => {
  const openNew = async (config: AcpPeerOptions) => {
    const { openView, peers, manager } = setup({ replyText: 'Done.', ...config })
    const view = await openView({ defaultHost: 'claude', bot: surface === 'bot' ? { id: 'coach', room: 'Bots/Coach', host: 'claude' } : undefined })
    if (surface === 'bot') {
      view.contentEl.querySelector<HTMLElement>('[data-focus="new"]')!.click()
      mockMenu.get(chatAgentName('claude'))!()
    } else if (surface === 'project') list().createIn('Projects/Alpha.md')
    await settle(100)
    return { view, peers, chat: () => manager.getConversation(manager.getRuns()[0].id)! }
  }
  const write = async (view: ChatView, text: string, image?: string) => {
    const input = view.contentEl.querySelector<HTMLTextAreaElement>('.ai-chat__input')!
    if (image) {
      const file = { name: 'photo.png', type: 'image/png', arrayBuffer: async () => new TextEncoder().encode(image).buffer }
      input.dispatchEvent(Object.assign(new Event('paste'), { clipboardData: { files: [file] } }))
      await settle()
    }
    input.value = text
    input.dispatchEvent(new Event('input'))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
  }
  const said = (peer: FakeAcpPeer) => peer.prompts.map((each) => {
    const { mode, prompt } = each as { mode?: string; prompt: { text?: string }[] }
    return [mode, prompt[0].text]
  })

  test('goes out once in Auto', async () => {
    const { view, peers, chat } = await openNew({})
    await write(view, 'First')
    await settle(100)
    expect(said(peers[0])).toEqual([['auto', 'First']])
    expect(chat().queue).toEqual([])
    expect(noticeTexts(chat())).toEqual([])
  })

  test.each([
    ['is refused', { firstConfig: 'refuse' }, 'Manual', 'permissions started as Manual, not Auto'],
    ['is not offered', { noAuto: true }, 'Manual (fixed)', 'permissions started as Manual, not Auto'],
    ['turns into another mode', { ignoreMode: true }, 'Manual', 'permissions started as Manual, not Auto'],
    ['is not reported', { newWithoutMode: true }, 'Permissions: Unknown', 'it could not be confirmed that permissions are Auto'],
  ] as const)('stays with the person when Auto %s, until they send it in the one now shown', async (_, config, label, reason) => {
    const { view, peers, chat } = await openNew(config)
    await write(view, 'First')
    await settle(100)
    const [peer] = peers
    if ('firstConfig' in config) peer.releaseRejection()
    await drawPickers(view)
    expect(peer.prompts).toEqual([])
    expect(chat().queue).toEqual([expect.objectContaining({ text: 'First', isHeld: true })])
    expect(view.contentEl.querySelector('.ai-chat__queued-text')?.textContent).toBe('First')
    expect(pickerLabels(view)).toContain(label)
    expect(view.contentEl.textContent).toContain(`Not sent yet: ${reason}. To go on like this, press "Send now".`)
    expect(noticeTexts(chat())).toHaveLength(1)
    view.contentEl.querySelector<HTMLButtonElement>('.ai-chat__queue-send button')!.click()
    await settle(100)
    expect(peer.prompts).toHaveLength(1)
    expect(chat().queue).toEqual([])
    expect(noticeTexts(chat()).filter(notice => notice.startsWith('Not sent yet'))).toHaveLength(0)
  })

  test('says in Japanese why it waits, with the names the picker uses', async () => {
    setObsidianLanguage('ja')
    const { view } = await openNew({ ignoreMode: true })
    expect(pickerLabels(view)).toContain('自動')
    await write(view, 'First')
    await settle(100)
    expect(pickerLabels(view)).toContain('毎回確認')
    expect(view.contentEl.textContent).toContain(
      '権限が「自動」ではなく「毎回確認」で始まったため、まだ送っていません。このままでよければ「今すぐ送る」を押してください。')
    expect(view.contentEl.querySelector('.ai-chat__queue-send button')?.textContent).toBe('今すぐ送る')
  })

  test.each([false, true])('keeps two messages and a picture in order (stopped=%s)', async (stopped) => {
    const { view, peers, chat } = await openNew({ images: true, ignoreMode: stopped })
    await write(view, 'First', 'picture')
    await write(view, 'Second')
    await settle(100)
    const [peer] = peers
    if (stopped) {
      expect(peer.prompts).toEqual([])
      expect(chat().queue).toEqual([
        expect.objectContaining({ text: 'First', attachments: [expect.objectContaining({ kind: 'image', data: btoa('picture') })] }),
        expect.objectContaining({ text: 'Second' }),
      ])
      view.contentEl.querySelector<HTMLButtonElement>('.ai-chat__queue-send button')!.click()
      await settle(100)
    }
    expect(said(peer).map(([mode]) => mode)).toEqual(peer.prompts.map(() => stopped ? 'default' : 'auto'))
    const blocks = peer.prompts.flatMap(each => (each as { prompt: { type: string; text?: string }[] }).prompt)
    const at = (wanted: string) => blocks.findIndex(block => block.type === 'text' && block.text?.includes(wanted))
    expect(at('First')).toBeGreaterThanOrEqual(0)
    expect(at('Second')).toBeGreaterThan(at('First'))
    expect(blocks.filter(({ type }) => type === 'image')).toHaveLength(1)
    expect(JSON.stringify(blocks).split('First')).toHaveLength(2)
    expect(JSON.stringify(blocks).split('Second')).toHaveLength(2)
    expect(chat().queue).toEqual([])
  })

  test('goes out once in the permission picked while its attachment is read', async () => {
    let read!: (text: string) => void
    const { view, peers, chat } = await openNew({ note: new Promise<string>(resolve => { read = resolve }) })
    view['startInput'](view['chatTab']!, { text: 'First', attachments: [{ kind: 'note', path: 'Brief.md', name: 'Brief' }] })
    await settle(100)
    const [peer] = peers
    expect(peer.prompts).toEqual([])
    void chat().setOption('mode', 'default')
    await settle(100)
    read('text of the note')
    await settle(100)
    expect(said(peer)).toEqual([['default', 'First']])
    expect(chat().queue).toEqual([])
    expect(noticeTexts(chat())).toEqual([])
  })

  test.each([false, true])('is checked again when it is given after a sign-in (another permission=%s)', async (changed) => {
    const config: AcpPeerOptions = { signIn: { ready: true }, expireFirstPrompt: true }
    const { view, peers, chat } = await openNew(config)
    const shared = harnesses[harnesses.length - 1]
    await write(view, 'First')
    await settle(100)
    expect(said(peers[0])).toEqual([['auto', 'First']])
    expect(chat().phase.kind).toBe('signIn')
    if (changed) shared.peerConfig.ignoreMode = true
    const { phase } = chat()
    if (phase.kind === 'signIn') await chat().signIn(phase.methods[0])
    await settle(100)
    expect(peers).toHaveLength(2)
    if (!changed) {
      expect(said(peers[1])).toEqual([['auto', 'First']])
      expect(chat().queue).toEqual([])
      return
    }
    expect(peers[1].prompts).toEqual([])
    expect(chat().queue).toEqual([expect.objectContaining({ text: 'First', isHeld: true })])
    expect(view.contentEl.textContent).toContain('permissions started as Manual, not Auto')
    view.contentEl.querySelector<HTMLButtonElement>('.ai-chat__queue-send button')!.click()
    await settle(100)
    expect(said(peers[1])).toEqual([['default', 'First']])
  })

  const again = async (view: ChatView) => {
    if (surface === 'project') list().createIn('Projects/Alpha.md')
    else {
      view.contentEl.querySelector<HTMLElement>(surface === 'bot' ? '[data-focus="new"]' : '.ai-chat__new')!.click()
      mockMenu.get(chatAgentName('claude'))!()
    }
    await settle(100)
  }

  test.each([
    ['turns into another mode', { ignoreMode: true }, 'Manual', 'default'],
    ['is not offered', { noAuto: true }, 'Manual (fixed)', 'default'],
    ['is not reported', { newWithoutMode: true }, 'Permissions: Unknown', undefined],
  ] as const)('stops once, not in the next chat, when Auto %s', async (_, config, label, mode) => {
    const { view, peers } = await openNew(config)
    await write(view, 'First')
    await settle(100)
    expect(peers[0].prompts).toEqual([])
    await again(view)
    expect(peers).toHaveLength(1)
    expect(pickerLabels(view)).toContain(label)
    await write(view, 'Second')
    await settle(100)
    expect(said(peers[1])).toEqual([[mode, 'Second']])
    // What TaskChute asks for stays Auto.
    if (!('newWithoutMode' in config) && !('noAuto' in config)) expect(peers[1].setConfigCalls).toEqual([{ configId: 'mode', value: 'auto' }])
  })

  test('stops again when a chat starts in another permission than the one remembered', async () => {
    const { view, peers } = await openNew({ ignoreMode: true })
    const { peerConfig } = harnesses[harnesses.length - 1]
    await write(view, 'First')
    await settle(100)
    peerConfig.ignoreMode = false
    await again(view)
    expect(pickerLabels(view)).toContain('Manual')
    await write(view, 'Second')
    await settle(100)
    expect(peers[1].prompts).toEqual([])
    expect(view.contentEl.textContent).toContain('permissions started as Auto, not Manual')
    await again(view)
    expect(pickerLabels(view)).toContain('Auto')
    await write(view, 'Third')
    await settle(100)
    expect(said(peers[2])).toEqual([['auto', 'Third']])
  })

  test.each(['default', 'bypassPermissions'])('does not remember %s, which the person picked for one chat', async (picked) => {
    const { view, peers, chat } = await openNew({})
    await write(view, 'First')
    await settle(100)
    await chat().setOption('mode', picked)
    await settle(100)
    expect(peers[0].mode).toBe(picked)
    await again(view)
    expect(pickerLabels(view)).toContain('Auto')
    await write(view, 'Second')
    await settle(100)
    expect(said(peers[1])).toEqual([['auto', 'Second']])
  })

  test('does not remember full access that an agent starts in by itself', async () => {
    const { view, peers } = await openNew({ startsIn: 'bypassPermissions', ignoreMode: true })
    for (const words of ['First', 'Second']) {
      expect(pickerLabels(view)).toContain('Auto')
      await write(view, words)
      await settle(100)
      expect(peers[peers.length - 1].prompts).toEqual([])
      await again(view)
    }
    expect(peers).toHaveLength(2)
  })

  test.each([
    ['auto', 'Auto', 'Auto'],
    ['bypassPermissions', 'Bypass permissions', 'Permissions: Unknown'],
  ])('stops in %s once an agent says it that did not say any before', async (mode, label, nextLabel) => {
    const { view, peers } = await openNew({ newWithoutMode: true })
    const { peerConfig } = harnesses[harnesses.length - 1]
    await write(view, 'First')
    await settle(100)
    Object.assign(peerConfig, { newWithoutMode: false, ignoreMode: true, startsIn: mode })
    await again(view)
    expect(pickerLabels(view)).toContain('Permissions: Unknown')
    await write(view, 'Second')
    await settle(100)
    expect(peers[1].prompts).toEqual([])
    expect(view.contentEl.textContent).toContain(`Not sent yet: permissions started as ${label}. To go on`)
    view.contentEl.querySelector<HTMLButtonElement>('.ai-chat__queue-send button')!.click()
    await settle(100)
    expect(said(peers[1])).toEqual([[mode, 'Second']])
    await again(view)
    expect(pickerLabels(view)).toContain(nextLabel)
  })

  test('remembers for each model on its own', async () => {
    const { view, peers } = await openNew({ ignoreMode: true, modeByModel: { opus: 'edits' } })
    const pick = async (model: string) => {
      view['chatTab']!.local!.setWantedSettings({ model })
      await settle(100)
    }
    for (const [model, before, after] of [
      ['opus', 'Auto', 'Accept edits'],
      ['sonnet', 'Auto', 'Manual'],
      ['opus', 'Accept edits', 'Accept edits'],
      ['sonnet', 'Manual', 'Manual'],
    ]) {
      const count = peers.length
      await pick(model)
      expect(pickerLabels(view)).toContain(before)
      await write(view, model)
      await settle(100)
      expect(pickerLabels(view)).toContain(after)
      expect(peers[count].prompts).toHaveLength(before === after ? 1 : 0)
      await again(view)
    }
  })

  const press = (view: ChatView, label: string) => {
    const button = Array.from(view.contentEl.querySelectorAll('button')).find(each => each.textContent === label)
    if (!button) throw new Error(`No "${label}": ${view.contentEl.textContent}`)
    button.click()
  }

  test.each(['Continue', 'its connection'])('is still held for Auto when its first start was refused and %s starts it again', async (how) => {
    const { view, peers, chat } = await openNew({ refuseNew: true })
    const { peerConfig } = harnesses[harnesses.length - 1]
    await write(view, 'First')
    await settle(100)
    expect(chat().phase.kind).toBe('interrupted')
    Object.assign(peerConfig, { refuseNew: false, ignoreMode: true })
    if (how === 'Continue') press(view, 'Continue')
    else chat().retryConnection()
    await settle(100)
    expect(peers[peers.length - 1].prompts).toEqual([])
    expect(chat().queue).toEqual([expect.objectContaining({ text: 'First', isHeld: true })])
  })

  test.each([['Auto', 'Manual'], ['Manual', 'Auto']])(
    'is held for %s, shown when it was sent, though another new chat learns %s before its own has started', async (shown, real) => {
      const { view, peers } = await openNew({ ignoreMode: true })
      const { manager, peerConfig, openView } = harnesses[harnesses.length - 1]
      const other = await openView({ defaultHost: 'claude' })
      const teach = async () => {
        other.contentEl.querySelector<HTMLElement>('.ai-chat__new')!.click()
        mockMenu.get(chatAgentName('claude'))!()
        await settle(100)
        await write(other, 'Teach')
        await settle(100)
      }
      if (shown === 'Manual') {
        await teach()
        peerConfig.ignoreMode = false
      }
      expect(pickerLabels(view)).toContain(shown)
      const start = manager.startAgentSession.bind(manager)
      let release!: () => void
      jest.spyOn(manager, 'startAgentSession').mockImplementationOnce(async (options) => {
        await new Promise<void>(resolve => { release = resolve })
        return start(options)
      })
      await write(view, 'First')
      await settle(100)
      await teach()
      const count = peers.length
      release()
      await settle(100)
      expect(peers).toHaveLength(count + 1)
      expect(peers[count].prompts).toEqual([])
      expect(view.contentEl.textContent).toContain(`permissions started as ${real}, not ${shown}`)
    })

  test('is still held for Auto when its chat could not be made, and another one learns Manual before it is sent again', async () => {
    const { view, peers } = await openNew({ ignoreMode: true })
    const { manager, openView } = harnesses[harnesses.length - 1]
    jest.spyOn(manager, 'startAgentSession').mockRejectedValueOnce(new Error('no process'))
    await write(view, 'First')
    await settle(100)
    expect(peers).toHaveLength(0)
    expect(pickerLabels(view)).toContain('Permissions: Connection failed')
    const other = await openView({ defaultHost: 'claude' })
    other.contentEl.querySelector<HTMLElement>('.ai-chat__new')!.click()
    mockMenu.get(chatAgentName('claude'))!()
    await settle(100)
    await write(other, 'Teach')
    await settle(100)
    const input = view.contentEl.querySelector<HTMLTextAreaElement>('.ai-chat__input')!
    expect(input.value).toBe('First')
    await write(view, 'First')
    await settle(100)
    expect(peers).toHaveLength(2)
    expect(peers[1].prompts).toEqual([])
    expect(view.contentEl.textContent).toContain('permissions started as Manual, not Auto')
  })

  test.each(['Continue', 'a sign-in'])('is held for the permission of the blank chat it was written in when %s opens another', async (how) => {
    const { view, peers, chat } = await openNew(how === 'a sign-in' ? { signIn: { ready: true }, expireFirstPrompt: true } : {})
    const { peerConfig } = harnesses[harnesses.length - 1]
    view['startInput'](view['chatTab']!)
    await settle(100)
    expect(pickerLabels(view)).toContain('Auto')
    peerConfig.ignoreMode = true
    if (how === 'Continue') {
      peers[0].disconnect()
      await settle(100)
      await write(view, 'First')
      await settle(100)
      press(view, 'Continue')
    } else {
      await write(view, 'First')
      await settle(100)
      const { phase } = chat()
      if (phase.kind !== 'signIn') throw new Error(phase.kind)
      await chat().signIn(phase.methods[0])
    }
    await settle(100)
    expect(peers).toHaveLength(2)
    expect(peers[1].prompts).toEqual([])
    expect(chat().queue).toEqual([expect.objectContaining({ text: 'First', isHeld: true })])
    expect(view.contentEl.textContent).toContain('permissions started as Manual, not Auto')
    view.contentEl.querySelector<HTMLButtonElement>('.ai-chat__queue-send button')!.click()
    await settle(100)
    expect(said(peers[1])).toEqual([['default', 'First']])
  })

  test('goes out in the permission picked after a blank chat ended, not held for the one before', async () => {
    const { view, peers, chat } = await openNew({})
    view['startInput'](view['chatTab']!)
    await settle(100)
    peers[0].disconnect()
    await settle(100)
    await chat().setOption('mode', 'default')
    await write(view, 'First')
    await settle(100)
    press(view, 'Continue')
    await settle(100)
    expect(said(peers[1])).toEqual([['default', 'First']])
    expect(noticeTexts(chat()).filter(notice => notice.startsWith('Not sent yet'))).toEqual([])
  })

  test.each([[false, 'Auto', 'Manual', 'default'], [true, 'Manual', 'Auto', 'auto']] as const)(
    'an open screen follows what another new chat learns (learned before=%s)', async (learned, before, after, mode) => {
      const { view, peers } = await openNew({ ignoreMode: true })
      const { manager, peerConfig, openView } = harnesses[harnesses.length - 1]
      const other = await openView({ defaultHost: 'claude' })
      const teach = async () => {
        other.contentEl.querySelector<HTMLElement>('.ai-chat__new')!.click()
        mockMenu.get(chatAgentName('claude'))!()
        await settle(100)
        await write(other, 'Teach')
        await settle(100)
      }
      if (learned) {
        await teach()
        peerConfig.ignoreMode = false
      }
      expect(pickerLabels(view)).toContain(before)
      await teach()
      expect(pickerLabels(view)).toContain(after)
      const count = peers.length
      await write(view, 'First')
      await settle(100)
      expect(said(peers[count])).toEqual([[mode, 'First']])
      expect(manager.getRuns()).toHaveLength(count + 1)
    })

  /** A chat that runs in Manual, and loses its connection with a message that reached its agent. */
  const loseInManual = async (sent: string, end: string, picked?: string) => {
    const { view, peers, chat } = await openNew({
      signIn: { ready: true }, ignoreMode: true, loadInAuto: true, askPermissionOnPrompt: end === 'cut off' || undefined,
    })
    const { peerConfig } = harnesses[harnesses.length - 1]
    await write(view, 'First')
    await settle(100)
    const last = sent === 'after "Send now"' ? 'First' : 'Second'
    peers[0].requireSignIn = end === 'signed out' && last === 'First'
    view.contentEl.querySelector<HTMLButtonElement>('.ai-chat__queue-send button')!.click()
    await settle(100)
    if (last === 'Second') {
      const ask = chat().items.find(({ kind }) => kind === 'permission')
      if (ask) chat().answer(ask.id, 'allow')
      await settle(100)
      peers[0].ignoreMode = false
      if (picked) await chat().setOption('mode', picked)
      peers[0].requireSignIn = end === 'signed out'
      await write(view, 'Second')
      await settle(100)
    }
    expect(said(peers[0]).slice(-1)).toEqual([[picked ?? 'default', last]])
    const again = async () => {
      if (end === 'cut off') {
        peers[0].disconnect()
        await settle(100)
        press(view, 'Continue')
      } else {
        const { phase } = chat()
        if (phase.kind !== 'signIn') throw new Error(phase.kind)
        await chat().signIn(phase.methods[0])
      }
      await settle(100)
      expect(peers).toHaveLength(2)
    }
    return { view, peers, chat, peerConfig, again, next: end === 'cut off' ? 'Continue' : last }
  }

  test.each([
    ['after "Send now"', 'signed out'], ['second', 'signed out'], ['after "Send now"', 'cut off'], ['second', 'cut off'],
  ])('goes on in Manual, where it ran, when its chat is connected again (%s, %s)', async (sent, end) => {
    const { view, peers, peerConfig, again, next } = await loseInManual(sent, end)
    peerConfig.ignoreMode = false
    await again()
    expect(said(peers[1])).toEqual([['default', next]])
    expect(pickerLabels(view)).toContain('Manual')
  })

  test.each(['signed out', 'cut off'])('is held, with the real permission shown, when Manual cannot be had again (%s)', async (end) => {
    const { view, peers, chat, again, next } = await loseInManual('second', end)
    await again()
    expect(peers[1].prompts).toEqual([])
    expect(pickerLabels(view)).toContain('Auto')
    expect(view.contentEl.textContent).toContain('permissions started as Auto, not Manual')
    expect(chat().queue).toContainEqual(expect.objectContaining({ text: next, isHeld: true }))
    const row = Array.from(view.contentEl.querySelectorAll('.ai-chat__queue .ai-chat__item, .ai-chat__queued')).find(each => each.textContent?.includes(next))
    expect(row).toBeDefined()
  })

  test.each(['signed out', 'cut off'])('goes on in Auto when the person picked it in a chat that ran in Manual (%s)', async (end) => {
    const { view, peers, peerConfig, again, next } = await loseInManual('second', end, 'auto')
    peerConfig.ignoreMode = false
    await again()
    expect(said(peers[1])).toEqual([['auto', next]])
    expect(pickerLabels(view)).toContain('Auto')
  })

  test('still waits, with its reason, after the screen is closed and opened again', async () => {
    const { view, peers } = await openNew({ ignoreMode: true })
    const { manager, openView } = harnesses[harnesses.length - 1]
    await write(view, 'First')
    await settle(100)
    const [run] = manager.getRuns()
    await view.onClose()
    await settle(100)
    const next = await openView({ defaultHost: 'claude', bot: surface === 'bot' ? { id: 'coach', room: 'Bots/Coach', host: 'claude' } : undefined })
    next['openRun'](run.id)
    await settle(1000)
    expect(peers).toHaveLength(1)
    expect(peers[0].prompts).toEqual([])
    expect(next.contentEl.querySelector('.ai-chat__queued-text')?.textContent).toBe('First')
    expect(next.contentEl.textContent).toContain('permissions started as Manual, not Auto')
  })
})

test('a chat that was cut off before its permission was set asks for it again, and does not keep the one it was still in', async () => {
  const { peers, manager } = setup({ firstConfig: 'hold', ignoreMode: true, replyText: 'Done.' })
  const run = await manager.startAgentSession({ host: 'claude', cwd: '/vault', name: 'Tidy up', prompt: '', extraArgs: defaultChatSessionArgs('claude') })
  await settle(100)
  expect([peers[0].mode, peers[0].setConfigCalls]).toEqual(['default', [{ configId: 'mode', value: 'auto' }]])
  const { peerConfig } = harnesses[harnesses.length - 1]
  Object.assign(peerConfig, { firstConfig: undefined, ignoreMode: false })
  peers[0].disconnect()
  await settle(100)
  const chat = manager.getConversation(run.id)!
  chat.retryConnection()
  await settle(100)
  chat.send({ text: 'Close finished tasks', attachments: [] })
  await settle(100)
  expect(peers).toHaveLength(2)
  expect(peers[1].prompts).toEqual([expect.objectContaining({ mode: 'auto' })])
  expect(chat.queue).toEqual([])
})

test.each([false, true])('a chat nobody wrote in, as a schedule starts it, is not stopped by its permission (on screen=%s)', async (isShown) => {
  const { openView, peers, manager } = setup({ ignoreMode: true, replyText: 'Done.' })
  const view = await openView({ defaultHost: 'claude', bot: { id: 'coach', room: 'Bots/Coach', host: 'claude' } })
  const run = await manager.startAgentSession({
    host: 'claude', cwd: '/vault', name: 'Tidy up', prompt: 'Close finished tasks', extraArgs: defaultChatSessionArgs('claude'), bot: 'Bots/Coach',
  })
  if (isShown) view['openRun'](run.id)
  await settle(100)
  expect(peers[0].prompts).toEqual([expect.objectContaining({ mode: 'default' })])
  const chat = manager.getConversation(run.id)!
  expect(chat.queue).toEqual([])
  expect(noticeTexts(chat).filter(notice => notice.startsWith('Not sent yet'))).toEqual([])
})

test.each(['refuse', 'ignore'] as const)('the home chat of a Bot says once why a message waits when Auto cannot be used (%s)', async (how) => {
  const { openView, peers, manager } = setup({ replyText: 'Done.', ...(how === 'refuse' ? { firstConfig: 'refuse' } : { ignoreMode: true }) })
  const view = await openView({ defaultHost: 'claude', bot: { id: 'coach', room: 'Bots/Coach', host: 'claude' } })
  await settle(100)
  const input = view.contentEl.querySelector<HTMLTextAreaElement>('.ai-chat__input')!
  input.value = 'First'
  input.dispatchEvent(new Event('input'))
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
  await settle(100)
  const [peer] = peers
  if (how === 'refuse') peer.releaseRejection()
  await drawPickers(view)
  const chat = () => manager.getConversation(manager.getRuns()[0].id)
  expect(peer.prompts).toEqual([])
  expect(noticeTexts(chat())).toEqual([expect.stringContaining('Not sent yet')])
  view.contentEl.querySelector<HTMLButtonElement>('.ai-chat__queue-send button')!.click()
  await settle(100)
  expect(peer.prompts).toHaveLength(1)
  expect(noticeTexts(chat())).toEqual([])
})

test.each(['refuse', 'ignore'] as const)('a message to a Bot that waits as Auto cannot be used is never said to be given to its AI (%s)', async (how) => {
  const { openView, peers } = setup({ replyText: 'Done.', ...(how === 'refuse' ? { firstConfig: 'refuse' } : { ignoreMode: true }) })
  const view = await openView({ defaultHost: 'claude', bot: { id: 'coach', room: 'Bots/Coach', host: 'claude' } })
  await settle(100)
  const states: string[] = []
  const { app } = view['host']
  const save = app.saveLocalStorage.bind(app)
  jest.spyOn(app, 'saveLocalStorage').mockImplementation((key, value) => {
    if (key === BOT_WORDS_STORAGE_KEY) for (const { state } of (value as { words: { state: { kind: string } }[] } | null)?.words ?? []) states.push(state.kind)
    save(key, value)
  })
  const input = view.contentEl.querySelector<HTMLTextAreaElement>('.ai-chat__input')!
  input.value = 'First'
  input.dispatchEvent(new Event('input'))
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
  await settle(100)
  const [peer] = peers
  if (how === 'refuse') peer.releaseRejection()
  await drawPickers(view)
  expect(peer.prompts).toEqual([])
  expect(states).toContain('preparing')
  expect(states).not.toContain('handed')
  expect(states.at(-1)).toBe('waiting')
  view.contentEl.querySelector<HTMLButtonElement>('.ai-chat__queue-send button')!.click()
  await settle(100)
  expect(peer.prompts).toHaveLength(1)
  expect(states).toContain('handed')
})

describe.each(['right sidebar + menu', 'project + chat', 'bot + chat', 'home'])('Enter right after the permission on screen changed (%s)', (surface) => {
  const MODES: Record<string, string> = { Manual: 'default', Auto: 'auto', 'Bypass permissions': 'bypassPermissions' }
  const label = (view: ChatView) => view.contentEl.querySelector('.ai-chat-mode__trigger')!.textContent
  const type = (view: ChatView, text: string) => {
    const input = view.contentEl.querySelector<HTMLTextAreaElement>('.ai-chat__input')!
    input.value = text
    input.dispatchEvent(new Event('input'))
    return () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
  }
  /** Goes on a millisecond at a time, so that no draw that waits for its time comes in between. */
  const until = async (isSo: () => boolean) => {
    for (let i = 0; i < 300 && !isSo(); i++) await settle(1)
    expect(isSo()).toBe(true)
  }
  const openNew = async (config: AcpPeerOptions) => {
    const { openView, peers, manager } = setup({ replyText: 'Done.', ...config })
    const view = await openView({ defaultHost: 'claude', bot: /bot|home/.test(surface) ? { id: 'coach', room: 'Bots/Coach', host: 'claude' } : undefined })
    if (surface === 'bot + chat') {
      view.contentEl.querySelector<HTMLElement>('[data-focus="new"]')!.click()
      mockMenu.get(chatAgentName('claude'))!()
    } else if (surface === 'project + chat') list().createIn('Projects/Alpha.md')
    await settle(100)
    return { view, peers, chat: () => manager.getRuns()[0] && manager.getConversation(manager.getRuns()[0].id) }
  }

  test('it has just connected: the message goes out in the permission that is shown', async () => {
    const { view, peers, chat } = await openNew({ startsIn: 'bypassPermissions', ignoreMode: true })
    const enter = type(view, 'First')
    await until(() => chat()?.phase.kind === 'idle')
    const shown = label(view)
    enter()
    await settle(100)
    expect(peers[0].prompts.map(each => (each as { mode?: string }).mode)).toEqual([MODES[shown]])
  })

  test('the choice has just been refused: the message goes out in the permission that is shown', async () => {
    const { view, peers, chat } = await openNew({})
    type(view, 'First')
    await settle(200)
    expect(label(view)).toBe('Auto')
    const [peer] = peers
    peer.rejectNextConfig = true
    void chat()!.setOption('mode', 'default').catch(() => undefined)
    await settle(100)
    expect(label(view)).toBe('Pending: Manual')
    peer.releaseRejection()
    await until(() => !chat()!.permissionChange)
    const shown = label(view)
    type(view, 'First')()
    await settle(100)
    expect(shown).toBe('Auto')
    expect(peer.prompts.map(each => (each as { mode?: string }).mode)).toEqual(['auto'])
  })
})

test.each(['right sidebar + menu', 'project + chat', 'bot + chat', 'home'])(
  'an agent that starts in a wider permission behind the question whether to close gets nothing once that is cancelled (%s)', async (surface) => {
    const { openView, peers, manager } = setup({ replyText: 'Done.', startsIn: 'bypassPermissions', ignoreMode: true })
    const ofBot = /bot|home/.test(surface)
    const view = await openView({ defaultHost: 'claude', bot: ofBot ? { id: 'coach', room: 'Bots/Coach', host: 'claude' } : undefined })
    if (surface === 'bot + chat') {
      view.contentEl.querySelector<HTMLElement>('[data-focus="new"]')!.click()
      mockMenu.get(chatAgentName('claude'))!()
    } else if (surface === 'project + chat') list().createIn('Projects/Alpha.md')
    await settle(100)
    const input = view.contentEl.querySelector<HTMLTextAreaElement>('.ai-chat__input')!
    input.value = 'First'
    input.dispatchEvent(new Event('input'))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    const chat = () => manager.getRuns()[0] && manager.getConversation(manager.getRuns()[0].id)
    for (let i = 0; i < 300 && chat()?.phase.kind !== 'opening'; i++) await settle(0)
    let answer!: (ok: boolean) => void
    const asked = jest.mocked(showConfirmModal).mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
    asked.mockClear()
    const closing = ofBot ? view['finishBotChat'](view['openTabs']!.active, surface === 'home') : view['closeChat']('First', manager.getRuns()[0].id)
    expect([asked.mock.calls.length, chat()?.phase.kind]).toEqual([1, 'opening'])
    await settle(200)
    expect(chat()?.phase.kind).toBe('idle')
    answer(false)
    await closing
    await settle(100)
    expect(peers[0].prompts).toEqual([])
    expect(noticeTexts(chat())).toEqual([expect.stringContaining('Not sent yet')])
    view.contentEl.querySelector<HTMLButtonElement>('.ai-chat__queue-send button')!.click()
    await settle(100)
    expect(peers[0].prompts).toHaveLength(1)
    expect(noticeTexts(chat())).toEqual([])
  })
