import type { SessionConfigOption } from '@agentclientprotocol/sdk'
import type { App, WorkspaceLeaf } from 'obsidian'
import { AcpAuthRequiredError } from '@/features/ai-task/acp/AcpClient'
import { AcpRequestError } from '@/features/ai-task/acp/AcpConnection'
import { MANUAL_MODE_OPTION } from '@/features/ai-task/acp/acpAgents'
import type { ChatConversation } from '@/features/ai-task/chat/ChatConversation'
import { chatLaunchSettings } from '@/features/ai-task/chat/chatLaunchSettings'
import { AI_MODEL_CATALOG_STORAGE_KEY, AiModelCatalog } from '@/features/ai-task/models/AiModelCatalog'
import type { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import type { AiRunRecord, AiTaskHost } from '@/features/ai-task/types'
import { ChatView, type ChatViewHost } from '@/features/ai-task/ui/chat/ChatView'
import { localChat } from '@/features/ai-task/ui/chat/LocalChat'
import type { TaskChuteSettings } from '@/types'
import { list, past } from './chatPane'
import { fakeConversation, READY, type FakeAcpClient } from './fakeAcpClient'

jest.mock('obsidian', () => ({
  ...jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeObsidian(jest.requireActual('../../../../__mocks__/obsidian.js')),
  MarkdownRenderer: { render: async (_app: App, text: string, el: HTMLElement) => { el.textContent = text } },
}))
jest.mock('@/features/ai-task/ui/chat/ChatList', () => jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeChatList())

const selectOption = (
  id: string,
  category: 'model' | 'thought_level' | 'mode',
  currentValue: string,
  choices: readonly { value: string; name: string }[],
): SessionConfigOption =>
  ({
    type: 'select',
    id,
    name: id,
    category,
    currentValue,
    options: [...choices],
  })

interface RunEntry {
  record: AiRunRecord
  chat: ChatConversation
  clients: FakeAcpClient[]
  calls: string[]
  releaseSession: (() => void) | null
}

describe('ChatModelPicker (LEV-818)', () => {
  let stored: Map<string, unknown>
  let catalog: AiModelCatalog
  let settings: Partial<TaskChuteSettings>
  let runs: Map<string, RunEntry>
  let listeners: Set<(record: AiRunRecord, change: string) => void>
  let made: number
  let holdNextSession: boolean
  let taskArgs: string[] | undefined
  let waitingFor: 'signIn' | 'setup' | undefined
  let nextConfigOptions: ((host: AiTaskHost) => SessionConfigOption[]) | null
  let view: ChatView | null

  const settle = async (ms = 80): Promise<void> => {
    await jest.advanceTimersByTimeAsync(ms)
  }

  let app: App
  const makeApp = (): App => ({
    vault: { adapter: {} },
    metadataCache: { on: () => () => undefined },
    workspace: {
      on: () => () => undefined,
      offref: () => undefined,
      getMostRecentLeaf: () => null,
      iterateAllLeaves: () => undefined,
      getLeavesOfType: () => (view ? [{ view }] : []),
    },
    loadLocalStorage: (key: string) => stored.get(key) ?? null,
    saveLocalStorage: (key: string, value: unknown) => void stored.set(key, value),
  }) as unknown as App

  const defaultOptionsFor = (host: AiTaskHost): SessionConfigOption[] => {
    const models: Record<string, string> = host === 'codex'
      ? { 'gpt-5.6-sol': 'GPT-5.6 Sol', 'gpt-5.6-terra': 'GPT-5.6 Terra', 'gpt-5.6-luna': 'GPT-5.6 Luna' }
      : host === 'antigravity'
        ? { 'gemini-4-neon': 'Gemini 4 Neon', 'gemini-4-carbon': 'Gemini 4 Carbon' }
        : { default: 'Default (recommended)', opus: 'Claude Opus', sonnet: 'Claude Sonnet', haiku: 'Claude Haiku' }
    return [
      selectOption('model', 'model', Object.keys(models)[0], Object.entries(models).map(([value, name]) => ({ value, name }))),
      selectOption('thought_level', 'thought_level', 'medium', [
        { value: 'low', name: 'Low' },
        { value: 'medium', name: 'Medium' },
        { value: 'high', name: 'High' },
      ]),
      selectOption('mode', 'mode', host === 'codex' ? 'agent' : 'auto', [
        { value: 'default', name: 'Manual' },
        host === 'codex' ? { value: 'agent', name: 'Auto review' } : { value: 'auto', name: 'Auto' },
      ]),
    ]
  }

  const manager = {
    getRuns: () => Array.from(runs.values(), ({ record }) => record),
    getRun: (id: string) => runs.get(id)?.record,
    getConversation: (id: string) => runs.get(id)?.chat,
    getModelCatalog: () => catalog,
    getChatThreads: () => ({ list: () => [], find: () => undefined }),
    getSessionHistory: () => ({
      folder: '/vault',
      history: {
        refresh: () => Promise.resolve(),
        page: () => Promise.resolve({ items: [] }),
        canResume: () => Promise.resolve(true),
      },
    }),
    readPastChat: () => Promise.resolve(null),
    closeViewedConversation: () => undefined,
    readInstructions: () => Promise.resolve(),
    supportsShellSessions: () => false,
    settleShellSessionSupport: () => Promise.resolve(),
    onChange: (listener: (record: AiRunRecord, change: string) => void) => (
      listeners.add(listener),
      () => listeners.delete(listener)
    ),
    startAgentSession: ({
      host,
      prompt,
      project,
      bot,
    }: {
      host: AiTaskHost
      prompt: string
      project?: string
      bot?: string
    }) => {
      made += 1
      const id = `run-${made}`
      const calls: string[] = []
      let releaseSession: (() => void) | null = null
      const gate = holdNextSession
        ? new Promise<void>((resolve) => {
            releaseSession = resolve
          })
        : null
      const optionsForHost = (nextConfigOptions ?? defaultOptionsFor)(host)
      const { chat, clients } = fakeConversation({
        host,
        settings: taskArgs && chatLaunchSettings(host, taskArgs),
        checkSetup: async () => waitingFor === 'setup' ? [] : READY,
        setUp: (client) => {
          if (waitingFor === 'signIn') client.auth = 'unauthenticated'
          if (waitingFor === 'setup') client.failStart = new Error('Install first')
          client.newSession = async () => {
            if (gate) await gate
            client.configOptions = optionsForHost
            client.events.onConfig?.(client.configOptions)
            calls.push(`newSession:${id}`)
            return `session-${id}`
          }
          const origSet = client.setConfigOption.bind(client)
          client.setConfigOption = async (optionId: string, value: string) => {
            calls.push(`setConfig:${optionId}=${value}`)
            await origSet(optionId, value)
          }
          const origPrompt = client.prompt.bind(client)
          client.prompt = (blocks) => {
            const first = blocks[0]?.type === 'text' ? blocks[0].text : ''
            calls.push(`prompt:${first}`)
            return origPrompt(blocks)
          }
        },
      })
      const record: AiRunRecord = {
        id,
        host,
        mode: 'chat',
        status: 'running',
        taskPath: taskArgs ? 'task.md' : '',
        taskName: '',
        events: [],
        startedAt: made,
        origin: { project, bot },
      }
      const entry: RunEntry = { record, chat, clients, calls, releaseSession }
      runs.set(id, entry)
      chat.start(prompt ? { text: prompt, attachments: [] } : undefined)
      return Promise.resolve(record)
    },
    stopRun: (id: string) => {
      const entry = runs.get(id)
      if (!entry) return
      entry.record.status = 'stopped'
      entry.chat.end()
      runs.delete(id)
      listeners.forEach((listener) => listener(entry.record, 'updated'))
    },
  }

  const host: ChatViewHost = {
    get app() { return app },
    recordsFolder: () => 'TaskChute/Log',
    manager: () => manager as unknown as AiTaskManager,
    settings: () => settings as TaskChuteSettings,
    resumeTask: () => Promise.resolve(undefined),
    stop: (record: AiRunRecord) => Promise.resolve(manager.stopRun(record.id)),
    openSettings: () => undefined,
    projects: () => [],
    projectName: () => undefined,
    goalName: () => undefined,
    startGoalChat: () => undefined,
    createProject: () => undefined,
    openNote: () => undefined,
    editProject: () => undefined,
  }

  const openView = async (): Promise<ChatView> => {
    view = new ChatView({ app } as unknown as WorkspaceLeaf, host)
    void view.onOpen()
    await settle()
    return view
  }

  const pickerDialog = (): HTMLElement | null =>
    document.body.querySelector<HTMLElement>('.ai-chat-model-picker[role="dialog"]')

  const modelTitles = (): string[] =>
    Array.from(
      pickerDialog()?.querySelectorAll<HTMLElement>('.ai-chat-model-picker__model-title') ?? [],
      (el) => el.textContent ?? '',
    )

  const effortButtons = (): HTMLButtonElement[] =>
    Array.from(pickerDialog()?.querySelectorAll<HTMLButtonElement>('.ai-chat-model-picker__effort') ?? [])

  beforeEach(() => {
    jest.useFakeTimers()
    document.body.empty()
    stored = new Map()
    // Closed tabs keep drafts by App and run ID. Each test starts numbering runs from one.
    app = makeApp()
    catalog = new AiModelCatalog(app)
    settings = {
      aiTaskEnabledHosts: ['claude', 'codex', 'cursor', 'antigravity'],
      aiTaskDefaultHost: 'claude',
      aiTaskAgentDefaults: {},
    }
    runs = new Map()
    listeners = new Set()
    made = 0
    holdNextSession = false
    taskArgs = undefined
    waitingFor = undefined
    nextConfigOptions = null
    view = null
    jest.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(900)
  })

  afterEach(async () => {
    if (view) {
      await view.onClose()
      ;(view as unknown as { unload(): void }).unload()
      view = null
    }
    document.body.empty()
    jest.restoreAllMocks()
    jest.useRealTimers()
  })

  const typeAndClear = async (pane: ChatView) => {
    const input = pane.contentEl.querySelector<HTMLTextAreaElement>('.ai-chat__input')!
    for (const value of ['x', '']) {
      input.value = value
      input.dispatchEvent(new Event('input'))
    }
    await settle()
  }

  test('shows cached catalog models immediately on open, filters via search, swaps to live ACP options when startup finishes, and keeps mode as a separate button', async () => {
    stored.set(AI_MODEL_CATALOG_STORAGE_KEY, {
      version: 1,
      hosts: {
        codex: {
          models: [
            { id: 'gpt-5.6-cached-fast', label: 'GPT-5.6 Cached Fast', reasoningLevels: ['low', 'high'] },
            { id: 'gpt-5.6-cached-deep', label: 'GPT-5.6 Cached Deep', reasoningLevels: ['low', 'high'] },
          ],
          fetchedAt: Date.now(),
          firstSeen: { 'gpt-5.6-cached-fast': 0, 'gpt-5.6-cached-deep': 0 },
          chosen: [],
        },
      },
    })
    catalog = new AiModelCatalog(app)
    settings.aiTaskDefaultHost = 'codex'
    holdNextSession = true
    nextConfigOptions = () => [
      selectOption('model', 'model', 'gpt-5.6-live-pro', [
        { value: 'gpt-5.6-live-pro', name: 'GPT-5.6 Live Pro' },
        { value: 'gpt-5.6-live-mini', name: 'GPT-5.6 Live Mini' },
      ]),
      selectOption('thought_level', 'thought_level', 'high', [
        { value: 'low', name: 'Low' },
        { value: 'high', name: 'High' },
        { value: 'xhigh', name: 'Extra high' },
      ]),
      selectOption('mode', 'mode', 'agent', [
        { value: 'workspace-write', name: 'Manual' },
        { value: 'agent', name: 'Auto' },
      ]),
    ]

    const pane = await openView()
    pane.openNew({})
    await settle()
    expect(runs.size).toBe(0)
    await typeAndClear(pane)

    const trigger = pane.contentEl.querySelector<HTMLButtonElement>('.ai-chat-model-picker__trigger')
    expect(trigger).not.toBeNull()
    trigger?.click()

    const dialog = pickerDialog()
    expect(dialog).not.toBeNull()
    const hostTabs = Array.from(
      dialog?.querySelectorAll<HTMLElement>('.ai-chat-model-picker__host') ?? [],
      (el) => el.dataset['host'],
    )
    expect(hostTabs).toEqual(['claude', 'codex', 'cursor', 'antigravity'])
    expect(modelTitles()).toEqual(['Default model', 'GPT-5.6 Cached Fast', 'GPT-5.6 Cached Deep'])

    // Search filters cached models immediately
    const search = dialog?.querySelector<HTMLInputElement>('.ai-chat-model-picker__search-input')
    expect(search).not.toBeNull()
    search!.value = 'deep'
    search!.dispatchEvent(new Event('input'))
    expect(modelTitles()).toEqual(['GPT-5.6 Cached Deep'])

    search!.value = ''
    search!.dispatchEvent(new Event('input'))
    expect(modelTitles()).toEqual(['Default model', 'GPT-5.6 Cached Fast', 'GPT-5.6 Cached Deep'])

    // Once ACP finishes opening, the open picker swaps in live ACP models & efforts, and Mode appears beside the trigger
    runs.get('run-1')?.releaseSession?.()
    await settle()

    expect(pickerDialog()).not.toBeNull()
    expect(modelTitles()).toEqual(['GPT-5.6 Live Pro', 'GPT-5.6 Live Mini'])
    expect(effortButtons().map((btn) => btn.dataset['effort'])).toEqual(['low', 'high', 'xhigh'])

    const pickerButtons = Array.from(
      pane.contentEl.querySelectorAll<HTMLButtonElement>('.ai-chat__pickers > button, .ai-chat__pickers button.ai-chat__picker'),
    )
    expect(pickerButtons).toHaveLength(2)
    expect(pickerButtons[1]?.textContent).toContain('Auto')
  })

  const startChat = async () => {
    const pane = await openView()
    pane.openNew({})
    await settle()
    expect(runs.size).toBe(0)
    await typeAndClear(pane)
    const trigger = pane.contentEl.querySelector<HTMLButtonElement>('.ai-chat-model-picker__trigger')!
    const entry = runs.get('run-1')!
    return { ...entry, client: entry.clients[0], trigger, pane }
  }

  const press = (selector: string) => pickerDialog()!.querySelector<HTMLButtonElement>(selector)!.click()

  const openHistory = async () => {
    const local = localChat('claude', undefined, 'past')
    const pane = await openView()
    Object.assign(manager, { viewConversation: () => local })
    list().openPast(past('past'))
    await settle()
    pane.contentEl.querySelector<HTMLButtonElement>('.ai-chat-model-picker__trigger')!.click()
    return { pane, local }
  }

  test('offers Claude models in a past chat and ignores a late list from another AI', async () => {
    const fetch = jest.fn(async () => [{ id: 'late', label: 'Late Cursor' }])
    catalog = new AiModelCatalog(app, fetch)
    const { local } = await openHistory()
    expect(local.phase.kind).toBe('ended')
    expect(modelTitles()).toContain('Claude Opus')
    expect(fetch).not.toHaveBeenCalled()
    press('[data-host="cursor"]')
    press('[data-host="claude"]')
    const search = pickerDialog()!.querySelector('input')!
    search.value = 'opus'
    search.dispatchEvent(new Event('input'))
    await settle()
    expect(fetch.mock.calls).toEqual([['cursor']])
    expect(modelTitles()).toEqual(['Claude Opus'])
    press('[data-effort="high"]')
    press('[data-model-id="opus"]')
    expect(local.pendingSettings).toMatchObject({ model: 'opus', thought_level: 'high' })
    expect(runs.size).toBe(0)
  })

  test('does not claim or offer a default for an unknown conversation model', async () => {
    const { pane, local } = await openHistory()
    const dialog = pickerDialog()!
    const placeholder = dialog.querySelector<HTMLButtonElement>('[data-model-id=""]')!
    expect(placeholder.getAttribute('aria-pressed')).toBe('false')
    expect(placeholder.disabled).toBe(true)
    placeholder.click()
    expect(local.pendingSettings).toBeUndefined()
    dialog.querySelector('input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    expect(document.activeElement).toBe(dialog.querySelector('[data-model-id]:enabled'))
    press('[data-model-id="opus"]')
    await settle()
    pane.contentEl.querySelector<HTMLButtonElement>('.ai-chat-model-picker__trigger')!.click()
    expect(modelTitles()[0]).toBe('Keep this conversation’s model')
    press('[data-model-id=""]')
    expect(local.pendingSettings).toBeUndefined()
  })

  test('keeps focus and the scrolled model list when resizing the window', async () => {
    const { trigger } = await startChat()
    trigger.click()
    const dialog = pickerDialog()!
    const list = dialog.querySelector<HTMLElement>('.ai-chat-model-picker__models')!
    press('[data-effort="high"]')
    list.scrollTop = 80
    const last = list.querySelector<HTMLButtonElement>('[data-model-id="haiku"]')!
    last.focus()
    window.dispatchEvent(new Event('resize'))
    expect(document.activeElement).toBe(last)
    expect(dialog.querySelector('.ai-chat-model-picker__models')?.scrollTop).toBe(80)
    const high = dialog.querySelector<HTMLButtonElement>('[data-effort="high"]')!
    high.focus()
    const width = jest.spyOn(Element.prototype, 'scrollWidth', 'get').mockReturnValue(1100)
    window.dispatchEvent(new Event('resize'))
    const compact = dialog.querySelector('select')!
    expect(document.activeElement).toBe(compact)
    expect(compact.value).toBe('high')
    width.mockRestore()
    window.dispatchEvent(new Event('resize'))
    expect(document.activeElement?.getAttribute('data-effort')).toBe('high')
  })

  test('prefers saved models to built-ins when a past chat has no settings', async () => {
    stored.set(AI_MODEL_CATALOG_STORAGE_KEY, {
      version: 1, hosts: { claude: { models: [{ id: 'saved', label: 'Saved model' }], fetchedAt: 1 } },
    })
    catalog = new AiModelCatalog(app)
    await openHistory()
    expect(modelTitles()).toEqual(['Default model', 'Saved model'])
  })

  test('opening a live run takes the held message without applying its former owner’s pick', async () => {
    const { pane, local } = await openHistory()
    local.showEvents([], undefined, false, [
      { id: 'old', attempt: 0, text: 'Held', evidence: 'queued', intent: 'stopped' },
    ])
    press('[data-effort="high"]')
    press('[data-model-id="opus"]')
    await settle()
    const { chat, clients } = fakeConversation({
      sessionId: 'past',
      setUp: client => {
        client.resumeSession = async () => {
          client.configOptions = defaultOptionsFor('claude')
          client.events.onConfig?.(client.configOptions)
          return { replayed: true }
        }
      },
    })
    const record: AiRunRecord = {
      id: 'live', host: 'claude', sessionId: 'past', mode: 'chat', status: 'running',
      taskPath: '', taskName: '', events: [], startedAt: 1,
    }
    runs.set(record.id, { record, chat, clients, calls: [], releaseSession: null })
    chat.start()
    await settle()
    const write = jest.spyOn(clients[0], 'setConfigOption')
    pane.openRun(record.id)
    await settle()
    expect(write).not.toHaveBeenCalled()
    expect(clients[0].prompts).toHaveLength(0)
    expect(chat.queue).toMatchObject([{ text: 'Held', isHeld: true }])
  })

  test.each(['opening', 'idle', 'refused', 'held'])('applies the past chat pick before its first resumed message (%s)', async (state) => {
    const { pane, local } = await openHistory()
    if (state === 'held') {
      press('.mod-cta')
      local.showEvents([], undefined, false, [
        { id: 'old', attempt: 0, text: 'Held', evidence: 'queued', intent: 'stopped' },
      ])
      const replay = localChat('claude', undefined, 'past')
      Object.assign(manager, { viewConversation: () => replay })
      list().openPast(past('past'))
      await settle()
      pane.contentEl.querySelector<HTMLButtonElement>('.ai-chat-model-picker__trigger')!.click()
    }
    const calls: string[] = []
    const { chat, clients } = fakeConversation({
      sessionId: 'past',
      setUp: (client) => {
        client.resumeSession = async () => {
          client.configOptions = defaultOptionsFor('claude')
          client.events.onConfig?.(client.configOptions)
          return { replayed: true }
        }
        const set = client.setConfigOption.bind(client)
        client.setConfigOption = async (id, value) => {
          calls.push(id + '=' + value)
          if (state === 'refused') throw new AcpRequestError(-32602, 'Unavailable')
          await set(id, value)
        }
        const prompt = client.prompt.bind(client)
        client.prompt = (blocks) => {
          calls.push('prompt')
          return prompt(blocks)
        }
      },
    })
    Object.assign(manager, {
      resumeAgentSession: async () => {
        const record: AiRunRecord = {
          id: 'continued', host: 'claude', sessionId: 'past', mode: 'chat', status: 'running',
          taskPath: '', taskName: '', events: [], startedAt: 1,
        }
        runs.set(record.id, { record, chat, clients, calls, releaseSession: null })
        chat.start()
        if (state === 'idle' || state === 'held') await new Promise<void>(resolve => {
          const off = chat.onChange(() => {
            if (chat.phase.kind !== 'idle') return
            off()
            resolve()
          })
        })
        return record
      },
    })
    press('[data-effort="high"]')
    press('[data-model-id="opus"]')
    const input = pane.contentEl.querySelector<HTMLTextAreaElement>('.ai-chat__input')!
    input.value = 'Resume'
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    await settle()
    if (state === 'held') expect(chat.queue).toMatchObject([{ text: 'Held', isHeld: true }])
    expect(calls).toEqual(state === 'refused' ? ['model=opus'] : ['model=opus', 'thought_level=high', 'prompt'])
    if (state === 'refused') expect(chat.undelivered?.text).toBe('Resume')
  })

  test('an unnamed task hands its selection to the same AI only once', () => {
    const { chat } = fakeConversation({ host: 'claude' })
    chat.end()
    chat.setWantedSettings({ model: 'opus', thought_level: 'high' })
    const other = fakeConversation({ host: 'codex' }).chat
    other.takeQueue(chat)
    expect(other.pendingSettings).toBeUndefined()
    const next = fakeConversation({ host: 'claude' }).chat
    next.takeQueue(chat)
    expect(next.pendingSettings).toMatchObject({ model: 'opus', thought_level: 'high' })
    expect(chat.pendingSettings).toBeUndefined()
  })

  test('retains a choice made after the process ended only for the same session', () => {
    const { chat } = fakeConversation({ sessionId: 'past' })
    chat.end()
    chat.setWantedSettings({ model: 'opus', thought_level: 'high' })
    const other = fakeConversation({ sessionId: 'other' }).chat
    other.takeQueue(chat)
    expect(other.pendingSettings).toBeUndefined()
    const otherHost = fakeConversation({ sessionId: 'past', host: 'codex' }).chat
    otherHost.takeQueue(chat)
    expect(otherHost.pendingSettings).toBeUndefined()
    const resumed = fakeConversation({ sessionId: 'past' }).chat
    resumed.takeQueue(chat)
    expect(resumed.pendingSettings).toMatchObject({ model: 'opus', thought_level: 'high' })
    expect(chat.pendingSettings).toBeUndefined()
  })

  test.each([[], [MANUAL_MODE_OPTION], [selectOption('model', 'model', '', [])]].map(options => ({ options })))(
    'a connected chat without model choices explains the limitation (%#)', async ({ options }) => {
      nextConfigOptions = () => options
      const { trigger, chat } = await startChat()
      for (const phase of ['idle', 'working']) {
        expect(chat.phase.kind).toBe(phase)
        trigger.click()
        expect(modelTitles()).toEqual([])
        expect(pickerDialog()?.textContent).toContain('This AI did not offer any models')
        trigger.click()
        if (phase === 'idle') {
          chat.send({ text: 'Ask', attachments: [] })
          await settle()
        }
      }
    },
  )

  test('distinguishes an empty catalog, loading, failure, retry and no search matches', async () => {
    settings.aiTaskDefaultHost = 'cursor'
    const fetch = jest.fn(async () => [{ id: 'latest', label: 'Latest Cursor' }]).mockResolvedValueOnce([])
    catalog = new AiModelCatalog(app, fetch)
    const pane = await openView()
    pane.contentEl.querySelector<HTMLButtonElement>('.ai-chat-model-picker__trigger')!.click()
    const dialog = pickerDialog()!
    expect(fetch).not.toHaveBeenCalled()
    expect(dialog.textContent).toContain('No models listed')
    press('.ai-chat-model-picker__refresh')
    expect(dialog.textContent).toContain('Getting models')
    expect(dialog.querySelector('.ai-chat-model-picker__refresh')).toBeNull()
    await settle()
    expect(dialog.textContent).toContain('Could not get')
    press('.ai-chat-model-picker__refresh')
    await settle()
    expect(fetch.mock.calls).toEqual([['cursor'], ['cursor']])
    expect(modelTitles()).toEqual(['Default model', 'Latest Cursor'])
    const search = dialog.querySelector('input')!
    search.value = 'missing'
    search.dispatchEvent(new Event('input'))
    expect(dialog.textContent).toContain('Nothing matches')
    expect(dialog.querySelector('.ai-chat-model-picker__refresh')).toBeNull()
  })

  test('shows saved Cursor models during a permission question without answering it', async () => {
    settings.aiTaskDefaultHost = 'cursor'
    catalog = new AiModelCatalog(app, async () => [{ id: 'cr-205', label: 'Saved Cedar' }])
    await catalog.refresh('cursor')
    nextConfigOptions = () => [MANUAL_MODE_OPTION]
    const { chat, client, trigger, calls } = await startChat()
    trigger.click()
    expect(modelTitles()).toEqual([])
    trigger.click()
    chat.send({ text: 'Draft', attachments: [] })
    await settle()
    const answer = client.events.onPermission({
      sessionId: 'session-run-1',
      toolCall: { toolCallId: 't', title: 'Write' },
      options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }],
    }, new AbortController().signal)
    await settle()
    trigger.click()
    expect(modelTitles()).toEqual(['Default model', 'Saved Cedar'])
    press('[data-model-id="cr-205"]')
    await settle()
    expect(chat.items).toContainEqual(expect.objectContaining({ kind: 'notice', text: 'modelUnchanged' }))
    expect(calls).toEqual(['newSession:run-1', 'prompt:Draft'])
    expect(chat.needsUser).toBe(true)
    view!.contentEl.querySelector<HTMLButtonElement>('.ai-chat__permission button')!.click()
    await expect(answer).resolves.toEqual({ outcome: 'selected', optionId: 'yes' })
  })

  test('keeps the compact effort choice when navigating from the last model', async () => {
    const { trigger, calls } = await startChat()
    jest.spyOn(Element.prototype, 'scrollWidth', 'get').mockReturnValue(1100)
    trigger.click()
    const select = pickerDialog()!.querySelector('select')
    expect(select).not.toBeNull()
    select!.value = 'high'
    select!.dispatchEvent(new Event('change'))
    const search = pickerDialog()!.querySelector('input')!
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
    expect(document.activeElement?.getAttribute('data-model-id')).toBe('haiku')
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
    expect(document.activeElement?.getAttribute('data-model-id')).toBe('sonnet')
    ;(document.activeElement as HTMLButtonElement).click()
    await settle()
    expect(calls).toEqual(['newSession:run-1', 'setConfig:model=sonnet', 'setConfig:thought_level=high'])
  })

  test('places model and mode between add and send inside the composer', async () => {
    const { pane, trigger } = await startChat()
    const buttons = pane.contentEl.querySelectorAll('.ai-chat__composer .ai-chat__toolbar button')
    expect(Array.from(buttons, button => button.getAttribute('data-icon') ?? button.textContent))
      .toEqual(['plus', trigger.textContent, 'Auto', 'arrow-up'])
  })

  test.each([
    ['cursor', MANUAL_MODE_OPTION, ['Default model', 'Saved Cedar']],
    ['cursor', { ...MANUAL_MODE_OPTION }, []],
    ['antigravity', MANUAL_MODE_OPTION, []],
  ] as const)('saved models after interruption on %s with a Manual field (%#)', async (agent, mode, titles) => {
    settings.aiTaskDefaultHost = agent
    catalog = new AiModelCatalog(app, async () => [{ id: 'cr-205', label: 'Saved Cedar' }])
    await catalog.refresh(agent)
    nextConfigOptions = () => [mode]
    const { client, trigger, chat } = await startChat()
    client.die()
    await settle()
    trigger.click()
    expect(modelTitles()).toEqual(titles)
    expect(chat.options[0]).toBe(mode)
    if (titles.length) {
      press('[data-model-id="cr-205"]')
      await settle()
      expect(chat.pendingSettings?.model).toBe('cr-205')
      expect(trigger.textContent).toBe('Saved Cedar')
      expect(trigger.getAttribute('aria-label')).toBe('Cursor · Saved Cedar')
    }
  })

  test.each(['after error', 'during error', 'during success', 'send now', 'new message'])(
    'a model change only resumes a pending send (%s)',
    async (scenario) => {
      const { chat, client, trigger, calls } = await startChat()
      chat.send({ text: 'First', attachments: [] })
      await settle()
      chat.send({ text: 'Waiting', attachments: [] })
      const fail = () => client.fail(new AcpRequestError(-32603, 'Overloaded'))
      if (!scenario.startsWith('during')) fail()
      await settle()

      let release!: () => void
      const gate = new Promise<void>((resolve) => { release = resolve })
      const set = client.setConfigOption.bind(client)
      client.setConfigOption = async (id, value) => {
        await gate
        await set(id, value)
      }
      trigger.click()
      press('[data-model-id="opus"]')
      if (scenario === 'during error') fail()
      if (scenario === 'during success') client.finish()
      if (scenario === 'new message') chat.send({ text: 'New', attachments: [] })
      const sendNow = () => view!.contentEl.querySelector<HTMLButtonElement>('.ai-chat__queue-send button')!.click()
      if (scenario === 'send now') sendNow()
      await settle()
      expect(client.prompts).toHaveLength(1)
      release()
      await settle()

      if (scenario.endsWith('error')) {
        expect(client.prompts).toHaveLength(1)
        expect(chat.queue.map((draft) => draft.text)).toEqual(['Waiting'])
        sendNow()
        await settle()
      }
      const sent = scenario === 'new message' ? 'New' : 'Waiting'
      expect(calls).toEqual(['newSession:run-1', 'prompt:First', 'setConfig:model=opus', 'prompt:' + sent])
      expect(chat.queue.map((draft) => draft.text)).toEqual(scenario === 'new message' ? ['Waiting'] : [])
    },
  )

  const openTask = async (...args: string[]) => {
    taskArgs = args
    const pane = await openView()
    const run = await manager.startAgentSession({ host: 'claude', prompt: 'Task' })
    pane.openRun(run.id)
    await settle()
    const trigger = pane.contentEl.querySelector<HTMLButtonElement>('.ai-chat-model-picker__trigger')!
    return { ...runs.get(run.id)!, trigger }
  }

  test.each([false, true])('only an explicit XHigh blocks sending when the new model drops it (pressed=%s)', async (pressed) => {
    settings.aiTaskDefaultHost = 'codex'
    nextConfigOptions = (agent) => [
      defaultOptionsFor(agent)[0],
      selectOption('effort', 'thought_level', 'xhigh', [{ value: 'xhigh', name: 'Extra high' }]),
    ]
    const { trigger, client, chat, calls } = await startChat()
    const set = client.setConfigOption.bind(client)
    client.setConfigOption = async (id, value) => {
      if (id === 'model') client.configOptions = defaultOptionsFor('codex')
      await set(id, value)
    }
    trigger.click()
    if (pressed) press('[data-effort="xhigh"]')
    press('[data-model-id="gpt-5.6-terra"]')
    chat.send({ text: 'Ask', attachments: [] })
    await settle()
    if (pressed) {
      expect(client.prompts).toHaveLength(0)
      expect(chat.queue).toMatchObject([{ text: 'Ask', isHeld: true }])
      trigger.click()
      press('[data-effort="high"]')
      press('.mod-cta')
      await settle()
      expect(client.prompts).toHaveLength(0)
      chat.sendQueued()
      await settle()
    } else expect(chat.items.filter((item) => item.kind === 'notice')).toEqual([])
    expect(calls).toEqual(['newSession:run-1', 'setConfig:model=gpt-5.6-terra', ...(pressed ? ['setConfig:thought_level=high'] : []), 'prompt:Ask'])
  })

  test.each(['switch', 'switch-high', 'direct-high', 'switch-high-denied'])('a stale saved model falls back independently of the chosen effort (%s)', async (action) => {
    const direct = action === 'direct-high'
    settings.aiTaskAgentDefaults = { codex: { modelId: 'retired', effort: 'automatic' } }
    if (direct) settings.aiTaskDefaultHost = 'codex'
    holdNextSession = true
    const { trigger } = await startChat()
    trigger.click()
    if (!direct) press('[data-host="codex"]')
    if (action !== 'switch') press('[data-effort="high"]')
    press('.mod-cta')
    await settle()
    if (!direct) await typeAndClear(view!)
    const { chat, clients, releaseSession } = runs.get(direct ? 'run-1' : 'run-2')!
    const request = jest.spyOn(clients[0], 'setConfigOption').mockRejectedValueOnce(new AcpRequestError(-32602, 'Retired'))
    const denied = action === 'switch-high-denied'
    if (denied) request.mockRejectedValueOnce(new AcpRequestError(-32602, 'Denied'))
    chat.send({ text: 'Ask', attachments: [] })
    releaseSession?.()
    await settle()
    expect(request.mock.calls).toEqual([['model', 'retired'], ...(action === 'switch' ? [] : [['thought_level', 'high']])])
    expect(chat.items).toContainEqual(expect.objectContaining({ kind: 'notice', text: 'missing model' }))
    expect(clients[0].prompts).toHaveLength(denied ? 0 : 1)
    if (denied) expect(chat.queue).toMatchObject([{ text: 'Ask', isHeld: true }])
  })

  test.each(['saved-model-only', 'switch-saved', 'task-model-only', 'saved-explicit-max'])('unavailable Max only blocks a fresh explicit pick (%s)', async (action) => {
    holdNextSession = true
    const task = action === 'task-model-only'
    const switching = action === 'switch-saved'
    const explicit = action === 'saved-explicit-max'
    if (!task) settings.aiTaskAgentDefaults = { claude: { modelId: 'opus', effort: 'max' } }
    if (switching) settings.aiTaskDefaultHost = 'codex'
    const { trigger } = task ? await openTask('--model=opus', '--effort=max') : await startChat()
    trigger.click()
    if (switching) press('[data-host="claude"]')
    if (explicit) press('[data-effort="max"]')
    press(switching || explicit ? '.mod-cta' : '[data-model-id="sonnet"]')
    await settle()
    if (switching) await typeAndClear(view!)
    const { chat, clients, releaseSession } = runs.get(switching ? 'run-2' : 'run-1')!
    if (!task) chat.send({ text: 'Ask', attachments: [] })
    releaseSession?.()
    await settle()
    expect(clients[0].configOptions[0].currentValue).toBe(switching || explicit ? 'opus' : 'sonnet')
    expect(clients[0].prompts).toHaveLength(explicit ? 0 : 1)
    expect(chat.items).toContainEqual(expect.objectContaining({ kind: 'notice', text: explicit ? 'effortUnavailable' : 'missing thought_level' }))
  })

  test.each(['signIn', 'setup', 'opening'] as const)('effort alone preserves the task model while waiting for %s', async (phase) => {
    if (phase === 'opening') holdNextSession = true
    else waitingFor = phase
    const { chat, calls, releaseSession, trigger } = await openTask('--model=opus')
    expect(chat.phase.kind).toBe(phase)
    const title = trigger.textContent
    trigger.click()
    press('[data-effort="high"]')
    press('.mod-cta')
    waitingFor = undefined
    if (phase === 'signIn') await chat.recheckSignIn()
    else if (phase === 'setup') await chat.recheckSetup()
    else releaseSession?.()
    await settle()
    expect(calls).toEqual(['newSession:run-1', 'setConfig:model=opus', 'setConfig:thought_level=high', 'prompt:Task'])
    expect(title).toContain('Claude Opus')
  })

  test('choosing the default model before signing in clears the task model', async () => {
    waitingFor = 'signIn'
    const { chat, calls, trigger } = await openTask('--model=opus')
    trigger.click()
    press('[data-model-id=""]')
    waitingFor = undefined
    await chat.recheckSignIn()
    await settle()
    expect(calls).toEqual(['newSession:run-1', 'prompt:Task'])
  })

  test('a refused pick after interruption restores the accepted settings and keeps the message held', async () => {
    const { chat, client, clients, trigger } = await startChat()
    chat.setWantedSettings({ model: 'opus', thought_level: 'high' })
    await settle()
    client.die()
    await settle()
    trigger.click()
    press('[data-model-id="sonnet"]')
    chat.send({ text: 'Wait', attachments: [] })
    chat.goOn('Continue')
    await Promise.resolve() // resolveLaunch creates the replacement client before start finishes.
    const again = clients[1]
    jest.spyOn(again, 'setConfigOption').mockRejectedValueOnce(new AcpRequestError(-32602, 'Denied'))
    await settle()
    expect(again.prompts).toHaveLength(0)
    expect(chat.queue).toMatchObject([{ text: 'Wait', isHeld: true }])
    expect(again.configOptions.map((option) => option.currentValue)).toEqual(['opus', 'high', 'auto'])
  })

  test('pressing the same model does not forget its last effort when the new effort is refused', async () => {
    const { chat, client, clients, trigger } = await startChat()
    chat.setWantedSettings({ model: 'opus', thought_level: 'high' })
    await settle()
    jest.spyOn(client, 'setConfigOption').mockRejectedValueOnce(new AcpRequestError(-32602, 'Denied'))
    trigger.click()
    press('[data-effort="low"]')
    press('[data-model-id="opus"]')
    await settle()
    client.die()
    chat.goOn('Continue')
    await settle()
    expect(clients[1].configOptions.map((option) => option.currentValue)).toEqual(['opus', 'high', 'auto'])
  })

  test.each(['queued', 'bot'])('a stale saved model warns and continues the first prompt (%s)', async (kind) => {
    settings.aiTaskAgentDefaults = { claude: { modelId: 'retired', effort: 'automatic' } }
    holdNextSession = true
    if (kind === 'bot') nextConfigOptions = () => []
    const pane = await openView()
    pane.openNew(kind === 'bot' ? { bot: 'helper', send: 'Start' } : {})
    await settle()
    if (kind === 'queued') {
      expect(runs.size).toBe(0)
      await typeAndClear(pane)
    }
    const { chat, clients, calls, releaseSession } = runs.get('run-1')!
    if (kind === 'queued') {
      expect(chat.pendingSettings).toMatchObject({ model: 'retired', fromDefaults: true })
      jest.spyOn(clients[0], 'setConfigOption').mockRejectedValueOnce(new AcpRequestError(-32602, 'Retired'))
      chat.send({ text: 'Start', attachments: [] })
    }
    releaseSession?.()
    await settle()
    expect({ calls, notices: chat.items.filter((item) => item.kind === 'notice').map((item) => item.text) }).toEqual({
      calls: ['newSession:run-1', 'prompt:Start'], notices: ['missing model'],
    })
  })

  test('an explicit pick of the saved model still holds the prompt on refusal', async () => {
    settings.aiTaskAgentDefaults = { claude: { modelId: 'opus', effort: 'automatic' } }
    holdNextSession = true
    const { chat, trigger, client, releaseSession } = await startChat()
    trigger.click()
    press('[data-model-id="opus"]')
    jest.spyOn(client, 'setConfigOption').mockRejectedValueOnce(new AcpRequestError(-32602, 'Denied'))
    chat.send({ text: 'Wait', attachments: [] })
    releaseSession?.()
    await settle()
    expect(client.prompts).toHaveLength(0)
    expect(chat.queue).toMatchObject([{ text: 'Wait', isHeld: true }])
  })

  test('passes a live Codex Ultra choice to a different model before sending', async () => {
    settings.aiTaskDefaultHost = 'codex'
    nextConfigOptions = (agent) => [
      defaultOptionsFor(agent)[0],
      selectOption('effort', 'thought_level', 'low', [{ value: 'low', name: 'Low' }, { value: 'ultra', name: 'Ultra' }]),
    ]
    const { chat, trigger, calls } = await startChat()
    trigger.click()
    press('[data-effort="ultra"]')
    press('[data-model-id="gpt-5.6-terra"]')
    chat.send({ text: 'Go', attachments: [] })
    await settle()
    expect(calls).toEqual(['newSession:run-1', 'setConfig:model=gpt-5.6-terra', 'setConfig:effort=ultra', 'prompt:Go'])
  })

  test('an already missing effort holds a prompt handed off with the pick', async () => {
    const { chat, client } = await startChat()
    chat.setWantedSettings({ model: 'default', thought_level: 'max' })
    chat.send({ text: 'Wait', attachments: [] })
    await settle()
    expect(client.prompts).toHaveLength(0)
    expect(chat.queue).toMatchObject([{ text: 'Wait', isHeld: true }])
  })

  test('clears the unavailable effort warning after choosing a live replacement', async () => {
    holdNextSession = true
    const { trigger, releaseSession } = await startChat()
    trigger.click()
    press('[data-effort="max"]')
    releaseSession?.()
    await settle()
    expect(pickerDialog()?.textContent).toContain('The selected effort is unavailable')
    press('[data-effort="high"]')
    expect(pickerDialog()?.textContent).not.toContain('The selected effort is unavailable')
  })

  test.each([false, true])('an unavailable Max holds the draft until a retry (refresh before pick=%s)', async (refresh) => {
    holdNextSession = true
    const { chat, trigger, client, releaseSession, calls } = await startChat()
    trigger.click()
    press('[data-effort="max"]')
    if (refresh) {
      releaseSession?.()
      await settle()
    }
    press('[data-model-id="opus"]')
    chat.send({ text: 'Keep', attachments: [] })
    if (!refresh) releaseSession?.()
    await settle()
    expect(client.prompts).toHaveLength(0)
    expect(chat.queue).toMatchObject([{ text: 'Keep', isHeld: true }])
    expect(chat.items).toContainEqual(expect.objectContaining({ kind: 'notice', text: 'effortUnavailable' }))
    expect(chat.pendingSettings).toBeUndefined()
    trigger.click()
    press('[data-effort="high"]')
    press('.mod-cta')
    chat.sendQueued()
    await settle()
    expect(calls).toEqual(['newSession:run-1', 'setConfig:model=opus', 'setConfig:thought_level=high', 'prompt:Keep'])
  })

  test('refreshes only the other AI selected by the user and unsubscribes on close', async () => {
    holdNextSession = true
    const fetch = jest.fn(async () => [{ id: 'latest', label: 'Latest Cursor' }])
    catalog = new AiModelCatalog(app, fetch)
    const subscribe = catalog.subscribe.bind(catalog)
    const off = jest.fn()
    jest.spyOn(catalog, 'subscribe').mockImplementation((listener) => {
      const stop = subscribe(listener)
      return () => { stop(); off() }
    })
    const { trigger, releaseSession } = await startChat()
    trigger.click()
    expect(fetch).not.toHaveBeenCalled()
    press('[data-host="cursor"]')
    expect(modelTitles()).toEqual(['Default model'])
    const search = pickerDialog()!.querySelector('input')!
    search.value = 'Latest'
    search.dispatchEvent(new Event('input'))
    await settle()
    expect(fetch.mock.calls).toEqual([['cursor']])
    expect(modelTitles()).toEqual(['Latest Cursor'])
    releaseSession?.()
    await settle()
    expect(modelTitles()).toEqual(['Latest Cursor'])
    expect(search.value).toBe('Latest')
    expect(runs.size).toBe(1)
    trigger.click()
    expect(off).toHaveBeenCalledTimes(1)
  })

  test('refusal leaves the last accepted model and effort in effect after restart', async () => {
    const { chat, client, clients, trigger } = await startChat()
    chat.setWantedSettings({ model: 'opus', thought_level: 'high' })
    await settle()
    jest.spyOn(client, 'setConfigOption').mockRejectedValueOnce(new AcpRequestError(-32602, 'Sonnet denied'))
    trigger.click()
    press('[data-effort="low"]')
    press('[data-model-id="sonnet"]')
    await settle()
    const notices = chat.items.filter((item) => item.kind === 'notice').map((item) => item.text)
    client.die()
    chat.goOn('Continue')
    await settle()
    expect({ notices, restarted: clients[1].configOptions.map((option) => option.currentValue) }).toEqual({
      notices: ['Sonnet denied'], restarted: ['opus', 'high', 'auto'],
    })
  })

  test('does not carry High to Haiku when switching from Opus', async () => {
    const { client, chat, trigger } = await startChat()
    chat.setWantedSettings({ model: 'opus', thought_level: 'high' })
    await settle()
    const set = client.setConfigOption.bind(client)
    client.setConfigOption = async (id, value) => {
      if (value === 'haiku') client.configOptions = client.configOptions.filter((option) => option.category !== 'thought_level')
      await set(id, value)
    }
    trigger.click()
    press('[data-model-id="haiku"]')
    await settle()
    expect(trigger.textContent).toContain('Claude Haiku')
    expect(chat.items.filter((item) => item.kind === 'notice')).toEqual([])
  })

  test('does not send an unsupported effort to another AI chosen before startup', async () => {
    settings.aiTaskDefaultHost = 'codex'
    holdNextSession = true
    nextConfigOptions = (agent) => [
      defaultOptionsFor(agent)[0],
      selectOption('effort', 'thought_level', 'low', [{ value: 'low', name: 'Low' }, { value: 'max', name: 'Max' }]),
      defaultOptionsFor(agent)[2],
    ]
    const { trigger, pane } = await startChat()
    trigger.click()
    press('[data-host="claude"]')
    press('[data-effort="max"]')
    press('[data-model-id="haiku"]')
    await settle()
    expect(runs.has('run-2')).toBe(false)
    await typeAndClear(pane)
    const second = runs.get('run-2')!
    second.chat.send({ text: 'Question', attachments: [] })
    second.releaseSession?.()
    await settle()
    expect(second.calls).toEqual(['newSession:run-2', 'setConfig:model=haiku', 'prompt:Question'])
    expect(second.chat.items.filter((item) => item.kind === 'notice')).toEqual([])
  })

  test('a generic ACP effort list does not enable High on the current Haiku model', async () => {
    const { trigger, calls } = await startChat()
    trigger.click()
    press('[data-model-id="haiku"]')
    await settle()
    trigger.click()
    expect(effortButtons()).toHaveLength(0)
    expect(calls).toEqual(['newSession:run-1', 'setConfig:model=haiku'])
    expect(trigger.textContent).not.toContain('Medium')
  })

  test('an ended chat with no model information shows only its AI', async () => {
    holdNextSession = true
    const { chat, trigger } = await startChat()
    chat.showItems([])
    await settle()
    expect(trigger.textContent).toBe('Claude')
  })

  test('a missing model control does not promise a fallback or send on another model', async () => {
    holdNextSession = true
    nextConfigOptions = () => []
    const { chat, client, releaseSession } = await startChat()
    chat.setWantedSettings({ model: 'opus' })
    chat.send({ text: 'Wait', attachments: [] })
    releaseSession?.()
    await settle()
    expect(client.prompts).toHaveLength(0)
    expect(chat.queue).toMatchObject([{ text: 'Wait', isHeld: true }])
    expect(chat.items).toContainEqual(expect.objectContaining({ kind: 'notice', text: 'modelUnchanged' }))
  })

  test.each([false, true])('a superseded failed request cannot send before the last choice (opening=%s)', async (opening) => {
    holdNextSession = opening
    const { chat, client, trigger, calls, releaseSession } = await startChat()
    let reject!: (error: Error) => void
    const pending = new Promise<void>((_, fail) => { reject = fail })
    jest.spyOn(client, 'setConfigOption').mockReturnValueOnce(pending)
    chat.setWantedSettings({ model: 'sonnet' })
    releaseSession?.()
    await settle()
    trigger.click()
    press('[data-effort="high"]')
    press('[data-model-id="opus"]')
    chat.send({ text: 'Go', attachments: [] })
    reject(new AcpAuthRequiredError('Expired', []))
    await settle()
    expect({ calls, pending: chat.pendingSettings }).toEqual({
      calls: ['newSession:run-1', 'setConfig:model=opus', 'setConfig:thought_level=high', 'prompt:Go'],
      pending: undefined,
    })
    expect(trigger.textContent).toContain('Claude Opus')
  })

  test.each([false, true])('a rejected final choice keeps the draft unsent (opening=%s)', async (opening) => {
    holdNextSession = opening
    const { chat, client, releaseSession } = await startChat()
    jest.spyOn(client, 'setConfigOption').mockRejectedValueOnce(new AcpRequestError(-32602, 'Unavailable'))
    chat.setWantedSettings({ model: 'opus' })
    chat.send({ text: 'Keep', attachments: [] })
    releaseSession?.()
    await settle()
    expect(client.prompts).toHaveLength(0)
    expect(chat.undelivered?.text).toBe('Keep')
    expect(chat.pendingSettings).toBeUndefined()
  })

  test('device storage keeps only the blank tab identity, not attachments or draft contents', async () => {
    const pane = await openView()
    pane.openNew({ project: 'Course.md', draft: {
      text: 'private draft', attachments: [{ kind: 'image', name: 'image.png', mimeType: 'image/png', data: 'AQ==' }],
    } })
    expect(pane.contentEl.querySelector<HTMLTextAreaElement>('.ai-chat__input')!.value).toBe('private draft')
    expect(pane.contentEl.querySelector('.ai-chat__attachment img')).not.toBeNull()
    expect(runs.size).toBe(0)
    await pane.onClose()
    const saved = stored.get('taskchute-plus.right-chat-tabs.v1') as { active: string }
    expect(saved.active).toMatch(/^new:claude:/u)
    expect(JSON.parse(JSON.stringify(saved))).toEqual({
      ids: [saved.active], active: saved.active, blanks: { [saved.active]: { project: 'Course.md' } },
    })
  })

  test('restores an explicit pending model and effort before the first input', async () => {
    const pane = await openView()
    pane.contentEl.querySelector<HTMLButtonElement>('.ai-chat-model-picker__trigger')!.click()
    press('[data-effort="high"]')
    press('[data-model-id="opus"]')
    await pane.onClose()
    pane.unload()
    const again = await openView()
    expect(runs.size).toBe(0)
    holdNextSession = true
    await typeAndClear(again)
    const entry = runs.get('run-1')!
    expect(entry.chat.pendingSettings).toEqual({ model: 'opus', modelSource: 'explicit', thought_level: 'high', effortSource: 'explicit' })
    entry.releaseSession?.()
    await settle()
    expect(entry.calls).toEqual(['newSession:run-1', 'setConfig:model=opus', 'setConfig:thought_level=high'])
  })

  test.each([
    { model: 'opus', modelSource: 'saved', thought_level: 'high', effortSource: 'explicit' },
    { model: 'sonnet', modelSource: 'explicit', thought_level: 'low', effortSource: 'current' },
    { model: 'opus', modelSource: 'task', thought_level: 'high', effortSource: 'saved' },
    { model: '', modelSource: 'explicit' },
  ] as const)('a blank tab restores independent choices %j', async (choice) => {
    settings.aiTaskAgentDefaults = { claude: { modelId: 'haiku', effort: 'automatic' } }
    const pane = await openView()
    pane.openNew({ pick: { settings: choice, newTab: false } })
    await pane.onClose()
    pane.unload()
    const again = await openView()
    expect(made).toBe(0)
    holdNextSession = true
    await typeAndClear(again)
    const entry = runs.get('run-1')!
    expect(entry.chat.pendingSettings).toEqual(choice)
    entry.releaseSession?.()
    await settle()
    expect(entry.clients[0].prompts).toEqual([])
  })

  test.each(['untouched', 'before typing', 'after typing'])('reopens a started but unsent tab with its model choice (%s)', async (when) => {
    settings.aiTaskAgentDefaults = { claude: { modelId: 'sonnet', effort: 'low' } }
    const pane = await openView()
    const pick = () => {
      pane.contentEl.querySelector<HTMLButtonElement>('.ai-chat-model-picker__trigger')!.click()
      press('[data-effort="high"]')
      press('[data-model-id="opus"]')
    }
    if (when === 'before typing') pick()
    await typeAndClear(pane)
    if (when === 'after typing') pick()
    await settle()
    const first = runs.get('run-1')!
    expect(first.clients[0].prompts).toEqual([])
    await pane.onClose()
    pane.unload()
    app = makeApp()
    first.record.status = 'interrupted'
    first.record.sessionId = first.chat.sessionId
    first.record.origin = undefined
    settings.aiTaskAgentDefaults = { claude: { modelId: 'opus', effort: 'medium' } }
    const again = await openView()
    expect(made).toBe(1)
    holdNextSession = true
    await typeAndClear(again)
    expect(made).toBe(2)
    const next = runs.get('run-2')!
    expect(next.chat.pendingSettings).toEqual(when === 'untouched'
      ? { model: 'opus', modelSource: 'saved', thought_level: 'medium', effortSource: 'saved', fromDefaults: true }
      : { model: 'opus', modelSource: 'explicit', thought_level: 'high', effortSource: 'explicit' })
    next.releaseSession?.()
    await settle()
    expect(next.clients[0].prompts).toEqual([])
  })

  test('switching to an existing empty tab carries the draft just once', async () => {
    const pane = await openView()
    pane.openNew({})
    pane.openNew({ host: 'codex', pick: { settings: {}, newTab: true } })
    const input = pane.contentEl.querySelector<HTMLTextAreaElement>('.ai-chat__input')!
    input.value = 'move me'
    input.dispatchEvent(new Event('input'))
    await settle()
    pane.contentEl.querySelector<HTMLButtonElement>('.ai-chat-model-picker__trigger')!.click()
    press('[data-host="claude"]')
    press('[data-model-id="opus"]')
    await settle()
    const next = pane.contentEl.querySelector<HTMLTextAreaElement>('.ai-chat__input')!
    expect(next.value).toBe('move me')
    expect(runs.size).toBe(1)
    next.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    await settle()
    expect([...runs.keys()]).toEqual(['run-2'])
    expect(runs.get('run-2')?.calls).toEqual(['newSession:run-2', 'setConfig:model=opus', 'prompt:move me'])
  })

  test('applies a model and effort picked before typing to the first send without starting on selection', async () => {
    const pane = await openView()
    pane.contentEl.querySelector<HTMLButtonElement>('.ai-chat-model-picker__trigger')!.click()
    effortButtons().find((button) => button.dataset['effort'] === 'high')!.click()
    pickerDialog()!.querySelector<HTMLButtonElement>('[data-model-id="opus"]')!.click()
    expect(runs.size).toBe(0)
    const input = pane.contentEl.querySelector<HTMLTextAreaElement>('.ai-chat__input')!
    input.value = 'Hello'
    input.dispatchEvent(new Event('input'))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    await settle()
    expect(runs.size).toBe(1)
    expect(runs.get('run-1')?.calls).toEqual([
      'newSession:run-1', 'setConfig:model=opus', 'setConfig:thought_level=high', 'prompt:Hello',
    ])
  })

  test('holds model, effort, and user message chosen while opening and applies model settings before the first prompt', async () => {
    holdNextSession = true
    const pane = await openView()
    pane.openNew({})
    await settle()
    expect(runs.size).toBe(0)
    await typeAndClear(pane)

    const entry = runs.get('run-1')!
    expect(entry.chat.phase.kind).toBe('opening')

    // Open picker while ACP session is still starting (before configOptions arrive)
    pane.contentEl.querySelector<HTMLButtonElement>('.ai-chat-model-picker__trigger')?.click()
    const highBtn = effortButtons().find((btn) => btn.dataset['effort'] === 'high')
    highBtn?.click()
    const opusRow = pickerDialog()?.querySelector<HTMLButtonElement>('.ai-chat-model-picker__model[data-model-id="opus"]')
    opusRow?.click()

    // Send first user message while still opening
    const input = pane.contentEl.querySelector<HTMLTextAreaElement>('.ai-chat__input')!
    input.value = 'Hello Opus'
    input.dispatchEvent(new Event('input'))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await settle()

    expect(entry.calls).toEqual([])

    // Finish ACP startup: model and thought_level must be configured BEFORE prompt is sent
    entry.releaseSession?.()
    await settle()

    expect(entry.calls).toEqual([
      'newSession:run-1',
      'setConfig:model=opus',
      'setConfig:thought_level=high',
      'prompt:Hello Opus',
    ])

    expect(entry.clients[0].configOptions.map((option) => option.currentValue)).toEqual(['opus', 'high', 'auto'])
    entry.clients[0]?.say('Reply from Opus')
    entry.clients[0]?.finish()
    await settle()

    const replies = Array.from(pane.contentEl.querySelectorAll('.ai-chat__reply'), (el) => el.textContent)
    expect(replies).toEqual(['Reply from Opus'])
  })

  test('uses the last pick even when the previous model request is still in flight', async () => {
    settings.aiTaskAgentDefaults = { claude: { modelId: 'sonnet', effort: 'low' } }
    holdNextSession = true
    const pane = await openView()
    pane.openNew({})
    await settle()
    expect(runs.size).toBe(0)
    await typeAndClear(pane)
    const entry = runs.get('run-1')!
    const client = entry.clients[0]
    let release!: () => void
    const pending = new Promise<void>((resolve) => { release = resolve })
    const set = client.setConfigOption.bind(client)
    client.setConfigOption = async (id, value) => {
      if (value === 'sonnet') await pending
      await set(id, value)
    }
    entry.releaseSession?.()
    await settle()
    pane.contentEl.querySelector<HTMLButtonElement>('.ai-chat-model-picker__trigger')?.click()
    effortButtons().find((button) => button.dataset['effort'] === 'high')?.click()
    pickerDialog()?.querySelector<HTMLButtonElement>('[data-model-id="opus"]')?.click()
    entry.chat.send({ text: 'Go', attachments: [] })
    await settle()
    expect(client.prompts).toHaveLength(0)
    release()
    await settle()
    expect(entry.calls).toEqual([
      'newSession:run-1', 'setConfig:model=sonnet', 'setConfig:model=opus', 'setConfig:thought_level=high', 'prompt:Go',
    ])
  })

  test('starts a new untied chat with settings.aiTaskDefaultHost and settings.aiTaskAgentDefaults', async () => {
    settings = {
      aiTaskEnabledHosts: ['claude', 'codex', 'antigravity'],
      aiTaskDefaultHost: 'antigravity',
      aiTaskAgentDefaults: {
        antigravity: { modelId: 'gemini-4-carbon', effort: 'high' },
      },
    }

    const pane = await openView()
    pane.openNew({})
    await settle()
    expect(runs.size).toBe(0)
    const before = pane.contentEl.querySelector<HTMLElement>('.ai-chat-model-picker__trigger')
    expect(before?.getAttribute('aria-label')).toBe('Antigravity · Gemini 4 Carbon · High')
    expect(before?.textContent).toBe('Gemini 4 Carbon · High')
    await typeAndClear(pane)

    const entry = runs.get('run-1')!
    expect(entry.record.host).toBe('antigravity')
    expect(entry.calls).toEqual([
      'newSession:run-1',
      'setConfig:model=gemini-4-carbon',
      'setConfig:thought_level=high',
    ])

    const trigger = pane.contentEl.querySelector<HTMLElement>('.ai-chat-model-picker__trigger')
    expect(trigger?.getAttribute('aria-label')).toBe('Antigravity · Gemini 4 Carbon · High')
    expect(trigger?.textContent).toBe('Gemini 4 Carbon · High')
  })

  test('cancels with Escape and applies an effort-only change before a message sent immediately', async () => {
    const pane = await openView()
    pane.openNew({})
    await settle()
    expect(runs.size).toBe(0)
    await typeAndClear(pane)
    const trigger = pane.contentEl.querySelector<HTMLButtonElement>('.ai-chat-model-picker__trigger')!
    trigger.click()
    const search = pickerDialog()!.querySelector('input')!
    expect(document.activeElement).toBe(search)
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    expect(document.activeElement?.getAttribute('data-model-id')).toBe('default')
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(pickerDialog()).toBeNull()
    expect(document.activeElement).toBe(trigger)

    trigger.click()
    const entry = runs.get('run-1')!
    const client = entry.clients[0]
    const set = client.setConfigOption.bind(client)
    let release!: () => void
    const pending = new Promise<void>((resolve) => { release = resolve })
    client.setConfigOption = async (id, value) => {
      await pending
      await set(id, value)
    }
    effortButtons().find((button) => button.dataset['effort'] === 'high')?.click()
    pickerDialog()?.querySelector<HTMLButtonElement>('.mod-cta')?.click()
    entry.chat.send({ text: 'Next', attachments: [] })
    await settle()
    expect(client.prompts).toHaveLength(0)
    release()
    await settle()
    expect(entry.calls).toEqual(['newSession:run-1', 'setConfig:thought_level=high', 'prompt:Next'])
  })

  test('switches the current unstarted chat and preserves the draft when another AI is picked before sending', async () => {
    const pane = await openView()
    pane.openNew({})
    await settle()
    expect(runs.size).toBe(0)
    await typeAndClear(pane)

    const input = pane.contentEl.querySelector<HTMLTextAreaElement>('.ai-chat__input')!
    input.value = 'Keep this draft across AI switch'
    input.dispatchEvent(new Event('input'))

    pane.contentEl.querySelector<HTMLButtonElement>('.ai-chat-model-picker__trigger')?.click()
    pickerDialog()?.querySelector<HTMLButtonElement>('.ai-chat-model-picker__host[data-host="codex"]')?.click()
    effortButtons().find((btn) => btn.dataset['effort'] === 'high')?.click()
    pickerDialog()?.querySelector<HTMLButtonElement>('.ai-chat-model-picker__model[data-model-id="gpt-5.6-terra"]')?.click()
    await settle()

    const switchedInput = pane.contentEl.querySelector<HTMLTextAreaElement>('.ai-chat__input')!
    expect(switchedInput.value).toBe('Keep this draft across AI switch')
    switchedInput.dispatchEvent(new Event('input'))
    await settle()
    // Old empty run-1 was stopped and replaced by run-2 on codex
    expect(Array.from(runs.keys())).toEqual(['run-2'])
    const switched = runs.get('run-2')!
    expect(switched.record.host).toBe('codex')
    expect(switched.calls).toEqual([
      'newSession:run-2',
      'setConfig:model=gpt-5.6-terra',
      'setConfig:thought_level=high',
    ])

    const nextInput = pane.contentEl.querySelector<HTMLTextAreaElement>('.ai-chat__input')!
    expect(nextInput.value).toBe('Keep this draft across AI switch')
    expect(nextInput.placeholder).toBe('Message Codex')
  })

  test('keeps a started conversation alive and opens a new tab with the picked AI, model, and effort, while same-AI changes apply in place', async () => {
    const pane = await openView()
    pane.openNew({})
    await settle()
    expect(runs.size).toBe(0)
    await typeAndClear(pane)

    const firstRun = runs.get('run-1')!
    const input = pane.contentEl.querySelector<HTMLTextAreaElement>('.ai-chat__input')!
    input.value = 'First message to Claude'
    input.dispatchEvent(new Event('input'))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await settle()
    firstRun.clients[0]?.say('Answer from Claude')
    firstRun.clients[0]?.finish()
    await settle()

    // Same-AI model change applies in place without opening a new tab
    pane.contentEl.querySelector<HTMLButtonElement>('.ai-chat-model-picker__trigger')?.click()
    pickerDialog()?.querySelector<HTMLButtonElement>('.ai-chat-model-picker__model[data-model-id="opus"]')?.click()
    await settle()

    expect(Array.from(runs.keys())).toEqual(['run-1'])
    expect(firstRun.calls).toContain('setConfig:model=opus')

    // Picking a different AI on a started conversation keeps run-1 alive and opens a new tab
    input.value = 'Draft for Claude'
    input.dispatchEvent(new Event('input'))
    pane.contentEl.querySelector<HTMLButtonElement>('.ai-chat-model-picker__trigger')?.click()
    pickerDialog()?.querySelector<HTMLButtonElement>('.ai-chat-model-picker__host[data-host="codex"]')?.click()
    effortButtons().find((btn) => btn.dataset['effort'] === 'low')?.click()
    pickerDialog()?.querySelector<HTMLButtonElement>('.ai-chat-model-picker__model[data-model-id="gpt-5.6-luna"]')?.click()
    await settle()

    expect(Array.from(runs.keys())).toEqual(['run-1'])
    await typeAndClear(pane)
    expect(Array.from(runs.keys())).toEqual(['run-1', 'run-2'])
    expect(firstRun.record.status).toBe('running')
    expect(firstRun.clients[0]?.stopped).toBe(false)

    const secondRun = runs.get('run-2')!
    expect(secondRun.record.host).toBe('codex')
    expect(secondRun.calls).toEqual([
      'newSession:run-2',
      'setConfig:model=gpt-5.6-luna',
      'setConfig:thought_level=low',
    ])

    const tabNames = Array.from(
      pane.contentEl.querySelectorAll('.ai-chat__open-tab-name'),
      (el) => el.textContent ?? '',
    )
    expect(tabNames).toEqual(['First message to Claude', 'New chat'])
    expect(pane.contentEl.querySelector<HTMLTextAreaElement>('.ai-chat__input')?.value).toBe('')
    pane.contentEl.querySelector<HTMLButtonElement>('[data-tab="run-1"] [role="tab"]')?.click()
    await settle()
    expect(pane.contentEl.querySelector<HTMLTextAreaElement>('.ai-chat__input')?.value).toBe('Draft for Claude')
  })

  test.each([
    ['claude', 'Claude', 'opus', 'Claude Opus'],
    ['codex', 'Codex', 'gpt-5.6-luna', 'GPT-5.6 Luna'],
  ] as const)('the %s trigger keeps the agent in its accessible name without repeating it before the model', async (host, agent, id, model) => {
    settings.aiTaskDefaultHost = host
    const { trigger } = await startChat()
    trigger.click()
    press('[data-effort="high"]')
    press(`[data-model-id="${id}"]`)
    await settle()
    expect(trigger.textContent).toBe(`${model} · High`)
    expect(trigger.getAttribute('aria-label')).toBe(`${agent} · ${model} · High`)
  })
})
