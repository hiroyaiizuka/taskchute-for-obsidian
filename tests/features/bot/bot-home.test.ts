import { BotStore } from '@/features/bot/BotStore'
import { BotHome, type BotHomeHost } from '@/features/bot/ui/BotHome'
import { BotVault } from './botVault'

jest.mock('obsidian', () => ({
  ...jest.requireActual<Record<string, unknown>>('obsidian'),
  stringifyYaml: (value: unknown) => jest.requireActual<{ stringify: (value: unknown) => string }>('yaml').stringify(value),
}))

async function setup() {
  const vault = new BotVault()
  const app = Object.assign(vault.app, { loadLocalStorage: jest.fn(), saveLocalStorage: jest.fn() })
  const store = new BotStore(app, vault.paths)
  const bot = await store.create('Course', [])
  await store.addItem({ bot: bot.id, question: 'Continue?', options: ['Yes', 'No'], reason: 'Work stalled.', dedupeKey: 'course' })
  await store.reload()
  const [{ itemId }] = store.items(bot.id)
  const drawer = document.body.createDiv()
  const el = drawer.createDiv()
  const home = new BotHome(el, {
    app, store, runner: { host: 'elsewhere' }, goals: () => [],
  } as unknown as BotHomeHost)
  const draw = () => home.draw(bot)
  store.onChange(draw)
  draw()
  const find = (selector: string) => el.querySelector<HTMLElement>(selector)!
  const row = () => find('.tc-bot-item-row')
  const input = () => el.querySelector('textarea')!
  return { store, itemId, drawer, el, draw, find, row, input }
}

afterEach(() => document.body.empty())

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
