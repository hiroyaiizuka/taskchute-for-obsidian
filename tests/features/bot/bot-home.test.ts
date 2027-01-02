import { t } from '@/i18n'
import { setObsidianLanguage } from '@tests/utils/locale'
import { BotStore } from '@/features/bot/BotStore'
import { BotHome, type BotHomeHost } from '@/features/bot/ui/BotHome'
import { BotView } from '@/features/bot/ui/BotView'
import { BotJobModal } from '@/features/bot/ui/BotJobModal'
import { BotVault } from './botVault'

jest.mock('obsidian', () => ({
  ...jest.requireActual<Record<string, unknown>>('obsidian'),
  Menu: class {
    addItem = jest.fn()
    addSeparator = jest.fn()
    showAtPosition = jest.fn()
  },
  stringifyYaml: (value: unknown) => jest.requireActual<{ stringify: (value: unknown) => string }>('yaml').stringify(value),
}))

async function setup(goals: BotHomeHost['goals'] = () => []) {
  const vault = new BotVault()
  const app = Object.assign(vault.app, { loadLocalStorage: jest.fn(), saveLocalStorage: jest.fn() })
  const store = new BotStore(app, vault.paths)
  const bot = await store.create('Course', [])
  await store.addItem({ bot: bot.id, question: 'Continue?', options: ['Yes', 'No'], reason: 'Work stalled.', dedupeKey: 'course' })
  await store.reload()
  const [{ itemId }] = store.items(bot.id)
  const drawer = document.body.createDiv()
  const el = drawer.createDiv()
  const makeTask = jest.fn().mockResolvedValue(undefined)
  const home = new BotHome(el, {
    app, store, runner: { host: 'elsewhere', waitingTasks: () => [] }, goals, makeTask,
  } as unknown as BotHomeHost)
  const draw = () => home.draw(bot)
  store.onChange(draw)
  draw()
  const find = (selector: string) => el.querySelector<HTMLElement>(selector)!
  const row = () => find('.tc-bot-item-row')
  const input = () => el.querySelector('textarea')!
  return { store, itemId, drawer, el, draw, find, row, input, app, makeTask }
}

afterEach(() => document.body.empty())

test('another tab opens at the top, and a tab drawn again stays where it was scrolled to', async () => {
  const { app, store } = await setup()
  const { vault } = app
  Object.assign(vault, { getFileByPath: (path: string) => vault.getAbstractFileByPath(path) })
  const [bot] = store.bots
  const chat = { bot: bot.room, outputs: [] as { path: string; at: number }[], updatedAt: 1 }
  const service = { store, chats: { canOpen: true }, runner: { host: 'elsewhere', waitingTasks: () => [], waitingCount: () => 0 } }
  const plugin = {
    app, settings: { aiTaskEnabled: true }, licenseManager: { isActive: () => true }, sharedChats: { list: () => [chat] },
  }
  const view = new BotView({ app } as never, plugin as never, service as never, jest.fn())
  const mainEl = document.body.createDiv()
  const built = `bot:${bot.id}:${bot.createdAt}:${bot.room}:true`
  const contentEl = document.body
  Object.assign(view, { app, contentEl, rowsEl: contentEl.createDiv(), mainEl, sideEl: mainEl.createDiv(), built, drawList: jest.fn() })
  const content = () => mainEl.querySelector<HTMLElement>('.bot-view__content')!
  view['buildSide'](bot)

  const changes = {
    memo: async () => {
      await vault.modify(store.noteFile(`${bot.room}/MEMORY.md`)!, 'Rewritten overnight.')
      return () => content().querySelector<HTMLTextAreaElement>('[data-note="MEMORY.md"]')?.value === 'Rewritten overnight.'
    },
    outputs: async () => {
      const { path } = await vault.create('New.md', '')
      chat.outputs.push({ path, at: 1 })
      return () => content().querySelectorAll('.ai-product').length === 1
    },
    home: async () => {
      await store.addItem({ bot: bot.id, question: 'And now?', options: ['Yes', 'No'], reason: 'Work stalled.', dedupeKey: 'next' })
      await store.reload()
      return () => content().querySelectorAll('.tc-bot-item-row').length === 2
    },
  }
  for (const tab of ['memo', 'outputs', 'home'] as const) {
    content().scrollTop = 250
    mainEl.querySelector<HTMLButtonElement>(`[data-tab="${tab}"]`)!.click()
    expect(content().classList.contains(`is-${tab}`)).toBe(true)
    expect(content().scrollTop).toBe(0)

    content().scrollTop = 250
    view['draw']()
    expect(content().scrollTop).toBe(250)
    const isShown = await changes[tab]()
    view['draw']()
    await new Promise((resolve) => window.setTimeout(resolve))
    expect(isShown()).toBe(true)
    expect(content().scrollTop).toBe(250)
  }
})

