/**
 * LEV-858: what a task or a goal says is never handed to an agent in a wider
 * permission than the chosen one. Only the process is simulated: the manager,
 * the conversation and the ACP client are the real ones.
 */
import type { SessionConfigOption } from '@agentclientprotocol/sdk'
import type { App } from 'obsidian'
import { getAcpAgent, resolveAcpLaunch } from '@/features/ai-task/acp/acpAgents'
import { getAiAgent } from '@/features/ai-task/agents'
import { ChatConversation } from '@/features/ai-task/chat/ChatConversation'
import { ChatThreadStore } from '@/features/ai-task/chat/ChatThreadStore'
import { chatNoticeText } from '@/features/ai-task/chat/chatWording'
import type { AiExecModeId } from '@/features/ai-task/config/AiTaskArgsCodec'
import { ChatMessages } from '@/features/ai-task/ui/chat/ChatMessages'
import type { SpawnedProcessHandle } from '@/features/ai-task/services/NodeProcessGateway'
import type { AiTaskHost } from '@/features/ai-task/types'
import { Device, taskFile, type Window } from '@tests/features/ai-task/aiRunTurnsHarness'
import { setObsidianLanguage } from '@tests/utils/locale'
import { READY } from './fakeAcpClient'

const PATH = 'TaskChute/Task/Report.md'
const FILE = taskFile(PATH)
const settle = async (): Promise<void> => { for (let i = 0; i < 12; i++) await new Promise(resolve => setTimeout(resolve, 0)) }

const NAMES: Record<AiTaskHost, Record<string, string>> = {
  claude: { plan: 'Plan', default: 'Manual', acceptEdits: 'Accept edits', auto: 'Auto', bypassPermissions: 'Bypass permissions', mystery: 'Mystery' },
  codex: { 'read-only': 'Read-only', 'workspace-write': 'Workspace access', agent: 'Auto review', 'agent-full-access': 'Full access', mystery: 'Mystery' },
  cursor: { agent: 'Agent', plan: 'Plan', ask: 'Ask', yolo: 'Yolo' },
  antigravity: { agent: 'Agent', plan: 'Plan', ask: 'Ask', yolo: 'Yolo' },
}
/** Written out here, not taken from the product: what may be handed over under each choice. */
const ALLOWED: Record<'claude' | 'codex', Record<AiExecModeId, readonly string[]>> = {
  claude: {
    manual: ['plan', 'default'],
    auto: ['plan', 'default', 'auto'],
    'skip-permissions': ['plan', 'default', 'acceptEdits', 'auto', 'bypassPermissions'],
  },
  codex: {
    manual: ['read-only', 'workspace-write'],
    auto: ['read-only', 'workspace-write', 'agent'],
    'skip-permissions': ['read-only', 'workspace-write', 'agent', 'agent-full-access'],
  },
}
const CHOICES = ['manual', 'auto', 'skip-permissions'] as const

interface Plan {
  host: AiTaskHost
  chosen: AiExecModeId | null
  /** What the agent starts in; null: it says nothing of a mode. `ghost` is not among its choices. */
  start: string | null
  how: 'missing' | 'refused' | 'ignored' | 'applied'
  fails?: 'start' | 'signedOut'
}

class Peer {
  actual: string | null
  readonly prompts: { mode: string | null; text: string }[] = []
  readonly answers: (string | undefined)[] = []
  signedOut = false
  private write: (chunk: string) => void = () => undefined
  private exit: (code: number | null) => void = () => undefined
  private promptId?: number

  constructor(private readonly plan: Plan) {
    this.actual = plan.start
  }

  private get options(): SessionConfigOption[] | undefined {
    if (this.actual === null) return undefined
    const wanted = this.plan.chosen && getAcpAgent(this.plan.host).modes?.[this.plan.chosen]
    const listed = Object.entries(NAMES[this.plan.host]).filter(([value]) => this.plan.how !== 'missing' || value !== wanted)
    return [{ id: 'mode', category: 'mode', name: 'Mode', type: 'select', currentValue: this.actual, options: listed.map(([value, name]) => ({ value, name })) }]
  }

  private send(message: object): void {
    this.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
  }

