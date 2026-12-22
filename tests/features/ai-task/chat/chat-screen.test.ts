import type { App } from 'obsidian'
import { ChatList, type ActiveChat, type ChatListHost } from '@/features/ai-task/ui/chat/ChatList'
import { ChatMessages } from '@/features/ai-task/ui/chat/ChatMessages'
import { interruptedCard, setupCard, signInCard } from '@/features/ai-task/ui/chat/ChatCards'
import type { AgentSessionHistory, AgentSessionListItem } from '@/features/ai-task/sessions/AgentSessionHistory'
import type { ChatConversation, ChatPhase } from '@/features/ai-task/chat/ChatConversation'
import { fakeConversation, type FakeAcpClient } from './fakeAcpClient'

jest.mock('obsidian', () => {
  class SearchComponent {
    private readonly input = document.createElement('input')
    constructor(parent: HTMLElement) {
      parent.append(this.input)
    }
    setPlaceholder(): this {
      return this
    }
    onChange(callback: () => void): this {
      this.input.addEventListener('input', callback)
      return this
    }
    getValue(): string {
      return this.input.value
    }
  }
  return {
    ...jest.requireActual<Record<string, unknown>>('obsidian'),
    SearchComponent,
    MarkdownRenderer: {
      render: (_app: unknown, text: string, el: HTMLElement) => {
        el.textContent = text
        return Promise.resolve()
      },
    },
  }
})

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))
const button = (el: HTMLElement, name: string): HTMLButtonElement => {
  const found = Array.from(el.querySelectorAll('button')).find((each) => (each.getAttribute('aria-label') ?? each.textContent) === name)
  if (!found) throw new Error(`No button "${name}" in ${el.textContent}`)
  return found
}

describe('what was said', () => {
  async function drawn(): Promise<{ chat: ChatConversation; client: FakeAcpClient; screen: ChatMessages; el: HTMLElement; draw: () => Promise<void> }> {
    const { chat, clients } = fakeConversation()
    chat.start({ text: 'first', attachments: [] })
    await flush()
    const el = document.createElement('div')
    const screen = new ChatMessages(el, { vault: { adapter: {} } } as unknown as App, chat)
    const draw = async () => {
      screen.render()
      await flush()
    }
    await draw()
    return { chat, client: clients[0], screen, el, draw }
  }

  test('a reply that grows stays the same element', async () => {
    const { client, el, draw } = await drawn()
    client.say('Hel')
    await draw()
    const reply = el.querySelector('.ai-chat__reply')
    client.say('lo')
    await draw()
    expect(el.querySelectorAll('.ai-chat__reply')).toHaveLength(1)
    expect(el.querySelector('.ai-chat__reply')).toBe(reply)
    expect(reply?.textContent).toBe('Hello')
  })

  test('a tool shows what it changes, and stays open when it is drawn again', async () => {
    const { client, el, draw } = await drawn()
    client.events.onUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 't',
      title: 'Edit note',
      kind: 'edit',
      status: 'in_progress',
      content: [{ type: 'diff', path: 'a.md', oldText: 'same\nold', newText: 'same\nnew' }],
    })
    await draw()
    const details = el.querySelector<HTMLDetailsElement>('details.ai-chat__tool')
    expect(Array.from(details?.querySelectorAll('.ai-chat__diff > div') ?? [], (line) => line.textContent)).toEqual(['same', 'old', 'new'])
    if (details) details.open = true
    details?.dispatchEvent(new Event('toggle'))

    client.events.onUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'completed' })
    await draw()
    expect(el.querySelector('.ai-chat__tool-status')?.classList.contains('is-completed')).toBe(true)
    expect(el.querySelector<HTMLDetailsElement>('details.ai-chat__tool')?.open).toBe(true)
  })

  test('a permission is answered with its buttons, which are gone then', async () => {
    const { client, el, draw } = await drawn()
    const answered = client.events.onPermission(
      {
        sessionId: 's',
        toolCall: { toolCallId: 't', title: 'Write' },
        options: [
          { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
          { optionId: 'no', name: 'Reject', kind: 'reject_once' },
        ],
      },
      new AbortController().signal,
    )
    await draw()
    const card = () => el.querySelector<HTMLElement>('.ai-chat__permission')
    expect(card()?.querySelectorAll('button')).toHaveLength(2)
    card()?.querySelector<HTMLElement>('.ai-chat__quiet-button')?.click()
    await expect(answered).resolves.toEqual({ outcome: 'selected', optionId: 'no' })
    await draw()
    expect(card()?.querySelectorAll('button')).toHaveLength(0)
    expect(card()?.querySelector('.ai-chat__card-answer')?.textContent).not.toBe('')
  })

  test('long instructions are cut until they are asked for', async () => {
    const { chat, client, el, draw } = await drawn()
    client.finish()
    await flush()
    chat.send({ text: 'line\n'.repeat(30), attachments: [] })
    await draw()
    expect(el.querySelectorAll('.is-clamped')).toHaveLength(1)
    button(el, 'Show all').click()
    expect(el.querySelectorAll('.is-clamped')).toHaveLength(0)
  })
})

