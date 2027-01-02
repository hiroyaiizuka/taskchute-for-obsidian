import { Notice } from 'obsidian'
import { AI_TASK_HOSTS } from '@/features/ai-task/types'
import { AgentProcess, World, type Pane } from './chatTabs/chatTabsWorld'
import { chooseFirst, closeMenu, itemsOfMenu, resized } from './chatTabs/fakeObsidian'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('./chatTabs/fakeObsidian')>('./chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')),
)

let world: World
beforeEach(() => {
  jest.useFakeTimers()
  world = new World(AI_TASK_HOSTS, 'Coach role and memory')
  world.canRead = true
})
afterEach(() => {
  while (world.pane) world.closePane()
  world.turnOff()
  jest.restoreAllMocks()
  jest.useRealTimers()
})

const pass = () => world.pass(600)
async function open(middle = true) {
  world.openPane(middle)
  await pass()
  return world.pane!
}
async function add(p: Pane) {
  p.find('.ai-chat__new')!.click()
  itemsOfMenu().find(item => item.title === 'Claude')!.press()
  await pass()
}
async function send(p: Pane, text: string) {
  p.input!.value = text
  p.input!.dispatchEvent(new Event('input'))
  p.input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
  await pass()
}
const homeKey = 'taskchute-plus.bot-home-chat.v1'
const tabsKey = 'taskchute-plus.bot-chat-tabs.v1'

test('a Bot starts with one permanent home input without starting an AI', async () => {
  const p = await open()
  expect(p.tabs.map(t => t.name)).toEqual(['Home chat'])
  expect(p.tabs[0].close).toBeUndefined()
  expect(p.input?.value).toBe('')
  expect(p.list.querySelector('.bot-view__home')?.textContent).toContain('Home chat')
  expect(p.list.querySelector('.bot-view__all-chats')?.textContent).toContain('1')
  expect(world.processes).toHaveLength(0)
  p.tabs[0].button!.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, button: 1 }))
  await pass()
  expect(p.tabs).toHaveLength(1)
  expect(world.confirm).toBeUndefined()
})

test('an upgrade keeps open chats and separates the new home from history', async () => {
  world.reopenBotThread()
  const p = await open()
  expect(p.tabs.map(t => t.name)).toEqual(['Home chat', 'past-bot'])
  expect(p.shown).toBe('bot-run')
  expect(p.list.querySelector('.bot-view__all-chats')?.textContent).toContain('0')
  expect(world.processes).toHaveLength(0)
})

test('the home follows its first run and is not shared with a recreated Bot', async () => {
  const p = await open()
  expect(p.input?.value).toBe('')
  const blank = p.shown
  await send(p, 'At home')
  expect(p.shown).not.toBe(blank)
  expect(world['storage'].get(homeKey)).toEqual([{ botId: world.bot.id, createdAt: world.bot.createdAt, id: p.shown, defaultHost: 'claude' }])
  world.processes[0].reply()
  await pass()
  const id = p.shown
  await add(p)
  expect(p.tabs[0].id).toBe(id)
  world.closePane()
  world['storage'].set(tabsKey, { [world.bot.id]: { ids: [''], active: '' } })
  const next = await open()
  expect(next.tabs[0].id).toBe(id)
  world.closePane()
  world.bot = { ...world.bot, id: 'other', createdAt: '2030-01-01' }
  const other = await open()
  expect(other.tabs[0].id).not.toBe(id)
  expect(other.input?.value).toBe('')
  expect(other.list.textContent).not.toContain('At home')
})

test('a closed chat comes back from history without sending', async () => {
  const p = await open()
  await p.fromHistory('past-bot')
  expect(p.shown).toBe('bot-run')
  expect(p.list.querySelector('[title="past-bot"]')).not.toBeNull()
  expect(world.processes).toHaveLength(0)
})

const states = ['blank', 'draft', 'attachment', 'working', 'waiting', 'queued', 'unknown'] as const
const locations = ['row', 'tab', 'middle', 'menu'] as const
const scenarios = [1, 2].flatMap(size => states.map(state => ({ size, state })))

function write(p: Pane, value: string) {
  p.input!.value = value
  p.input!.dispatchEvent(new Event('input'))
}

async function setup(size: number, state: typeof states[number], home = false) {
  const a = await open()
  if (!home) await add(a)
  if (state !== 'blank') {
    await send(a, 'Work')
    if (state === 'queued' || state === 'working') world.processes[0].say('I am working')
    else world.processes[0].reply()
    await pass()
  }
  const b = size === 2 ? await open() : a
  expect(b.shown).toBe(a.shown)
  const chat = b.view['conversation']!
  if (state === 'draft') write(b, 'My draft')
  if (state === 'attachment') {
    const file = { name: 'plan.png', type: 'image/png', size: 3, arrayBuffer: () => Promise.resolve(new Uint8Array([1, 2, 3]).buffer) }
    b.input!.dispatchEvent(Object.assign(new Event('paste'), { clipboardData: { files: [file] } }))
  }
  if (state === 'waiting') jest.spyOn(chat, 'needsUser', 'get').mockReturnValue(true)
  if (state === 'queued') await send(b, 'Later')
  if (state === 'unknown') chat.showEvents([], undefined, false, [
    { id: 'uncertain', attempt: 1, intent: 'stopped', evidence: 'unknown', text: 'Check before sending' },
  ])
  await pass()
  if (a !== b) expect(a.input!.value).toBe('')
  return { a, b }
}

function menu(p: Pane) {
  Object.defineProperty(p.find('.ai-chat__tab-row')!, 'clientWidth', { value: 240, configurable: true })
  resized(p.find('.ai-chat__tab-row')!)
  p.find('.ai-chat__tab-one')!.click()
  const items = itemsOfMenu()
  expect(items[0].title).toBe('Home chat')
  expect(items[0].dom.querySelector('button')).toBeNull()
  return items
}

function closeAt(p: Pane, at: typeof locations[number]) {
  if (at === 'row') p.list.querySelector<HTMLElement>('.bot-view__chat-close')!.click()
  if (at === 'tab') p.tabs[1].close!.click()
  if (at === 'middle') p.tabs[1].button!.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, button: 1 }))
  if (at === 'menu') menu(p)[1].dom.querySelector('button')!.click()
}

function snapshot(pane: Pane) {
  return [pane.view['openTabs']?.ids, pane.input?.value, pane.view['screen']?.composer.draft.attachments.length,
    pane.view['conversation']?.queue.map(q => [q.text, q.deliveryWarning])]
}
async function answer(label: string) {
  Array.from(world.confirm!.querySelectorAll('button')).find(b => b.textContent === label)!.click()
  await pass()
}
const sent = () => world.processes.flatMap(p => p.messages)

function checkPrompt(state: typeof states[number]) {
  const text = world.confirm?.textContent
  if (state === 'working' || state === 'waiting' || state === 'queued') expect(text).toContain('AI is working')
  if (['draft', 'attachment', 'queued', 'unknown'].includes(state)) expect(text).toContain('You have 1 unsent message.')
  if (state === 'unknown') expect(text).toMatch(/duplicate/i)
}

test.each(scenarios.flatMap(s => locations.map(at => ({ ...s, at }))))(
  'close $at with $size pane(s), $state checks every input and each shared queue once', async ({ size, state, at }) => {
    const { a, b } = await setup(size, state)
    const before = [snapshot(a), snapshot(b), sent()]
    closeAt(a, at)
    await pass()
    if (state === 'blank') {
      expect(world.confirm).toBeUndefined()
      for (const p of [a, b]) expect(p.view['openTabs']?.ids).toHaveLength(1)
    } else {
      checkPrompt(state)
      await answer('Cancel')
      expect([snapshot(a), snapshot(b), sent()]).toEqual(before)
    }
    expect(sent()).toEqual(state === 'blank' ? [] : ['Work'])
  })