  change(mode: string): void {
    this.actual = mode
    this.send({ method: 'session/update', params: { sessionId: 'session', update: { sessionUpdate: 'config_option_update', configOptions: this.options } } })
  }

  reply(): void {
    this.send({ method: 'session/update', params: { sessionId: 'session', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'done' } } } })
    this.send({ id: this.promptId, result: { stopReason: 'end_turn' } })
  }

  asks(): void {
    this.send({ id: 500, method: 'session/request_permission', params: {
      sessionId: 'session', toolCall: { toolCallId: 't', title: 'Edit' },
      options: [{ optionId: 'allow', name: 'Yes', kind: 'allow_once' }, { optionId: 'reject', name: 'No', kind: 'reject_once' }],
    } })
  }

  die(): void {
    this.exit(1)
  }

  readonly handle: SpawnedProcessHandle = {
    onStdout: listener => { this.write = listener },
    onStderr: () => undefined,
    onExit: listener => { this.exit = code => listener(code, null) },
    kill: () => undefined,
    writeStdin: line => {
      const { id, method, params, result } = JSON.parse(line) as {
        id?: number; method?: string; params: { value: string; prompt: { text?: string }[] }; result?: { outcome?: { optionId?: string } }
      }
      if (!method) return void this.answers.push(result?.outcome?.optionId)
      if (id === undefined) return
      switch (method) {
        case 'initialize':
          if (this.plan.fails === 'start') return this.die()
          return this.send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } })
        case 'session/new':
        case 'session/load': return this.send({ id, result: { sessionId: 'session', configOptions: this.options } })
        case 'session/set_config_option':
          if (this.plan.how === 'refused') return this.send({ id, error: { code: -32602, message: 'Mode refused' } })
          if (this.plan.how === 'applied') this.actual = params.value
          return this.send({ id, result: { configOptions: this.options } })
        case 'session/prompt':
          if (this.signedOut || this.plan.fails === 'signedOut') return this.send({ id, error: { code: -32000, message: 'Authentication required' } })
          this.promptId = id
          this.prompts.push({ mode: this.actual, text: params.prompt.map(({ text }) => text ?? '').join('') })
          return
        default: return this.send({ id, result: {} })
      }
    },
  }
}

const routes = {
  /** ▶, a schedule and an action all start a task here; nobody has to look at it. */
  task: async ({ manager }: Window) => (await manager.startRun(FILE, { mode: 'chat', allowSkipPermissions: true })).id,
  prepared: async ({ manager }: Window) =>
    (await manager.startPreparedRun(await manager.prepareRun(FILE, { mode: 'chat', allowSkipPermissions: true }))).id,
  goal: async ({ manager }: Window, { host, chosen }: Plan) =>
    (await manager.startAgentSession({ host, cwd: '/vault', name: 'Goal', prompt: 'Report', extraArgs: chosen ? getAiAgent(host).execModes[chosen] : [] })).id,
  pickedGoal: async ({ manager }: Window, { host, chosen }: Plan) =>
    (await manager.startPickedAgentSession({ host, cwd: '/vault', name: 'Goal', prompt: 'Report', extraArgs: chosen ? getAiAgent(host).execModes[chosen] : [], current: () => true })).id,
  /** The right pane, a project and a Bot start theirs here. */
  botChat: async ({ manager }: Window, { host, chosen }: Plan) =>
    (await manager.startAgentSession({ host, cwd: '/vault', name: '', prompt: 'Report', bot: 'room', extraArgs: chosen ? getAiAgent(host).execModes[chosen] : [] })).id,
  projectChat: async ({ manager }: Window, { host, chosen }: Plan) =>
    (await manager.startAgentSession({ host, cwd: '/vault', name: '', prompt: 'Report', project: 'P.md', extraArgs: chosen ? getAiAgent(host).execModes[chosen] : [] })).id,
} as const
type Route = keyof typeof routes

const open: Window[] = []

/** The person's lines among what was said, as the pane draws them. */
function drawn(chat: ChatConversation): (string | null)[] {
  const messages = new ChatMessages(document.body.createDiv(), { vault: { adapter: {} } } as unknown as App, chat)
  messages.render()
  return Array.from(messages.el.querySelectorAll('.ai-chat__user-text'), ({ textContent }) => textContent)
}

