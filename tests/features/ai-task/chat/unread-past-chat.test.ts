/** A past chat of which the file cannot be read: what is sent in it, and what is on screen. */
import type { WorkspaceLeaf } from 'obsidian'
import { AgentSessionHistory } from '@/features/ai-task/sessions/AgentSessionHistory'
import { GAP } from '@/features/ai-task/sessions/conversationRecords'
import { ChatView } from '@/features/ai-task/ui/chat/ChatView'
import { World } from '../chatTabs/chatTabsWorld'
import { FakeAcpClient } from './fakeAcpClient'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('../chatTabs/fakeObsidian')>('../chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')),
)

let world: World
const views: ChatView[] = []
const pass = () => world.pass(600)

beforeEach(() => {
  jest.useFakeTimers()
  world = new World()
})

afterEach(async () => {
  for (const view of views.splice(0)) await view.onClose()
  while (world.panes.length) world.closePane()
  world.turnOff()
  jest.restoreAllMocks()
  jest.useRealTimers()
})

/** Where such a chat is on screen without its AI having been started. */
const places: Record<string, { sessionId: string; open(): Promise<ChatView> }> = {
  'the right sidebar': {
    sessionId: 'past-b',
    open: async () => {
      world.canRead = true
      world.openPane()
      await pass()
      await world.pane!.view.openShared('old-run')
      await pass()
      world.canRead = false
      world.reload()
      await pass()
      return world.pane!.view
    },
  },
  'a Bot': {
    sessionId: 'past-bot',
    open: async () => {
      world.reopenBotThread()
      world.openPane(true)
      await pass()
      return world.pane!.view
    },
  },
  'a project thread': {
    sessionId: 'past-b',
    open: async () => {
      const host = world['host']()
      const project = world.manager!.getChatThreads()!.find('claude', 'past-b')!.project!
      const view = new ChatView({ app: host.app } as unknown as WorkspaceLeaf, host, undefined, { id: 'old-run', project, permission: jest.fn() })
      views.push(view)
      document.body.append(view.containerEl)
      await view.onOpen()
      await pass()
      return view
    },
  },
}

const input = (view: ChatView) => view.contentEl.querySelector<HTMLTextAreaElement>('.ai-chat__input')!
const enter = (view: ChatView) => input(view).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
function type(view: ChatView, text: string): void {
  input(view).value = text
  input(view).dispatchEvent(new Event('input'))
}
const handed = () => world.processes.flatMap(({ messages }) => messages)
/** Every conversation an agent was asked for, and whether any was a new one. */
const opened = () => world.processes.filter(({ session }) => session).map(({ session, isNew }) => [session!.id, isNew])

describe.each(Object.keys(places))('a message to a past chat that could not be read, in %s', (place) => {
  const { sessionId, open } = places[place]

  test('goes on in that very conversation, once', async () => {
    const view = await open()
    expect(world.processes).toHaveLength(0)
    type(view, 'go on')
    enter(view)
    enter(view)
    await pass()
    expect(opened()).toEqual([[sessionId, false]])
    expect(handed()).toEqual(['go on'])
    world.processes[0].reply()
    await pass()
    expect(handed()).toEqual(['go on'])
    expect(input(view).value).toBe('')
    expect(view.contentEl.textContent).toContain(`Question of ${sessionId}`)
    expect(world.sessions.size).toBe(3)
  })

  test.each(['its AI does not start', 'the conversation cannot be opened again'])('is still there when %s, and is handed over once afterwards', async (failure) => {
    const view = await open()
    if (failure === 'its AI does not start') jest.spyOn(FakeAcpClient.prototype, 'start').mockRejectedValueOnce(new Error('offline'))
    else jest.spyOn(FakeAcpClient.prototype, 'resumeSession').mockRejectedValueOnce(new Error('no such session'))
    type(view, 'go on')
    enter(view)
    await pass()
    expect(handed()).toEqual([])
    const words = `${input(view).value}\n${view.contentEl.textContent ?? ''}`
    expect(words).toContain('go on')
    const again = Array.from(view.contentEl.querySelectorAll<HTMLButtonElement>('.ai-chat__card-buttons button')).find((button) => /^(Continue|Check again|Read again)$/u.test(button.textContent ?? ''))
    again?.click()
    await pass()
    // In a project thread it waits in the box.
    if (input(view).value) enter(view)
    await pass()
    expect(handed().filter((text) => text === 'go on')).toEqual(['go on'])
    expect(opened().every(([id, isNew]) => id === sessionId && !isNew)).toBe(true)
    expect(world.sessions.size).toBe(3)
  })

  test('is back in the box when no run can be started for it', async () => {
    const view = await open()
    jest.spyOn(world.manager!, 'resumeAgentSession').mockRejectedValueOnce(new Error('no'))
    type(view, 'go on')
    enter(view)
    await pass()
    expect(input(view).value).toBe('go on')
    expect(handed()).toEqual([])
    enter(view)
    await pass()
    expect(handed()).toEqual(['go on'])
    expect(opened()).toEqual([[sessionId, false]])
  })
})