test('a second draft during confirmation requires another decision before closing all panes', async () => {
  const { a, b } = await setup(2, 'draft')
  closeAt(a, 'tab')
  await pass()
  write(a, 'Also mine')
  await answer('Close')
  expect(world.confirm?.textContent).toContain('You have 2 unsent messages.')
  expect(b.input!.value).toBe('My draft')
  await answer('Close')
  for (const p of [a, b]) {
    expect(p.tabs.map(t => t.name)).toEqual(['Home chat'])
    expect(p.input!.value).toBe('')
    expect(p.list.querySelector('.bot-view__all-chats')?.textContent).toContain('2')
  }
  await b.fromHistory('Work')
  expect(b.el.textContent).toContain('Work')
  expect(sent()).toEqual(['Work'])
})

const history = (p: Pane) => p.list.querySelector<HTMLButtonElement>('.bot-view__all-chats')!
const pastRows = (p: Pane) => Array.from(p.list.querySelectorAll<HTMLButtonElement>('.bot-view__history-chat'))

test.each([0, 10, 11])('history expands in place, newest first, with %i chats', async count => {
  const original = world.sessions.get('past-bot')!
  if (!count) world.bot = { ...world.bot, id: 'new', room: 'Bots/Other' }
  for (let i = 1; i < count; i++) {
    const id = 'lesson-' + i
    const startedAt = original.at - i * 1000
    world.sessions.set(id, { ...original, id, at: startedAt })
    world.manager!.getChatThreads()!.keep({ id, host: 'claude', sessionId: id, name: id, bot: world.bot.room, startedAt })
  }
  const p = await open()
  expect(history(p).getAttribute('aria-expanded')).toBe('false')
  history(p).click()
  await pass()
  expect(history(p).getAttribute('aria-expanded')).toBe('true')
  expect(pastRows(p).map(row => row.title)).toEqual(Array.from({ length: Math.min(count, 10) }, (_, i) => i ? 'lesson-' + i : 'past-bot'))
  expect(p.list.querySelector('.bot-view__history .bot-view__chat-close')).toBeNull()
  const more = p.list.querySelector<HTMLButtonElement>('.bot-view__history-more')
  expect(!!more).toBe(count > 10)
  history(p).click()
  await pass()
  expect(pastRows(p)).toHaveLength(0)
  expect(history(p).getAttribute('aria-expanded')).toBe('false')
  if (count > 10) {
    history(p).click()
    await pass()
    p.list.querySelector<HTMLButtonElement>('.bot-view__history-more')!.click()
    await pass()
    expect(chooseFirst('lesson-10')).toBe(true)
    await pass()
    expect(p.shown).toBe('lesson-10')
  }
  expect(world.processes).toHaveLength(0)
})

test('history stays open while a conversation returns to the tabs, continues and closes', async () => {
  const p = await open()
  history(p).click()
  await pass()
  pastRows(p)[0].click()
  await pass()
  expect(history(p).textContent).toContain('0')
  expect(pastRows(p)).toHaveLength(0)
  expect(p.shown).toBe('bot-run')
  expect(sent()).toEqual([])
  await send(p, 'Continue here')
  expect(world.processes[0].currentSessionId).toBe('past-bot')
  world.processes[0].reply()
  await pass()
  await add(p)
  await send(p, 'Fresh lesson')
  world.processes.at(-1)!.reply()
  await pass()
  p.tabs.at(-1)!.close!.click()
  await pass()
  expect(history(p).getAttribute('aria-expanded')).toBe('true')
  expect(pastRows(p).map(row => row.title)).toEqual(['Fresh lesson'])
  expect(sent()).toEqual(['Continue here', 'Fresh lesson'])
  world.closePane()
  expect(history(await open()).getAttribute('aria-expanded')).toBe('false')
})

test('history keeps its rows, focus and scroll during work and ignores an obsolete read', async () => {
  const p = await open()
  document.body.appendChild(p.list)
  try {
    await add(p)
    history(p).click()
    await pass()
    const first = pastRows(p)[0]
    const list = first.parentElement!
    first.focus()
    list.scrollTop = 96
    const read = jest.spyOn(p.view, 'pastBotChats')
    let release!: () => void
    read.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve([]) }))
    await send(p, 'A new task')
    expect(read).toHaveBeenCalled()
    expect(pastRows(p)[0]).toBe(first)
    expect(first.parentElement!.scrollTop).toBe(96)
    expect(document.activeElement).toBe(first)
    world.processes[0].reply()
    await pass()
    release()
    await pass()
    expect(pastRows(p)[0]).toBe(first)
    expect(first.parentElement!.scrollTop).toBe(96)
  } finally {
    p.list.remove()
  }
})

const restart = (p: Pane) => p.find('.bot-view__restart')!

test.each(scenarios)('start fresh with $size pane(s), $state', async ({ size, state }) => {
  const { a, b } = await setup(size, state, true)
  const before = [snapshot(a), snapshot(b), sent()]
  if (state === 'blank') {
    for (const p of [a, b]) expect(restart(p)).toBeUndefined()
    expect(world.confirm).toBeUndefined()
    expect([snapshot(a), snapshot(b), sent()]).toEqual(before)
    return
  }
  const id = a.shown
  const simultaneous = restart(b)
  restart(a).click()
  simultaneous.click()
  await pass()
  if (state !== 'draft' && state !== 'attachment') {
    checkPrompt(state)
    expect(world.confirm?.textContent).toContain('Start fresh')
    await answer('Cancel')
    expect([snapshot(a), snapshot(b), sent()]).toEqual(before)
    restart(a).click()
    await pass()
    await answer('Start fresh')
  }
  expect(world.confirm).toBeUndefined()
  expect(a.shown).not.toBe(id)
  expect(a.shown).toBe(b.shown)
  const carried = state === 'draft' ? ['My draft', 0] : state === 'attachment' ? ['', 1] : ['', 0]
  expect([a.input?.value, snapshot(a)[2]]).toEqual(carried)
  if (b !== a) expect([b.input?.value, snapshot(b)[2]]).toEqual(['', 0])
  for (const p of [a, b]) {
    expect(p.tabs.map(t => t.name)).toEqual(['Home chat'])
    expect(snapshot(p)[3]).toEqual([])
    expect(history(p).textContent).toContain('2')
  }
  if (state === 'draft' || state === 'attachment') {
    await b.fromHistory('Work')
    expect([b.input?.value, snapshot(b)[2]]).toEqual(['', 0])
  }
  expect(sent()).toEqual(['Work'])
})

test('an idle home starts fresh without confirmation and the old conversation resumes only on request', async () => {
  const p = await open()
  await send(p, 'Old question')
  const old = p.shown
  world.processes[0].reply()
  await pass()
  restart(p).click()
  await pass()
  expect(world.confirm).toBeUndefined()
  expect(p.shown).not.toBe(old)
  expect(p.input?.value).toBe('')
  expect(sent()).toEqual(['Old question'])
  await p.fromHistory('Old question')
  expect(p.shown).toBe(old)
  expect(restart(p)).toBeFalsy()
  await send(p, 'A follow-up')
  expect(sent()).toEqual(['Old question', 'A follow-up'])
})

test('an unreadable home still offers a fresh start', async () => {
  world['storage'].set(homeKey, [{ botId: world.bot.id, createdAt: world.bot.createdAt, id: 'missing' }])
  const p = await open()
  expect(p.el.textContent).toContain('The previous chat could not be read.')
  expect(p.tabs[0].close).toBeUndefined()
  restart(p).click()
  await pass()
  expect(p.input?.value).toBe('')
  expect(p.shown).not.toBe('missing')
  expect(sent()).toEqual([])
})