async function start(plan: Plan, route: Route | ((window: Window) => Promise<string>) = 'task', next: Partial<Plan> = {}) {
  const device = new Device()
  device.mode = 'chat'
  device.frontmatter.set(PATH, {
    ai_task: true, ai_task_host: plan.host, taskId: 'tc-task-1',
    ...(plan.chosen ? { ai_task_args: [...getAiAgent(plan.host).execModes[plan.chosen]] } : {}),
  })
  const peers: Peer[] = []
  const wire = (window: Window) => {
    open.push(window)
    Object.assign(window.deps.app, device.storage())
    window.deps.chatThreads = new ChatThreadStore(device.storage())
    window.deps.chat = {
      quietFolder: () => '/quiet', checkSetup: async () => READY, signIn: async () => undefined,
      createConversation: options => {
        const gateway = {
          getBaseEnv: () => ({ PATH: '/usr/bin' }), getPlatform: () => 'darwin', isFile: async () => true,
          execCapture: async () => ({ code: 0, stdout: '22.22.1\n', stderr: '', timedOut: false }),
          spawnProcess: () => {
            const peer = new Peer(peers.length ? { ...plan, ...next } : plan)
            peers.push(peer)
            return peer.handle
          },
        }
        const locator = { resolve: async (id: string) => ({
          executable: `/bin/${id}`, argvPrefix: [], envPatch: {}, source: 'path' as const, packageManager: 'unknown' as const,
          resolvedAt: 0, pathFingerprint: '', requiredFiles: [],
        }) }
        return new ChatConversation({
          ...options, clientVersion: '1.0.0', gateway, checkSetup: async () => READY, noteUri: path => path, readNote: async () => '',
          resolveLaunch: () => resolveAcpLaunch(options.host, { locator, gateway, hasCodexOverride: () => false }),
          noticeText: notice => chatNoticeText(options.host, notice),
        })
      },
    }
    return window
  }
  const window = wire(device.openWindow())
  const id = await (typeof route === 'string' ? routes[route](window, plan) : route(window))
  await settle()
  const chat = window.manager.getConversation(id)!
  const notices = () => chat.items.flatMap(item => item.kind === 'notice' ? [item.text] : [])
  return { window, chat, peers, peer: peers[0], notices, reopen: () => wire(device.openWindow()) }
}

beforeEach(() => setObsidianLanguage('ja'))
afterEach(() => {
  for (const window of open.splice(0)) window.manager.dispose()
  setObsidianLanguage('en')
})

