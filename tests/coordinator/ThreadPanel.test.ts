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
  expect(sections.map(section => section.open)).toEqual([true, true, true, false, false])
  expect(sections.map(section => section.querySelector('summary')?.firstElementChild?.textContent)).toEqual([
    'Waiting for you', 'Pinned', 'Working', 'Ready to review', 'Resolved',
  ])
  expect(sections[0].querySelector('.tc-section-heading__badge')?.textContent).toBe('2')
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
  document.querySelector<HTMLElement>('.tc-threads__menu summary')!.click()
  const oldPin = button('Pin')
  oldPin.click()
  button('Back to list').click()
  button('Beta').click()
  oldPin.click()
  document.querySelector<HTMLElement>('.tc-threads__menu summary')!.click()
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

test('shows a pinned working thread’s full title, activity and list summary without repeating the summary in detail', () => {
  const { dispose } = render()
  const name = 'Review the course registration page with the editorial team'
  const active = thread(name, { pinnedAt: 1, activity: 'working', summary: 'Checking links' })
  dispose.update({ groups: { ...groups, pinned: [active] }, waiting: 2 })
  const open = button(name)
  expect(open.title).toBe([name, 'Pinned · Working', 'Checking links'].join('\n'))
  expect(open.querySelector('[data-icon="clock"]')).not.toBeNull()
  open.click()
  const detail = document.querySelector('.tc-threads__detail')!
  expect(detail.textContent).toContain(name)
  expect(detail.textContent).toContain('Pinned · Working')
  expect(detail.textContent).not.toContain('Checking links')
  dispose.update({ groups: { ...groups, pinned: [pinned, { ...active, summary: 'Links checked' }] }, waiting: 2 })
  expect(document.querySelectorAll<HTMLButtonElement>('.tc-threads__pinned .tc-threads__open')[1].title).toContain('Links checked')
  expect(detail.textContent).not.toContain('Links checked')
  expect(detail.textContent).not.toContain('Checking links')
})

test('keeps resolved threads available below the no-active-threads hint', () => {
  const { dispose } = render()
  expect(document.querySelector('.tc-threads__waiting summary .tc-section-heading__badge')?.textContent).toBe('2')
  dispose.update({ groups: { waiting: [], pinned: [], working: [], resting: [], closed: groups.closed }, waiting: 0 })
  expect(document.querySelector('.tc-threads__empty')?.textContent).toBe('There are no threads in progress.')
  const resolved = document.querySelector('details')!
  expect(resolved.open).toBe(false)
  expect(resolved.querySelector('summary .tc-section-heading__count')?.textContent).toBe('2')
  expect(resolved.querySelector('summary .tc-section-heading__arrow[data-icon="chevron-down"]')).not.toBeNull()
  resolved.querySelector('summary')!.click()
  expect(resolved.open).toBe(true)
  button('Archive').click()
  expect(document.querySelector('.tc-threads__title')?.textContent).toBe('Archive')
})

test('the open menu cannot pin or resolve a stale thread after a refresh', () => {
  const { dispose, pin, resolve } = render()
  button('Beta').click()
  document.querySelector<HTMLElement>('.tc-threads__menu summary')!.click()
  const old = button('Unpin')
  const done = document.querySelector<HTMLButtonElement>('.tc-threads__bar .tc-threads__resolve')!
  dispose.update({ groups: { ...groups, pinned: [], waiting: [{ ...pinned, activity: 'waiting' }] }, waiting: 1 })
  old.click()
  done.click()
  expect(pin).not.toHaveBeenCalled()
  expect(resolve).not.toHaveBeenCalled()
  expect(document.querySelector('.tc-threads__bar .tc-threads__resolve')).toBeNull()
})

