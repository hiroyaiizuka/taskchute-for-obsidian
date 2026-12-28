import type { App, WorkspaceLeaf } from 'obsidian'
import type { SessionConfigOption } from '@agentclientprotocol/sdk'
import { resolveAcpLaunch } from '@/features/ai-task/acp/acpAgents'
import { isSafeAiModelId } from '@/features/ai-task/config/AiTaskAdvancedOptions'
import { decodeAiTaskArgs, leavesExecMode } from '@/features/ai-task/config/AiTaskArgsCodec'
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
import { defaultAiLaunch } from '@/features/goal/defaultAiLaunch'
import { Device, taskFile } from '@tests/features/ai-task/aiRunTurnsHarness'
import { memorySessionFs } from '@tests/features/ai-task/sessions/memorySessionFs'
import { BotVault } from '@tests/features/bot/botVault'
import { setObsidianLanguage } from '@tests/utils/locale'
import { READY } from './fakeAcpClient'
import { list, settle } from './chatPane'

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
      select('mode', 'default', { default: 'Manual', auto: 'Auto', bypassPermissions: 'Bypass permissions' }),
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
  askPermissionOnPrompt?: boolean
  replyText?: string
  startInAuto?: boolean
}

/** Only the process is simulated. RPCs pass through the real AcpClient and ChatConversation. */
class FakeAcpPeer {
  readonly setConfigCalls: unknown[] = []
  readonly permissionAnswers: unknown[] = []
  readonly opened: string[] = []
  meta: unknown
  private write: (chunk: string) => void = () => undefined
  private options: SessionConfigOption[] | undefined
  private promptId?: number
  disconnect: () => void = () => undefined

  constructor(readonly host: AiTaskHost, private readonly config: AcpPeerOptions) {
    this.options = initialOptionsFor(host)
    const mode = this.options?.find((option) => option.category === 'mode')
    if (mode?.type === 'select' && config.startInAuto) mode.currentValue = 'auto'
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
        id?: number; method?: string; params: { _meta?: unknown; configId: string; value: string }; result?: unknown
      }
      if (id === undefined) return
      switch (method) {
        case 'initialize':
          return this.send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } })
        case 'session/new':
        case 'session/load':
          this.opened.push(method)
          this.meta = params._meta
          return this.send({ id, result: { sessionId: 'session', configOptions: this.options } })
        case 'session/set_config_option': {
          const { configId, value } = params
          this.setConfigCalls.push({ configId, value })
          const option = this.options?.find((entry) => entry.id === configId)
          if (option?.type !== 'select' || !option.options.some((entry) => 'value' in entry && entry.value === value)) {
            return this.send({ id, error: { code: -32602, message: 'Unknown option' } })
          }
          option.currentValue = value
          return this.send({ id, result: { configOptions: this.options } })
        }
        case 'session/prompt':
          this.promptId = id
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
          const peer = new FakeAcpPeer(options.host, peerConfig)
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
        readNote: async (path) => `text of ${path}`,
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

  return { device, manager, peers, openView, cleanup }
}

const pickerLabels = (view: ChatView): string[] =>
  Array.from(view.contentEl.querySelectorAll('.ai-chat__pickers .ai-chat__picker'), (button) => button.textContent ?? '')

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

async function openChat(host: AiTaskHost, surface = 'right sidebar + menu') {
  const { openView, peers, manager } = setup({ askPermissionOnPrompt: true })
  const bot = surface === 'bot + chat' ? { id: 'coach', room: 'Bots/Coach', host } : undefined
  const view = await openView({ defaultHost: host, bot })
  if (bot) {
    view.contentEl.querySelector<HTMLElement>('[data-focus="new"]')!.click()
  } else if (surface === 'project + chat') {
    list().createIn('Projects/Alpha.md')
  } else {
    view.contentEl.querySelector<HTMLElement>('.ai-chat__new')!.click()
    mockMenu.get(chatAgentName(host))!()
  }
  await settle(100)
  expect(peers).toHaveLength(1)
  expect(peers[0].host).toBe(host)
  const [run] = manager.getRuns()
  expect(run.origin?.bot).toBe(bot?.room)
  expect(run.origin?.project).toBe(surface === 'project + chat' ? 'Projects/Alpha.md' : undefined)
  const chat = manager.getConversation(run.id)!
  expect(noticeTexts(chat)).toEqual([])
  return { chat, view, peer: peers[0], peers }
}