test('the column of a bot is closed and opened by two buttons, and the count is before the icon', async () => {
  const { app, store } = await setup()
  const [bot] = store.bots
  const service = { store, runner: { host: 'elsewhere', waitingTasks: () => [], waitingCount: () => 12 } }
  const view = new BotView({ app } as never, { app, settings: {} } as never, service as never, jest.fn())
  const main = document.body.createDiv()
  const saved = new Map<string, unknown>()
  Object.assign(app, { loadLocalStorage: (key: string) => saved.get(key), saveLocalStorage: (key: string, data: unknown) => saved.set(key, data) })
  Object.assign(view, { app, mainEl: main, sideEl: main.createDiv(), chat: {} })
  view['drawSideButton'](main)
  view['buildSide'](bot)
  view['showSide']()
  const open = main.querySelector<HTMLElement>('.bot-view__open-side')!
  const close = main.querySelector<HTMLElement>('.bot-view__side-top > .bot-view__close-side')!
  expect(open.firstElementChild?.className).toContain('bot-badge')
  expect([close, open].map((el) => el.getAttribute('aria-label'))).toEqual(['Close the right column', 'Open the right column'])

  close.click()
  expect(main.classList.contains('is-side-open')).toBe(false)
  expect(document.activeElement).toBe(open)
  expect(open.textContent).toBe('12')
  expect([...saved]).toEqual([['taskchute-plus.bot-side-closed.v1', true]])
  open.click()
  expect(main.classList.contains('is-side-open')).toBe(true)
  expect(document.activeElement).toBe(close)
})

test('only the Home list has section spacing across cards, redraws, tabs and bots', async () => {
  const { app, store } = await setup()
  const [first] = store.bots
  const second = await store.create('Other', [])
  const side = document.body.createDiv()
  const service = { store, runner: { host: 'elsewhere', waitingTasks: () => [] } }
  const view = new BotView({ app } as never, { app, settings: {} } as never, service as never, jest.fn())
  Object.assign(view, { app, sideEl: side })
  const click = (selector: string) => side.querySelector<HTMLButtonElement>(selector)!.click()
  const content = () => side.querySelector<HTMLElement>('.bot-view__content')!
  const hasSections = () => content().classList.contains('has-sections')
  view['buildSide'](first)
  expect(hasSections()).toBe(true)
  click('.tc-bot-item-row')
  expect(hasSections()).toBe(false)
  view['home']!.draw(first)
  expect(hasSections()).toBe(false)
  click('.tc-bot-item-card__back')
  expect(hasSections()).toBe(true)
  view['home']!.draw(first)
  expect(hasSections()).toBe(true)
  for (const tab of ['memo', 'outputs']) {
    click(`[data-tab="${tab}"]`)
    expect(content().classList.contains(`is-${tab}`)).toBe(true)
    expect(hasSections()).toBe(false)
    click('[data-tab="home"]')
    expect(hasSections()).toBe(true)
  }
  click('.tc-bot-item-row')
  view['buildSide'](second)
  expect(hasSections()).toBe(true)
  expect(side.querySelector('.tc-bot-item-row')).toBeNull()
  view['buildSide'](first)
  expect(hasSections()).toBe(true)
  expect(side.querySelector('.tc-bot-item-row')).not.toBeNull()
})

test('Home opens only questions and suggestions, with completed items last', async () => {
  const { el } = await setup()
  expect(Array.from(el.querySelectorAll<HTMLElement>('[data-section]'), (section) => [
    section.dataset.section, section.querySelector('button')?.getAttribute('aria-expanded'),
  ])).toEqual([
    ['items', 'true'], ['suggestions', 'true'], ['schedule', 'false'], ['runs', 'false'], ['done', 'false'],
  ])
})