describe('an agent that is in a wider permission than the chosen one', () => {
  test.each(Object.keys(routes) as Route[])('%s: 毎回確認 was chosen and the agent starts in 確認なし: nothing is handed over', async route => {
    const { chat, peer, notices } = await start({ host: 'claude', chosen: 'manual', start: 'bypassPermissions', how: 'refused' }, route)
    expect(peer.prompts).toEqual([])
    expect(chat.phase.kind).toBe('idle')
    expect(notices()).toEqual(['権限が「毎回確認」ではなく「確認なし」で始まったため、まだ送っていません。このままでよければ「今すぐ送る」を押してください。'])
    expect(chat.queue).toMatchObject([{ isHeld: true }])
    // Listed as not sent, and not also drawn among what was said.
    expect(drawn(chat)).toEqual([])

    await chat.sendNow(chat.queue[0].id)
    await settle()
    expect(peer.prompts).toMatchObject([{ mode: 'bypassPermissions' }])
    expect([chat.queue, drawn(chat)]).toEqual([[], [peer.prompts[0].text]])
    peer.reply()
    await settle()
    expect(notices()).toEqual([])
    chat.send({ text: 'next', attachments: [] })
    await settle()
    expect(peer.prompts.map(({ text }) => text)).toEqual([expect.any(String), 'next'])
  })

  test('the person picks the permission again: it goes out once, in that one', async () => {
    const plan: Plan = { host: 'claude', chosen: 'manual', start: 'bypassPermissions', how: 'refused' }
    const { chat, peer, notices } = await start(plan)
    plan.how = 'applied'
    await chat.setOption('mode', 'default', 'picker')
    await chat.sendNow(chat.queue[0].id)
    await settle()
    expect(peer.prompts).toMatchObject([{ mode: 'default' }])
    peer.reply()
    await settle()
    expect([chat.queue, notices()]).toEqual([[], []])
  })

  test('what waited is taken back: nothing says any more that it was not sent', async () => {
    const { chat, notices } = await start({ host: 'claude', chosen: 'manual', start: 'auto', how: 'refused' })
    chat.unqueue(chat.queue[0].id)
    expect([chat.queue, notices()]).toEqual([[], []])
  })

  test('Obsidian is opened again: the request still waits, and is not said to have been sent', async () => {
    const { chat, peers, window, reopen } = await start({ host: 'claude', chosen: 'manual', start: 'bypassPermissions', how: 'refused' })
    const { text } = chat.queue[0]
    window.manager.prepareForRendererReload()
    const again = reopen().manager
    const back = again.getConversation(again.getRuns()[0].id)!
    expect(back.queue).toMatchObject([{ text, isHeld: true }])
    expect(peers.flatMap(({ prompts }) => prompts)).toEqual([])
  })

  test('the agent ends before it was told: Continue starts it again, and it still is not handed over', async () => {
    const { chat, peers, peer } = await start({ host: 'claude', chosen: 'manual', start: 'auto', how: 'refused' })
    peer.die()
    await settle()
    chat.goOn('続けて')
    await settle()
    expect(peers).toHaveLength(2)
    expect(peers.flatMap(({ prompts }) => prompts)).toEqual([])
    expect(chat.queue.length).toBeGreaterThan(0)
  })

  test('what is sent the moment the agent is there is looked at too', async () => {
    const { chat, peer } = await start({ host: 'claude', chosen: 'manual', start: 'bypassPermissions', how: 'refused' }, async ({ manager }) => {
      const { id } = await manager.startAgentSession({ host: 'claude', cwd: '/vault', name: '', prompt: '', extraArgs: getAiAgent('claude').execModes.manual })
      const opening = manager.getConversation(id)!
      const off = opening.onChange(() => {
        if (opening.phase.kind !== 'idle') return
        off()
        opening.send({ text: 'Sent at once', attachments: [] })
      })
      return id
    })
    expect(peer.prompts).toEqual([])
    expect(chat.queue).toMatchObject([{ text: 'Sent at once', isHeld: true }])
  })

  test('the person sends it and the AI refuses it, signed out: it still says that it was not sent', async () => {
    const plan: Plan = { host: 'claude', chosen: 'manual', start: 'bypassPermissions', how: 'refused', fails: 'signedOut' }
    const { chat, peer, notices } = await start(plan)
    const [{ id, text }] = chat.queue
    await chat.sendNow(id)
    await settle()
    expect(peer.prompts).toEqual([])
    expect(chat.phase.kind).toBe('signIn')
    expect(notices()).toEqual([expect.stringContaining('まだ送っていません')])
    expect(drawn(chat)).toEqual([text])
  })

  test('the person goes on and the AI does not start: the message and the notice are still there', async () => {
    const { chat, peers, peer, notices } = await start({ host: 'claude', chosen: 'manual', start: 'bypassPermissions', how: 'refused' }, 'task', { fails: 'start' })
    const [{ text }] = chat.queue
    peer.die()
    await settle()
    chat.goOn('続けて')
    await settle()
    expect(peers.length).toBeGreaterThan(1)
    expect(peers.flatMap(({ prompts }) => prompts)).toEqual([])
    expect(chat.queue.map((draft) => draft.text)).toContain(text)
    expect(notices().filter((notice) => notice.includes('まだ送っていません'))).toHaveLength(1)
  })

  test('the agent goes wider by itself after the person was told of another one', async () => {
    const { chat, peer, notices } = await start({ host: 'claude', chosen: 'manual', start: 'auto', how: 'refused' })
    peer.change('bypassPermissions')
    await settle()
    await chat.sendNow(chat.queue[0].id)
    await settle()
    expect(peer.prompts).toEqual([])
    expect(chat.queue).toHaveLength(1)
    expect(notices()).toEqual([expect.stringContaining('ではなく「確認なし」で始まったため、まだ送っていません')])
    expect(drawn(chat)).toEqual([])
  })
})