describe.each(['en', 'ja'] as const)('locale %s', (locale) => {
  beforeEach(() => setObsidianLanguage(locale))
  describe.each(['right sidebar + menu', 'project + chat', 'bot + chat'])('%s', (surface) => {
    test.each([
      ['claude', 'auto', 'Mode: Auto', 'モード: 自動'],
      ['codex', 'agent', 'Mode: Auto review', 'モード: 自動で確認'],
    ] as const)('starts %s in ACP mode %s', async (host, value, english, japanese) => {
      const { view, peer } = await openChat(host, surface)
      expect(peer.setConfigCalls).toEqual([{ configId: 'mode', value }])
      expect(pickerLabels(view)).toContain(locale === 'ja' ? japanese : english)
    })

    test.each(['antigravity', 'cursor'] as const)('shows Manual without a warning or RPC on %s', async (host) => {
      const { chat, view, peer } = await openChat(host, surface)
      const label = locale === 'ja' ? 'モード: 毎回確認' : 'Mode: Manual'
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
  expect(pickerLabels(view)).toContain('Mode: Plan')
  expect(pickerLabels(view)).not.toContain('Mode: Manual')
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
  expect(menu.classList.contains('is-hidden')).toBe(true)
  expect(input.value).toBe('')
}

test.each(['cursor', 'antigravity'] as const)('reselecting Manual via slash on %s gives no warning after reconnect', async (host) => {
  setObsidianLanguage('ja')
  const { view, peer, peers, chat } = await openChat(host)
  await chooseModeWithSlash(view, '毎回確認')
  expect(peer.setConfigCalls).toEqual([])
  chat.send({ text: 'Edit', attachments: [] })
  await settle()
  chat.answer(chat.items.find((item) => item.kind === 'permission')!.id, 'allow')
  await settle()
  peer.disconnect()
  await settle()
  expect(chat.phase.kind).toBe('interrupted')
  chat.goOn('Continue')
  await settle(100)
  expect(peers[1].opened).toEqual(['session/load'])
  expect(peers[1].setConfigCalls).toEqual([])
  expect(noticeTexts(chat)).toEqual([])
})

test.each([
  ['claude', '毎回確認', '確認なし', 'default', 'bypassPermissions', 'codex'],
  ['codex', '作業フォルダのみ', 'フルアクセス', 'workspace-write', 'agent-full-access', 'claude'],
] as const)('%s changes mode by picker and slash menu independently of a second chat', async (host, manual, skip, first, second, other) => {
  setObsidianLanguage('ja')
  const { chat, view, peer, peers } = await openChat(host)
  const buttons = view.contentEl.querySelectorAll<HTMLButtonElement>('.ai-chat__pickers .ai-chat__picker')
  Array.from(buttons).find((button) => button.textContent?.startsWith('モード:'))!.click()
  mockMenu.get(manual)!()
  await settle(100)
  expect(pickerLabels(view)).toContain('モード: ' + manual)
  await chooseModeWithSlash(view, skip)
  expect(pickerLabels(view)).toContain('モード: ' + skip)
  expect(peer.setConfigCalls.slice(1)).toEqual([first, second].map((value) => ({ configId: 'mode', value })))
  chat.send({ text: 'Keep this chat open', attachments: [] })
  await settle()
  view.openNew({ host: other })
  await settle(100)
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