test('saved open and closed sections override only their own defaults across redraws', async () => {
  const { app, draw, find } = await setup()
  const key = 'taskchute-plus.bot-folded.v1'
  const saved = { schedule: false, suggestions: true }
  app.loadLocalStorage.mockReturnValue(saved)
  draw()
  const toggle = (name: string) => find(`[data-section="${name}"] .bot-section__fold`)
  expect(app.loadLocalStorage).toHaveBeenCalledWith(key)
  expect(toggle('schedule').getAttribute('aria-expanded')).toBe('true')
  expect(toggle('suggestions').getAttribute('aria-expanded')).toBe('false')
  expect(toggle('done').getAttribute('aria-expanded')).toBe('false')
  toggle('done').click()
  expect(app.saveLocalStorage).toHaveBeenCalledWith(key, { ...saved, done: false })
  app.loadLocalStorage.mockReturnValue(app.saveLocalStorage.mock.calls[0][1])
  draw()
  expect(toggle('done').getAttribute('aria-expanded')).toBe('true')
})

test('each toggle keeps its count immediately before its arrow when open and closed', async () => {
  const { el, store, itemId, find } = await setup()
  const buttons = el.querySelectorAll<HTMLButtonElement>('.bot-section__fold')
  for (const [index, button] of Array.from(buttons).entries()) {
    for (const expanded of [index < 2, index >= 2]) {
      expect(button.getAttribute('aria-expanded')).toBe(String(expanded))
      const arrow = button.querySelector('[data-icon="chevron-down"]')
      expect(arrow?.previousElementSibling?.textContent).toBe(String([1, 0, 2, 0, 0][index]))
      button.click()
    }
  }
  expect(find('[data-section="items"] .tc-section-heading__badge').textContent).toBe('1')
  await store.answer(itemId, 'Yes')
  expect(find('[data-section="items"] .tc-section-heading__count').textContent).toBe('0')
  expect(el.querySelector('.tc-section-heading__badge')).toBeNull()
})

test('only a failed latest run marks the folded heading with an accessible warning', async () => {
  const { store, find } = await setup()
  const [bot] = store.bots
  const heading = () => find('[data-section="runs"] .bot-section__fold')
  const warning = () => heading().querySelector('[role="img"][aria-label="Failed"]')
  expect(warning()).toBeNull()
  const id = await store.addRun(bot, { kind: 'patrol', status: 'failed', skipped: null })
  expect(warning()?.getAttribute('data-icon')).toBe('circle-x')
  expect(heading().getAttribute('aria-expanded')).toBe('false')
  for (const status of ['running', 'skipped', 'done'] as const) {
    await store.endRun(bot, id, { status, text: '' })
    expect(warning()).toBeNull()
  }
})

test('the goal menu and add schedule button leave their sections open and closed respectively', async () => {
  const { app, find } = await setup(() => [{ name: 'Course', path: 'course' }])
  const open = jest.spyOn(BotJobModal.prototype, 'open').mockImplementation(() => undefined)
  try {
    find('.bot-goal').click()
    find('.bot-schedule__add').click()
    expect(open).toHaveBeenCalledTimes(1)
    expect(app.saveLocalStorage).not.toHaveBeenCalled()
    expect(find('[data-section="items"] .bot-section__fold').getAttribute('aria-expanded')).toBe('true')
    expect(find('[data-section="schedule"] .bot-section__fold').getAttribute('aria-expanded')).toBe('false')
  } finally {
    open.mockRestore()
  }
})

test('the Japanese schedule heading is shorter than the default note name', async () => {
  setObsidianLanguage('ja')
  try {
    const { find } = await setup()
    expect(find('[data-section="schedule"] .bot-section__fold > span:first-child').textContent).toBe('予定')
    expect(t('bot.schedule.title')).toBe('スケジュール')
  } finally {
    setObsidianLanguage('en')
  }
})