describe('an agent that says nothing of its permission', () => {
  test.each((Object.keys(routes) as Route[]).flatMap(route => (['claude', 'codex'] as const).map(host => [route, host] as const)))(
    '%s, %s: is given nothing until the person says so', async (route, host) => {
      const { chat, peer, notices } = await start({ host, chosen: 'auto', start: null, how: 'ignored' }, route)
      expect(peer.prompts).toEqual([])
      expect(chat.queue).toMatchObject([{ isHeld: true }])
      expect(notices()).toEqual(['権限が「自動」になったか確かめられないため、まだ送っていません。このままでよければ「今すぐ送る」を押してください。'])
      await chat.sendNow(chat.queue[0].id)
      await settle()
      expect([peer.prompts.length, chat.queue]).toEqual([1, []])
    })
})

describe('an agent that is in the chosen permission', () => {
  test.each((Object.keys(routes) as Route[]).flatMap(route => CHOICES.map(chosen => [route, chosen] as const)))(
    '%s, %s: nothing is held or said, also once it is connected again', async (route, chosen) => {
      const own = getAcpAgent('claude').modes![chosen]
      const { chat, peers, peer, notices } = await start({ host: 'claude', chosen, start: own, how: 'applied' }, route)
      peer.reply()
      await settle()
      chat.send({ text: 'next', attachments: [] })
      await settle()
      peer.reply()
      await settle()
      peer.die()
      await settle()
      chat.goOn('続けて')
      await settle()
      chat.send({ text: 'last', attachments: [] })
      await settle()
      expect(peers.map(({ prompts }) => prompts.map(({ mode }) => mode))).toEqual([[own, own], [own]])
      expect(peers[1].prompts[0].text).toBe('last')
      expect([chat.queue, notices()]).toEqual([[], []])
    })
})

describe('an agent that is in a narrower permission goes on, and its own name is said', () => {
  test.each([
    ['claude', 'auto', 'default', '選んだ「自動」は使えないため、「毎回確認」で始めました。'],
    ['claude', 'skip-permissions', 'auto', '選んだ「確認なし」は使えないため、「自動」で始めました。'],
    ['claude', 'manual', 'plan', '選んだ「毎回確認」は使えないため、「計画」で始めました。'],
  ] as const)('%s, %s → %s', async (host, chosen, actual, said) => {
    const { peer, notices } = await start({ host, chosen, start: actual, how: 'missing' })
    expect(peer.prompts).toMatchObject([{ mode: actual }])
    expect(notices()).toEqual([said])
  })

  test('also when the agent does not say that it kept its own', async () => {
    const { peer, notices } = await start({ host: 'claude', chosen: 'auto', start: 'default', how: 'ignored' })
    expect(peer.prompts).toHaveLength(1)
    expect(notices()).toEqual(['選んだ「自動」は使えないため、「毎回確認」で始めました。'])
  })
})

