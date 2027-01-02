import { MarkdownRenderer, type App } from 'obsidian'
import { ChatList, type ActiveChat, type ChatListHost, type ChatPlace } from '@/features/ai-task/ui/chat/ChatList'
import { ChatMessages } from '@/features/ai-task/ui/chat/ChatMessages'
import { interruptedCard, setupCard, signInCard } from '@/features/ai-task/ui/chat/ChatCards'
import type { AgentSessionHistory, AgentSessionListItem, AgentSessionPageRequest } from '@/features/ai-task/sessions/AgentSessionHistory'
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
    setValue(value: string): this {
      this.input.value = value
      return this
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

  test('a completed reply stays visible when the agent resumes without another user message', async () => {
    const { client, el, draw } = await drawn()
    client.say('Building in the background.')
    client.finish()
    await flush()
    client.events.onUpdate({ sessionUpdate: 'tool_call', toolCallId: 'bg', title: 'Build', status: 'completed' })
    client.say('Build passed.')
    await draw()
    expect(Array.from(el.querySelectorAll('.ai-chat__reply'), row => row.textContent))
      .toEqual(['Building in the background.', 'Build passed.'])
    expect(el.querySelectorAll('.ai-chat__item-actions')).toHaveLength(2)
  })

  test.each([
    ['empty final chunk', 'Answer.', '  \n ', ['Answer.']],
    ['split sentence', '結論は「延期」です。理由は、会場の', '予約が取れないためです。', ['結論は「延期」です。理由は、会場の', '予約が取れないためです。']],
  ] as const)('keeps meaningful text across work: %s', async (_why, start, end, expected) => {
    const { client, el, draw } = await drawn()
    client.say(start)
    client.events.onUpdate({ sessionUpdate: 'tool_call', toolCallId: 't', title: 'Read', status: 'completed' })
    client.say(end)
    client.finish()
    await flush()
    await draw()
    expect(Array.from(el.querySelectorAll('.ai-chat__reply'), row => row.textContent)).toEqual(expected)
    expect(el.querySelectorAll('.ai-chat__item-actions')).toHaveLength(1)
  })

  test.each(['send', 'permission', 'reading'] as const)('following after opening work: %s', async action => {
    const { client, el, screen, chat, draw } = await drawn()
    client.events.onUpdate({ sessionUpdate: 'tool_call', toolCallId: 'x', title: 'Read', status: 'completed' })
    await draw()
    const pane = el.querySelector<HTMLElement>('.ai-chat__messages')!
    const group = pane.querySelector<HTMLDetailsElement>('.ai-chat__work')!
    let height = 600
    let top = 300
    Object.defineProperties(pane, {
      clientHeight: { value: 300 }, scrollHeight: { get: () => height },
      scrollTop: { get: () => top, set: (value: number) => { top = Math.min(value, height - 300) } },
    })
    jest.spyOn(pane, 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 300 } as DOMRect)
    jest.spyOn(group, 'getBoundingClientRect').mockReturnValue({ top: 100, bottom: 400 } as DOMRect)
    if (action === 'reading') {
      pane.scrollTop = 80
      pane.dispatchEvent(new Event('scroll'))
    }
    group.open = true
    group.dispatchEvent(new Event('toggle'))
    height = 1000
    await draw()
    expect(top).toBe(action === 'reading' ? 80 : 300)
    if (action === 'send') {
      client.finish()
      await flush()
      screen.showEnd()
      chat.send({ text: 'Continue', attachments: [] })
    } else {
      void client.events.onPermission({ sessionId: 's', toolCall: { toolCallId: 'q', title: 'Write' },
        options: [{ optionId: 'y', name: 'Allow', kind: 'allow_once' }] }, new AbortController().signal)
    }
    height = 1300
    await draw()
    expect(top).toBe(action === 'reading' ? 80 : 1000)
    if (action === 'send') {
      client.say('Long answer.')
      height = 1800
      await draw()
      expect(top).toBe(1500)
    }
  })

  test('a failure followed by success still labels the group as containing a failure', async () => {
    const { client, el, draw } = await drawn()
    for (const status of ['failed', 'completed'] as const) {
      client.events.onUpdate({ sessionUpdate: 'tool_call', toolCallId: status, title: 'Review budget', kind: 'think', status })
    }
    client.finish()
    await flush()
    await draw()
    const summary = el.querySelector('.ai-chat__work > summary')!
    expect(el.querySelector('.ai-chat__failure')?.textContent).toContain('Review budget')
    expect(el.querySelector('.ai-chat__work .ai-chat__tool-title')?.textContent).toBe('Review budget')
    expect(summary.getAttribute('aria-label')).toMatch(/2 steps.*fail/i)
    expect(summary.querySelector('[data-icon="check"]')).toBeNull()
    expect(summary.querySelector('[data-icon="triangle-alert"]')).not.toBeNull()
  })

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

  describe('scrolling between frames', () => {
    /** As a browser lays it out: 100 for each letter of the replies, in a window of 300. */
    async function laidOut() {
      const { client, el, screen } = await drawn()
      const list = el.querySelector<HTMLElement>('.ai-chat__messages') as HTMLElement
      const frames: FrameRequestCallback[] = []
      jest.spyOn(window, 'requestAnimationFrame').mockImplementation((frame) => frames.push(frame))
      const height = () => 100 * Array.from(list.querySelectorAll('.ai-chat__reply')).reduce((sum, { textContent }) => sum + (textContent ?? '').length, 0)
      let top = 0
      let moved = false
      const scrolls: number[] = []
      const scrollTo = (value: number) => {
        const next = Math.max(0, Math.min(value, height() - 300))
        moved ||= next !== top
        top = next
      }
      Object.defineProperties(list, {
        clientHeight: { get: () => 300 },
        scrollHeight: { get: height },
        scrollTop: {
          get: () => top,
          set: (value: number) => {
            scrolls.push(value)
            scrollTo(value)
          },
        },
      })
      /** The browser tells of the scrolling first, and calls the frames after it. */
      const paint = () => {
        if (moved) list.dispatchEvent(new Event('scroll'))
        moved = false
        frames.splice(0).forEach((frame) => frame(0))
      }
      return {
        screen,
        scrolls,
        paint,
        top: () => top,
        scrollTo,
        say: async (text: string) => {
          client.say(text)
          screen.render()
          await flush()
        },
        replies: (count: number) => {
          for (let n = 0; n < count; n += 1) {
            client.say('reply')
            client.events.onUpdate({ sessionUpdate: 'tool_call', toolCallId: `t${n}`, title: 'Look', status: 'completed' })
            client.events.onUpdate({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Next' } })
          }
        },
      }
    }
    afterEach(() => jest.restoreAllMocks())

    test('follows the end while a reply is written', async () => {
      const { say, paint, top } = await laidOut()
      await say('12345')
      paint()
      expect(top()).toBe(200)
      // What it scrolled to is told when the reply is longer already.
      await say('67890')
      paint()
      expect(top()).toBe(700)
      paint()
      await say('12345')
      paint()
      expect(top()).toBe(1200)
    })

    test('stays where the user reads, until they go back to the end', async () => {
      const { say, paint, top, scrollTo, screen } = await laidOut()
      await say('1234567890')
      paint()
      paint()
      await say('1')
      scrollTo(300)
      paint()
      expect(top()).toBe(300)
      await say('2')
      paint()
      expect(top()).toBe(300)

      screen.showEnd()
      expect(top()).toBe(900)
      await say('3')
      paint()
      expect(top()).toBe(1000)
      paint()

      scrollTo(500)
      paint()
      await say('4')
      scrollTo(9999)
      paint()
      await say('5')
      paint()
      expect(top()).toBe(1200)
    })

    test('scrolls once for all the replies that are drawn together', async () => {
      const { screen, replies, scrolls, paint, top } = await laidOut()
      replies(50)
      screen.render()
      await flush()
      paint()
      expect(top()).toBe(50 * 500 - 300)
      expect(scrolls.length).toBeLessThanOrEqual(2)
    })
  })

  describe('scrolling', () => {
    /** As a browser lays it out: 100 for each letter of the replies, in a pane of 300. */
    async function laidOut() {
      const { client, el, screen } = await drawn()
      const list = el.querySelector<HTMLElement>('.ai-chat__messages') as HTMLElement
      const heights = () => Array.from(list.querySelectorAll('.ai-chat__reply'), ({ textContent }) => 100 * (textContent ?? '').length)
      const height = () => heights().reduce((sum, each) => sum + each, 0)
      let top = 0
      let above = 0
      let moved = false
      let scrolls = 0
      const moveTo = (value: number) => {
        const next = Math.max(0, Math.min(value, height() - 300))
        moved ||= next !== top
        top = next
      }
      /** What is on screen stays there when a reply over it grows: the browser scrolls on by as much. */
      const layOut = () => {
        const grown = heights().slice(0, -1).reduce((sum, each) => sum + each, -above)
        above += grown
        moveTo(top === 0 ? 0 : top + grown)
      }
      const scrollTo = (value: number) => {
        layOut()
        moveTo(value)
      }
      const topNow = () => {
        layOut()
        return top
      }
      Object.defineProperties(list, {
        clientHeight: { get: () => 300 },
        scrollHeight: { get: () => (layOut(), height()) },
        scrollTop: {
          get: topNow,
          set: (value: number) => {
            scrolls += 1
            scrollTo(value)
          },
        },
      })
      const draw = async () => {
        screen.render()
        await flush()
      }
      return {
        screen,
        draw,
        top: topNow,
        scrolls: () => scrolls,
        scrollTo,
        /** The browser tells of the scrolling first, and calls the frames after it. */
        paint: async () => {
          layOut()
          if (moved) list.dispatchEvent(new Event('scroll'))
          moved = false
          await new Promise((resolve) => window.requestAnimationFrame(resolve))
        },
        say: async (text: string) => {
          client.say(text)
          await draw()
        },
        /** A reply each, with a tool between them. */
        replies: (texts: readonly string[]) =>
          texts.forEach((text, index) => {
            client.say(text)
            client.events.onUpdate({ sessionUpdate: 'tool_call', toolCallId: `t${index}`, title: 'Look', status: 'completed' })
            client.events.onUpdate({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Next' } })
          }),
      }
    }
    afterEach(() => jest.restoreAllMocks())

    test('follows the end while a reply is written', async () => {
      const { say, paint, top } = await laidOut()
      await say('12345')
      await paint()
      expect(top()).toBe(200)
      // What it scrolled to is told when the reply is longer already.
      await say('67890')
      await paint()
      expect(top()).toBe(700)
    })

    test('stays where the user reads, until they go back to the end', async () => {
      const { say, paint, top, scrollTo } = await laidOut()
      await say('1234567890')
      await paint()
      scrollTo(300)
      await paint()
      await say('1')
      await paint()
      expect(top()).toBe(300)

      scrollTo(9999)
      await paint()
      await say('2')
      await paint()
      expect(top()).toBe(900)
    })

    test('the user going up stays there when a reply over the screen was drawn just before', async () => {
      const { replies, draw, paint, top, scrollTo } = await laidOut()
      let finish = () => {}
      jest.spyOn(MarkdownRenderer, 'render').mockImplementationOnce(
        (_app, text, el) =>
          new Promise((resolve) => {
            finish = () => {
              el.textContent = text
              resolve()
            }
          }),
      )
      replies(['123', '1234567890'])
      await draw()
      await paint()
      await paint()
      expect(top()).toBe(700)
      finish()
      await flush()
      scrollTo(top() - 150)
      await paint()
      expect(top()).toBe(1000 - 150)
    })

    test('scrolls once for all the replies that are drawn together', async () => {
      const { replies, draw, scrolls, paint, top } = await laidOut()
      replies(Array.from({ length: 50 }, () => 'reply'))
      await draw()
      await paint()
      expect(top()).toBe(50 * 500 - 300)
      expect(scrolls()).toBeLessThanOrEqual(2)
    })

    test('follows the replies that take longer to draw than those before them', async () => {
      const { replies, draw, paint, top } = await laidOut()
      let count = 0
      jest.spyOn(MarkdownRenderer, 'render').mockImplementation(async (_app, text, el) => {
        for (let turns = count++; turns > 0; turns -= 1) await Promise.resolve()
        el.textContent = text
      })
      replies(['reply', 'reply', 'reply', 'reply'])
      await draw()
      await paint()
      expect(top()).toBe(4 * 500 - 300)
    })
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
    const group = el.querySelector<HTMLDetailsElement>('details.ai-chat__work')!
    expect(group?.open).toBe(false)
    group.open = true
    const details = el.querySelector<HTMLDetailsElement>('details.ai-chat__tool')
    expect(Array.from(details?.querySelectorAll('.ai-chat__diff > div') ?? [], (line) => line.textContent)).toEqual(['same', 'old', 'new'])
    if (details) details.open = true
    details?.dispatchEvent(new Event('toggle'))

    client.events.onUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'completed' })
    await draw()
    expect(el.querySelector('.ai-chat__tool-status')?.classList.contains('is-completed')).toBe(true)
    expect(el.querySelector<HTMLDetailsElement>('details.ai-chat__tool')?.open).toBe(true)
  })

  test('keeps an expanded group and its focused summary through updates, a split and a final reply', async () => {
    const { client, el, draw } = await drawn()
    document.body.append(el)
    client.say('Looking.')
    await draw()
    expect(el.querySelector('.ai-chat__reply')?.textContent).toBe('Looking.')
    client.events.onUpdate({ sessionUpdate: 'tool_call', toolCallId: 'x', kind: 'read', title: "Read file 'docs/note.md'" })
    await draw()
    const group = el.querySelector<HTMLDetailsElement>('details.ai-chat__work')!
    const summary = group.querySelector('summary')!
    expect(summary.textContent).toContain('Reading note.md')
    expect(el.querySelector('.ai-chat__reply')).toBeNull()
    group.open = true
    summary.focus()
    client.events.onUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'x', status: 'completed' })
    client.say('Next.')
    client.events.onUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Review' } })
    await draw()
    expect(document.activeElement).toBe(summary)
    expect(group.open).toBe(true)
    client.finish()
    await flush()
    await draw()
    expect(el.querySelector('.ai-chat__reply')?.textContent).toBe('Next.')
    expect(el.querySelectorAll('.ai-chat__work[open]')).toHaveLength(2)
    expect(el.querySelectorAll('.ai-chat__item-actions')).toHaveLength(1)
    expect(document.activeElement).toBe(summary)
    el.remove()
  })

  test.each(['cancelled', 'error', 'disconnect', 'close'])('restores the last reply after %s and keeps real failures outside the fold', async how => {
    const { chat, client, el, draw } = await drawn()
    client.say('Answer.')
    client.events.onUpdate({ sessionUpdate: 'tool_call', toolCallId: 'bad', title: 'Failed command', status: 'failed',
      content: [{ type: 'content', content: { type: 'text', text: 'Exit 1' } }] })
    client.events.onUpdate({ sessionUpdate: 'tool_call', toolCallId: 'active', title: 'Shell', kind: 'execute', status: 'in_progress',
      content: [{ type: 'terminal', terminalId: 'term' }] })
    await draw()
    expect(el.querySelectorAll('.ai-chat__failure')).toHaveLength(1)
    expect(el.querySelector('.ai-chat__reply')).toBeNull()
    if (how === 'close') chat.end()
    else if (how === 'disconnect') client.die()
    else if (how === 'error') client.fail(new Error('Oops'))
    else chat.stopReply()
    await flush()
    await draw()
    expect(el.querySelector('.ai-chat__reply')?.textContent).toBe('Answer.')
    expect(el.querySelectorAll('.ai-chat__failure')).toHaveLength(1)
    expect(el.querySelector('.ai-chat__failure pre')?.textContent).toBe('Exit 1')
    expect(el.querySelectorAll('details.ai-chat__tool')).toHaveLength(2)
    if (how !== 'error') expect(el.querySelector('.ai-chat__work')?.textContent).toContain('Stopped')
  })

  test('a live tool above the first visible row collapses without moving what is being read', async () => {
    const { client, el, draw } = await drawn()
    client.say('Checking.')
    client.events.onUpdate({ sessionUpdate: 'plan', entries: [{ content: 'Plan', status: 'pending', priority: 'high' }] })
    await draw()
    const pane = el.querySelector<HTMLElement>('.ai-chat__messages')!
    const anchor = el.querySelector<HTMLElement>('[data-kind="plan"]')!
    Object.defineProperties(pane, { clientHeight: { value: 200 }, scrollHeight: { value: 1000 } })
    pane.scrollTop = 300
    pane.dispatchEvent(new Event('scroll'))
    jest.spyOn(pane, 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 200 } as DOMRect)
    jest.spyOn(anchor, 'getBoundingClientRect').mockImplementation(() => {
      const top = (el.querySelector('.ai-chat__work') ? 230 : 290) - pane.scrollTop
      return { top, bottom: top + 100 } as DOMRect
    })
    client.events.onUpdate({ sessionUpdate: 'tool_call', toolCallId: 't', title: 'Read' })
    await draw()
    expect(anchor.getBoundingClientRect().top).toBe(-10)
  })

  test('an old failure remains visible even when it could have been a stop', async () => {
    const { pastItems } = await import('@/features/ai-task/chat/ChatTranscript')
    const { chat, el, draw } = await drawn()
    chat.end()
    chat.showItems(pastItems([{ sessionUpdate: 'tool_call', toolCallId: 'old', title: 'Read' }]))
    await draw()
    expect(el.querySelector('.ai-chat__work + .ai-chat__failure')?.textContent).toContain('Failed')
  })

  test('what a reply made is below it once the reply is over, and says when it was written again', async () => {
    const { chat, client, el, draw } = await drawn()
    const write = (toolCallId: string, path: string) =>
      client.events.onUpdate({ sessionUpdate: 'tool_call', toolCallId, title: 'Write', kind: 'edit', status: 'completed', content: [{ type: 'diff', path, newText: 'x' }] })
    const cards = () => Array.from(el.querySelectorAll('.ai-chat__products'), (group) => Array.from(group.querySelectorAll('.ai-product__text'), (row) => row.textContent))
    write('1', 'Docs/Plan.md')
    write('2', 'Docs/Plan.md')
    write('3', '.taskchute/inbox/proposal.json')
    client.say('Done')
    await draw()
    expect(cards()).toEqual([])
    client.finish()
    await flush()
    await draw()
    expect(cards()).toEqual([['PlanNote']])
    expect(el.querySelector('.ai-chat__products')?.previousElementSibling?.querySelector('.ai-chat__reply')).not.toBeNull()

    chat.send({ text: 'again', attachments: [] })
    await flush()
    write('4', 'Docs/Plan.md')
    client.finish()
    await flush()
    await draw()
    expect(cards()).toEqual([['PlanNote'], ['PlanNote · Updated, version 2']])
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

  test('each long message on its way to an agent is cut until it is asked for', async () => {
    const { screen, el } = await drawn()
    for (const word of ['one', 'two']) {
      screen.endEl.empty()
      screen.drawSent(screen.endEl, { text: `${word}\n`.repeat(30), attachments: [] })
      expect(el.querySelectorAll('.is-clamped')).toHaveLength(1)
      button(el, 'Show all').click()
      expect(el.querySelectorAll('.is-clamped')).toHaveLength(0)
    }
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
  // One time for them all: a millisecond between two chats would change their order.
  const threeHoursAgo = Date.now() - 3 * 3_600_000
  const past = (id: string, over: Partial<AgentSessionListItem> = {}) =>
    ({ id, host: 'claude', title: `Past ${id}`, cwd: '/vault', archived: false, updatedAt: threeHoursAgo, ...over }) as AgentSessionListItem
  const running: ActiveChat = { runId: 'run', host: 'codex', title: 'Running', snippet: 'on it', startedAt: Date.now(), state: 'waiting', sessionId: 'a' }

  function setUp(items: AgentSessionListItem[], over: Partial<ChatListHost> = {}) {
    const folded = new Set<string>()
    const page = jest.fn(({ archived, only, except }: AgentSessionPageRequest) =>
      Promise.resolve({
        items: items.filter((item) => {
          const key = `${item.host}:${item.id}`
          return item.archived === archived && only?.has(key) !== false && !except?.has(key)
        }),
        nextCursor: null,
      }),
    )
    const history = { page, refresh: () => Promise.resolve(), prepareSearch: () => Promise.resolve(), archiveSession: jest.fn(), restoreSession: jest.fn() }
    const host: ChatListHost = {
      active: () => [running],
      history: () => ({ history: history as unknown as AgentSessionHistory, folder: '/vault' }),
      selected: () => ({}),
      openActive: jest.fn(),
      openPast: jest.fn(),
      close: jest.fn(),
      known: () => new Map(),
      elsewhere: () => [],
      openElsewhere: jest.fn(),
      projectName: (path) => path.replace(/^.*\/|\.md$/gu, ''),
      goalName: (path) => path.replace(/^.*\/|\.md$/gu, ''),
      createIn: jest.fn(),
      createForGoal: jest.fn(),
      chooseProject: jest.fn(),
      folded: { has: (id) => folded.has(id), toggle: (id) => void (folded.delete(id) || folded.add(id)) },
      ...over,
    }
    const list = new ChatList(document.body.createDiv(), host)
    const titles = () =>
      Array.from(list.el.querySelectorAll<HTMLElement>('.ai-chat__row:not(.is-hidden) .nav-file-title-content'), (el) => el.textContent)
    return { list, host, history, titles }
  }

  test('a chat that goes on is listed once, before the past ones', async () => {
    const { list, titles, host } = setUp([past('a', { host: 'codex' }), past('b')])
    await list.refresh()
    expect(titles()).toEqual(['Running', 'Past b'])
    expect(list.el.querySelector('[data-run] .ai-chat__waiting-tag')?.textContent).toBe('Needs you')
    list.el.querySelector<HTMLElement>('[data-session="b"] .nav-file-title')?.click()
    expect(host.openPast).toHaveBeenCalledWith(expect.objectContaining({ id: 'b' }))
    // Closing does not open it too.
    button(list.el, 'Stop and close').click()
    expect(host.close).toHaveBeenCalledWith(running)
    expect(host.openActive).not.toHaveBeenCalled()
  })

  test('a chat of another computer stands among the past ones, and is found by its name', async () => {
    const elsewhere = { id: 'far', host: 'codex' as const, title: 'Compare the prices', updatedAt: Date.now() - 4 * 3_600_000 }
    const { list, titles, host } = setUp([past('b'), past('c', { updatedAt: Date.now() - 5 * 3_600_000 })], { active: () => [], elsewhere: () => [elsewhere] })
    await list.refresh()
    expect(titles()).toEqual(['Past b', 'Compare the prices', 'Past c'])
    const row = list.el.querySelector<HTMLElement>('[data-elsewhere="far"]')
    expect(row?.querySelector('.ai-chat__elsewhere-tag')?.textContent).toBe('Another computer')
    expect(row?.querySelector('button')).toBeNull()
    row?.querySelector<HTMLElement>('.nav-file-title')?.click()
    expect(host.openElsewhere).toHaveBeenCalledWith('far')

    button(list.el.querySelector('.ai-chat__list-nav')!, 'Archive').click()
    await flush()
    expect(titles()).toEqual([])
  })

  test('an archived chat leaves the list and is found under the archived ones', async () => {
    const { list, titles, history } = setUp([past('b'), past('c', { archived: true })], { active: () => [] })
    await list.refresh()
    button(list.el.querySelector('.ai-chat__row')!, 'Archive').click()
    expect(history.archiveSession).toHaveBeenCalledWith('claude', 'b')
    expect(titles()).toEqual([])
    expect(list.el.querySelector('.ai-chat__list-message')?.textContent).toBe('No chats have run in this vault yet.')

    button(list.el.querySelector('.ai-chat__list-nav')!, 'Archive').click()
    await flush()
    expect(titles()).toEqual(['Past c'])
    button(list.el, 'Take out of the archive').click()
    expect(history.restoreSession).toHaveBeenCalledWith('claude', 'c')
  })

  const course = 'Projects/Course.md'
  const known = () =>
    new Map<string, ChatPlace & { name: string }>([
      ['claude:b', { name: 'Named by its task', project: course }],
      ['claude:c', { name: '' }],
    ])

  const headings = (list: ChatList) =>
    Array.from(list.el.querySelectorAll('.ai-chat__section:not(.is-hidden) :is(.ai-chat__list-heading, .ai-chat__age):not(.is-hidden)'), (el) => el.textContent)

  test('all chats are listed once, by what they are about', async () => {
    const goal = 'Goals/Ship.md'
    const places = () =>
      new Map<string, ChatPlace & { name: string }>([
        ...known(),
        ['claude:g', { name: '', goal, isTask: true }],
        // A project's chat, though it has a goal and is a task's.
        ['claude:p', { name: '', project: course, goal, isTask: true }],
        ['claude:t', { name: '', isTask: true }],
      ])
    const updatedAt = Date.now() - 3 * 3_600_000
    const { list, titles, host } = setUp(['b', 'c', 'd', 'g', 'p', 't'].map((id) => past(id, { updatedAt })), {
      active: () => [{ ...running, project: 'Projects/News.md' }],
      known: places,
    })
    await list.refresh()
    expect(Array.from(list.el.querySelectorAll('.ai-chat__kinds button'), el => el.firstChild?.textContent)).toEqual(['Goals', 'Projects', 'Tasks', 'Sessions'])
    expect(visible(list)).toEqual(['goals'])
    const heads = Array.from(list.el.querySelectorAll('.ai-chat__group-name'), (el) => el.textContent)
    expect(heads).toEqual(['🎯 Ship', '📁 News', '📁 Course'])
    expect(titles()).toEqual(['Past g', 'Running', 'Named by its task', 'Past p', 'Past t', 'Past c', 'Past d'])

    const [goalHead, head] = Array.from(list.el.querySelectorAll<HTMLElement>('.ai-chat__group-head'))
    const plus = button(goalHead, 'New chat')
    plus.click()
    expect(host.createForGoal).toHaveBeenCalledWith(goal, plus)
    kind(list, 'projects').click()
    expect(visible(list)).toEqual(['projects'])
    button(head, 'New chat').click()
    expect(host.createIn).toHaveBeenCalledWith('Projects/News.md')
    expect(head.getAttribute('aria-expanded')).toBe('true')
    head.click()
    list.render()
    expect(head.getAttribute('aria-expanded')).toBe('false')
    // The one that waits is seen while it is folded away.
    expect(head.querySelector('.ai-chat__group-waiting')?.classList.contains('is-waiting')).toBe(true)
  })

  test('the other chats are parted by their age', async () => {
    const day = 24 * 3_600_000
    const { list } = setUp([past('b'), past('c', { updatedAt: Date.now() - 8 * day }), past('d', { updatedAt: Date.now() - 20 * day })], { active: () => [] })
    await list.refresh()
    expect(visible(list)).toEqual(['sessions'])
    expect(headings(list)).toEqual(['Past week', 'Past 2 weeks', 'Older'])
  })

  test('the one list starts chats without a project even beside a project', async () => {
    const host = { active: () => [], known, create: jest.fn(), createIn: jest.fn() }
    const { list, titles } = setUp([past('b'), past('c')], host)
    await list.refresh()
    expect(list.el.querySelector('.ai-chat__list-tabs')).toBeNull()
    expect(titles()).toEqual(['Named by its task', 'Past c'])
    button(list.el, 'New chat').click()
    expect(host.createIn).toHaveBeenCalledWith(undefined)
    expect(host.create).not.toHaveBeenCalled()
  })

  test('read again, the rows stay in place unless they changed', async () => {
    const items = [past('b')]
    const { list, titles } = setUp(items, { active: () => [] })
    await list.refresh()
    const row = list.el.querySelector('.ai-chat__row')
    await list.refresh()
    expect(list.el.querySelector('.ai-chat__row')).toBe(row)
    items.unshift(past('new', { updatedAt: Date.now() }))
    await list.refresh()
    expect(titles()).toEqual(['Past new', 'Past b'])
  })

  test('the search is opened by its button, and closed it finds nothing any more', async () => {
    const { list, history } = setUp([past('b')], { active: () => [] })
    await list.refresh()
    const search = list.el.querySelector('.ai-chat__list-search')
    const input = search?.querySelector('input')
    expect(search?.classList.contains('is-hidden')).toBe(true)
    button(list.el, 'Search').click()
    expect(search?.classList.contains('is-hidden')).toBe(false)
    if (input) input.value = 'words'
    button(list.el, 'Search').click()
    await flush()
    expect(search?.classList.contains('is-hidden')).toBe(true)
    expect(history.page).toHaveBeenLastCalledWith(expect.objectContaining({ query: '' }))
  })

  test('a search shows what it finds in a folded project', async () => {
    const { list, titles, host } = setUp([past('b')], { active: () => [], known })
    host.folded.toggle(course)
    await list.refresh()
    const group = () => list.el.querySelector(`[data-note="${course}"]`)
    expect(group()?.classList.contains('is-folded')).toBe(true)
    const input = list.el.querySelector('input')
    if (input) input.value = 'task'
    await list.refresh()
    expect(group()?.classList.contains('is-folded')).toBe(false)
    expect(titles()).toEqual(['Named by its task'])
  })

  test('a waiting chat off screen marks its hidden kind without a second tab bar', async () => {
    const { list } = setUp([past('b')], { known })
    await list.refresh()
    expect(list.el.querySelector('.ai-chat__badge')).toBeNull()
    expect(visible(list)).toEqual(['projects'])
    expect(kind(list, 'sessions').getAttribute('aria-label')).toContain('Needs you')
    expect(kind(list, 'sessions').querySelector('.ai-chat__kind-mark')?.textContent).toBe('?')
    list.render()
    expect(visible(list)).toEqual(['projects'])
    kind(list, 'sessions').click()
    expect(visible(list)).toEqual(['sessions'])
    expect(list.el.querySelector('[data-run] .ai-chat__waiting-tag')?.textContent).toBe('Needs you')
  })

  test('changing the adjacent screen never filters out chats or resets the kind', async () => {
    let shown = 'b'
    const { list, titles } = setUp([past('b'), past('c')], {
      active: () => [],
      known: () => new Map([[`claude:${shown}`, { name: '' }]]),
    })
    await list.refresh()
    expect(titles()).toEqual(['Past b', 'Past c'])
    kind(list, 'tasks').click()
    shown = 'x'
    list.render()
    await flush()
    expect(visible(list)).toEqual(['tasks'])
    kind(list, 'sessions').click()
    expect(titles()).toEqual(['Past b', 'Past c'])
  })

  test('says that AI is off', async () => {
    const { list } = setUp([], { active: () => [], history: () => undefined })
    await list.refresh()
    expect(list.el.querySelector('.ai-chat__list-message')?.textContent).toContain('AI is off')
  })

  const kind = (list: ChatList, id: string) => list.el.querySelector<HTMLButtonElement>(`button[data-kind="${id}"]`)!
  const visible = (list: ChatList) =>
    Array.from(list.el.querySelectorAll('.ai-chat__section:not(.is-hidden)'), (el) => el.getAttribute('data-section'))

  test('follows a newly opened chat but keeps a manual choice through redraw and refresh', async () => {
    let selected: ReturnType<ChatListHost['selected']> = { sessionId: 'b' }
    const { list } = setUp([past('b')], {
      known,
      active: () => [{ ...running, goal: 'Goal.md' }],
      selected: () => selected,
      elsewhere: () => [{ id: 'far', isTask: true, updatedAt: threeHoursAgo, title: 'Task', host: 'codex' }],
    })
    await list.refresh()
    expect(visible(list)).toEqual(['projects'])
    expect(kind(list, 'sessions').classList.contains('is-hidden')).toBe(true)
    kind(list, 'goals').click()
    list.render()
    await list.refresh()
    expect(visible(list)).toEqual(['goals'])
    selected = { elsewhereId: 'far' }
    list.render()
    expect(visible(list)).toEqual(['tasks'])
    selected = { runId: running.runId }
    list.render()
    expect(visible(list)).toEqual(['goals'])
    selected = {}
    list.render()
    expect(visible(list)).toEqual(['goals'])
  })

  test('starts with the first populated kind and offers the project picker even without projects', async () => {
    const { list, host } = setUp([], { active: () => [{ ...running, isTask: true }] })
    await list.refresh()
    expect(visible(list)).toEqual(['tasks'])
    kind(list, 'projects').click()
    expect(visible(list)).toEqual(['projects'])
    const plus = button(list.el, 'Add project')
    plus.click()
    expect(host.chooseProject).toHaveBeenCalledWith(plus)
    expect(list.el.querySelector('.ai-chat__list-message')?.textContent).toBe('“Projects” has no chats yet.')
  })

  test('marks working, waiting and interrupted chats on the buttons, with accessible names', async () => {
    let active: ActiveChat[] = [
      { ...running, goal: 'g' },
      { ...running, runId: 'p', project: 'p', state: 'interrupted' },
      { ...running, runId: 's', state: 'working' },
    ]
    const { list } = setUp([], { active: () => active })
    await list.refresh()
    kind(list, 'tasks').click()
    for (const [id, state] of [['goals', 'Needs you'], ['projects', 'Interrupted'], ['sessions', 'Working']]) {
      expect(kind(list, id).getAttribute('aria-label')).toContain(state)
      expect(kind(list, id).querySelector('.ai-chat__kind-mark')?.textContent).toBeTruthy()
    }
    active = []
    list.render()
    expect(kind(list, 'goals').getAttribute('aria-label')).toBe('Goals')
    expect(kind(list, 'sessions').classList.contains('is-hidden')).toBe(true)
  })

  test('search shows each matching kind with excerpts and restores the previous choice', async () => {
    const { list } = setUp([past('b', { matchText: 'on it today' })], { known })
    await list.refresh()
    kind(list, 'tasks').click()
    button(list.el, 'Search').click()
    const input = list.el.querySelector('input')!
    input.value = 'on it'
    await list.refresh()
    expect(visible(list)).toEqual(['projects', 'sessions'])
    expect(headings(list)).toEqual(['Projects', 'Sessions'])
    expect(list.el.querySelector('[data-session] .ai-chat__row-snippet')?.textContent).toBe('on it today')
    expect(list.el.querySelector('[data-run] .ai-chat__row-snippet')?.textContent).toBe('on it')
    input.value = ''
    await list.refresh()
    expect(visible(list)).toEqual(['tasks'])
    expect(list.el.querySelector('.ai-chat__row-snippet')).toBeNull()
  })

  test('archive has its own choice and restores the live list on return', async () => {
    const { list } = setUp([past('b', { archived: true }), past('c', { archived: true })], { known })
    await list.refresh()
    kind(list, 'tasks').click()
    const archive = button(list.el.querySelector('.ai-chat__list-nav')!, 'Archive')
    archive.click()
    await flush()
    expect(visible(list)).toEqual(['projects'])
    kind(list, 'sessions').click()
    expect(visible(list)).toEqual(['sessions'])
    archive.click()
    await flush()
    expect(visible(list)).toEqual(['tasks'])
  })

  test('rows keep the agent in the tooltip and support Space without swallowing nested buttons', async () => {
    const { list, host } = setUp([])
    await list.refresh()
    expect(visible(list)).toEqual(['sessions'])
    expect(list.el.querySelector('.ai-chat__row-snippet')).toBeNull()
    const row = list.el.querySelector<HTMLElement>('.ai-chat__row-self')!
    expect(row.title).toContain('Codex')
    expect(row.getAttribute('aria-label')).toContain('Codex')
    row.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }))
    const close = button(row, 'Stop and close')
    close.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    close.click()
    expect(host.openActive).toHaveBeenCalledTimes(1)
    expect(host.close).toHaveBeenCalledWith(running)
  })

  test('scrolling another category leaves the next page for Sessions', async () => {
    const page = jest.fn(({ cursor }: AgentSessionPageRequest) => Promise.resolve(
      cursor ? { items: [past('older')], nextCursor: null } : { items: [past('recent')], nextCursor: 50 },
    ))
    const { list } = setUp([], {
      active: () => [{ ...running, isTask: true }],
      history: () => ({
        history: { page, refresh: () => Promise.resolve(), prepareSearch: () => Promise.resolve() } as unknown as AgentSessionHistory,
        folder: '/vault',
      }),
    })
    await list.refresh()
    page.mockClear()
    const scroll = () => list.el.querySelector('.ai-chat__list-rows')!.dispatchEvent(new Event('scroll'))
    scroll()
    expect(page).not.toHaveBeenCalled()
    kind(list, 'sessions').click()
    scroll()
    await flush()
    expect(page).toHaveBeenCalledWith(expect.objectContaining({ cursor: 50 }))
    expect(visible(list)).toEqual(['sessions'])
    expect(list.el.querySelector('[data-session="older"]')).not.toBeNull()
  })

  test('a chat started nine days ago stays above the past week of sessions', async () => {
    const hour = 3_600_000
    const { list } = setUp([past('17h', { updatedAt: Date.now() - 17 * hour }), past('3h')], {
      active: () => [{ ...running, startedAt: Date.now() - 9 * 24 * hour }],
    })
    await list.refresh()
    const rows = list.el.querySelectorAll('.ai-chat__age:not(.is-hidden), .nav-file-title-content')
    expect(Array.from(rows, el => el.textContent)).toEqual(['Running', 'Past week', 'Past 3h', 'Past 17h'])
  })

  test('ongoing sessions alone have no past week heading', async () => {
    const { list } = setUp([])
    await list.refresh()
    expect(visible(list)).toEqual(['sessions'])
    expect(headings(list)).toEqual([])
  })

  const scroller = (list: ChatList) => list.el.querySelector<HTMLElement>('.ai-chat__list-rows')!

  test('the first populated kind stays selected when a goal appears later', async () => {
    const active: ActiveChat[] = []
    const { list } = setUp([past('b')], { active: () => active, known })
    await list.refresh()
    expect(visible(list)).toEqual(['projects'])
    active.push({ ...running, goal: 'new' })
    list.render()
    expect(visible(list)).toEqual(['projects'])
  })

  test('a placeholder kind while empty does not count as a choice', async () => {
    const active: ActiveChat[] = []
    const { list } = setUp([], { active: () => active })
    await list.refresh()
    active.push({ ...running, isTask: true })
    list.render()
    expect(visible(list)).toEqual(['tasks'])
  })

  test('only a change of kind resets the scroll position', async () => {
    const { list } = setUp([past('b')], { known })
    await list.refresh()
    scroller(list).scrollTop = 200
    kind(list, 'projects').click()
    expect(scroller(list).scrollTop).toBe(200)
    kind(list, 'sessions').click()
    expect(scroller(list).scrollTop).toBe(0)
  })

  test('the default kind keeps its position when a chat opens in it', async () => {
    const selected: ReturnType<ChatListHost['selected']> = {}
    const { list } = setUp([past('b')], { known, selected: () => selected })
    await list.refresh()
    scroller(list).scrollTop = 220
    selected.sessionId = 'b'
    list.render()
    expect(scroller(list).scrollTop).toBe(220)
  })

  test.each(['choice', 'scroll', 'neither'])('a delayed row follows the open chat once unless interrupted by %s', async action => {
    const items: AgentSessionListItem[] = []
    const { list } = setUp(items, { known, selected: () => ({ sessionId: 'b' }) })
    await list.refresh()
    expect(visible(list)).toEqual(['sessions'])
    if (action === 'choice') kind(list, 'tasks').click()
    if (action === 'scroll') {
      scroller(list).scrollTop = 400
      scroller(list).dispatchEvent(new Event('scroll'))
    }
    items.push(past('b'))
    await list.refresh()
    expect(visible(list)).toEqual([action === 'choice' ? 'tasks' : action === 'scroll' ? 'sessions' : 'projects'])
    if (action === 'scroll') expect(scroller(list).scrollTop).toBe(400)
    kind(list, 'goals').click()
    list.render()
    expect(visible(list)).toEqual(['goals'])
  })

  test('opening a search result reveals its kind when the search is cleared', async () => {
    let selected: ReturnType<ChatListHost['selected']> = {}
    const { list } = setUp([past('b')], { known, selected: () => selected, openPast: item => { selected = { sessionId: item.id } } })
    await list.refresh()
    kind(list, 'tasks').click()
    button(list.el, 'Search').click()
    const input = list.el.querySelector('input')!
    input.value = 'Named'
    await list.refresh()
    list.el.querySelector<HTMLElement>('[data-session="b"] .ai-chat__row-self')!.click()
    list.render()
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flush()
    expect(visible(list)).toEqual(['projects'])
    expect(list.el.querySelector('[data-session="b"] .is-active')).not.toBeNull()
  })

  test('a new selection reveals its row once when switching kinds', async () => {
    let selected: ReturnType<ChatListHost['selected']> = {}
    const { list } = setUp([past('b')], { known, selected: () => selected })
    await list.refresh()
    const row = list.el.querySelector<HTMLElement>('[data-session="b"] .ai-chat__row-self')!
    row.scrollIntoView = jest.fn()
    Object.defineProperty(scroller(list), 'clientHeight', { value: 320 })
    kind(list, 'sessions').click()
    scroller(list).scrollTop = 180
    selected = { sessionId: 'b' }
    list.render()
    expect(visible(list)).toEqual(['projects'])
    expect(scroller(list).scrollTop).toBe(0)
    list.render()
    expect(row.scrollIntoView).toHaveBeenCalledTimes(1)
  })

  test.each(['.ai-chat__row-self', 'button'])('an active row update returns focus to its %s', async selector => {
    const { list } = setUp([])
    await list.refresh()
    const target = () => list.el.querySelector<HTMLElement>(`[data-run] ${selector}`)!
    target().focus()
    list.render()
    expect(document.activeElement).toBe(target())
  })

  test('only a visible Sessions list fills unused height from the next page', async () => {
    const page = jest.fn(({ cursor }: AgentSessionPageRequest) => Promise.resolve(
      cursor ? { items: [past('older')], nextCursor: null } : { items: [past('recent')], nextCursor: 50 },
    ))
    const { list } = setUp([], {
      active: () => [{ ...running, isTask: true }],
      history: () => ({
        history: { page, refresh: () => Promise.resolve(), prepareSearch: () => Promise.resolve() } as unknown as AgentSessionHistory,
        folder: '/vault',
      }),
    })
    Object.defineProperties(scroller(list), { clientHeight: { value: 1700 }, scrollHeight: { value: 1700 } })
    await list.refresh()
    await flush()
    expect(page).toHaveBeenCalledTimes(1)
    kind(list, 'sessions').click()
    await flush()
    expect(page).toHaveBeenCalledTimes(2)
    expect(list.el.querySelector('[data-session="older"]')).not.toBeNull()
  })

  test('archive marks live work including a waiting session outside the archive', async () => {
    const { list } = setUp([past('b', { archived: true })], {
      known, active: () => [running, { ...running, runId: 'g', goal: 'G', state: 'working' }],
    })
    await list.refresh()
    button(list.el.querySelector('.ai-chat__list-nav')!, 'Archive').click()
    await flush()
    expect(kind(list, 'goals').getAttribute('aria-label')).toContain('Working')
    expect(kind(list, 'sessions').classList.contains('is-hidden')).toBe(false)
    expect(kind(list, 'sessions').getAttribute('aria-label')).toContain('Needs you')
  })

  test('search retains a waiting indicator for nonmatching chats until resolved', async () => {
    const active = [{ ...running, project: course }]
    const { list } = setUp([], { active: () => active })
    await list.refresh()
    button(list.el, 'Search').click()
    list.el.querySelector('input')!.value = 'other'
    await list.refresh()
    const mark = () => list.el.querySelector('.ai-chat__list-nav [role="status"]:not(.is-hidden)')
    expect(mark()?.getAttribute('aria-label')).toContain('Needs you')
    expect(mark()?.getAttribute('aria-label')).toContain('Projects')
    active[0].state = 'idle'
    list.render()
    expect(mark()).toBeNull()
  })

  test('rows name their state and move aria-current between chats', async () => {
    let selected: ReturnType<ChatListHost['selected']> = { sessionId: 'p' }
    const { list } = setUp([past('p')], {
      active: () => [running, { ...running, runId: 'w', state: 'working' }, { ...running, runId: 'i', state: 'interrupted' }],
      elsewhere: () => [{ id: 'far', host: 'codex', title: 'Far', updatedAt: threeHoursAgo }],
      selected: () => selected,
    })
    await list.refresh()
    const row = (selector: string) => list.el.querySelector(`${selector} .ai-chat__row-self`)!
    expect(row('[data-session]').getAttribute('aria-current')).toBe('true')
    for (const [selector, label] of [['[data-run="run"]', 'Needs you'], ['[data-run="w"]', 'Working'], ['[data-run="i"]', 'Interrupted'], ['[data-elsewhere]', 'Another computer']]) {
      expect(row(selector).getAttribute('aria-label')).toContain(label)
    }
    selected = { elsewhereId: 'far' }
    list.render()
    expect(row('[data-elsewhere]').getAttribute('aria-current')).toBe('true')
    selected = { runId: 'w' }
    list.render()
    expect(row('[data-run="w"]').getAttribute('aria-current')).toBe('true')
    expect(list.el.querySelectorAll('[aria-current="true"]')).toHaveLength(1)
  })

  test('choosing a kind while loading keeps the loading message until history is ready', async () => {
    const { list } = setUp([past('b')], { known })
    await list.refresh()
    const pending = list.refresh()
    await Promise.resolve()
    kind(list, 'tasks').click()
    expect(list.el.querySelector('.ai-chat__list-message')?.textContent).toBe('Loading…')
    await pending
    expect(list.el.querySelector('.ai-chat__list-message')?.textContent).toContain('Tasks')
  })

  test('choosing a kind while AI is off keeps the unavailable message', async () => {
    const { list } = setUp([], { active: () => [], history: () => undefined })
    await list.refresh()
    kind(list, 'tasks').click()
    expect(list.el.querySelector('.ai-chat__list-message')?.textContent).toContain('AI is off')
  })

  test('a switch to a search result reveals a folded project without changing the saved fold', async () => {
    const selected: ReturnType<ChatListHost['selected']> = {}
    const { list, host } = setUp([past('b')], { known, selected: () => selected })
    host.folded.toggle(course)
    await list.refresh()
    kind(list, 'tasks').click()
    const input = list.el.querySelector('input')!
    input.value = 'Named'
    await list.refresh()
    selected.sessionId = 'b'
    list.render()
    input.value = ''
    await list.refresh()
    const group = list.el.querySelector('[data-note]')!
    const head = group.querySelector<HTMLElement>('.ai-chat__group-head')!
    expect(group.classList.contains('is-folded')).toBe(false)
    expect(head.getAttribute('aria-expanded')).toBe('true')
    expect(host.folded.has(course)).toBe(true)
    head.click()
    expect(group.classList.contains('is-folded')).toBe(true)
    expect(host.folded.has(course)).toBe(true)
  })

  test('the current session and its new run are the same selection in both directions', async () => {
    let selected: ReturnType<ChatListHost['selected']> = { sessionId: 'a' }
    const active: ActiveChat[] = []
    const { list } = setUp([past('a', { host: 'codex' })], { active: () => active, selected: () => selected })
    await list.refresh()
    kind(list, 'tasks').click()
    active.push(running)
    selected = { runId: running.runId, sessionId: 'a' }
    list.render()
    expect(visible(list)).toEqual(['tasks'])
    active.pop()
    selected = { sessionId: 'a' }
    list.render()
    expect(visible(list)).toEqual(['tasks'])
  })

  test('a run carrying the open session id can be selected before its view knows that id', async () => {
    let selected: ReturnType<ChatListHost['selected']> = { sessionId: 'a' }
    const active: ActiveChat[] = []
    const { list } = setUp([past('a', { host: 'codex' })], { active: () => active, selected: () => selected })
    await list.refresh()
    kind(list, 'tasks').click()
    active.push(running)
    selected = { runId: running.runId }
    list.render()
    expect(visible(list)).toEqual(['tasks'])
  })

  test('search in the archive follows the opened result without moving the live list', async () => {
    let selected: ReturnType<ChatListHost['selected']> = {}
    const { list } = setUp([past('b', { archived: true })], { known, selected: () => selected })
    await list.refresh()
    kind(list, 'goals').click()
    const archive = button(list.el.querySelector('.ai-chat__list-nav')!, 'Archive')
    archive.click()
    await flush()
    kind(list, 'tasks').click()
    const input = list.el.querySelector('input')!
    input.value = 'Named'
    await list.refresh()
    selected = { sessionId: 'b' }
    list.render()
    input.value = ''
    await list.refresh()
    expect(visible(list)).toEqual(['projects'])
    archive.click()
    await flush()
    expect(visible(list)).toEqual(['goals'])
  })

  function pause() {
    let resume!: () => void
    const pending = new Promise<void>(resolve => { resume = resolve })
    return { pending, resume }
  }

  function longList() {
    const items = Array.from({ length: 120 }, (_, i) => past(String(i)))
    const page = jest.fn(async ({ cursor = 0, limit = 50, archived }: AgentSessionPageRequest) => {
      const end = cursor + limit
      return { items: archived ? [] : items.slice(cursor, end), nextCursor: !archived && end < items.length ? end : null }
    })
    const history = { page, refresh: () => Promise.resolve(), prepareSearch: () => Promise.resolve() }
    const { list } = setUp([], {
      active: () => [],
      history: () => ({ history: history as unknown as AgentSessionHistory, folder: '/vault' }),
    })
    const count = () => list.el.querySelectorAll('[data-session]').length
    const rows = scroller(list)
    Object.defineProperties(rows, { clientHeight: { value: 300 }, scrollHeight: { get: () => count() * 30 } })
    const bottom = () => {
      rows.scrollTop = rows.scrollHeight - rows.clientHeight
      rows.dispatchEvent(new Event('scroll'))
    }
    return { list, history, count, bottom }
  }

  test.each(['success', 'failure'])('a scroll during a history refresh keeps paging after %s', async result => {
    const { list, history, count, bottom } = longList()
    await list.refresh()
    expect(count()).toBe(50)
    const read = pause()
    history.refresh = async () => {
      await read.pending
      if (result === 'failure') throw new Error('read failed')
    }
    const refresh = list.refresh()
    bottom()
    bottom()
    await flush()
    const during = count()
    read.resume()
    if (result === 'failure') await expect(refresh).rejects.toThrow('read failed')
    else await refresh
    const after = count()
    bottom()
    await flush()
    expect([during, after, count()]).toEqual([100, 100, 120])
    expect(history.page.mock.calls.flatMap(([request]) => request.cursor ?? [])).toEqual([50, 100])
  })

  test('a scroll while replacing the first page is handled once when it arrives', async () => {
    const { list, history, count, bottom } = longList()
    await list.refresh()
    const read = pause()
    const page = history.page.getMockImplementation()!
    history.page.mockImplementationOnce(async request => {
      await read.pending
      return page(request)
    })
    const refresh = list.refresh()
    await flush()
    bottom()
    bottom()
    read.resume()
    await refresh
    await flush()
    expect(count()).toBe(100)
    expect(history.page).toHaveBeenCalledTimes(3)
  })

  test('a late page cannot add live sessions to the archive', async () => {
    const { list, history, count, bottom } = longList()
    await list.refresh()
    const read = pause()
    const page = history.page.getMockImplementation()!
    history.page.mockImplementationOnce(async request => {
      await read.pending
      return page(request)
    })
    bottom()
    button(list.el.querySelector('.ai-chat__list-nav')!, 'Archive').click()
    await flush()
    read.resume()
    await flush()
    expect(count()).toBe(0)
  })

  test('a refresh includes the pending page without requesting its cursor twice', async () => {
    const { list, history, count, bottom } = longList()
    await list.refresh()
    const read = pause()
    history.page.mockImplementationOnce(async () => {
      await read.pending
      return { items: [past('stale')], nextCursor: null }
    })
    bottom()
    await list.refresh()
    read.resume()
    await flush()
    expect(list.el.querySelector('[data-session="stale"]')).toBeNull()
    expect(count()).toBe(100)
    expect(history.page.mock.calls.flatMap(([request]) => request.cursor ?? [])).toEqual([50])
  })

  test('a temporary fallback does not replace the chosen Sessions kind', async () => {
    const items = [past('b')]
    const active = [running]
    const { list } = setUp(items, { known, active: () => active })
    await list.refresh()
    kind(list, 'sessions').click()
    active.pop()
    list.render()
    expect(visible(list)).toEqual(['projects'])
    items.push(past('a'))
    await list.refresh()
    expect(visible(list)).toEqual(['sessions'])
  })

  test.each(['success', 'failure', 'choice'] as const)('the first history read settles the initial kind on %s', async result => {
    const items: AgentSessionListItem[] = []
    const active: ActiveChat[] = [{ ...running, isTask: true }]
    const { list, history } = setUp(items, { active: () => active, known })
    const read = pause()
    history.refresh = async () => {
      await read.pending
      if (result === 'failure') throw new Error('read failed')
    }
    const refresh = list.refresh()
    list.render()
    await flush()
    expect(visible(list)).toEqual(['tasks'])
    if (result === 'choice') kind(list, 'goals').click()
    items.push(past('b'), past('s'))
    read.resume()
    if (result === 'failure') await expect(refresh).rejects.toThrow('read failed')
    else await refresh
    active.push({ ...running, runId: 'new', goal: 'goal' })
    list.render()
    expect(visible(list)).toEqual([{ success: 'projects', failure: 'tasks', choice: 'goals' }[result]])
  })

  test.each(['same kind', 'already open', 'scroll in results', 'scroll after clearing'])('reveals a folded search hit once: %s', async action => {
    const selected: ReturnType<ChatListHost['selected']> = action === 'already open' ? { sessionId: 'b' } : {}
    const { list, host } = setUp([past('b')], { known, selected: () => selected, openPast: item => { selected.sessionId = item.id } })
    host.folded.toggle(course)
    await list.refresh()
    if (action !== 'same kind') kind(list, 'tasks').click()
    const input = list.el.querySelector('input')!
    input.value = 'Named'
    await list.refresh()
    list.el.querySelector<HTMLElement>('[data-session="b"] .ai-chat__row-self')!.click()
    list.render()
    if (action === 'scroll in results') scroller(list).dispatchEvent(new Event('scroll'))
    input.value = ''
    await list.refresh()
    expect(visible(list)).toEqual(['projects'])
    const row = list.el.querySelector<HTMLElement>('[data-session="b"] .ai-chat__row-self')!
    row.scrollIntoView = jest.fn()
    if (action === 'scroll after clearing') scroller(list).dispatchEvent(new Event('scroll'))
    Object.defineProperty(scroller(list), 'clientHeight', { value: 320 })
    list.render()
    list.render()
    expect(row.scrollIntoView).toHaveBeenCalledTimes(action === 'scroll after clearing' ? 0 : 1)
    expect(row.closest('.is-folded')).toBeNull()
    expect(host.folded.has(course)).toBe(true)
  })

  test.each([
    ['en', 'Projects · Needs you: 1 · Interrupted: 1 · Working: 2'],
    ['ja', 'プロジェクト · 返事待ち 1件 · 中断 1件 · 作業中 2件'],
  ])('the kind labels count chats in %s without repeating the symbols', async (locale, expected) => {
    const { getLanguage } = await import('obsidian')
    const { initializeLocaleManager } = await import('@/i18n')
    jest.mocked(getLanguage).mockReturnValueOnce(locale)
    initializeLocaleManager()
    try {
      const active = (['working', 'waiting', 'working', 'interrupted'] as const).map((state, id): ActiveChat => ({
        ...running, runId: String(id), project: course, state,
      }))
      const { list } = setUp([], { active: () => active })
      await list.refresh()
      const projects = list.el.querySelector('[data-kind="projects"]')!
      expect(projects.getAttribute('aria-label')).toBe(expected)
      expect(projects.getAttribute('title')).toBe(expected)
      expect(projects.querySelector('.ai-chat__kind-mark')?.textContent).toBe('?!…')
    } finally {
      initializeLocaleManager()
    }
  })

  test('a new goal does not displace the project list shown after archiving the last session', async () => {
    const active: ActiveChat[] = []
    const { list } = setUp([past('b'), past('s')], { active: () => active, known })
    await list.refresh()
    kind(list, 'sessions').click()
    list.el.querySelector<HTMLElement>('[data-session="s"] button')!.click()
    expect(visible(list)).toEqual(['projects'])
    const rows = scroller(list)
    rows.scrollTop = 400
    rows.dispatchEvent(new Event('scroll'))
    active.push({ ...running, goal: 'Goals/Ship.md' })
    list.render()
    expect([visible(list), rows.scrollTop]).toEqual([['projects'], 400])
  })

  test.each([
    ['first page', 10, []],
    ['second page', 80, [50]],
    ['third page', 130, [50, 100]],
    ['manual scroll', 130, [50]],
    ['removed', 130, [50, 100, 150]],
  ] as const)('clearing a search reads only up to the opened session: %s', async (action, hit, cursors) => {
    const items = Array.from({ length: 200 }, (_, index) => past(String(index + 1)))
    const requested: number[] = []
    const read = pause()
    const page = async ({ cursor = 0, query, limit = 50 }: AgentSessionPageRequest) => {
      if (query) return { items: [items[hit - 1]], nextCursor: null }
      if (cursor) {
        requested.push(cursor)
        await read.pending
      }
      const end = cursor + limit
      return { items: items.slice(cursor, end), nextCursor: end < items.length ? end : null }
    }
    const selected: ReturnType<ChatListHost['selected']> = {}
    const history = { page, refresh: async () => {}, prepareSearch: async () => {} }
    const { list } = setUp([], {
      active: () => [],
      selected: () => selected,
      openPast: item => { selected.sessionId = item.id },
      history: () => ({ history: history as unknown as AgentSessionHistory, folder: '/vault' }),
    })
    const rows = scroller(list)
    Object.defineProperties(rows, { clientHeight: { value: 300 }, scrollHeight: { value: 1500 } })
    const input = list.el.querySelector('input')!
    input.value = 'needle'
    await list.refresh()
    list.el.querySelector<HTMLElement>('[data-session] .ai-chat__row-self')!.click()
    list.render()
    if (action === 'removed') items.splice(hit - 1, 1)
    input.value = ''
    await list.refresh()
    if (action === 'manual scroll') {
      rows.scrollTop = 240
      rows.dispatchEvent(new Event('scroll'))
    }
    read.resume()
    await flush()
    list.render()
    expect(requested).toEqual(cursors)
    expect(rows.scrollTop).toBe(action === 'manual scroll' ? 240 : 0)
    const opened = rows.querySelector('.ai-chat__row-self.is-active')?.closest<HTMLElement>('[data-session]')
    expect(opened?.dataset.session).toBe(action === 'removed' || action === 'manual scroll' ? undefined : String(hit))
  })
})