test.each(['row', 'tab', 'restart'] as const)('%s checks the other pane’s own queue even with an empty first pane', async at => {
  // Without a transcript each pane has its own local conversation.
  world.canRead = false
  if (at === 'restart') world['storage'].set(homeKey, [{ botId: world.bot.id, createdAt: world.bot.createdAt, id: 'bot-run' }])
  else world.reopenBotThread()
  world.leaveInBotThread({ id: 'later', text: 'Only on B' }, { id: 'later too', text: 'As well' }, { id: 'unknown', text: 'Unconfirmed on B', isUnknown: true })
  const b = await open()
  const a = await open()
  const local = b.view['conversation']!
  expect(local).not.toBe(a.view['conversation'])
  expect(queued(a)).toHaveLength(0)
  expect(local.queue).toHaveLength(3)
  const before = [snapshot(a), snapshot(b)]
  if (at === 'restart') restart(a).click()
  else closeAt(a, at)
  await pass()
  expect(world.confirm?.textContent).toContain('You have 3 unsent messages.')
  expect(world.confirm?.textContent).toMatch(/duplicate/i)
  await answer('Cancel')
  expect([snapshot(a), snapshot(b)]).toEqual(before)
  expect(sent()).toEqual([])
})

test('archiving a home on the right keeps it available on the left and through a reopen', async () => {
  world['storage'].set(homeKey, [{ botId: world.bot.id, createdAt: world.bot.createdAt, id: 'bot-run' }])
  const p = await open()
  world.openPane(false)
  await pass()
  world.pane!.find('[data-session="past-bot"] [aria-label="Archive"]')!.click()
  await pass()
  expect(p.tabs[0].id).toBe('bot-run')
  expect(p.list.querySelector('.bot-view__home')).not.toBeNull()
  world.closePane()
  world.closePane()
  const back = await open()
  expect(back.shown).toBe('bot-run')
  expect(back.input?.value).toBe('')
  expect(sent()).toEqual([])
})

test('a legacy new chat that gained a session stays separate on upgrade', async () => {
  const p = await open()
  const id = p.shown
  world.closePane()
  world.reopenBotThread()
  const again = await open()
  expect(again.tabs.map(t => t.id)).toEqual([id, 'bot-run'])
  expect(again.shown).toBe('bot-run')
  again.tabs[0].button!.click()
  await pass()
  expect(again.shown).toBe(id)
  expect(again.input!.value).toBe('')
  expect(sent()).toEqual([])
})

test('a returned message from a blank chat can only enter an ordinary new chat', async () => {
  const p = await open()
  const original = p.shown
  await add(p)
  p.view['drafts'].set('', { text: 'For the new chat', attachments: [] }, 'claude')
  p.tabs[0].button!.click()
  await pass()
  expect(p.shown).toBe(original)
  expect(p.input?.value).toBe('')
  await add(p)
  expect(p.input?.value).toBe('For the new chat')
  expect(sent()).toEqual([])
})

test('the restart button never changes tab capacity when switching or resizing', async () => {
  const p = await open()
  await add(p)
  const row = p.find('.ai-chat__tab-row')!
  let available = 390
  // Model the two fixed controls flanking the flexible row. A text action
  // added to the fixed end takes a further 100 px from the tab list.
  Object.defineProperty(row, 'clientWidth', { get: () => available - (p.find('.ai-chat__tabs-end .bot-view__restart') ? 100 : 0) })
  const emptyHome = p.tabs[0].id
  const emptyLayout: [boolean, number][] = []
  for (available of [390, 345, 215, 390]) {
    p.view.openBotChat(emptyHome)
    await pass()
    resized(row)
    expect(restart(p)).toBeUndefined()
    emptyLayout.push([!!p.find('.ai-chat__tab-one'), p.tabs.length])
  }
  await toHome(p)
  await send(p, 'Hello')
  world.processes[0].reply()
  await pass()
  const [home, other] = p.tabs.map(tab => tab.id)
  for (const [index, width] of ([390, 345, 215, 390] as const).entries()) {
    available = width
    p.view.openBotChat(other)
    await pass()
    resized(row)
    const before = p.tabs.map(tab => tab.id)
    const collapsed = !!p.find('.ai-chat__tab-one')
    p.view.openBotChat(home)
    await pass()
    resized(row)
    expect(!!p.find('.ai-chat__tab-one')).toBe(collapsed)
    expect([collapsed, p.tabs.length]).toEqual(emptyLayout[index])
    if (!collapsed) expect(p.tabs.map(tab => tab.id)).toEqual(before)
    expect(restart(p).title).toBe('Start fresh')
    expect(restart(p).getAttribute('aria-label')).toBe('Start fresh')
    expect(restart(p).textContent).toBe(available < 340 ? '' : 'Start fresh')
  }
  expect(sent()).toEqual(['Hello'])
})

test('history stays current in both panes while the other pane opens and closes a past chat', async () => {
  const a = await open()
  const b = await open()
  history(a).click()
  await pass()
  expect(pastRows(a).map(row => row.title)).toEqual(['past-bot'])
  await b.fromHistory('past-bot')
  expect(history(a).getAttribute('aria-expanded')).toBe('true')
  expect(pastRows(a)).toHaveLength(0)
  expect(history(a).textContent).toContain('0')
  closeAt(b, 'tab')
  await pass()
  expect(pastRows(a).map(row => row.title)).toEqual(['past-bot'])
  expect(sent()).toEqual([])
})

test('the other pane’s hidden tab can hold the only queue for a past chat', async () => {
  world.canRead = false
  world.reopenBotThread()
  world.leaveInBotThread({ id: 'later', text: 'Only on B' }, { id: 'later too', text: 'As well' })
  const b = await open()
  const a = await open()
  const local = b.view['conversation']!
  expect(queued(b)).toEqual(['Only on B', 'As well'])
  b.tabs[0].button!.click()
  await pass()
  expect(local.queue).toHaveLength(2)
  expect([queued(a), queued(b)]).toEqual([['Only on B', 'As well'], []])
  closeAt(a, 'tab')
  await pass()
  expect(world.confirm?.textContent).toContain('You have 2 unsent messages.')
  await answer('Cancel')
  b.tabs[1].button!.click()
  await pass()
  expect(local.queue.map(q => q.text)).toEqual(['Only on B', 'As well'])
  // The pane that had them first meanwhile still has them, and this one once that is gone.
  expect([queued(a), queued(b)]).toEqual([['Only on B', 'As well'], []])
  a.tabs[0].button!.click()
  await pass()
  expect([queued(a), queued(b)]).toEqual([[], ['Only on B', 'As well']])
  expect(sent()).toEqual([])
})

async function picture(p: Pane, name = 'sheet.png') {
  const file = { name, type: 'image/png', size: 3, arrayBuffer: () => Promise.resolve(new Uint8Array([1, 2, 3]).buffer) }
  p.input!.dispatchEvent(Object.assign(new Event('paste'), { clipboardData: { files: [file] } }))
  await pass()
}
const images = (p: Pane) => Array.from(p.el.querySelectorAll('.ai-chat__attachment.is-image img')).length
async function pickAi(p: Pane, host: string) {
  p.find('.ai-chat-model-picker__trigger')!.click()
  const dialog = document.querySelector('.ai-chat-model-picker')!
  dialog.querySelector<HTMLButtonElement>(`[data-host="${host}"]`)!.click()
  dialog.querySelector<HTMLButtonElement>('.mod-cta')!.click()
  await pass()
}
const queued = (p: Pane) => Array.from(p.el.querySelectorAll('.ai-chat__queued-text'), el => el.textContent)
async function toHome(p: Pane) {
  p.tabs[0].button!.click()
  await pass()
}

test('changing the AI after writing in Home keeps one Home and one copy of the text', async () => {
  const p = await open()
  write(p, 'hello')
  await pass()
  await pickAi(p, 'codex')
  expect(p.input!.value).toBe('hello')
  expect(p.tabs.map(t => t.name)).toEqual(['Home chat'])
  expect(world.processes.map(a => [a.host, a.isAlive])).toEqual([['claude', false], ['codex', true]])
  p.input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
  await pass()
  expect(world.processes.map(a => a.messages)).toEqual([[], ['hello']])
})