describe('everything an agent can do with the choice', () => {
  const plans = (['claude', 'codex'] as const).flatMap(host => CHOICES.flatMap(chosen =>
    [...Object.keys(NAMES[host]), 'ghost', null].flatMap(begin =>
      (['missing', 'refused', 'ignored', 'applied'] as const).map(how => ({ host, chosen, start: begin, how })))))

  test.each(Object.keys(routes) as Route[])('%s: never handed over in a wider one, never lost, never twice', async route => {
    const wrong: string[] = []
    for (const plan of plans) {
      const { chat, peer, notices } = await start(plan, route)
      const label = JSON.stringify(plan)
      const allowed = ALLOWED[plan.host][plan.chosen]
      const within = allowed.includes(String(peer.actual))
      if (peer.prompts.some(({ mode }) => !allowed.includes(String(mode)))) wrong.push(`wider: ${label}`)
      if (within !== (peer.prompts.length === 1) || peer.prompts.length + chat.queue.length !== 1) wrong.push(`lost or held: ${label}`)
      if (notices().some(text => text.includes('まだ送っていません')) === within) wrong.push(`says it wrongly: ${label}`)
      if (!within && chat.queue.length) {
        await chat.sendNow(chat.queue[0].id)
        await settle()
        peer.reply()
        await settle()
        if (peer.prompts.length !== 1 || chat.queue.length || notices().length) wrong.push(`not sent once: ${label}`)
      }
      for (const window of open.splice(0)) window.manager.dispose()
    }
    expect(wrong).toEqual([])
  }, 60_000)

  const asking = (['cursor', 'antigravity'] as const).flatMap(host => ['agent', 'plan', 'yolo', null].map(begin =>
    ({ host, chosen: 'auto' as const, start: begin, how: 'ignored' as const })))
  test.each(['task', 'goal'] as const)('%s: held, connected again twice, then sent: goes out once, and only when the person says so', async route => {
    const wrong: string[] = []
    let held = 0
    for (const plan of [...plans, ...asking]) {
      const { chat, peers, notices } = await start(plan, route)
      const sent = () => peers.flatMap(({ prompts }) => prompts).length
      const label = JSON.stringify(plan)
      if (!sent()) {
        held++
        for (let again = 0; again < 2; again++) {
          peers[peers.length - 1].die()
          await settle()
          chat.goOn('続けて')
          await settle()
        }
        if (peers.length !== 3 || sent() || chat.queue.length !== 1) wrong.push(`handed over or lost: ${label}`)
        await chat.sendNow(chat.queue[0].id)
        await settle()
        peers[2].reply()
        await settle()
        if (sent() !== 1 || chat.queue.length) wrong.push(`not sent once: ${label}`)
      }
      if (notices().some(text => text.includes('「」'))) wrong.push(`names nothing: ${label}`)
      for (const window of open.splice(0)) window.manager.dispose()
    }
    expect(held).toBeGreaterThan(50)
    expect(wrong).toEqual([])
  }, 60_000)
})

describe('an agent that says nothing of its permission, and is connected again twice', () => {
  const hosts = ['claude', 'codex', 'cursor', 'antigravity'] as const
  const empty = (texts: readonly string[]) => texts.filter(text => text.includes('「」'))

  test.each(hosts.flatMap(host => (['signed out', 'ends on the way'] as const).map(how => [host, how] as const)))(
    '%s, %s: "Send now" hands the message over the first time it is pressed', async (host, how) => {
      const { chat, peers, notices } = await start({ host, chosen: 'auto', start: null, how: 'ignored' })
      const isAsked = host === 'claude' || host === 'codex'
      expect(peers[0].prompts).toHaveLength(isAsked ? 0 : 1)
      if (isAsked) await chat.sendNow(chat.queue[0].id)
      await settle()
      peers[0].reply()
      await settle()
      peers[0].die()
      await settle()
      chat.goOn('続けて')
      await settle()
      expect(peers).toHaveLength(2)

      if (how === 'signed out') peers[1].signedOut = true
      chat.send({ text: 'next', attachments: [] })
      await settle()
      if (how === 'signed out') {
        expect(chat.phase.kind).toBe('signIn')
        await chat.recheckSignIn()
      } else {
        expect(peers[1].prompts).toHaveLength(1)
        peers[1].die()
        await settle()
        chat.goOn('続けて')
      }
      await settle()
      expect(peers).toHaveLength(3)
      if (!peers[2].prompts.length) await chat.sendNow(chat.queue[0].id)
      await settle()
      expect(peers[2].prompts).toHaveLength(1)
      // What the AI may have had already is not sent again by itself.
      expect(chat.queue.filter(({ deliveryWarning }) => !deliveryWarning)).toEqual([])
      expect(empty(notices())).toEqual([])
    })

  test.each(['claude', 'codex'] as const)('%s: not agreeing is not taken for agreeing, however often it is connected again', async host => {
    const { chat, peers, notices } = await start({ host, chosen: 'auto', start: null, how: 'ignored' })
    for (const count of [2, 3]) {
      peers[peers.length - 1].die()
      await settle()
      chat.goOn('続けて')
      await settle()
      expect(peers).toHaveLength(count)
    }
    expect(peers.flatMap(({ prompts }) => prompts)).toEqual([])
    expect(chat.queue.length).toBeGreaterThan(0)
    expect(empty(notices())).toEqual([])
  })
})