const button = (view: ChatView, text: string) =>
  Array.from(view.contentEl.querySelectorAll<HTMLButtonElement>('button')).find((each) => each.textContent === text)
const messagesOf = (view: ChatView) => view.contentEl.querySelector('.ai-chat__items')?.textContent ?? ''
const WHY = 'This conversation could not be read here'
const KEPT = 'Nothing was deleted from it.'
const PART = 'Some of this conversation may be missing here'

describe.each(Object.keys(places))('a past chat that could not be read, in %s', (place) => {
  const { sessionId, open } = places[place]

  test('says why, and offers to read it again, without starting the AI', async () => {
    const view = await open()
    expect(view.contentEl.textContent).toContain(WHY)
    expect(view.contentEl.textContent).toContain(KEPT)
    expect(button(view, 'Read again')?.disabled).toBe(false)
    expect(button(view, 'Back to the list') !== undefined).toBe(place === 'the right sidebar')
    view.onAiTaskSettingsChanged()
    await pass()
    expect(button(view, 'Read again')).toBeTruthy()
    expect(world.processes).toHaveLength(0)
  })

  test('is read from its file first', async () => {
    const view = await open()
    type(view, 'half written')
    world.canRead = true
    button(view, 'Read again')!.click()
    await pass()
    expect(messagesOf(view)).toContain(`Question of ${sessionId}`)
    expect(view.contentEl.textContent).not.toContain(WHY)
    expect(input(view).value).toBe('half written')
    expect(world.processes).toHaveLength(0)
  })

  test('is said by its AI when the file still cannot be read, over one connection and with nothing sent', async () => {
    const view = await open()
    type(view, 'half written')
    button(view, 'Read again')!.click()
    button(view, 'Read again')?.click()
    await pass()
    expect(messagesOf(view)).toContain(`Question of ${sessionId}`)
    expect(view.contentEl.textContent).not.toContain(WHY)
    expect(input(view).value).toBe('half written')
    expect(opened()).toEqual([[sessionId, false]])
    expect(handed()).toEqual([])
  })

  test.each(['no run began', 'its process did not start', 'the conversation did not open'])('says why and can be read once more when %s', async (failure) => {
    const view = await open()
    if (failure === 'no run began') jest.spyOn(world.manager!, 'resumeAgentSession').mockRejectedValueOnce(new Error('no'))
    else if (failure === 'its process did not start') jest.spyOn(FakeAcpClient.prototype, 'start').mockRejectedValueOnce(new Error('offline'))
    else jest.spyOn(FakeAcpClient.prototype, 'resumeSession').mockRejectedValueOnce(new Error('offline'))
    type(view, 'half written')
    button(view, 'Read again')!.click()
    await pass()
    expect(view.contentEl.textContent).toContain(WHY)
    if (failure !== 'no run began') expect(view.contentEl.textContent).toContain('offline')
    button(view, 'Read again')!.click()
    await pass()
    expect(messagesOf(view)).toContain(`Question of ${sessionId}`)
    expect(view.contentEl.textContent).not.toContain(WHY)
    expect(input(view).value).toBe('half written')
    // The one that failed had asked for it as well.
    expect(opened()).toEqual(failure === 'the conversation did not open' ? [[sessionId, false], [sessionId, false]] : [[sessionId, false]])
    expect(handed()).toEqual([])
  })
})