test('changing the AI while Home is still starting replaces Home and stops the first AI', async () => {
  let release!: () => void
  const start = AgentProcess.prototype.newSession
  jest.spyOn(AgentProcess.prototype, 'newSession').mockImplementationOnce(async function (this: AgentProcess) {
    await new Promise<void>(resolve => { release = resolve })
    return start.call(this)
  })
  const p = await open()
  write(p, 'hello')
  await pass()
  await pickAi(p, 'codex')
  release()
  await pass()
  expect(p.tabs.map(t => t.name)).toEqual(['Home chat'])
  expect(p.input!.value).toBe('hello')
  expect(world.processes.map(a => [a.host, a.isAlive])).toEqual([['claude', false], ['codex', true]])
})

test.each(['on screen', 'in background'] as const)(
  'a message from Home that the AI never got (%s) comes back in Home after the right list stops it',
  async where => {
    for (const how of ['signed out', 'opening'] as const) {
      while (world.pane) world.closePane()
      world.turnOff()
      world = new World(AI_TASK_HOSTS, 'Coach role and memory')
      world.canRead = true
      const p = await open()
      if (how === 'signed out') jest.spyOn(AgentProcess.prototype, 'authState').mockResolvedValue('unauthenticated')
      else jest.spyOn(AgentProcess.prototype, 'newSession').mockImplementationOnce(() => new Promise(() => undefined))
      await picture(p)
      await send(p, 'not delivered')
      const right = await open(false)
      if (where === 'in background') {
        closeMenu()
        await add(p)
      }
      right.find('[data-run] [aria-label="Stop and close"]')!.click()
      await pass()
      if (world.confirm) await answer('Stop and close')
      jest.restoreAllMocks()
      if (where === 'on screen') {
        closeMenu()
        await add(p)
      }
      expect(p.input?.value).toBe('')
      await toHome(p)
      expect([p.input?.value, images(p), queued(p)]).toEqual(['not delivered', 1, []])
      expect(right.tabs.map(t => t.name)).toEqual(['New chat'])
      expect(right.el.textContent).not.toContain('not delivered')
      expect(sent()).toEqual([])
    }
  },
)

test('an unsent Home stopped before any prompt reopens as a blank Home input with its draft', async () => {
  const p = await open()
  write(p, 'keep me')
  await pass()
  world.manager!.stopRun(world.manager!.getRuns()[0].id)
  await pass()
  await add(p)
  expect(p.input?.value).toBe('')
  await toHome(p)
  expect(p.el.textContent).not.toContain('The previous chat could not be read.')
  expect(p.input?.value).toBe('keep me')
  expect(sent()).toEqual([])
})

test('an unreadable Home conversation carries a half-written draft into Start fresh', async () => {
  const p = await open()
  await send(p, 'Recorded')
  world.processes[0].reply()
  await pass()
  write(p, 'draft for next')
  await picture(p)
  await add(p)
  world.manager!.stopRun(world.manager!.getRuns()[0].id)
  world.sessions.clear()
  await pass()
  await toHome(p)
  expect(p.el.textContent).toContain('The previous chat could not be read.')
  restart(p).click()
  await pass()
  expect(world.confirm).toBeUndefined()
  expect([p.input?.value, images(p)]).toEqual(['draft for next', 1])
  expect(sent()).toEqual(['Recorded'])
})

test.each(['picture', 'slash text'] as const)(
  'a %s in Home survives a change of AI while a second pane shows Home',
  async what => {
    const a = await open()
    const b = await open()
    if (what === 'picture') await picture(a)
    else {
      write(a, '/plan my week')
      await pass()
    }
    await pickAi(a, 'codex')
    expect([images(a), a.input!.value]).toEqual(what === 'picture' ? [1, ''] : [0, '/plan my week'])
    expect([images(b), b.input!.value]).toEqual([0, ''])
    expect(world.processes).toHaveLength(0)
  },
)

test('separate drafts in two panes on Home both survive a change of AI', async () => {
  const a = await open()
  const b = await open()
  write(a, '/plan A')
  write(b, '/plan B')
  await pass()
  await pickAi(a, 'codex')
  expect(a.input!.value).toBe('/plan A')
  expect(b.input!.value).toBe('/plan B')
})

test.each(['leaves Home', 'is closed'] as const)(
  'a text in Home stays when an empty second pane %s',
  async how => {
    const a = await open()
    const b = await open()
    await picture(a)
    write(a, 'mine')
    await pass()
    await add(a)
    if (how === 'is closed') {
      world.closePane()
      await pass()
    } else await add(b)
    await toHome(a)
    expect([a.input!.value, images(a)]).toEqual(['mine', 1])
  },
)

test('separate texts in two panes on Home are both kept when both panes leave Home', async () => {
  const a = await open()
  const b = await open()
  write(a, 'from A')
  write(b, 'from B')
  await pass()
  await add(a)
  await add(b)
  await toHome(a)
  expect(a.input!.value).toBe('from A\nfrom B')
  await toHome(b)
  expect(b.input!.value).toBe('')
})

test('a text in the second pane stays when both panes are closed and opened again', async () => {
  await open()
  const b = await open()
  write(b, 'mine')
  await pass()
  world.closePane()
  world.closePane()
  await pass()
  const next = await open()
  await toHome(next)
  expect(next.input!.value).toBe('mine')
})

test('changing AI during a reply moves only the draft and leaves the first AI working', async () => {
  const p = await open()
  await send(p, 'first')
  world.processes[0].say('working')
  await pass()
  write(p, 'for the next AI')
  await picture(p)
  await pickAi(p, 'codex')
  expect([p.input?.value, images(p)]).toEqual(['for the next AI', 1])
  expect(world.processes[0].isWorking).toBe(true)
  await toHome(p)
  expect([p.input?.value, images(p)]).toEqual(['', 0])
  expect(sent()).toEqual(['first'])
})

test('leaving Home twice with the same text does not repeat it or resurrect it after clearing', async () => {
  const a = await open()
  const b = await open()
  write(a, 'same')
  await pass()
  write(b, 'same')
  await pass()
  await add(a)
  await add(b)
  await toHome(a)
  expect(a.input?.value).toBe('same')
  write(a, '')
  await add(a)
  await toHome(b)
  expect(b.input?.value).toBe('')
})

test('switching a running blank Home in two panes starts only one replacement', async () => {
  const a = await open()
  const b = await open()
  write(a, 'first draft')
  await pass()
  write(b, 'other draft')
  await pass()
  await pickAi(a, 'codex')
  expect([a.input?.value, b.input?.value]).toEqual(['first draft', 'other draft'])
  expect(world.processes.map(agent => [agent.host, agent.isAlive])).toEqual([['claude', false], ['codex', true]])
  expect(sent()).toEqual([])
})

async function useBotAi(ai: typeof AI_TASK_HOSTS[number]) {
  for (const pane of world.panes) {
    const host = pane.view['host']
    const bots = { ...host.bots!()!, host: () => ai }
    host.bots = () => bots
  }
  for (const update of world.botUpdates) update()
  await pass()
}

test('Home follows a change of the Bot AI before the first message, keeping its attachments', async () => {
  const p = await open()
  await picture(p)
  await useBotAi('codex')
  expect(p.find('.ai-chat-model-picker__trigger')!.getAttribute('aria-label')).toContain('Codex')
  expect(images(p)).toBe(1)
  expect(world.processes).toHaveLength(0)
  await send(p, 'with picture')
  expect(world.processes.map(a => a.host)).toEqual(['codex'])
  expect(sent()).toEqual(['with picture'])
})

test('a Home AI picked in the composer takes precedence over the Bot setting', async () => {
  const p = await open()
  await pickAi(p, 'codex')
  write(p, '/plan')
  await useBotAi('cursor')
  expect(p.input?.value).toBe('/plan')
  await send(p, 'chosen')
  expect(world.processes.map(a => a.host)).toEqual(['codex'])
})

