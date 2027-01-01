import { mountThreadPanel, type PanelThread } from '@/features/coordinator/ThreadPanel'

function thread(name: string, extra: Partial<PanelThread> = {}): PanelThread {
  return {
    chat: { id: name, name, host: 'cursor', updatedAt: Date.now() },
    questions: 0, pendingQuestions: [], ...extra,
  }
}

const first = {
  runId: 'old', taskId: 'task', itemId: 'one', question: 'Can I publish?',
  options: ['Yes', 'No'], recommend: 'No',
}
const second = { ...first, runId: 'new', itemId: 'two', question: 'Also update the draft?' }
const waiting = thread('News', { questions: 2, pendingQuestions: [first, second] })
const pinned = thread('Beta', { pinnedAt: 0, summary: 'Two fixes left' })
const resting = thread('Help')
const groups = {
  waiting: [waiting, thread('Permission')], pinned: [pinned], working: [thread('Video')],
  resting: [resting], closed: [thread('Report'), thread('Archive')],
}

function render() {
  const release = jest.fn()
  const actions = {
    answer: jest.fn(), pin: jest.fn(), resolve: jest.fn(),
    mountConversation: jest.fn((slot: HTMLElement, row: PanelThread) => {
      slot.createDiv({ text: row.chat.host })
      return release
    }),
  }
  const dispose = mountThreadPanel(document.body, { groups, waiting: 2 }, actions)
  return { ...actions, dispose, release }
}

function button(text: string): HTMLButtonElement {
  const match = Array.from(document.querySelectorAll('button'))
    .find(el => !el.closest('[hidden]') && el.textContent?.startsWith(text))
  if (!match) throw new Error(`Missing button: ${text}`)
  return match
}

afterEach(() => document.body.replaceChildren())

test('keeps the supplied order and counts waiting threads, including a permission without a question note', () => {
  render()
  const sections = Array.from(document.querySelectorAll('details'))
  expect(sections.map(section => section.querySelector('summary')?.firstChild?.textContent)).toEqual([
    'Waiting for you · 2', 'Pinned · 1', 'Working · 1', 'Ready to review · 1', 'Resolved · 2',
  ])
  expect(sections.map(section => section.open)).toEqual([true, true, true, true, false])
  expect(sections[0].textContent).toMatch(/News.*Permission/)
  expect(button('Beta').textContent).toContain('Two fixes left')
  expect(button('Video').textContent).toContain('Summary unavailable')
  expect(document.querySelectorAll('[aria-label^="Resolve · "]')).toHaveLength(2)
})

test('answers only the chosen question once with the original object and option, without opening the thread', () => {
  const { answer, mountConversation } = render()
  const choices = document.querySelectorAll('[role="group"]')[1]
  expect(choices.getAttribute('aria-label')).toBe(second.question)
  const [yes, no] = Array.from(choices.querySelectorAll('button'))
  yes.click()
  no.click()
  yes.click()
  button('No').click()
  expect(answer.mock.calls).toEqual([[waiting, second, 'Yes'], [waiting, first, 'No']])
  expect(answer.mock.calls[0][1]).toBe(second)
  expect(mountConversation).not.toHaveBeenCalled()
})

test.each(['row', 'heading'])('restores the focused %s without scrolling the list during a refresh', target => {
  const { dispose } = render()
  const list = document.querySelector<HTMLElement>('.tc-threads__list')!
  const focused = () => target === 'row' ? button('News') : list.querySelector('summary')!
  focused().focus()
  list.scrollTop = 120
  const focus = jest.spyOn(HTMLElement.prototype, 'focus')
  try {
    dispose.update({ groups, waiting: 2 })
    expect(document.activeElement).toBe(focused())
    expect(focus).toHaveBeenCalledWith({ preventScroll: true })
    expect(list.scrollTop).toBe(120)
  } finally {
    focus.mockRestore()
  }
})

test('opens in place, releases just the slot and returns focus to the same expanded row', () => {
  const draft = document.body.createEl('textarea', { value: 'Keep this' })
  const { mountConversation, release, dispose } = render()
  const section = document.querySelectorAll('details')[4]
  section.querySelector('summary')?.click()
  const row = button('Archive')
  row.click()
  expect(mountConversation.mock.calls[0][1]).toBe(groups.closed[1])
  expect(document.body.textContent).toContain('cursor')
  expect(document.activeElement).toBe(button('Back to list'))
  button('Back to list').click()
  expect(section.open).toBe(true)
  expect(document.activeElement).toBe(row)
  expect(release).toHaveBeenCalledTimes(1)
  expect(document.body.textContent).not.toContain('cursor')
  row.click()
  dispose()
  dispose()
  expect(release).toHaveBeenCalledTimes(2)
  expect(draft.isConnected).toBe(true)
  expect(draft.value).toBe('Keep this')
})

test('requests pin, unpin and resolve only for their own rows and ignores stale controls', () => {
  const { pin, resolve, answer, dispose } = render()
  const oldAnswer = button('Yes')
  button('News').click()
  oldAnswer.click()
  const oldPin = button('Pin')
  oldPin.click()
  button('Back to list').click()
  button('Beta').click()
  oldPin.click()
  button('Unpin').click()
  button('Back to list').click()
  const done = button('Resolve')
  done.click()
  done.click()
  expect(pin.mock.calls).toEqual([[waiting, true], [pinned, false]])
  expect(resolve.mock.calls).toEqual([[pinned]])
  dispose()
  oldAnswer.click()
  expect(answer).not.toHaveBeenCalled()
  expect(document.body.children).toHaveLength(0)
})

test('shows the empty message with no actionable rows', () => {
  mountThreadPanel(document.body, {
    waiting: 0, groups: { waiting: [], pinned: [], working: [], resting: [], closed: [] },
  }, { answer: jest.fn(), pin: jest.fn(), resolve: jest.fn(), mountConversation: jest.fn() })
  expect(document.body.textContent).toContain('This project has no threads yet.')
  expect(document.querySelector('button')).toBeNull()
})

test('returns focus to the row and ignores the second click of a double click after redraw', () => {
  const { answer, dispose } = render()
  button('Yes').focus()
  button('Yes').click()
  dispose.update({ groups, waiting: 2 })
  expect(document.activeElement).toBe(button('News'))
  button('Yes').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }))
  expect(answer).toHaveBeenCalledTimes(1)
})

test('without action handlers only opens a thread and goes back, keeping the question visible', () => {
  mountThreadPanel(document.body, { groups, waiting: 2 }, { mountConversation: () => () => {} })
  expect(document.body.textContent).toContain(first.question)
  expect(document.querySelectorAll('button:not(.tc-threads__open)')).toHaveLength(0)
  button('News').click()
  expect(Array.from(document.querySelectorAll('.tc-threads__detail button'), el => el.textContent))
    .toEqual(['Back to list'])
})
