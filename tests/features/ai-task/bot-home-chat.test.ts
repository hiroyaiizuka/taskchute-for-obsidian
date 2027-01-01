import { AI_TASK_HOSTS } from '@/features/ai-task/types'
import { World, type Pane } from './chatTabs/chatTabsWorld'
import { chooseFirst, itemsOfMenu } from './chatTabs/fakeObsidian'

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
  jest.useRealTimers()
})

const pass = () => world.pass(600)
async function open() {
  world.openPane(true)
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
  expect(world['storage'].get(homeKey)).toEqual([{ botId: world.bot.id, createdAt: world.bot.createdAt, id: p.shown }])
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
  p.list.querySelector<HTMLElement>('.bot-view__all-chats')?.click()
  await pass()
  expect(chooseFirst()).toBe(true)
  await pass()
  expect(p.shown).toBe('bot-run')
  expect(p.list.querySelector('[title="past-bot"]')).not.toBeNull()
  expect(world.processes).toHaveLength(0)
})