test('a Bot AI change leaves an unsent draft once and starts the new AI on the next edit', async () => {
  const p = await open()
  write(p, 'first')
  await pass()
  await useBotAi('codex')
  expect(p.input?.value).toBe('first')
  expect(world.processes.filter(a => a.isAlive)).toHaveLength(0)
  write(p, 'first edit')
  await pass()
  expect(world.processes.filter(a => a.isAlive).map(a => a.host)).toEqual(['codex'])
  expect(sent()).toEqual([])
})

test('a Bot AI change while Home is in the background applies on return', async () => {
  const p = await open()
  write(p, '/plan')
  await add(p)
  await useBotAi('codex')
  await toHome(p)
  expect(p.input?.value).toBe('/plan')
  expect(p.find('.ai-chat-model-picker__trigger')!.getAttribute('aria-label')).toContain('Codex')
  expect(world.processes).toHaveLength(0)
})

test('closing history keeps the count of readable conversations and retries missing ones', async () => {
  const p = await open()
  const saved = world.sessions.get('past-bot')!
  world.sessions.delete('past-bot')
  history(p).click()
  await pass()
  expect(pastRows(p)).toHaveLength(0)
  history(p).click()
  await pass()
  expect(history(p).textContent).toContain('0')
  world.sessions.set('past-bot', saved)
  history(p).click()
  await pass()
  expect(pastRows(p)).toHaveLength(1)
  expect(history(p).textContent).toContain('1')
})

test('two presses on an unreadable Home leave a single explanation', async () => {
  world['storage'].set(homeKey, [{ botId: world.bot.id, createdAt: world.bot.createdAt, id: 'missing' }])
  const p = await open()
  p.tabs[0].button!.click()
  p.tabs[0].button!.click()
  await pass()
  expect(p.el.textContent.split('The previous chat could not be read.')).toHaveLength(2)
})