describe('an agent without permissions of its own asks the person each time', () => {
  const hosts = ['cursor', 'antigravity'] as const

  test.each(hosts.flatMap(host => ['agent', 'plan', 'ask', null].map(mode => [host, mode] as const)))(
    '%s, which says %s: 自動 goes on, and the person is asked', async (host, mode) => {
      const { peer, notices } = await start({ host, chosen: 'auto', start: mode, how: 'applied' })
      expect(peer.prompts).toHaveLength(1)
      expect(notices()).toEqual([expect.stringMatching(/^選んだ「自動」は使えないため、「.+」で始めました。$/)])
      peer.asks()
      await settle()
      expect(peer.answers).toEqual([])
    })

  test.each(hosts)('%s: a mode nobody knows is not taken for one that asks', async host => {
    const { chat, peer } = await start({ host, chosen: 'auto', start: 'yolo', how: 'applied' })
    expect([peer.prompts, chat.queue.length]).toEqual([[], 1])
  })

  test.each(hosts.flatMap(host => ['agent', null].map(mode => [host, mode] as const)))(
    '%s, which says %s: 確認なし goes on, and is allowed each time', async (host, mode) => {
      const { peer, notices } = await start({ host, chosen: 'skip-permissions', start: mode, how: 'applied' })
      peer.asks()
      await settle()
      expect([peer.prompts.length, peer.answers, notices()]).toEqual([1, ['allow'], []])
    })
})

describe('a task that chooses no permission', () => {
  test.each([...Object.keys(NAMES.claude), null])('is left to its agent, in %s', async mode => {
    const { peer, notices } = await start({ host: 'claude', chosen: null, start: mode, how: 'applied' })
    expect([peer.prompts.length, notices()]).toEqual([1, []])
  })
})