test('a suggestion opens in place, stays open on redraw and keeps both actions', async () => {
  const { store, app, find, draw, makeTask } = await setup()
  const [bot] = store.bots
  await store.addSuggestion(bot, { title: 'Plan a course', reason: 'New audience', project: null })
  await store.reload()
  const [suggestion] = store.suggestions(bot.id)
  const summary = () => find('[data-suggestion] button[aria-expanded]')
  const details = () => find('.bot-suggestion__details')
  expect(summary()).toBeInstanceOf(HTMLButtonElement)
  expect(summary().getAttribute('aria-expanded')).toBe('false')
  expect(summary().title).toBe(suggestion.title)
  expect(summary().textContent).toMatch(/Plan a course.*\d+:\d\d/)
  expect(details().hidden).toBe(true)
  summary().click()
  draw()
  expect(summary().getAttribute('aria-expanded')).toBe('true')
  expect(details().hidden).toBe(false)
  expect(summary().textContent).toContain(suggestion.title)
  expect(details().textContent).not.toContain(suggestion.title)
  expect(details().textContent).toContain(suggestion.reason)
  find('[data-suggestion] .bot-card__actions button').click()
  expect(makeTask).toHaveBeenCalledWith(bot, suggestion)
  summary().click()
  draw()
  expect(details().hidden).toBe(true)
  expect(app.saveLocalStorage).not.toHaveBeenCalled()
  summary().click()
  const dismiss = jest.spyOn(store, 'setSuggestion')
  find('[data-suggestion] button[aria-label="Dismiss"]').click()
  await dismiss.mock.results[0].value
  expect(dismiss).toHaveBeenCalledWith(bot, suggestion.suggestionId, 'dismissed')
})

test('a single row opens in place, keeps the draft across redraws and returns before the drawer closes', async () => {
  const { drawer, el, draw, find, row, input } = await setup()
  expect(row().children).toHaveLength(3)
  expect(find('.tc-bot-item-row__title').textContent).toBe('Continue?')
  expect(find('.tc-bot-item-row__time').textContent).toMatch(/\d+:\d\d/)
  expect(el.textContent).not.toContain('Work stalled.')
  row().click()
  expect(row()).toBeNull()
  expect(find('.tc-bot-item-card__reason').textContent).toBe('Work stalled.')
  const text = input()
  text.focus()
  text.value = 'Draft'
  text.dispatchEvent(new Event('input'))
  text.setSelectionRange(1, 3)
  draw()
  expect(input()).toBe(text)
  expect(document.activeElement).toBe(text)
  expect([text.value, text.selectionStart, text.selectionEnd]).toEqual(['Draft', 1, 3])
  const close = jest.fn()
  drawer.addEventListener('keydown', close)
  const escape = () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  escape()
  expect(close).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(row())
  escape()
  expect(close).toHaveBeenCalledTimes(1)
  row().click()
  expect(input().value).toBe('Draft')
  find('.tc-bot-item-card__back').click()
  expect(document.activeElement).toBe(row())
})

test('option, completed history, and free follow-up use the same item', async () => {
  const { store, itemId, find, row, input, el } = await setup()
  const answer = jest.spyOn(store, 'answer')
  row().click()
  find('.tc-bot-item-card__option').click()
  await answer.mock.results[0].value
  expect(answer).toHaveBeenCalledWith(itemId, 'Yes')
  const turn = store.item(itemId)!.exchanges[0]
  await store.received(itemId, { exchangeId: turn.id, reply: 'Understood.' })
  expect(el.textContent).toContain('Understood.')
  find('.tc-bot-item-card__back').click()
  expect(row().closest('[data-section]')?.getAttribute('data-section')).toBe('done')
  find('[data-section="done"] .bot-section__fold').click()
  row().click()
  expect(Array.from(el.querySelectorAll('.tc-bot-item-card__turn-text'), (node) => node.textContent)).toEqual(['Yes', 'Understood.'])
  input().value = 'After lunch'
  input().dispatchEvent(new Event('input'))
  find('.tc-bot-item-card__send').click()
  await answer.mock.results[1].value
  expect(answer).toHaveBeenLastCalledWith(itemId, 'After lunch')
  expect(store.item(itemId)?.status).toBe('in_progress')
  expect(el.textContent).toContain('After lunch')
})