function offerHomeSettings() {
  const start = AgentProcess.prototype.newSession
  jest.spyOn(AgentProcess.prototype, 'newSession').mockImplementation(async function (this: AgentProcess) {
    const modes = this.host === 'codex' ? ['agent', 'read-only'] : ['auto', 'plan', 'default']
    this.configOptions = [
      { type: 'select', id: 'mode', category: 'mode', name: 'Mode', currentValue: modes[0], options: modes.map(value => ({ value, name: value })) },
      { type: 'select', id: 'model', category: 'model', name: 'Model', currentValue: 'sonnet', options: [{ value: 'sonnet', name: 'Sonnet' }, { value: 'opus', name: 'Opus' }] },
      { type: 'select', id: 'thought_level', category: 'thought_level', name: 'Effort', currentValue: 'low', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
    ]
    return start.call(this)
  })
}

test.each([
  ['claude', 'plan', 'codex', 1],
  ['claude', 'default', 'codex', 2],
  ['codex', 'read-only', 'claude', 1],
] as const)('Home sends with %s %s after the Bot switches to %s in %i pane(s)', async (from, mode, to, panes) => {
  offerHomeSettings()
  const p = await open()
  await useBotAi(from)
  write(p, 'restricted')
  await pass()
  const other = panes === 2 ? await open() : p
  await other.view['conversation']!.setOption('mode', mode, 'picker')
  await pass()
  await add(p)
  await useBotAi(to)
  await toHome(p)
  p.input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
  await pass()
  expect(world.processes.filter(a => a.messages.length).map(a =>
    [a.host, a.configOptions.find(o => o.id === 'mode')?.currentValue, a.messages])).toEqual([[from, mode, ['restricted']]])
})

test.each(['before', 'during', 'after'] as const)('a model chosen %s launch pins Home even after its run stops', async when => {
  offerHomeSettings()
  const p = await open()
  const choose = () => p.view['conversation']!.setWantedSettings({ model: 'opus', modelSource: 'explicit' })
  if (when === 'before') choose()
  write(p, 'keep this')
  if (when === 'during') choose()
  await pass()
  if (when === 'after') choose()
  await pass()
  await useBotAi('codex')
  expect(world.processes.filter(a => a.isAlive).map(a => a.host)).toEqual(['claude'])
  expect(world.processes[0].configOptions.find(o => o.id === 'model')?.currentValue).toBe('opus')
  world.manager!.stopRun(world.manager!.getRuns()[0].id)
  await pass()
  await add(p)
  await toHome(p)
  await useBotAi('cursor')
  expect(p.find('.ai-chat-model-picker__trigger')!.getAttribute('aria-label')).toContain('Claude')
  expect(p.input?.value).toBe('keep this')
  expect(restart(p)).toBeUndefined()
  await send(p, 'keep this')
  world.processes.at(-1)!.reply()
  await pass()
  restart(p).click()
  await pass()
  expect(p.find('.ai-chat-model-picker__trigger')!.getAttribute('aria-label')).toContain('Cursor')
  expect(sent()).toEqual(['keep this'])
})

test.each(['model', 'effort'] as const)('a %s picked in another Home pane before launch protects the AI across launch', async setting => {
  offerHomeSettings()
  const p = await open()
  const other = await open()
  other.view['conversation']!.setWantedSettings(setting === 'model'
    ? { model: 'opus', modelSource: 'explicit' }
    : { thought_level: 'high', effortSource: 'explicit' })
  await useBotAi('codex')
  expect(p.find('.ai-chat-model-picker__trigger')!.getAttribute('aria-label')).toContain('Claude')
  write(other, 'mine')
  await pass()
  await useBotAi('cursor')
  expect(world.processes.filter(a => a.isAlive).map(a => a.host)).toEqual(['claude'])
  expect([p.input?.value, other.input?.value]).toEqual(['', 'mine'])
})

test('reopening a saved empty Home keeps its AI until the Bot setting changes', async () => {
  world['storage'].set(homeKey, [{ botId: world.bot.id, createdAt: world.bot.createdAt, id: 'new:codex:saved' }])
  const p = await open()
  await useBotAi('claude')
  expect(p.find('.ai-chat-model-picker__trigger')!.getAttribute('aria-label')).toContain('Codex')
  await useBotAi('cursor')
  expect(p.find('.ai-chat-model-picker__trigger')!.getAttribute('aria-label')).toContain('Cursor')
  expect(world.processes).toHaveLength(0)
})

test('after Start fresh a Home that used a picked AI follows the Bot back to its first AI', async () => {
  const p = await open()
  await pickAi(p, 'codex')
  await useBotAi('cursor')
  const label = () => p.find('.ai-chat-model-picker__trigger')!.getAttribute('aria-label')
  expect(label()).toContain('Codex')
  expect(p.view['homeDefault']).toBe('cursor')
  expect(restart(p)).toBeUndefined()
  await send(p, 'First question')
  world.processes.at(-1)!.reply()
  await pass()
  restart(p).click()
  await pass()
  expect(label()).toContain('Cursor')
  await useBotAi('claude')
  expect(label()).toContain('Claude')
  expect(sent()).toEqual(['First question'])
})

function botAiOnOpen() {
  let ai: typeof AI_TASK_HOSTS[number] = 'claude'
  const original = world['host'].bind(world)
  world['host'] = () => {
    const host = original()
    const bots = host.bots!()!
    return { ...host, bots: () => ({ ...bots, host: () => ai }) }
  }
  return (next: typeof ai) => { ai = next }
}

test.each(['closed', 'another Bot', 'reload'])('Home sends to the Bot AI changed while away (%s)', async when => {
  const setAi = botAiOnOpen()
  const bot = world.bot
  await open()
  world.closePane()
  if (when === 'another Bot') {
    world.bot = { ...bot, id: 'other', room: 'Other' }
    await open()
  }
  setAi('codex')
  if (when === 'another Bot') {
    world.closePane()
    world.bot = bot
  }
  if (when === 'reload') world.reload()
  const p = await open()
  expect(world.processes).toHaveLength(0)
  await send(p, 'first')
  expect(world.processes.map(agent => [agent.host, agent.messages])).toEqual([['codex', ['first']]])
})

test('a legacy Home adopts the current default and follows later changes in both directions across reloads', async () => {
  const setAi = botAiOnOpen()
  const id = 'new:cursor:legacy'
  world['storage'].set(homeKey, [{ botId: world.bot.id, createdAt: world.bot.createdAt, id }])
  expect((await open()).shown).toBe(id)
  expect(world['storage'].get(homeKey)).toMatchObject([{ id, defaultHost: 'claude' }])
  setAi('codex')
  world.reload()
  await pass()
  const changed = world.pane!.shown
  expect(changed).toMatch(/^new:codex:/)
  world.reload()
  await pass()
  expect(world.pane!.shown).toBe(changed)
  setAi('claude')
  world.reload()
  await pass()
  expect(world.pane!.shown).toMatch(/^new:claude:/)
  expect(world.processes).toHaveLength(0)
})

test('a picked Home keeps its AI across a closed change and remembers the new default on disk', async () => {
  const setAi = botAiOnOpen()
  const p = await open()
  await pickAi(p, 'codex')
  const id = p.shown
  world.closePane()
  setAi('cursor')
  expect((await open()).shown).toBe(id)
  expect(world['storage'].get(homeKey)).toMatchObject([{ id, defaultHost: 'cursor' }])
  world.reload()
  await pass()
  expect(world.pane!.shown).toBe(id)
  expect(world.processes).toHaveLength(0)
})

test('a failed Home default save leaves the original input and id recoverable', async () => {
  const setAi = botAiOnOpen()
  const p = await open()
  const id = p.shown
  write(p, '/draft')
  world.closePane()
  const storage = world['storage']
  const save = storage.set.bind(storage)
  const fail = jest.spyOn(storage, 'set').mockImplementation((key, value) => {
    if (key === homeKey) throw Error('full')
    return save(key, value)
  })
  setAi('codex')
  const reopened = await open()
  expect(reopened.shown).toBe(id)
  expect(reopened.input?.value).toBe('/draft')
  expect(storage.get(homeKey)).toMatchObject([{ id, defaultHost: 'claude' }])
  fail.mockRestore()
  world.closePane()
  const retry = await open()
  expect(retry.shown).toMatch(/^new:codex:/)
  expect(retry.input?.value).toBe('/draft')
  expect(world.processes).toHaveLength(0)
})

test('the left chat list shows Needs permission for both scheduled and ordinary chats waiting for permission or a question, and returns to time when over or interrupted', async () => {
  const { setObsidianLanguage } = await import('@tests/utils/locale')
  setObsidianLanguage('ja')
  try {
    const p = await open()
    const rowTime = (title: string) =>
      Array.from(p.list.querySelectorAll<HTMLElement>('.bot-view__chat'))
        .find(el => el.title === title)
        ?.querySelector<HTMLElement>('.bot-view__time')

    // 1. Scheduled chat running and waiting in the background while Home stays active
    const scheduled = await world.manager!.startAgentSession({
      host: 'claude',
      cwd: '/vault',
      name: '終わったタスクの片付け 12:10',
      prompt: '',
      bot: world.bot.room,
      isScheduled: true,
    })
    world.isOfSchedule = (_botId, id) => id === scheduled.id
    const scheduledChat = world.manager!.getConversation(scheduled.id)!
    const scheduledAgent = world.processes[0]
    await pass()
    scheduledChat.send({ text: '片付けて', attachments: [] })
    await pass()

    expect(p.list.querySelector('.bot-view__home')?.getAttribute('aria-current')).toBe('true')
    expect(rowTime('終わったタスクの片付け 12:10')?.className).toBe('bot-view__time is-working')
    expect(rowTime('終わったタスクの片付け 12:10')?.textContent).toBe('作業中')

    const allowSchedule = scheduledAgent.events.onPermission({
      sessionId: scheduledAgent.currentSessionId!,
      toolCall: { toolCallId: 'perm-1', title: 'タスクを閉じる' },
      options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
    }, new AbortController().signal)
    await pass()

    expect(rowTime('終わったタスクの片付け 12:10')?.className).toBe('bot-view__time is-waiting')
    expect(rowTime('終わったタスクの片付け 12:10')?.textContent).toBe('許可待ち')

    // Open the scheduled chat, answer permission, and let it finish -> shows time
    Array.from(p.list.querySelectorAll<HTMLButtonElement>('.bot-view__chat'))
      .find(el => el.title === '終わったタスクの片付け 12:10')!.click()
    await pass()
    p.find<HTMLButtonElement>('.ai-chat__card-buttons button')!.click()
    await expect(allowSchedule).resolves.toEqual({ outcome: 'selected', optionId: 'allow' })
    scheduledAgent.reply()
    await pass()

    expect(rowTime('終わったタスクの片付け 12:10')?.className).toBe('bot-view__time')
    expect(rowTime('終わったタスクの片付け 12:10')?.textContent).not.toBe('許可待ち')
    expect(rowTime('終わったタスクの片付け 12:10')?.textContent).not.toBe('作業中')

    // 2. Ordinary chat waiting on a question (empty detail) and then interrupted
    await add(p)
    await send(p, '相談したい')
    const ordinaryAgent = world.processes[1]
    expect(rowTime('相談したい')?.className).toBe('bot-view__time is-working')
    expect(rowTime('相談したい')?.textContent).toBe('作業中')

    const abortQuestion = new AbortController()
    void ordinaryAgent.events.onPermission({
      sessionId: ordinaryAgent.currentSessionId!,
      toolCall: { toolCallId: 'question-1', title: '' },
      options: [{ optionId: 'opt-a', name: 'Option A', kind: 'allow_once' }],
    }, abortQuestion.signal)
    await pass()

    expect(rowTime('相談したい')?.className).toBe('bot-view__time is-waiting')
    expect(rowTime('相談したい')?.textContent).toBe('許可待ち')
    // Tab state dot stays unchanged
    expect(p.find('.ai-chat__tab.is-active .ai-chat__state')?.className).toBe('ai-chat__state is-waiting')

    setObsidianLanguage('en')
    p.view['lastRows'] = ''
    p.view['renderBotRows']()
    expect(rowTime('相談したい')?.textContent).toBe('Needs permission')

    // Interrupted chat is not shown as waiting for permission
    abortQuestion.abort()
    ordinaryAgent.die('crashed')
    await pass()
    expect(rowTime('相談したい')?.className).toBe('bot-view__time')
  } finally {
    setObsidianLanguage('en')
  }
})

test('Start fresh stays hidden for a picked AI, picked model, or unsent draft alone until a message is sent', async () => {
  offerHomeSettings()
  const p = await open()
  expect(restart(p)).toBeUndefined()
  await pickAi(p, 'codex')
  p.view['conversation']!.setWantedSettings({ model: 'opus', modelSource: 'explicit' })
  expect(restart(p)).toBeUndefined()
  write(p, 'Half a thought')
  await picture(p)
  await pass()
  expect(world.processes).toHaveLength(1)
  expect(restart(p)).toBeUndefined()
  await send(p, 'Sent thought')
  expect(restart(p)?.title).toBe('Start fresh')
})

test('Start fresh focuses the new Home input and announces that the previous chat stays in history', async () => {
  const p = await open()
  await send(p, 'Previous topic')
  world.processes[0].reply()
  await pass()
  jest.mocked(Notice).mockClear()
  restart(p).focus()
  restart(p).click()
  await pass()
  expect(restart(p)).toBeUndefined()
  expect(document.activeElement).toBe(p.input)
  expect(jest.mocked(Notice).mock.calls.map(([text]) => text)).toEqual([
    'Started a new chat. The previous chat is in history.',
  ])
  expect(history(p).textContent).toContain('2')
})

test('Start fresh merges distinct drafts across two panes, deduplicates identical drafts, and leaves none on the old chat', async () => {
  const a = await open()
  const b = await open()
  await send(a, 'First talk')
  world.processes[0].reply()
  await pass()
  write(a, 'From A')
  await picture(a)
  write(b, 'From B')
  await pass()
  restart(b).click()
  await pass()
  expect(world.confirm).toBeUndefined()
  expect([b.input?.value, images(b)]).toEqual(['From A\nFrom B', 1])
  expect([a.input?.value, images(a)]).toEqual(['', 0])
  expect(document.activeElement).toBe(b.input)

  await send(b, 'Second talk')
  world.processes.at(-1)!.reply()
  await pass()
  write(a, 'Same line')
  write(b, 'Same line')
  await pass()
  restart(a).click()
  await pass()
  expect(world.confirm).toBeUndefined()
  expect(a.input?.value).toBe('Same line')
  expect(b.input?.value).toBe('')

  await b.fromHistory('First talk')
  expect([b.input?.value, images(b)]).toEqual(['', 0])
})

test('Start fresh confirmation excludes carried drafts from unsent counts and keeps drafts on Cancel or failed save', async () => {
  const p = await open()
  await send(p, 'Running work')
  world.processes[0].say('still working')
  await pass()
  await send(p, 'Queued follow-up')
  write(p, 'Keep in composer')
  await picture(p)
  await pass()

  restart(p).click()
  await pass()
  expect(world.confirm?.textContent).toContain('You have 1 unsent message.')
  await answer('Cancel')
  expect([p.input?.value, images(p), queued(p)]).toEqual(['Keep in composer', 1, ['Queued follow-up']])

  const storage = world['storage']
  const save = storage.set.bind(storage)
  const fail = jest.spyOn(storage, 'set').mockImplementation((key, value) => {
    if (key === homeKey) throw Error('full')
    return save(key, value)
  })
  const before = p.shown
  restart(p).click()
  await pass()
  await answer('Start fresh')
  expect(p.shown).toBe(before)
  expect([p.input?.value, images(p), queued(p)]).toEqual(['Keep in composer', 1, ['Queued follow-up']])

  fail.mockRestore()
  restart(p).click()
  await pass()
  await answer('Start fresh')
  expect(p.shown).not.toBe(before)
  expect([p.input?.value, images(p), queued(p)]).toEqual(['Keep in composer', 1, []])
})

test('a carried image attachment still sends when Start fresh returns Home to an AI without image support', async () => {
  const start = AgentProcess.prototype.newSession
  jest.spyOn(AgentProcess.prototype, 'newSession').mockImplementation(async function (this: AgentProcess) {
    if (this.host === 'codex') this.promptCapabilities = { image: false, embeddedContext: true }
    return start.call(this)
  })
  const p = await open()
  await pickAi(p, 'cursor')
  await useBotAi('codex')
  await send(p, 'On Cursor')
  world.processes[0].reply()
  await pass()

  await picture(p)
  write(p, 'For Codex next')
  await pass()
  restart(p).click()
  await pass()
  expect(p.find('.ai-chat-model-picker__trigger')!.getAttribute('aria-label')).toContain('Codex')
  expect([p.input?.value, images(p)]).toEqual(['For Codex next', 1])

  p.input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
  await pass()
  const cursor = world.processes.find(a => a.host === 'cursor')
  const codex = world.processes.find(a => a.host === 'codex')
  expect(cursor?.messages).toEqual(['On Cursor'])
  expect(codex?.messages).toEqual(['For Codex next'])
  expect(codex?.prompts[0]?.some(block => block.type === 'image')).toBe(false)
})

const notices = () => jest.mocked(Notice).mock.calls.map(([text]) => text)
const restartedNotice = 'Started a new chat. The previous chat is in history.'

test.each(['replied', 'working', 'reopened', 'reopened past'] as const)(
  'Cursor Home announces Start fresh once after checking history (%s)',
  async shape => {
    let p = await open()
    await useBotAi('cursor')
    await send(p, 'Cursor question')
    if (shape === 'working') {
      world.processes[0].say('thinking')
      await pass()
    } else {
      world.processes[0].reply()
      await pass()
    }
    if (shape === 'reopened' || shape === 'reopened past') {
      if (shape === 'reopened past') {
        world.manager!.stopRun(world.manager!.getRuns()[0].id)
        await pass()
      }
      world.reload()
      await pass()
      p = world.pane!
      await useBotAi('cursor')
    }

    jest.mocked(Notice).mockClear()
    restart(p).click()
    await pass()
    if (shape === 'working') await answer('Start fresh')
    expect(notices()).toEqual([restartedNotice])
    expect(history(p).textContent).toContain('2')
  },
)

test('Cursor Home omits the notice when absent from history and never blocks typing, sending, focus, or closing while checking', async () => {
  const p = await open()
  await useBotAi('cursor')

  // 1. Missing on disk -> no notice.
  await send(p, 'Vanished talk')
  const firstSession = world.processes[0].currentSessionId!
  world.processes[0].reply()
  await pass()
  world.sessions.delete(firstSession)
  jest.mocked(Notice).mockClear()
  restart(p).click()
  await pass()
  expect(notices()).toEqual([])

  // 2. While botHistory is checking: closing lock is free, focus is already on input, user can type/send, and later notice does not steal focus.
  await send(p, 'Checked talk')
  world.processes.at(-1)!.reply()
  await pass()
  const sessionHistory = world.manager!.getSessionHistory()!.history
  let releaseCheck!: () => void
  const originalCursorChats = sessionHistory.cursorChats.bind(sessionHistory)
  jest.spyOn(sessionHistory, 'cursorChats').mockImplementationOnce(async (folder, ids) => {
    await new Promise<void>(resolve => { releaseCheck = resolve })
    return originalCursorChats(folder, ids)
  })
  jest.mocked(Notice).mockClear()
  restart(p).focus()
  restart(p).click()
  await world.settle()
  expect(p.view['closing'].size).toBe(0)
  expect(document.activeElement).toBe(p.input)
  expect(notices()).toEqual([])

  await send(p, 'Sent while checking')
  world.processes.at(-1)!.reply()
  await pass()
  const plus = p.find('.ai-chat__new')!
  plus.focus()
  expect(document.activeElement).toBe(plus)
  releaseCheck()
  await pass()
  expect(notices()).toEqual([restartedNotice])
  expect(document.activeElement).toBe(plus)
})

test('Cursor Home suppresses stale, failed, timed-out, closed, or Bot-switched history notices', async () => {
  let p = await open()
  await useBotAi('cursor')
  const sessionHistory = () => world.manager!.getSessionHistory()!.history

  // 1. Consecutive Start fresh: older slow check resolves after newer check without duplicating.
  await send(p, 'First Cursor chat')
  world.processes.at(-1)!.reply()
  await pass()
  const baseCursorChats = sessionHistory().cursorChats.bind(sessionHistory())
  let releaseFirst!: () => void
  jest.spyOn(sessionHistory(), 'cursorChats').mockImplementationOnce(async (folder, ids) => {
    await new Promise<void>(resolve => { releaseFirst = resolve })
    return baseCursorChats(folder, ids)
  })
  jest.mocked(Notice).mockClear()
  restart(p).click()
  await world.settle()
  await send(p, 'Second Cursor chat')
  world.processes.at(-1)!.reply()
  await pass()
  restart(p).click()
  await pass()
  expect(notices()).toEqual([restartedNotice])
  releaseFirst()
  await pass()
  expect(notices()).toEqual([restartedNotice])

  // 2. Check fails with error -> no notice, no error toast.
  await send(p, 'Failing check chat')
  world.processes.at(-1)!.reply()
  await pass()
  jest.spyOn(sessionHistory(), 'cursorChats').mockRejectedValueOnce(new Error('disk offline'))
  jest.mocked(Notice).mockClear()
  restart(p).click()
  await pass()
  expect(notices()).toEqual([])

  // 3. Check takes too long -> times out quietly even if it resolves later.
  await send(p, 'Slow check chat')
  world.processes.at(-1)!.reply()
  await pass()
  let releaseSlow!: () => void
  jest.spyOn(sessionHistory(), 'cursorChats').mockImplementationOnce(async (folder, ids) => {
    await new Promise<void>(resolve => { releaseSlow = resolve })
    return baseCursorChats(folder, ids)
  })
  jest.mocked(Notice).mockClear()
  restart(p).click()
  await world.pass(6_000)
  releaseSlow()
  await pass()
  expect(notices()).toEqual([])

  // 4. Bot changes while waiting -> no notice.
  await send(p, 'Bot switch chat')
  world.processes.at(-1)!.reply()
  await pass()
  let releaseSwitch!: () => void
  jest.spyOn(sessionHistory(), 'cursorChats').mockImplementationOnce(async (folder, ids) => {
    await new Promise<void>(resolve => { releaseSwitch = resolve })
    return baseCursorChats(folder, ids)
  })
  jest.mocked(Notice).mockClear()
  restart(p).click()
  await world.settle()
  world.bot = { ...world.bot, id: 'switched', room: 'Bots/Switched' }
  releaseSwitch()
  await pass()
  expect(notices()).toEqual([])

  // 5. Pane closes while waiting -> no notice.
  world.closePane()
  p = await open()
  await useBotAi('cursor')
  await send(p, 'Closing pane chat')
  world.processes.at(-1)!.reply()
  await pass()
  let releaseClosed!: () => void
  const currentHistory = sessionHistory()
  const currentBase = currentHistory.cursorChats.bind(currentHistory)
  jest.spyOn(currentHistory, 'cursorChats').mockImplementationOnce(async (folder, ids) => {
    await new Promise<void>(resolve => { releaseClosed = resolve })
    return currentBase(folder, ids)
  })
  jest.mocked(Notice).mockClear()
  restart(p).click()
  await world.settle()
  world.closePane()
  releaseClosed()
  await pass()
  expect(notices()).toEqual([])
})

test('a carried draft and image survive an endRun or redraw exception in one place and are sent zero times until Enter', async () => {
  const p = await open()
  await send(p, 'Before failure')
  world.processes[0].reply()
  await pass()

  write(p, 'Precious draft')
  await picture(p)
  await pass()
  expect(sent()).toEqual(['Before failure'])

  jest.spyOn(p.view['host'], 'stop').mockRejectedValueOnce(new Error('stop failed'))
  const onlyBot = p.view['onlyBot']!
  const originalChanged = onlyBot.chatsChanged?.bind(onlyBot)
  let threw = false
  onlyBot.chatsChanged = () => {
    if (!threw) {
      threw = true
      throw new Error('redraw failed')
    }
    originalChanged?.()
  }

  restart(p).click()
  await pass()

  expect(p.view['closing'].size).toBe(0)
  expect(document.activeElement).toBe(p.input)
  expect([p.input?.value, images(p)]).toEqual(['Precious draft', 1])
  expect(sent()).toEqual(['Before failure'])

  // Editing the carried draft warms up the new Home agent but still sends zero prompts.
  write(p, 'Precious draft edited')
  await pass()
  expect(sent()).toEqual(['Before failure'])

  // The previous chat in history holds zero copies of the draft or image.
  world.processes[0].stop()
  await pass()
  await p.fromHistory('Before failure')
  expect([p.input?.value, images(p)]).toEqual(['', 0])

  await toHome(p)
  expect([p.input?.value, images(p)]).toEqual(['Precious draft edited', 1])
  expect(sent()).toEqual(['Before failure'])

  p.input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
  await pass()
  expect(sent()).toEqual(['Before failure', 'Precious draft edited'])
})

type Draft = { text: string; attachments: readonly { name: string }[] }
const parts = (draft?: Draft) => [...(draft?.text.split('\n') ?? []), ...(draft?.attachments ?? []).map(item => item.name)].filter(Boolean)
const held = (p: Pane) => parts(p.view['screen']?.composer.draft)
/** On screen, and set aside for a chat that is not. */
const everywhere = (a: Pane, b: Pane) => [...held(a), ...held(b), ...[...a.view['drafts'].values()].flatMap(parts)].sort()

test.each(['the open tabs are not saved', 'leaving the chat throws', 'opening the new Home throws'] as const)(
  'different drafts in two panes stay in one place each when %s', async fault => {
    const a = await open()
    await send(a, 'Before')
    world.processes[0].reply()
    await pass()
    const b = await open()
    const before = a.shown
    write(a, 'From A')
    await picture(a, 'a.png')
    write(b, 'From B')
    await picture(b, 'b.png')
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    const storage = world['storage']
    const save = storage.set.bind(storage)
    const broken = () => { throw Error('broken') }
    const fail = jest.spyOn(storage, 'set')
    if (fault === 'the open tabs are not saved') {
      fail.mockImplementation((key, value) => key === tabsKey ? broken() : save(key, value))
    } else if (fault === 'leaving the chat throws') jest.spyOn(a.view as unknown as { leaveChat(): void }, 'leaveChat').mockImplementationOnce(broken)
    else jest.spyOn(a.view as unknown as { openTab(): void }, 'openTab').mockImplementationOnce(broken)
    jest.mocked(Notice).mockClear()
    restart(a).click()
    await pass()

    const all = ['From A', 'From B', 'a.png', 'b.png']
    expect(everywhere(a, b)).toEqual(all)
    expect(sent()).toEqual(['Before'])
    fail.mockRestore()
    if (fault === 'the open tabs are not saved') {
      // Nothing has moved: each pane still has its own, and the button works once there is room.
      expect([a.shown, b.shown]).toEqual([before, before])
      expect([held(a), held(b)]).toEqual([['From A', 'a.png'], ['From B', 'b.png']])
      expect(notices()).toHaveLength(1)
      expect(notices()).not.toContain(restartedNotice)
      restart(a).click()
      await pass()
    }
    await toHome(a)
    await toHome(b)
    expect(a.shown).not.toBe(before)
    expect(b.shown).toBe(a.shown)
    expect(everywhere(a, b)).toEqual(all)
    const owner = held(a).length ? a : b
    const other = owner === a ? b : a
    await other.fromHistory('Before')
    expect(held(other)).toEqual([])
    expect(sent()).toEqual(['Before'])

    owner.input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    await pass()
    expect(sent()).toEqual(['Before', 'From A\nFrom B'])
    expect(world.processes.at(-1)!.prompts.at(-1)!.filter(block => block.type === 'image')).toHaveLength(2)
  },
)

test('drafts wait for the new Home when neither the open tabs nor the previous Home can be saved', async () => {
  const a = await open()
  await send(a, 'Before')
  world.processes[0].reply()
  await pass()
  const b = await open()
  write(a, 'From A')
  write(b, 'From B')
  await picture(b, 'b.png')
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  const storage = world['storage']
  const save = storage.set.bind(storage)
  let homes = 0
  const fail = jest.spyOn(storage, 'set').mockImplementation((key, value) => {
    if (key === tabsKey || (key === homeKey && ++homes > 1)) throw Error('full')
    return save(key, value)
  })
  restart(a).click()
  await pass()
  expect(everywhere(a, b)).toEqual(['From A', 'From B', 'b.png'])
  fail.mockRestore()
  while (world.pane) world.closePane()
  const again = await open()
  await toHome(again)
  expect(held(again).sort()).toEqual(['From A', 'From B', 'b.png'])
  expect([...again.view['drafts'].values()].flatMap(parts)).toEqual([])
  expect(sent()).toEqual(['Before'])
})