/** A chat is opened again: the screen showed its permission and passes it on, or, as for the one of a task, nobody saw one. */
describe.each(['shown', 'not shown'] as const)('a chat that is opened again, its permission %s', seen => {
  const again = async ({ manager }: Window, host: AiTaskHost) => {
    const mode = seen === 'shown' ? await manager.nextModeOf({ host, id: 'session' }) : undefined
    const { id } = await manager.resumeAgentSession({ host, sessionId: 'session', cwd: '/vault', name: '', mode })
    return manager.getConversation(id)!
  }
  const close = async ({ manager }: Window) => {
    manager.stopRun(manager.getRuns()[0].id)
    await settle()
  }
  const told = (chat: ChatConversation) => chat.items.flatMap(item => item.kind === 'notice' && item.text.includes('まだ送っていません') ? [item.text] : [])
  /** Held with one reason, then sent once by the person, after which nothing says any more that it was not. */
  const expectHeld = async (chat: ChatConversation, peer: Peer, actual: string, reason: string) => {
    expect([peer.prompts, chat.queue.length, told(chat)]).toEqual([[], 1, [expect.stringContaining(reason)]])
    await chat.sendNow(chat.queue[0].id)
    await settle()
    expect(peer.prompts).toMatchObject([{ mode: actual }])
    peer.reply()
    await settle()
    expect([chat.queue, told(chat)]).toEqual([[], []])
  }

  test.each(['applied', 'refused', 'ignored'] as const)('P1: 毎回確認 was picked after the last reply, the agent comes back in 自動 and it is %s', async how => {
    const { window, chat, peers, peer } = await start({ host: 'claude', chosen: 'auto', start: 'auto', how: 'applied' }, 'botChat', { how })
    peer.reply()
    await settle()
    await chat.setOption('mode', 'default', 'picker')
    await close(window)
    const back = await again(window, 'claude')
    back.send({ text: 'after', attachments: [] })
    await settle()
    if (how === 'applied') expect([peers[1].prompts, told(back)]).toEqual([[{ mode: 'default', text: expect.stringContaining('after') }], []])
    else await expectHeld(back, peers[1], 'auto', '「毎回確認」ではなく「自動」')
  })

  test.each(['applied', 'refused', 'ignored'] as const)('P1b: a task in 毎回確認 after Obsidian was opened again, the agent comes up in 確認なし and it is %s', async how => {
    const { window, peers, peer, reopen } = await start({ host: 'claude', chosen: 'manual', start: 'default', how: 'applied' }, 'task', { start: 'bypassPermissions', how })
    peer.reply()
    await settle()
    window.manager.prepareForRendererReload()
    const back = await again(reopen(), 'claude')
    back.send({ text: 'sent while it opens', attachments: [] })
    await settle()
    if (how === 'applied') expect([peers[1].prompts, told(back)]).toEqual([[{ mode: 'default', text: 'sent while it opens' }], []])
    else await expectHeld(back, peers[1], 'bypassPermissions', '「毎回確認」ではなく「確認なし」')
  })

  test('P17: a message that was held is sent from the chat that was opened again', async () => {
    const { window, chat, peers, peer } = await start({ host: 'claude', chosen: 'auto', start: 'auto', how: 'applied' }, 'botChat', { start: 'bypassPermissions', how: 'refused' })
    peer.reply()
    await settle()
    peer.die()
    await settle()
    chat.goOn('続けて')
    chat.send({ text: 'held one', attachments: [] })
    await settle()
    expect(chat.queue).toMatchObject([{ text: 'held one', isHeld: true }])
    await close(window)
    const back = await again(window, 'claude')
    back.takeQueue(chat)
    await settle()
    expect(peers[2].prompts).toEqual([])
    await back.sendNow(back.queue[0].id)
    await settle()
    await expectHeld(back, peers[2], 'bypassPermissions', '「自動」ではなく「確認なし」')
  })

  test.each(['applied', 'refused'] as const)('P23: Codex, 毎回確認 was picked after the last reply and it is %s', async how => {
    const { window, chat, peers, peer } = await start({ host: 'codex', chosen: 'auto', start: 'agent', how: 'applied' }, 'botChat', { how })
    peer.reply()
    await settle()
    await chat.setOption('mode', 'workspace-write', 'picker')
    await close(window)
    const back = await again(window, 'codex')
    back.send({ text: 'after', attachments: [] })
    await settle()
    if (how === 'applied') expect([peers[1].prompts, told(back)]).toEqual([[{ mode: 'workspace-write', text: expect.stringContaining('after') }], []])
    else await expectHeld(back, peers[1], 'agent', '「作業フォルダへのアクセス」ではなく「自動で確認」')
  })

  test.each(['cursor', 'antigravity'] as const)('%s, which names no permission, goes on without a word', async host => {
    const { window, peers, peer } = await start({ host, chosen: 'auto', start: null, how: 'applied' }, 'botChat')
    peer.reply()
    await settle()
    await close(window)
    const back = await again(window, host)
    back.send({ text: 'after', attachments: [] })
    await settle()
    expect([peers[1].prompts.length, back.queue, told(back)]).toEqual([1, [], []])
  })
})

test.each(['applied', 'refused'] as const)('P15: a task in 毎回確認 starts again in its own chat, the agent is in 自動 and it is %s', async how => {
  const { window: { manager }, peers, peer } = await start({ host: 'claude', chosen: 'manual', start: 'default', how: 'applied' }, 'task', { start: 'auto', how })
  peer.reply()
  await settle()
  manager.stopRun(manager.getRuns()[0].id)
  await settle()
  const prepared = await manager.prepareRun(FILE, { mode: 'chat', allowSkipPermissions: true })
  const { id } = await manager.startPreparedRun({ ...prepared, resumeSessionId: 'session' })
  await settle()
  const back = manager.getConversation(id)!
  const notices = back.items.flatMap(item => item.kind === 'notice' ? [item.text] : [])
  if (how === 'applied') expect([peers[1].prompts.map(({ mode }) => mode), notices]).toEqual([['default'], []])
  else expect([peers[1].prompts, back.queue.length, notices]).toEqual([[], 1, [expect.stringContaining('「毎回確認」ではなく「自動」で始まったため、まだ送っていません')]])
})
