import { AiRunSessionStateStore } from '@/features/ai-task/services/AiRunSessionStateStore'
import { ACTIONS, type Step } from './chatTabs/chatTabsActions'
import { run } from './chatTabs/chatTabsRules'
import { World, type Pane } from './chatTabs/chatTabsWorld'
import type { FakeShell } from './chatTabs/fakeShells'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('./chatTabs/fakeObsidian')>('./chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')),
)
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual<typeof import('./chatTabs/fakeShells')>('./chatTabs/fakeShells').FakeFitAddon }))
jest.mock('@xterm/xterm', () => {
  const { FakeXterm } = jest.requireActual<typeof import('./chatTabs/fakeShells')>('./chatTabs/fakeShells')
  class Terminal extends FakeXterm {
    private host?: HTMLElement
    private resize?: (size: { cols: number; rows: number }) => void
    open(host: HTMLElement): void {
      this.host = host
      super.open(host)
    }
    onResize = (notify?: typeof this.resize) => {
      this.resize = notify
      return { dispose: () => undefined }
    }
    loadAddon = (addon?: { fit: () => void }): void => {
      if (addon) addon.fit = () => this.resize?.({ cols: this.host?.closest('.is-only-chat') ? 120 : 60, rows: 24 })
    }
  }
  return { Terminal }
})

let world: World
let middle: Pane
let right: Pane

beforeAll(() => {
  jest.useFakeTimers()
})

async function openPanes(): Promise<void> {
  world = new World()
  world.openPane()
  right = world.pane!
  world.openPane(true)
  middle = world.pane!
  await world.pass(400)
}

afterEach(() => {
  while (world?.panes.length) world.closePane()
  jest.restoreAllMocks()
})

test.each<{ steps: Step[] }>([
  { steps: ['middle', 'term', 'reload'] },
  { steps: ['middle', 'term', 'pane:other', 'tab:1', 'top', 'pane:other', 'tab:1'] },
  { steps: ['middle', 'new', 'write', 'term', 'pane:other', 'tab:1', 'key'] },
])('the Bot terminal stays reachable: $steps', async ({ steps }) => {
  const { did, broken } = await run(steps)
  expect(did).toEqual(steps)
  expect(broken).toEqual([])
})

async function start(pane: Pane): Promise<FakeShell> {
  expect(ACTIONS.term(world, pane)).not.toBeNull()
  await world.pass(400)
  const shell = world.broker.alive.at(-1)!
  expect(pane.shown).toBe(shell.id)
  return shell
}

async function select(pane: Pane, id: string): Promise<void> {
  pane.tabs.find((tab) => tab.id === id)!.button!.click()
  await world.pass(400)
  expect(pane.shown).toBe(id)
  expect(pane.xterm).toBeDefined()
}

test('reload restores the same live shell to its Bot, never the sidebar shell', async () => {
  await openPanes()
  const other = await start(right)
  const shell = await start(middle)
  middle.xterm!.type('k')
  await world.pass(400)
  world.reload()
  await world.pass(400)
  const bot = world.pane!
  expect(bot.tabs.filter(({ id }) => world.shellOf(id)).map(({ id }) => id)).toEqual([shell.id])
  await select(bot, shell.id)
  bot.xterm!.type('y')
  await world.pass(400)
  expect(shell.line).toBe('ky')
  expect(other.line).toBe('')
  expect(world.broker.shells).toHaveLength(2)
  expect(world.manager!.getRun(other.id)).not.toHaveProperty('terminalBotId')
  const command = world.rightPanes[0].view.toTerminal('echo hi')
  await world.pass(4500)
  await command
  await world.pass(400)
  expect(other.line).toBe('echo hi')
  expect(shell.line).toBe('ky')
})

test('an orphaned Bot shell and an old unowned shell remain usable only on the right', async () => {
  await openPanes()
  const orphan = await start(middle)
  const old = await start(right)
  Object.defineProperty(world, 'botId', { value: world.botId.toUpperCase() })
  world.reload()
  await world.pass(400)
  expect(world.pane!.tabs.filter(({ id }) => world.shellOf(id))).toEqual([])
  for (const shell of [orphan, old]) {
    await select(world.rightPanes[0], shell.id)
    world.rightPanes[0].xterm!.type('k')
    await world.pass(400)
    expect(shell.line).toBe('k')
  }
})