test('every heading keeps its count and arrow in both positions', () => {
  render()
  const headings = Array.from(document.querySelectorAll('summary'))
  const counts = ['2', '1', '1', '1', '2']
  for (const open of [false, true]) {
    headings.forEach((heading, index) => {
      const section = heading.closest('details')!
      if (section.open !== open) heading.click()
      expect(section.open).toBe(open)
      const count = heading.children[1]
      expect(count?.classList.contains(index ? 'tc-section-heading__count' : 'tc-section-heading__badge')).toBe(true)
      expect(count.textContent).toBe(counts[index])
      expect(count.nextElementSibling?.getAttribute('data-icon')).toBe('chevron-down')
    })
  }
})

test('keeps fold choices across refreshes and temporary empty groups until the panel closes', () => {
  const { dispose } = render()
  const sections = () => Array.from(document.querySelectorAll('details'))
  const chosen = [false, false, false, true, true]
  sections().forEach((section, index) => {
    if (section.open !== chosen[index]) section.querySelector('summary')!.click()
  })
  dispose.update({ groups, waiting: 2 })
  expect(sections().map(section => section.open)).toEqual(chosen)
  dispose.update({ groups: { ...groups, pinned: [], closed: [] }, waiting: 2 })
  expect(sections()).toHaveLength(3)
  dispose.update({ groups, waiting: 2 })
  expect(sections().map(section => section.open)).toEqual(chosen)
  dispose()
  render()
  expect(sections().map(section => section.open)).toEqual([true, true, true, false, false])
})

test('opens the folded review group when the focused working thread moves there', () => {
  const { dispose } = render()
  const review = () => document.querySelector<HTMLDetailsElement>('.tc-threads__resting')!
  expect(review().open).toBe(false)
  button('Video').focus()
  dispose.update({ groups: { ...groups, working: [], resting: [resting, ...groups.working] }, waiting: 2 })
  expect(review().open).toBe(true)
  expect(document.activeElement).toBe(button('Video'))
})

test('restores the chosen fold after focus leaves an automatically opened review group', () => {
  const { dispose } = render()
  const review = () => document.querySelector<HTMLDetailsElement>('.tc-threads__resting')!
  const moved = { groups: { ...groups, working: [], resting: [resting, ...groups.working] }, waiting: 2 }
  const heading = review().querySelector('summary')!
  heading.click()
  heading.click()
  expect(review().open).toBe(false)

  button('Video').click()
  dispose.update(moved)
  button('Back to list').click()
  expect(review().open).toBe(true)
  dispose.update(moved)
  expect(review().open).toBe(true)
  expect(document.activeElement).toBe(button('Video'))

  button('Beta').focus()
  dispose.update(moved)
  expect(review().open).toBe(false)
})

test('refresh keeps focus on the same group heading and leaves its fold unchanged', () => {
  const { dispose } = render()
  const review = () => document.querySelector<HTMLDetailsElement>('.tc-threads__resting')!
  review().querySelector('summary')!.focus()
  dispose.update({ groups: { ...groups, pinned: [] }, waiting: 2 })
  expect(document.activeElement).toBe(review().querySelector('summary'))
  expect(review().open).toBe(false)
})

test('a thread refresh leaves the mounted conversation, selection and focus alone', () => {
  const { dispose, mountConversation, release } = render()
  button('Beta').click()
  const input = document.querySelector<HTMLElement>('.tc-threads__slot')!.createEl('textarea')
  const log = input.parentElement!.createDiv({ text: 'History' })
  log.scrollTop = 47
  input.value = 'Still typing'
  input.focus()
  input.setSelectionRange(1, 4)
  dispose.update({ groups: { ...groups, pinned: [{ ...pinned, activity: 'working' }] }, waiting: 2 })
  expect(mountConversation).toHaveBeenCalledTimes(1)
  expect(release).not.toHaveBeenCalled()
  expect(log.isConnected && log.textContent).toBe('History')
  expect(log.scrollTop).toBe(47)
  expect(document.activeElement).toBe(input)
  expect(input.value.slice(input.selectionStart, input.selectionEnd)).toBe('til')
  expect(document.querySelector('.tc-threads__bar')?.textContent).toContain('Beta')
  expect(document.querySelector('.tc-threads__bar')?.textContent).toContain('Working')
  dispose()
  expect(release).toHaveBeenCalledTimes(1)
})