test('two rapid clicks on one option submit one answer, even across a redraw', async () => {
  const { store, itemId, row, find, draw } = await setup()
  const answer = jest.spyOn(store, 'answer')
  row().click()
  find('.tc-bot-item-card__option').click()
  draw()
  find('.tc-bot-item-card__option').click()
  await Promise.all(answer.mock.results.map((result) => result.value))
  find('.tc-bot-item-card__option').click()
  expect(store.item(itemId)?.exchanges).toHaveLength(1)
  expect(answer).toHaveBeenCalledTimes(1)
})

test('Escape stays in the drawer if the completed row cannot take focus', async () => {
  const { store, itemId, drawer, row, input, el } = await setup()
  row().click()
  await store.answer(itemId, 'Yes')
  await store.received(itemId, { exchangeId: store.item(itemId)!.exchanges[0].id, reply: 'OK.' })
  const close = jest.fn()
  drawer.addEventListener('keydown', close)
  input().focus()
  // jsdom does not implement focus rejection for a display:none ancestor.
  const focus = jest.spyOn(HTMLButtonElement.prototype, 'focus').mockImplementation(() => undefined)
  try {
    input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(document.activeElement).toBe(el)
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(close).toHaveBeenCalledTimes(1)
  } finally {
    focus.mockRestore()
  }
})

async function draftScreen() {
  const { store, itemId } = await setup()
  const item = store.item(itemId)!
  const [bot] = store.bots
  const answer = jest.spyOn(store, 'answer')
  const host = {
    app: { loadLocalStorage: jest.fn() }, runner: { host: 'elsewhere', waitingTasks: () => [] }, goals: () => [],
    store: {
      items: (id: string) => [{ ...item, bot: id }, { ...item, bot: id, itemId: 'second' }],
      suggestions: () => [], runs: () => [], answer,
    },
  } as unknown as BotHomeHost
  const screen = () => document.body.createDiv({ cls: 'bot-view__main' })
  const main = screen()
  function open(botId = bot.id, index = 0, view = main) {
    view.empty()
    const panel = view.createDiv().createDiv()
    const home = new BotHome(panel, host)
    home.draw({ ...bot, id: botId })
    panel.querySelectorAll<HTMLButtonElement>('.tc-bot-item-row')[index].click()
    const input = panel.querySelector('textarea')!
    const send = panel.querySelector<HTMLButtonElement>('.tc-bot-item-card__send')!
    const type = (text: string) => {
      input.value = text
      input.dispatchEvent(new Event('input'))
    }
    return { input, send, type }
  }
  return { screen, open, answer }
}

test('a rebuilt panel restores only this screen, bot and question', async () => {
  const { screen, open } = await draftScreen()
  open().type('Friday')
  expect(open(undefined, 1).input.value).toBe('')
  const other = open('other')
  expect(other.input.value).toBe('')
  other.type('Monday')
  expect(open(undefined, 0, screen()).input.value).toBe('')
  expect(open().input.value).toBe('Friday')
  expect(open('other').input.value).toBe('Monday')
})

test.each(['success', 'failure', 'edited', 'retyped'])('reopening during submission preserves the right draft on %s', async (result) => {
  const { open, answer } = await draftScreen()
  let finish!: () => void
  const pending = new Promise<void>((resolve, reject) => {
    finish = () => result === 'failure' ? reject(new Error('write failed')) : resolve()
  })
  answer.mockReturnValueOnce(pending)
  const first = open()
  first.type('Friday')
  first.send.click()
  const back = open()
  expect(back.input.value).toBe('Friday')
  if (result === 'edited') back.type('Saturday')
  if (result === 'retyped') {
    back.type('')
    back.type('Friday')
  }
  expect(back.send.disabled).toBe(true)
  back.send.click()
  expect(answer).toHaveBeenCalledTimes(1)
  finish()
  await pending.catch(() => undefined)
  await Promise.resolve()
  const expected = result === 'success' ? '' : result === 'edited' ? 'Saturday' : 'Friday'
  expect(back.input.value).toBe(expected)
  expect(back.send.disabled).toBe(expected === '')
  expect(open().input.value).toBe(expected)
})