describe('the cards', () => {
  const host = { openSetup: jest.fn(), openList: jest.fn() }
  const show = (draw: (el: HTMLElement) => void): HTMLElement => {
    const el = document.createElement('div')
    draw(el)
    return el
  }
  const conversation = (own: Partial<ChatConversation> = {}) => ({ host: 'claude', ...own }) as unknown as ChatConversation

  test('what is missing is named, without its command', () => {
    const recheckSetup = jest.fn(() => Promise.resolve())
    const items: Extract<ChatPhase, { kind: 'setup' }>['items'] = [
      { id: 'node', state: { kind: 'ok' } },
      { id: 'cli', state: { kind: 'missing' } },
    ]
    const el = show((parent) => setupCard(parent, conversation({ recheckSetup }), { kind: 'setup', items, checking: false }, host))
    expect(el.textContent).toContain('Claude is not ready to use')
    expect(el.textContent).toContain('Claude Code')
    expect(el.querySelector('code')).toBeNull()
    button(el, 'Open setup').click()
    expect(host.openSetup).toHaveBeenCalled()
    button(el, 'Check again').click()
    expect(recheckSetup).toHaveBeenCalled()
  })

  test('a failed sign-in keeps its button; one in the browser can be cancelled', () => {
    const signIn = jest.fn(() => Promise.resolve())
    const cancelSignIn = jest.fn()
    const methods = [{ id: 'browser', name: 'Any name' }]
    const failed = show((parent) =>
      signInCard(parent, conversation({ signIn }), { kind: 'signIn', methods, state: 'choosing', problem: { kind: 'failed', message: 'timed out' } }, host),
    )
    expect(failed.textContent).toContain('timed out')
    button(failed, 'Sign in').click()
    expect(signIn).toHaveBeenCalledWith(methods[0])

    const waiting = show((parent) => signInCard(parent, conversation({ cancelSignIn }), { kind: 'signIn', methods, state: 'inBrowser' }, host))
    expect(waiting.querySelectorAll('button')).toHaveLength(1)
    button(waiting, 'Cancel').click()
    expect(cancelSignIn).toHaveBeenCalled()
  })

  test('a chat that was cut off goes on, or is left', () => {
    const goOn = jest.fn()
    const el = show((parent) => interruptedCard(parent, 'out of memory', goOn, host))
    expect(el.textContent).toContain('out of memory')
    button(el, 'Continue').click()
    expect(goOn).toHaveBeenCalled()
    button(el, 'Open the list of chats').click()
    expect(host.openList).toHaveBeenCalled()
  })
})

describe('the list', () => {
  const past = (id: string, over: Partial<AgentSessionListItem> = {}) =>
    ({ id, host: 'claude', title: `Past ${id}`, cwd: '/vault', archived: false, updatedAt: Date.now() - 3 * 3_600_000, ...over }) as AgentSessionListItem
  const running: ActiveChat = { runId: 'run', host: 'codex', title: 'Running', snippet: 'on it', startedAt: Date.now(), state: 'waiting', sessionId: 'a' }

  function setUp(items: AgentSessionListItem[], over: Partial<ChatListHost> = {}) {
    const page = jest.fn(({ archived }: { archived: boolean }) =>
      Promise.resolve({ items: items.filter((item) => item.archived === archived), nextCursor: null }),
    )
    const history = { page, refresh: () => Promise.resolve(), prepareSearch: () => Promise.resolve(), archiveSession: jest.fn(), restoreSession: jest.fn() }
    const host: ChatListHost = {
      active: () => [running],
      history: () => ({ history: history as unknown as AgentSessionHistory, folder: '/vault' }),
      selected: () => ({}),
      openActive: jest.fn(),
      openPast: jest.fn(),
      close: jest.fn(),
      create: jest.fn(),
      ...over,
    }
    const list = new ChatList(document.body.createDiv(), host)
    const titles = () =>
      Array.from(list.el.querySelectorAll<HTMLElement>('.ai-chat__row:not(.is-hidden) .nav-file-title-content'), (el) => el.textContent)
    return { list, host, history, titles }
  }

  test('a chat that goes on is listed once, before the past ones', async () => {
    const { list, titles, host } = setUp([past('a'), past('b')])
    await list.refresh()
    expect(titles()).toEqual(['Running', 'Past b'])
    expect(list.el.querySelector('.ai-chat__state')?.classList.contains('is-waiting')).toBe(true)
    list.el.querySelector<HTMLElement>('[data-session="b"] .nav-file-title')?.click()
    expect(host.openPast).toHaveBeenCalledWith(expect.objectContaining({ id: 'b' }))
    // Closing does not open it too.
    button(list.el, 'Stop and close').click()
    expect(host.close).toHaveBeenCalledWith(running)
    expect(host.openActive).not.toHaveBeenCalled()
  })

  test('an archived chat leaves the list and is found under the archived ones', async () => {
    const { list, titles, history } = setUp([past('b'), past('c', { archived: true })], { active: () => [] })
    await list.refresh()
    button(list.el, 'Archive').click()
    expect(history.archiveSession).toHaveBeenCalledWith('claude', 'b')
    expect(titles()).toEqual([])
    expect(list.el.querySelector('.ai-chat__list-message')?.textContent).toBe('No chats have run in this vault yet.')

    list.el.querySelector<HTMLElement>('[aria-label="Archived"]')?.click()
    await flush()
    expect(titles()).toEqual(['Past c'])
    button(list.el, 'Take out of the archive').click()
    expect(history.restoreSession).toHaveBeenCalledWith('claude', 'c')
  })

  test('says that AI is off', async () => {
    const { list } = setUp([], { active: () => [], history: () => undefined })
    await list.refresh()
    expect(list.el.querySelector('.ai-chat__list-message')?.textContent).toContain('AI is off')
  })
})