test('one Bot shell answers once after switching screens and keeps its keys', async () => {
  await openPanes()
  const subscribe = jest.spyOn(world.manager!, 'onTerminalData')
  const shell = await start(middle)
  middle.xterm!.type('t')
  await select(right, shell.id)
  right.xterm!.type('op\r')
  await world.pass(400)
  expect(shell.keys).toBe('top\r')
  expect([shell.asked, shell.answered]).toEqual([1, 1])
  expect(middle.showsTerminal).toBe(false)
  await select(middle, shell.id)
  expect(right.showsTerminal).toBe(false)
  expect(middle.xterm!.received).toBe(shell.delivered)
  expect(subscribe).toHaveBeenCalledTimes(1)
  expect(world.broker.shells).toHaveLength(1)
})

test('two Bot ids with the same room keep their own live terminal and typed line', async () => {
  await openPanes()
  const first = await start(middle)
  Object.defineProperty(world, 'botId', { value: world.botId + '-other' })
  world.openPane(true)
  await world.pass(400)
  const other = world.pane!
  const second = await start(other)
  expect(middle.tabs.some(({ id }) => id === second.id)).toBe(false)
  expect(other.tabs.some(({ id }) => id === first.id)).toBe(false)
  await select(right, first.id)
  other.xterm!.type('a')
  right.xterm!.type('b')
  await world.pass(400)
  expect([first.line, second.line]).toEqual(['b', 'a'])
})

test('the grid follows the Bot terminal from wide to narrow and back', async () => {
  await openPanes()
  const resize = jest.spyOn(world.manager!, 'resizeTerminal')
  const shell = await start(middle)
  await select(right, shell.id)
  await select(middle, shell.id)
  expect(resize.mock.calls).toEqual([120, 60, 120].map((cols) => [shell.id, cols, 24]))
})

test('closing the former pane leaves the transferred shell and a second terminal independent', async () => {
  await openPanes()
  const first = await start(middle)
  const second = await start(middle)
  await select(right, first.id)
  right.xterm!.type('a')
  middle.xterm!.type('b')
  await world.pass(400)
  world.closePane()
  right.xterm!.type('c')
  await world.pass(400)
  expect([first.line, second.line]).toEqual(['ac', 'b'])
  expect(world.broker.alive).toHaveLength(2)
  await select(right, second.id)
  right.xterm!.type('d')
  await world.pass(400)
  expect(second.line).toBe('bd')
})

test('closing the current pane does not replay a question into a surviving shell', async () => {
  await openPanes()
  const shell = await start(middle)
  middle.xterm!.type('top\r')
  await world.pass(400)
  world.closePane()
  await select(right, shell.id)
  expect([shell.asked, shell.answered]).toEqual([1, 1])
  shell.end()
  await world.pass(400)
  expect(right.find('.ai-chat__terminal')).toBeUndefined()
  expect(right.tabs.some(({ id }) => id === shell.id)).toBe(false)
})

test('opening another sidebar does not take the selected Bot terminal', async () => {
  await openPanes()
  const shell = await start(middle)
  world.openPane()
  await world.pass(400)
  expect(middle.shown).toBe(shell.id)
  expect(middle.xterm).toBeDefined()
  expect(world.pane!.xterm).toBeUndefined()
  await select(world.pane!, shell.id)
  expect(middle.xterm).toBeUndefined()
})

test('only a live matching shell session can retain an exact Bot id', async () => {
  await openPanes()
  const shell = await start(middle)
  const record = world.manager!.getRun(shell.id)!
  const restore = (fields: object) => new AiRunSessionStateStore({
    loadLocalStorage: () => ({ version: 1, runs: [{ record: { ...record, terminalBotId: world.botId, ...fields }, extraArgs: [] }] }),
    saveLocalStorage: () => undefined,
  }).load()[0].record
  expect(restore({})).toHaveProperty('terminalBotId', world.botId)
  for (const fields of [
    { terminalSessionId: 'another' }, { host: 'claude' }, { mode: 'chat' }, { status: 'succeeded' },
    { terminalBotId: 1 }, { terminalBotId: '' }, { terminalBotId: ' ' + world.botId }, { terminalBotId: 'x'.repeat(256) + world.botId },
  ]) {
    expect(restore(fields)).not.toHaveProperty('terminalBotId')
  }
})
