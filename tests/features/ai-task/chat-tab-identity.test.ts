import { Notice, Setting, SettingGroup } from 'obsidian'
import { ACTIONS, type Step } from './chatTabs/chatTabsActions'
import { run } from './chatTabs/chatTabsRules'
import { AgentProcess, BOT, COURSE, World } from './chatTabs/chatTabsWorld'
import { chatThreadStoreOf } from '@/features/ai-task/chat/ChatThreadStore'
import { OpenChatTabs } from '@/features/ai-task/chat/openChatTabs'
import { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import { ChatView } from '@/features/ai-task/ui/chat/ChatView'
import { aiTaskSection } from '@/settings/sections/pro/aiTask'
import { AiTaskToggleGuard } from '@/settings/services/aiTaskLifecycle'
import type { SectionContext } from '@/settings/types'
import { findByName } from '@tests/settings/definitionHelpers'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('./chatTabs/fakeObsidian')>('./chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')),
)
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual<typeof import('./chatTabs/fakeShells')>('./chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual<typeof import('./chatTabs/fakeShells')>('./chatTabs/fakeShells').FakeFitAddon }))

beforeAll(() => {
  jest.useFakeTimers()
})

afterEach(() => {
  jest.restoreAllMocks()
})

test.each<{ steps: Step[] }>([
  { steps: ['new', 'write'] },
  { steps: ['middle', 'new', 'write'] },
  { steps: ['new', 'middle', 'new', 'write', 'pane:other', 'write'] },
  { steps: ['row:a', 'new', 'write', 'write'] },
  { steps: ['bot', 'write'] },
  { steps: ['new:course', 'write'] },
])('first write stays in the requested chat: $steps', async ({ steps }) => {
  const { did, broken } = await run(steps)
  expect(did).toEqual(steps)
  expect(broken).toEqual([])
})

const write = ACTIONS.write

describe('reopening sidebar inputs', () => {
  let world: World

  beforeEach(async () => {
    world = new World()
    world.openPane()
    await world.pass(400)
  })

  afterEach(() => {
    while (world.panes.length) world.closePane()
  })

  test.each([
    { beforeId: true, reject: true, type: true, origin: { project: COURSE } },
    { beforeId: false, reject: true, type: false, origin: { project: COURSE } },
    { beforeId: false, reject: false, type: false, origin: { bot: BOT } },
    { beforeId: false, reject: true, type: true, origin: { bot: BOT } },
  ])('a first send after reload starts fresh %j', async ({ beforeId, reject, type, origin }) => {
    if (beforeId) jest.spyOn(AgentProcess.prototype, 'newSession').mockImplementationOnce(() => new Promise<string>(() => {}))
    const resume = jest.spyOn(AgentProcess.prototype, 'resumeSession')
    if (reject) resume.mockRejectedValueOnce(new Error('No saved conversation'))
    const first = world.pane!
    first.view.openNew(origin)
    await world.pass(400)
    const { wrote } = write(world, first)!
    await world.pass(400)
    expect(world.processes).toHaveLength(1)
    expect(world.manager!.getRuns()[0].sessionId === undefined).toBe(beforeId)
    expect(world.processes[0].sent).toEqual([])
    world.reload()
    await world.pass(400)
    const again = world.pane!
    expect(world.processes).toHaveLength(1)
    // What was being written is still there. Nothing was sent, so its AI starts anew.
    expect(again.input?.value).toBe(wrote)
    if (type) {
      expect(write(world, again)).not.toBeNull()
      await world.pass(400)
      expect(world.processes).toHaveLength(2)
      expect(world.processes[1].sent).toEqual([])
    }
    again.input!.value = 'first send'
    expect(ACTIONS.send(world, again)).not.toBeNull()
    await world.pass(400)
    expect(world.processes.flatMap((process) => process.messages)).toEqual(['first send'])
    expect(resume).not.toHaveBeenCalled()
    expect(world.processes).toHaveLength(2)
    expect(world.processes[1].isNew).toBe(true)
    expect(world.manager!.getRun(again.shown)?.origin).toMatchObject(origin)
  })

  async function choose(host?: 'claude' | 'codex'): Promise<void> {
    world.pane!.find('.ai-chat-model-picker__trigger')!.click()
    const press = (selector: string) => document.querySelector<HTMLElement>('.ai-chat-model-picker ' + selector)!.click()
    if (host) {
      press('[data-host="' + host + '"]')
      press('.mod-cta')
    } else {
      press('[data-effort="high"]')
      press('[data-model-id="opus"]')
    }
    await world.pass(400)
  }

  async function attach(): Promise<void> {
    const file = { name: 'draft.png', type: 'image/png', size: 1, arrayBuffer: () => Promise.resolve(new Uint8Array([1]).buffer) }
    world.pane!.input!.dispatchEvent(Object.assign(new Event('paste'), { clipboardData: { files: [file] } }))
    await world.pass(400)
  }

  function offerModels(): void {
    const start = AgentProcess.prototype.newSession
    jest.spyOn(AgentProcess.prototype, 'newSession').mockImplementation(function (this: AgentProcess) {
      this.configOptions = [
        { type: 'select', name: 'Model', category: 'model', id: 'model', currentValue: 'sonnet', options: [{ name: 'Sonnet', value: 'sonnet' }, { name: 'Opus', value: 'opus' }] },
        { type: 'select', name: 'Effort', category: 'thought_level', id: 'thought_level', currentValue: 'low', options: [{ name: 'Low', value: 'low' }, { name: 'High', value: 'high' }] },
      ]
      return start.call(this)
    })
  }

  async function disableClaude(): Promise<void> {
    const view = world.pane!.view
    const settings = view['host'].settings()
    const saveSettings = jest.fn<Promise<void>, []>().mockResolvedValue(undefined)
    const plugin = { app: view.app, settings, aiTaskManager: world.manager, saveSettings } as unknown as SectionContext['plugin']
    const items = aiTaskSection(new AiTaskToggleGuard()).items({ app: view.app, plugin, update: jest.fn(), refreshDomState: jest.fn() })
    const row = findByName(items, 'Enabled AI agents')
    if (!row?.render) throw new Error('Missing agent switches')
    const root = document.body.createDiv()
    const dispose = row.render(new Setting(root), new SettingGroup(root))
    const toggle = root.querySelector<HTMLInputElement>('[data-ai-host-toggle="claude"] input[type="checkbox"]')!
    expect(toggle.disabled).toBe(false)
    expect(toggle.checked).toBe(true)
    toggle.click()
    await world.pass(400)
    dispose?.()
    root.remove()
    expect(saveSettings).toHaveBeenCalledTimes(1)
    expect(settings).toMatchObject({ aiTaskEnabled: true, aiTaskEnabledHosts: ['codex'], aiTaskDefaultHost: 'codex' })
  }

  test.each(['typing', 'sending an image'])('a disabled agent cannot start when %s in an open tab', async (action) => {
    const pane = world.pane!
    expect(ACTIONS.new(world, pane)).not.toBeNull()
    await world.pass(400)
    const id = pane.shown
    const start = jest.spyOn(world.manager!, 'startAgentSession')
    await disableClaude()
    jest.mocked(Notice).mockClear()
    await attach()
    if (action === 'sending an image') {
      pane.input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      await world.pass(400)
      expect(pane.el.querySelectorAll('.ai-chat__attachment img')).toHaveLength(1)
      expect(start).not.toHaveBeenCalled()
      expect(Notice).toHaveBeenCalledTimes(1)
    }
    for (const value of ['user', 'user-message']) {
      pane.input!.value = value
      pane.input!.dispatchEvent(new Event('input'))
      await world.pass(400)
    }
    expect(start).not.toHaveBeenCalled()
    expect(Notice).toHaveBeenCalledTimes(1)
    expect(Notice).toHaveBeenCalledWith('This AI is turned off. Choose an enabled AI.')
    expect(ACTIONS.send(world, pane)).not.toBeNull()
    await world.pass(400)
    expect(Notice).toHaveBeenCalledTimes(2)
    expect(pane.shown).toBe(id)
    expect(pane.input?.value).toBe('user-message')
    expect(pane.el.querySelectorAll('.ai-chat__attachment img')).toHaveLength(1)
    expect(start).not.toHaveBeenCalled()
    expect(world.processes).toHaveLength(0)
    await choose('codex')
    expect(start).not.toHaveBeenCalled()
    expect(world.processes).toHaveLength(0)
    expect(pane.input?.value).toBe('user-message')
    expect(pane.el.querySelectorAll('.ai-chat__attachment img')).toHaveLength(1)
    expect(ACTIONS.send(world, pane)).not.toBeNull()
    await world.pass(400)
    expect(start).toHaveBeenCalledTimes(1)
    expect(world.processes.map(({ host, messages }) => [host, messages])).toEqual([['codex', ['user-message']]])
    expect(world.processes[0].prompts[0].filter((block) => block.type === 'image')).toEqual([
      expect.objectContaining({ data: 'AQ==', mimeType: 'image/png' }),
    ])
    expect(pane.input?.value).toBe('')
    expect(pane.el.querySelectorAll('.ai-chat__composer .ai-chat__attachment img')).toHaveLength(0)
    expect(pane.el.querySelectorAll('.ai-chat__messages .ai-chat__attachment img')).toHaveLength(1)
  })

  test('a disabled agent already running keeps its session', async () => {
    const pane = world.pane!
    pane.input!.value = 'existing'
    pane.input!.dispatchEvent(new Event('input'))
    await world.pass(400)
    const id = pane.shown
    expect(world.processes.map(({ host }) => host)).toEqual(['claude'])
    await disableClaude()
    expect(ACTIONS.send(world, pane)).not.toBeNull()
    await world.pass(400)
    expect(pane.shown).toBe(id)
    expect(world.processes.map(({ host, messages }) => [host, messages])).toEqual([['claude', ['existing']]])
  })

  test('turning AI back on keeps a disabled recipient until the person redirects the draft', async () => {
    offerModels()
    const pane = world.pane!
    const text = write(world, pane)!.wrote
    await world.pass(400)
    await choose()
    await attach()
    await disableClaude()
    expect(world.processes[0].isAlive).toBe(true)
    world.turnOff()
    await world.turnOn()
    await world.pass(400)

    const checkDraft = (host: string) => {
      expect(pane.view['conversation']?.host).toBe(host)
      expect(pane.input?.value).toBe(text)
      expect(pane.el.querySelectorAll('.ai-chat__composer img')).toHaveLength(1)
      expect(world.processes.map(({ host, prompts }) => [host, prompts])).toEqual([['claude', []]])
    }
    checkDraft('claude')
    const restored = new OpenChatTabs(pane.view.app)
    expect(restored.blank(restored.active)?.selection).toMatchObject({ model: 'opus', thought_level: 'high' })
    jest.mocked(Notice).mockClear()
    expect(ACTIONS.send(world, pane)).not.toBeNull()
    await world.pass(400)
    expect(Notice).toHaveBeenCalledWith('This AI is turned off. Choose an enabled AI.')
    checkDraft('claude')

    await choose('codex')
    checkDraft('codex')
    expect(ACTIONS.send(world, pane)).not.toBeNull()
    await world.pass(400)
    expect(world.processes.map(({ host, prompts }) => [host, prompts])).toEqual([
      ['claude', []],
      ['codex', [[{ type: 'text', text }, { type: 'image', data: 'AQ==', mimeType: 'image/png' }]]],
    ])
    expect(pane.input?.value).toBe('')
    expect(pane.el.querySelectorAll('.ai-chat__composer img')).toHaveLength(0)
  })

  test.each(['empty', 'text', 'image', 'reopened'])('first input in a separate AI tab keeps the %s tab and its model', async (content) => {
    offerModels()
    let pane = world.pane!
    const stop = jest.spyOn(world.manager!, 'stopRun')
    const type = async (value: string) => {
      pane.input!.value = value
      pane.input!.dispatchEvent(new Event('input'))
      await world.pass(400)
    }
    const send = async () => {
      expect(ACTIONS.send(world, pane)).not.toBeNull()
      await world.pass(400)
      for (const process of world.processes) process.reply()
      await world.pass(400)
    }
    await type('C-original')
    await send()
    const c = pane.shown
    expect(ACTIONS.new(world, pane)).not.toBeNull()
    await world.pass(400)
    await type('work')
    await choose()
    if (content !== 'text') await type('')
    if (content === 'image') await attach()
    const a = pane.shown
    const agent = world.processes[1]
    const session = agent.session!.id
    const model = () => agent.configOptions.filter(({ category }) => category !== 'mode').map(({ currentValue }) => currentValue)
    expect(model()).toEqual(['opus', 'high'])
    pane.tabs.find((tab) => tab.id === c)!.button!.click()
    await world.pass(400)
    await choose('codex')
    expect(world.processes).toHaveLength(2)
    expect(pane.tabs.map(({ id }) => id)).toEqual([c, a, pane.shown])
    if (content === 'reopened') {
      const selected = pane.shown
      world.closePane()
      await world.pass(400)
      world.openPane()
      await world.pass(400)
      pane = world.pane!
      expect(pane.shown).toBe(selected)
      expect(pane.tabs.map(({ id }) => id)).toEqual([c, a, selected])
      expect(stop).not.toHaveBeenCalled()
      expect(world.processes).toHaveLength(2)
    }
    await type('B')
    const b = pane.shown
    expect(stop).not.toHaveBeenCalled()
    expect(pane.tabs.map(({ id }) => id)).toEqual([c, a, b])
    expect(world.processes.map(({ messages }) => messages)).toEqual([['C-original'], [], []])
    await send()
    pane.tabs.find((tab) => tab.id === a)!.button!.click()
    await world.pass(400)
    expect(pane.shown).toBe(a)
    expect(world.manager!.getRun(a)?.sessionId).toBe(session)
    expect(agent.isAlive).toBe(true)
    expect(pane.find('.ai-chat-model-picker__trigger')?.textContent).toContain('Opus · High')
    expect(pane.input?.value).toBe(content === 'text' ? 'work' : '')
    expect(pane.el.querySelectorAll('.ai-chat__attachment img')).toHaveLength(content === 'image' ? 1 : 0)
    await type('A-return')
    await send()
    expect(stop).not.toHaveBeenCalled()
    expect(model()).toEqual(['opus', 'high'])
    expect(world.processes.map(({ host, messages }) => [host, messages])).toEqual([
      ['claude', ['C-original']], ['claude', ['A-return']], ['codex', ['B']],
    ])
    expect(agent.prompts[0].filter((block) => block.type === 'image')).toHaveLength(content === 'image' ? 1 : 0)
  })

  test.each(['close and add', 'switch back', 'refused model'])('a reopened unsent chat starts fresh after reload: %s', async (route) => {
    const resume = jest.spyOn(AgentProcess.prototype, 'resumeSession').mockRejectedValue(new Error('No saved conversation'))
    offerModels()
    const pane = world.pane!
    const origin = route === 'switch back' ? { bot: BOT } : { project: COURSE }
    pane.view.openNew(origin)
    const { wrote } = write(world, pane)!
    await world.pass(400)
    await choose()
    const run = pane.shown
    if (route === 'switch back') {
      await choose('codex')
      await choose('claude')
    } else {
      pane.input!.value = ''
      pane.input!.dispatchEvent(new Event('input'))
      pane.tabs.find((tab) => tab.id === run)!.close!.click()
      await world.pass(400)
      pane.view.openNew(origin)
      await world.pass(400)
    }
    expect(pane.shown).toBe(run)
    expect(world.processes[0].isAlive).toBe(true)
    world.reload()
    await world.pass(400)
    expect(world.processes).toHaveLength(1)
    expect(world.processes[0].sent).toEqual([])
    if (route === 'refused model') jest.spyOn(AgentProcess.prototype, 'setConfigOption').mockRejectedValue(new Error('Not available'))
    const again = world.pane!
    expect(again.input?.value).toBe(route === 'switch back' ? wrote : '')
    again.input!.value = 'first'
    expect(ACTIONS.send(world, again)).not.toBeNull()
    await world.pass(400)
    expect(resume).not.toHaveBeenCalled()
    expect(world.processes).toHaveLength(2)
    const next = world.processes[1]
    expect(next.isNew).toBe(true)
    expect(world.manager!.getRun(again.shown)?.origin).toMatchObject(origin)
    if (route === 'refused model') {
      expect(next.sent).toEqual([])
      expect(world.manager!.getConversation(again.shown)?.queue.map(({ text }) => text)).toEqual(['first'])
    } else {
      expect(next.configOptions.filter(({ category }) => category !== 'mode').map(({ currentValue }) => currentValue)).toEqual(['opus', 'high'])
      expect(next.messages).toEqual(['first'])
      expect(next.sent[0]).toContain(origin.bot ? 'You are a coach.' : 'Be brief.')
    }
  })

  test('turning AI back on returns the draft and attachment once to their own tab', async () => {
    const pane = world.pane!
    const text = write(world, pane)!.wrote
    await world.pass(400)
    await attach()
    pane.view.openNew({ project: COURSE, pick: { settings: {}, newTab: true } })
    await world.pass(400)
    world.turnOff()
    await world.turnOn()
    await world.pass(400)
    const project = pane.shown
    const check = (expected: string, images: number) => {
      expect(pane.input?.value).toBe(expected)
      expect(pane.el.querySelectorAll('.ai-chat__attachment img')).toHaveLength(images)
    }
    check('', 0)
    for (const id of [pane.tabs.find((tab) => tab.id !== project)!.id, project]) {
      pane.tabs.find((tab) => tab.id === id)!.button!.click()
      await world.pass(400)
      if (id === project) check('', 0)
      else check(text, 1)
    }
    expect(world.processes.map(({ stopped, sent }) => [stopped, sent])).toEqual([[true, []]])
  })

  test('a draft is selectable while the restored history tab waits for its messages', async () => {
    const pane = world.pane!
    world.canRead = true
    ACTIONS.narrow(world, pane)
    const text = write(world, pane)!.wrote
    await world.pass(400)
    await attach()
    expect(ACTIONS['row:a'](world, pane)).not.toBeNull()
    await world.pass(400)
    expect(pane.shown).toBe('claude:past-a')
    const saved = () => new OpenChatTabs(pane.view.app)
    const before = saved()
    expect(before.active).toBe(pane.shown)
    world.turnOff()

    let release!: () => void
    const waiting = new Promise<void>((resolve) => { release = resolve })
    const read = AiTaskManager.prototype.readPastChat
    const history = jest.spyOn(AiTaskManager.prototype, 'readPastChat').mockImplementationOnce(async function (this: AiTaskManager, item) {
      await waiting
      return read.call(this, item)
    })
    await world.turnOn()
    await world.pass(400)
    expect(history).toHaveBeenCalledWith(expect.objectContaining({ id: 'past-a' }))
    expect(saved().ids).toEqual(before.ids)
    expect(saved().active).toBe(before.active)
    expect(pane.tabs.map(({ id }) => id)).toEqual([expect.stringMatching(/^new:claude:/), before.active])
    const draft = pane.tabs[0]
    draft.button!.click()
    await world.pass(400)
    const checkDraft = () => {
      expect(pane.shown).toBe(draft.id)
      expect(saved().active).toBe(draft.id)
      expect(pane.input?.value).toBe(text)
      expect(pane.el.querySelectorAll('.ai-chat__composer img')).toHaveLength(1)
      expect(world.processes.map(({ prompts }) => prompts)).toEqual([[]])
    }
    checkDraft()
    release()
    await world.pass(400)
    checkDraft()
    expect(ACTIONS.send(world, pane)).not.toBeNull()
    await world.pass(400)
    expect(world.processes.map(({ host, prompts }) => [host, prompts])).toEqual([
      ['claude', []],
      ['claude', [[{ type: 'text', text }, { type: 'image', data: 'AQ==', mimeType: 'image/png' }]]],
    ])
    expect(world.processes[1].isNew).toBe(true)
    expect(saved().active).toBe('claude:' + world.processes[1].session!.id)
  })

  test.each(['before input', 'after input and reload'])('a renamed project supplies the first instructions: %s', async (when) => {
    const vault = world.pane!.view.app.vault
    world.closePane()
    let rename: ((file: { path: string }, oldPath: string) => void) | undefined
    Object.assign(vault, { on: (event: string, callback: typeof rename) => {
      if (event === 'rename') rename = callback
      return {}
    } })
    world.openPane()
    await world.pass(400)
    const moved = 'Projects/Moved.md'
    const pane = world.pane!
    pane.view.openNew({ project: COURSE })
    if (when === 'after input and reload') {
      expect(write(world, pane)).not.toBeNull()
      await world.pass(400)
    }
    rename?.({ path: moved }, COURSE)
    if (when === 'after input and reload') {
      world.reload()
      await world.pass(400)
    }
    const again = world.pane!
    const manager = world.manager!
    const read = manager.readInstructions.bind(manager)
    jest.spyOn(manager, 'readInstructions').mockImplementation((run) => run.origin?.project === moved ? read(run) : Promise.resolve(undefined))
    const before = when === 'before input' ? 0 : 1
    expect(world.processes).toHaveLength(before)
    again.input!.value = 'question'
    expect(ACTIONS.send(world, again)).not.toBeNull()
    await world.pass(400)
    expect(world.processes).toHaveLength(before + 1)
    expect(world.processes[before].messages).toEqual(['question'])
    expect(world.processes[before].sent[0]).toContain('Be brief.')
    expect(manager.getRun(again.shown)?.origin?.project).toBe(moved)
  })

  test.each(['closed', 'closed with image', 'off', 'off with draft'].flatMap((route) =>
    [false, true].map((reused) => ({ route, reused }))))('a project renamed while $route keeps its first message (old path reused=$reused)', async ({ route, reused }) => {
    const pane = world.pane!
    const app = pane.view.app
    const moved = 'Projects/Moved.md'
    pane.view.openNew({ project: COURSE })
    await world.pass(400)
    const text = route === 'off with draft' ? write(world, pane)!.wrote : 'question'
    const hasImage = route === 'off with draft' || route === 'closed with image'
    if (hasImage) await attach()
    const started = world.processes.length
    if (route.startsWith('closed')) world.closePane()
    else world.turnOff()
    await world.pass(400)
    const saved = new OpenChatTabs(app)
    expect(saved.blank(saved.active)?.project).toBe(COURSE)
    const threads = world.manager?.getChatThreads() ?? chatThreadStoreOf(app)
    threads.rename(COURSE, moved)
    ChatView.renameRightTabs(app, COURSE, moved)
    if (route.startsWith('closed')) world.openPane()
    else await world.turnOn()
    await world.pass(400)
    const again = world.pane!
    expect(world.processes).toHaveLength(started)
    expect(again.input?.value).toBe(started ? text : '')
    expect(again.el.querySelectorAll('.ai-chat__attachment img')).toHaveLength(hasImage ? 1 : 0)
    const manager = world.manager!
    jest.spyOn(manager['deps'].chatOriginProvider!, 'getInstructions').mockImplementation(async (path) => {
      if (path === moved) return { projectName: 'Moved', text: 'Be brief.', notePath: moved }
      return reused && path === COURSE ? { projectName: 'Other', text: 'OTHER ONLY', notePath: COURSE } : null
    })
    if (!hasImage) await attach()
    again.input!.value = text
    expect(world.processes.flatMap((agent) => agent.prompts)).toEqual([])
    expect(ACTIONS.send(world, again)).not.toBeNull()
    await world.pass(400)
    expect(world.processes).toHaveLength(started + 1)
    const agent = world.processes[started]
    expect(world.processes.flatMap((each) => each.prompts)).toEqual([[
      { type: 'text', text }, expect.objectContaining({ type: 'image', data: 'AQ==' }),
      expect.objectContaining({ text: expect.stringContaining('Be brief.') }),
    ]])
    expect(agent.sent[0]).not.toContain('OTHER ONLY')
    expect(manager.getRun(again.shown)?.origin?.project).toBe(moved)
    expect(chatThreadStoreOf(app).find('claude', agent.session?.id)).toMatchObject({
      id: again.shown, project: moved, passed: [{ kind: 'instructions', path: moved }],
    })
    expect(manager.getConversation(again.shown)?.items.filter((item) => item.kind === 'user')).toEqual([
      expect.objectContaining({ text, attachments: [expect.objectContaining({ data: 'AQ==' })] }),
    ])
  })

  test.each([false, true])('a project renamed during restore stays with its tab (another pane saved=%s)', async (other) => {
    const app = world.pane!.view.app
    world.closePane()
    const id = 'new:claude:2'
    const ids = ['claude:past-a', id, 'new:codex:3']
    const selection = { model: 'opus', modelSource: 'explicit' as const }
    new OpenChatTabs(app, 'coach').show('bot-chat')
    new OpenChatTabs(app).remember(ids, id, { [id]: { project: COURSE, selection }, 'new:codex:3': { project: 'Other.md' } })
    world.openPane()
    // Another pane saves its own tab with the same local id while history loads.
    if (other) new OpenChatTabs(app).remember([id], id, { [id]: { project: 'Other.md' } })
    const moved = 'Moved/Course.md'
    world.manager!.getChatThreads()!.rename('Projects', 'Moved')
    ChatView.renameRightTabs(app, 'Projects', 'Moved')
    if (other) expect(new OpenChatTabs(app).blank(id)?.project).toBe('Other.md')
    await world.pass(400)
    expect(world.pane!.tabs.map((tab) => tab.id)).toEqual(ids)
    expect(world.pane!.shown).toBe(id)
    if (!other) {
      const restored = new OpenChatTabs(app)
      expect(restored.blank(id)).toEqual({ project: moved, selection })
      expect(restored.blank('new:codex:3')).toEqual({ project: 'Other.md' })
      expect([restored.ids, restored.active]).toEqual([ids, id])
    }
    expect(new OpenChatTabs(app, 'coach').ids).toEqual(['bot-chat'])
    expect(world.processes).toHaveLength(0)
    expect(write(world, world.pane!)).not.toBeNull()
    await world.pass(400)
    expect(world.manager!.getRun(world.pane!.shown)?.origin?.project).toBe(moved)
  })

  test('switching back to the live AI moves the draft only once', async () => {
    const pane = world.pane!
    const text = write(world, pane)!.wrote
    await world.pass(400)
    await attach()
    const run = pane.shown
    await choose('codex')
    const other = pane.shown
    expect(pane.input?.value).toBe(text)
    await choose('claude')
    expect(pane.shown).toBe(run)
    expect(pane.input?.value).toBe(text)
    expect(pane.el.querySelectorAll('.ai-chat__attachment img')).toHaveLength(1)
    expect(world.processes[0].sent).toEqual([])
    expect(ACTIONS.send(world, pane)).not.toBeNull()
    await world.pass(400)
    pane.tabs.find((tab) => tab.id === other)!.button!.click()
    await world.pass(400)
    expect(pane.input?.value).toBe('')
    expect(pane.el.querySelectorAll('.ai-chat__attachment img')).toHaveLength(0)
    expect(world.processes.map(({ messages }) => messages)).toEqual([[text]])
  })

  test.each([true, false])('choosing an AI with its own draft keeps both drafts separate (running=%s)', async (running) => {
    const pane = world.pane!
    if (running) expect(write(world, pane)).not.toBeNull()
    await world.pass(400)
    await attach()
    const original = pane.input!.value
    pane.view.openNew({ host: 'codex', pick: { settings: {}, newTab: true } })
    const second = write(world, pane)!.wrote
    await world.pass(400)
    const codex = pane.shown
    await choose('claude')
    expect(pane.input?.value).toBe(original)
    expect(pane.el.querySelectorAll('.ai-chat__attachment img')).toHaveLength(1)
    pane.tabs.find((tab) => tab.id === codex)!.button!.click()
    await world.pass(400)
    expect(pane.input?.value).toBe(second)
    expect(pane.el.querySelectorAll('.ai-chat__attachment img')).toHaveLength(0)
    expect(world.processes.flatMap(({ sent }) => sent)).toEqual([])
  })

  test('a delayed project launch after first input keeps both panes and drafts', async () => {
    const first = world.pane!
    first.view.openNew({ project: COURSE })
    await world.pass(400)
    const input = first.input!
    world.holding = 'write'
    const draft = write(world, first)!.wrote
    input.setSelectionRange(1, 3)
    await world.pass(400)
    world.holding = null
    expect(world.waits.map(({ what, during }) => [what, during])).toEqual([['instructions', 'write']])
    expect(first.shown).toMatch(/^new:/u)
    expect(world.processes).toHaveLength(1)
    const project = world.manager!.getRuns()[0]
    expect(project.origin?.project).toBe(COURSE)
    const stop = jest.spyOn(world.manager!, 'stopRun')
    world.openPane()
    await world.pass(400)
    const other = world.pane!
    other.view.openNew({ host: 'codex' })
    const second = write(world, other)!.wrote
    await world.pass(400)
    const shown = other.shown
    const otherInput = other.input!
    otherInput.setSelectionRange(2, 4)
    expect(world.manager!.getRun(shown)?.host).toBe('codex')
    expect(stop).not.toHaveBeenCalledWith(project.id)
    world.waits.shift()!.answer(true)
    await world.pass(400)
    expect(first.shown).toBe(project.id)
    expect(first.input).toBe(input)
    expect(first.input?.value).toBe(draft)
    expect([input.selectionStart, input.selectionEnd]).toEqual([1, 3])
    expect(other.shown).toBe(shown)
    expect(other.input).toBe(otherInput)
    expect(other.input?.value).toBe(second)
    expect([otherInput.selectionStart, otherInput.selectionEnd]).toEqual([2, 4])
    expect(world.processes.map(({ isAlive, sent }) => [isAlive, sent])).toEqual([[true, []], [true, []]])
  })

  test.each(['another project', 'another manager'])('a pending launch does not protect an unused run of %s', async (which) => {
    const other = which === 'another manager' ? new World() : world
    const first = world.pane!
    first.view.openNew({ project: COURSE })
    await world.pass(400)
    world.holding = 'write'
    expect(write(world, first)).not.toBeNull()
    await world.pass(400)
    world.holding = null
    expect(world.waits).toHaveLength(1)
    const manager = other.manager!
    const unused = await manager.startAgentSession({
      host: 'claude', cwd: '/vault', name: '', prompt: '', project: other === world ? 'Other.md' : COURSE,
    })
    const stop = jest.spyOn(manager, 'stopRun')
    other.openPane()
    try {
      await other.pass(400)
      other.pane!.view.openNew({ host: 'codex' })
      expect(write(other, other.pane!)).not.toBeNull()
      await other.pass(400)
      expect(stop.mock.calls.map(([id]) => id)).toEqual([unused.id])
    } finally {
      world.waits.shift()!.answer(true)
      await world.pass(400)
      other.closePane()
    }
  })
})

test.each(['another tab', 'another AI', 'another Bot', 'mixed text', 'another tab on second write'] as const)('rule 6 still catches %s', async (fault) => {
  const steps: Step[] = ['row:a', 'new', 'write']
  const writes = jest.spyOn(ACTIONS, 'write')
  if (fault === 'another tab on second write') {
    steps.push('write')
    writes.mockImplementationOnce(write)
  }
  writes.mockImplementationOnce((world, pane) => {
    const { manager } = world
    if (!manager) throw new Error('Missing manager')
    const start = manager.startAgentSession.bind(manager)
    if (fault === 'another AI') jest.spyOn(manager, 'startAgentSession').mockImplementationOnce((options) => start({ ...options, host: 'codex' }))
    if (fault === 'another Bot') jest.spyOn(manager, 'startAgentSession').mockImplementationOnce((options) => start({ ...options, bot: 'Bots/Other' }))
    const done = write(world, pane)
    const settle = world.settle.bind(world)
    jest.spyOn(world, 'settle').mockImplementationOnce(async () => {
      await settle()
      if (fault.startsWith('another tab')) {
        const other = pane.tabs[0]
        expect(other.id).not.toBe(pane.shown)
        other.button?.click()
        await settle()
        expect(pane.shown).toBe(other.id)
      }
      if (fault === 'mixed text' && pane.input) pane.input.value += 'foreign text'
    })
    return done
  })
  const { did, broken } = await run(steps)
  expect(did).toEqual(steps)
  expect(broken).toContainEqual(expect.objectContaining({ at: steps.length - 1, key: '6:write takes the screen' }))
})