describe('a chat with a Bot that was closed and opened again from the history', () => {
  /** Its file changes as soon as its AI goes on with it. */
  const change = () => void world.sessions.get('past-bot')!.said.push({ by: 'agent', text: 'Said since' })
  async function reopen(): Promise<ChatView> {
    world.reopenBotThread()
    world.openPane(true)
    await pass()
    const { view } = world.pane!
    await view.closeBotChat('bot-run')
    await pass()
    view.openBotChat('bot-run')
    await pass()
    expect(messagesOf(view)).toContain('Question of past-bot')
    change()
    return view
  }

  test.each<[string, (view: ChatView) => Promise<void> | void]>([
    ['another chat was looked at', async (view) => {
      view.openNew({ bot: world.bot.room })
      await pass()
      expect(messagesOf(view)).not.toContain('Question of past-bot')
      view['openTab']('bot-run')
    }],
    ['the pane was drawn again', (view) => view['openTab']('bot-run')],
    ['the history was opened and the same chat pressed', (view) => view.openBotChat('bot-run')],
  ])('still shows what was said after %s', async (_what, act) => {
    const view = await reopen()
    await act(view)
    await pass()
    expect(messagesOf(view)).toContain('Question of past-bot')
    expect(handed()).toEqual([])
  })

  test('says that something may be missing when it changed since, and reads it again', async () => {
    const view = await reopen()
    const { length } = world.processes
    view['openTab']('bot-run')
    await pass()
    expect(world.processes).toHaveLength(length)
    expect(view.contentEl.textContent).toContain(PART)
    world.sessions.get('past-bot')!.said.push({ by: 'user', text: 'Said elsewhere' })
    button(view, 'Read again')!.click()
    await pass()
    expect(messagesOf(view)).toContain('Said elsewhere')
    expect(view.contentEl.textContent).not.toContain(PART)
    expect(handed()).toEqual([])
  })

  test('still shows what was said when its AI does not start as it is read again', async () => {
    const view = await reopen()
    view['openTab']('bot-run')
    await pass()
    jest.spyOn(FakeAcpClient.prototype, 'start').mockRejectedValueOnce(new Error('offline'))
    button(view, 'Read again')!.click()
    await pass()
    expect(messagesOf(view)).toContain('Question of past-bot')
    expect(view.contentEl.textContent).toContain('offline')
    button(view, 'Continue')!.click()
    await pass()
    expect(messagesOf(view)).toContain('Said since')
    expect(handed()).toEqual([])
  })

  test('says why and can be read again when its AI did not start', async () => {
    world.reopenBotThread()
    world.openPane(true)
    await pass()
    const { view } = world.pane!
    await view.closeBotChat('bot-run')
    await pass()
    jest.spyOn(FakeAcpClient.prototype, 'start').mockRejectedValueOnce(new Error('offline'))
    view.openBotChat('bot-run')
    await pass()
    expect(view.contentEl.textContent).toContain(WHY)
    button(view, 'Read again')!.click()
    await pass()
    expect(messagesOf(view)).toContain('Question of past-bot')
    expect(view.contentEl.textContent).not.toContain(WHY)
    expect(handed()).toEqual([])
  })

  test('shows what could be read of it, and has its AI say the rest only when asked', async () => {
    world.reopenBotThread()
    const read = jest.spyOn(AgentSessionHistory.prototype, 'recordOf')
    read.mockResolvedValue({ version: '1', updates: [{ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Only this' } }, GAP] })
    world.openPane(true)
    await pass()
    const { view } = world.pane!
    expect(messagesOf(view)).toContain('Only this')
    expect(messagesOf(view)).toContain('Part of this conversation could not be shown.')
    expect(view.contentEl.textContent).toContain(PART)
    expect(world.processes).toHaveLength(0)
    button(view, 'Read again')!.click()
    await pass()
    expect(messagesOf(view)).toContain('Question of past-bot')
    expect(messagesOf(view)).not.toContain('Only this')
    expect(view.contentEl.textContent).not.toContain(PART)
    expect(opened()).toEqual([['past-bot', false]])
    expect(handed()).toEqual([])
  })
})

describe('the name on the tab of a chat with a Bot', () => {
  const tabName = () => world.pane!.find('.ai-chat__tab.is-active .ai-chat__tab-name')?.textContent
  const listName = () => world.pane!.list.querySelector('.bot-view__chat-line.is-selected .bot-view__name')?.textContent

  test.each<[string, boolean, (view: ChatView) => void]>([
    ['it was read again', false, (view) => button(view, 'Read again')!.click()],
    ['a message was sent in one that could not be read', false, (view) => {
      type(view, 'go on')
      enter(view)
    }],
    ['a message was sent in one that could be read', true, (view) => {
      type(view, 'go on')
      enter(view)
    }],
  ])('stays what it was when %s', async (_what, canRead, act) => {
    world.canRead = canRead
    const view = await places['a Bot'].open()
    expect(tabName()).toBe('past-bot')
    act(view)
    await pass()
    expect(opened()).toEqual([['past-bot', false]])
    expect(tabName()).toBe('past-bot')
    if (handed().length) world.processes[0].reply()
    await pass()
    expect(tabName()).toBe('past-bot')
    expect(listName()).toBe('past-bot')
  })
})

test.each(Object.keys(places))('a past chat in %s that its AI showed at the second try does not say that it could not be read once it is over', async (place) => {
  const view = await places[place].open()
  jest.spyOn(FakeAcpClient.prototype, 'resumeSession').mockRejectedValueOnce(new Error('offline'))
  button(view, 'Read again')!.click()
  await pass()
  expect(view.contentEl.textContent).toContain('offline')
  button(view, 'Read again')!.click()
  await pass()
  expect(messagesOf(view)).toContain(`Question of ${places[place].sessionId}`)
  const [run] = world.manager!.getRuns().filter(({ status }) => status === 'running')
  world.manager!.stopRun(run.id)
  await pass()
  expect(messagesOf(view)).toContain(`Question of ${places[place].sessionId}`)
  expect(view.contentEl.textContent).not.toContain(WHY)
})