describe('work folds under split decisions, background replies and unfolded prompts', () => {
  test.each([
    ['permission', false],
    ['question', false],
    ['plan', false],
    ['permission', true],
    ['question', true],
    ['plan', true],
  ] as const)('a Bot chat follows %s after an open fold splits (reading=%s)', async (kind, reading) => {
    const { chat, clients } = fakeConversation()
    chat.start({ text: 'first', attachments: [] })
    await flush()
    const el = document.createElement('div')
    const screen = new ChatMessages(el, { vault: { adapter: {} } } as unknown as App, chat, (card, block) => {
      card.textContent = JSON.stringify(block)
    })
    const client = clients[0]
    for (const [index, note] of ['確認します。', '次にテストを見ます。'].entries()) {
      client.say(note)
      client.events.onUpdate({ sessionUpdate: 'tool_call', toolCallId: `t${index}`, title: 'Read', status: 'completed' })
    }
    screen.render()
    await flush()
    const pane = screen.el
    let height = 600
    let top = reading ? 80 : 300
    Object.defineProperties(pane, {
      clientHeight: { value: 300 }, scrollHeight: { get: () => height },
      scrollTop: { get: () => top, set: (value: number) => { top = Math.min(value, height - 300) } },
    })
    const rectSpy = jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return (this === pane ? { top: 0, bottom: 300, height: 300 } : { top: 100, bottom: 290, height: 190 }) as DOMRect
    })
    try {
      pane.dispatchEvent(new Event('scroll'))
      const group = pane.querySelector<HTMLDetailsElement>('.ai-chat__work')!
      group.open = true
      group.dispatchEvent(new Event('toggle'))
      height = 1000
      screen.render()
      await flush()
      expect(top).toBe(reading ? 80 : 300)

      height = 1300
      if (kind === 'question') {
        screen.render(true)
      } else {
        const title = kind === 'plan' ? 'Approve Plan' : 'Write'
        const options = kind === 'plan'
          ? [
              { optionId: 'exit-plan-default', name: 'Manual', kind: 'allow_once' as const },
              { optionId: 'exit-plan-auto', name: 'Auto', kind: 'allow_always' as const },
              { optionId: 'reject', name: 'Reject', kind: 'reject_once' as const },
            ]
          : [{ optionId: 'y', name: 'Allow', kind: 'allow_once' as const }]
        void client.events.onPermission({
          sessionId: 's', toolCall: { toolCallId: 'q', title, content: [{ type: 'content', content: { type: 'text', text: '# Plan' } }] },
          options,
        }, new AbortController().signal)
        screen.render()
      }
      await flush()
      const folds = Array.from(pane.querySelectorAll<HTMLDetailsElement>('.ai-chat__work'))
      expect(folds).toHaveLength(2)
      expect(folds.every(fold => fold.open)).toBe(true)
      expect(top).toBe(reading ? 80 : 1000)
    } finally {
      rectSpy.mockRestore()
    }
  })

  test('multiple background replies streamed outside working stay visible without altering recorded events', async () => {
    const events: unknown[] = []
    const { chat, clients } = fakeConversation({ onEvent: event => events.push(event) })
    chat.start({ text: 'run checks', attachments: [] })
    await flush()
    const el = document.createElement('div')
    const screen = new ChatMessages(el, { vault: { adapter: {} } } as unknown as App, chat)
    const client = clients[0]
    const draw = async () => {
      screen.render()
      await flush()
    }
    client.say('裏で2つ始めました。')
    client.finish()
    await flush()
    await draw()
    const recordedAfterTurn = events.length

    client.events.onUpdate({ sessionUpdate: 'tool_call', toolCallId: 'a', title: 'Test', status: 'completed' })
    let first = ''
    for (const ch of 'テストは失敗しました。') {
      first += ch
      client.say(ch)
      await draw()
      expect(Array.from(el.querySelectorAll('.ai-chat__reply'), row => row.textContent)).toEqual(['裏で2つ始めました。', first])
    }
    client.events.onUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'ビルドを確認' } })
    await draw()
    expect(Array.from(el.querySelectorAll('.ai-chat__reply'), row => row.textContent))
      .toEqual(['裏で2つ始めました。', 'テストは失敗しました。'])
    let second = ''
    for (const ch of 'ビルドは成功です。') {
      second += ch
      client.say(ch)
      await draw()
      expect(Array.from(el.querySelectorAll('.ai-chat__reply'), row => row.textContent))
        .toEqual(['裏で2つ始めました。', 'テストは失敗しました。', second])
    }
    expect(el.querySelectorAll('.ai-chat__item-actions')).toHaveLength(3)
    expect(events).toHaveLength(recordedAfterTurn)
  })

  test('unfolding a long prompt with Show all does not jump to the bottom when the composer grows', async () => {
    const { chat, clients } = fakeConversation()
    chat.start({ text: Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n'), attachments: [] })
    await flush()
    const el = document.createElement('div')
    const screen = new ChatMessages(el, { vault: { adapter: {} } } as unknown as App, chat)
    clients[0].say('はい。')
    clients[0].finish()
    await flush()
    screen.render()
    await flush()

    const pane = screen.el
    let clientHeight = 300
    let scrollHeight = 300
    let top = 0
    Object.defineProperties(pane, {
      clientHeight: { get: () => clientHeight },
      scrollHeight: { get: () => scrollHeight },
      scrollTop: { get: () => top, set: (value: number) => { top = Math.min(value, scrollHeight - clientHeight) } },
    })
    const showAll = button(pane, 'Show all')
    scrollHeight = 1697
    showAll.click()
    clientHeight = 276
    screen.follow()
    expect(top).toBe(0)
  })

  test('reopening from a Claude JSONL record or session/load keeps post-background replies visible while live follow-ups still fold progress notes', async () => {
    const { pastItems } = await import('@/features/ai-task/chat/ChatTranscript')
    const { claudeUpdates } = await import('@/features/ai-task/sessions/claudeConversation')

    // 1. Reopened from recorded Claude JSONL (Bash run_in_background: true and Agent subagent)
    const lines = [
      { type: 'user', uuid: 'u1', parentUuid: null, cwd: '/vault', message: { role: 'user', content: 'テストとビルドを実行して' } },
      { type: 'assistant', uuid: 'a0', parentUuid: 'u1', cwd: '/vault', message: { id: 'm0', role: 'assistant', content: [{ type: 'text', text: '準備します。' }] } },
      { type: 'assistant', uuid: 'a1', parentUuid: 'a0', cwd: '/vault', message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } }] } },
      { type: 'user', uuid: 'u2', parentUuid: 'a1', cwd: '/vault', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'FAIL', is_error: true }] } },
      { type: 'assistant', uuid: 'a2', parentUuid: 'u2', cwd: '/vault', message: { id: 'm2', role: 'assistant', content: [{ type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'npm run build', run_in_background: true } }] } },
      { type: 'user', uuid: 'u3', parentUuid: 'a2', cwd: '/vault', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't2', content: 'Running in background' }] } },
      { type: 'assistant', uuid: 'a3', parentUuid: 'u3', cwd: '/vault', message: { id: 'm3', role: 'assistant', content: [{ type: 'text', text: 'テストは失敗しました。' }] } },
      { type: 'user', uuid: 'u4', parentUuid: 'a3', cwd: '/vault', origin: { kind: 'task-notification' }, message: { role: 'user', content: '<task-notification>done</task-notification>' } },
      { type: 'assistant', uuid: 'a4', parentUuid: 'u4', cwd: '/vault', message: { id: 'm4', role: 'assistant', content: [{ type: 'thinking', thinking: 'ビルド結果を確認', signature: 'CAMSEioCAQIKDBABQgh0aGlua2luZyIBCQ==' }, { type: 'text', text: 'ビルドは成功です。' }] } },
      { type: 'user', uuid: 'u5', parentUuid: 'a4', cwd: '/vault', message: { role: 'user', content: '下請けでも調べて' } },
      { type: 'assistant', uuid: 'a5', parentUuid: 'u5', cwd: '/vault', message: { id: 'm5', role: 'assistant', content: [{ type: 'tool_use', id: 't3', name: 'Agent', input: { description: '調査', prompt: '原因を探して' } }] } },
      { type: 'user', uuid: 'u6', parentUuid: 'a5', cwd: '/vault', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't3', content: 'launched' }] } },
      { type: 'assistant', uuid: 'a6', parentUuid: 'u6', cwd: '/vault', message: { id: 'm6', role: 'assistant', content: [{ type: 'text', text: '調査を始めました。' }] } },
      { type: 'assistant', uuid: 'a7', parentUuid: 'a6', cwd: '/vault', message: { id: 'm7', role: 'assistant', content: [{ type: 'thinking', thinking: '報告を整理', signature: 'CAMSEioCAQIKDBABQgh0aGlua2luZyIBCQ==' }, { type: 'text', text: '原因は設定漏れです。' }] } },
    ]
    const updates = claudeUpdates(lines, '/vault')
    const { chat: fileChat } = fakeConversation()
    fileChat.showItems(pastItems(updates))
    const fileEl = document.createElement('div')
    const fileScreen = new ChatMessages(fileEl, { vault: { adapter: {} } } as unknown as App, fileChat)
    fileScreen.render()
    await flush()
    expect(Array.from(fileEl.querySelectorAll('.ai-chat__reply'), row => row.textContent)).toEqual([
      'テストは失敗しました。',
      'ビルドは成功です。',
      '調査を始めました。',
      '原因は設定漏れです。',
    ])

    // 2. Reopened via session/load replay, then continued live on the same screen
    const { chat: replayedChat, clients } = fakeConversation({ sessionId: 'session-849', history: updates })
    replayedChat.start()
    await flush()
    const el = document.createElement('div')
    const screen = new ChatMessages(el, { vault: { adapter: {} } } as unknown as App, replayedChat)
    const draw = async () => {
      screen.render()
      await flush()
    }
    await draw()
    expect(Array.from(el.querySelectorAll('.ai-chat__reply'), row => row.textContent)).toEqual([
      'テストは失敗しました。',
      'ビルドは成功です。',
      '調査を始めました。',
      '原因は設定漏れです。',
    ])

    // New live turn on the reopened screen still folds mid-turn progress notes
    replayedChat.send({ text: '直して', attachments: [] })
    await flush()
    const client = clients[0]
    client.say('確認します。')
    client.events.onUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'live-bg',
      title: 'npm run watch',
      kind: 'execute',
      status: 'completed',
      rawInput: { command: 'npm run watch', run_in_background: true },
    })
    client.say('ファイルを直します。')
    client.events.onUpdate({ sessionUpdate: 'tool_call', toolCallId: 'live-edit', title: 'Edit a.ts', kind: 'edit', status: 'completed' })
    client.say('直しました。')
    client.finish()
    await flush()
    client.events.onUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '監視結果' } })
    client.say('監視も通りました。')
    await draw()
    expect(Array.from(el.querySelectorAll('.ai-chat__reply'), row => row.textContent)).toEqual([
      'テストは失敗しました。',
      'ビルドは成功です。',
      '調査を始めました。',
      '原因は設定漏れです。',
      '直しました。',
      '監視も通りました。',
    ])
  })
})
