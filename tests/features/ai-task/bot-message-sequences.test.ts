import { ACTIONS } from './chatTabs/chatTabsActions'
import { AgentProcess, World, type Pane } from './chatTabs/chatTabsWorld'
import { FakeAcpClient } from './chat/fakeAcpClient'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('./chatTabs/fakeObsidian')>('./chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')),
)
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual<typeof import('./chatTabs/fakeShells')>('./chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual<typeof import('./chatTabs/fakeShells')>('./chatTabs/fakeShells').FakeFitAddon }))

const count = (text: string, word: string) => text.split(word).length - 1
const box = (pane: Pane) => pane.input?.value ?? ''
const rows = (pane: Pane, selector: string) =>
  Array.from(pane.el.querySelectorAll(selector), el => el.textContent).join('\n')
const queue = (pane: Pane) => rows(pane, '.ai-chat__queued:not(.has-warning) .ai-chat__queued-text')
const warnings = (pane: Pane) => rows(pane, '.ai-chat__queued.has-warning .ai-chat__queued-text')
const buttons = (pane: Pane, label: string) =>
  Array.from(pane.el.querySelectorAll<HTMLButtonElement>('.ai-chat__queued button')).filter(b => (b.textContent || b.getAttribute('aria-label')) === label)
const type = (pane: Pane, text: string) => {
  const input = pane.input!
  input.value = text
  input.dispatchEvent(new Event('input'))
}
const enter = (pane: Pane) => pane.input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))

// Re-evaluate the view module on restart. No draft or closed tab in memory crosses the boundary.
function freshPane() {
  let ctor!: typeof Pane
  jest.isolateModules(() => {
    ctor = jest.requireActual<typeof import('./chatTabs/chatTabsWorld')>('./chatTabs/chatTabsWorld').Pane
  })
  return ctor
}

const key = 'taskchute-plus.ai-chat-drafts.v1'
async function exercise(path: string, exit: string) {
  const [size, origin, stage, ...actions] = path.split(' ')
  const world = new World()
  world.canRead = true
  const pass = () => world.pass(500)
  const releases: (() => void)[] = []
  const pause = () => new Promise<void>(resolve => releases.push(resolve))
  const words: string[] = []
  const issues = new Set<string>()
  const panes: Pane[] = []
  const sent = () => world.processes.flatMap(p => p.messages).join('\n')
  const device = () => JSON.stringify(world['storage'].get(key) ?? {})
  const open = async () => {
    world.openPane(true)
    await pass()
    return world.pane!
  }
  const close = (p: Pane) => {
    world.panes.splice(world.panes.indexOf(p), 1)
    p.close()
  }
  const reboot = async (how: string) => {
    if (how === 'pane') {
      for (const p of [...world.panes]) close(p)
      await pass()
      return open()
    }
    releases.length = 0
    World.leave = how === 'quit' ? 'quit' : 'handled'
    const Fresh = freshPane()
    const opener = jest.spyOn(world, 'openPane').mockImplementation(() => {
      if (!world.pane) world.panes.push(new Fresh(world, world['host'](), true))
    })
    world.reload()
    if (!world.pane) world.openPane(true)
    opener.mockRestore()
    await world.pass(1500)
    return world.pane!
  }
  const append = async (p: Pane, send: boolean) => {
    const word = 'word' + words.length + '!'
    words.push(word)
    type(p, [box(p), word].filter(Boolean).join('\n'))
    if (send) enter(p)
    await pass()
  }
  const check = () => {
    const kept = [...world.panes].flatMap(p => [box(p), queue(p), ...[...p.view['drafts'].values()].map(d => d.text)])
    const all = [sent(), ...kept, JSON.stringify([...world['storage'].values()])].join('\n')
    for (const word of words) if (!all.includes(word)) issues.add('gap:' + word)
  }
  const start = async (p: Pane) => {
    if (p.shown === p.view['home']?.id) p.startBotChat()
    await pass()
  }
  const stopTab = async (p: Pane, id: string) => {
    p.tabs.find(t => t.id === id)!.close!.click()
    await pass()
    if (world.confirm) ACTIONS.yes(world, p)
    await pass()
  }
  try {
    const past = origin === 'past'
    if (past && stage === 'opening') {
      world['storage'].set(key, { [JSON.stringify([world.bot.id, world.bot.createdAt, 'claude', 'past-bot'])]: 'word0!' })
      const startAI = FakeAcpClient.prototype.start
      jest.spyOn(FakeAcpClient.prototype, 'start').mockImplementationOnce(async function (this: FakeAcpClient) {
        await pause()
        return startAI.call(this)
      })
    }
    if (!past && stage === 'opening') {
      const launch = AgentProcess.prototype.newSession
      jest.spyOn(AgentProcess.prototype, 'newSession').mockImplementationOnce(async function (this: AgentProcess) {
        await pause()
        return launch.call(this)
      })
    }
    const a = await open()
    if (past) {
      const record = await world.manager!.resumeAgentSession({ host: 'claude', name: 'past-bot', sessionId: 'past-bot', cwd: '/vault' })
      a.view.openRun(record.id)
      await pass()
    } else await start(a)
    const chat = a.view['conversation']!
    const run = a.view['chatTab']!.runId!
    const id = a.shown
    panes.push(a)
    for (let i = 1; i < Number(size); i++) {
      const b = await open()
      if (b.view['conversation'] !== chat) {
        b.view.openRun(run)
        await pass()
      }
      if (b.view['conversation'] !== chat) throw new Error('Different conversations')
      panes.push(b)
    }
    if (stage === 'prepare') chat['deps'].instructions = async () => {
      await pause()
      return undefined
    }
    if (stage === 'queue') {
      type(a, 'Busy')
      enter(a)
      await pass()
    }
    if (box(a) === 'word0!') {
      words.push(box(a))
      enter(a)
      await pass()
    } else await append(a, true)
    if (stage === 'partial') {
      world.processes.at(-1)!.say('Part')
      await pass()
    }
    const blank = !past && (stage === 'prepare' || stage === 'opening')
    const unknown = new Set<string>()
    check()
    for (const action of actions) {
      const stopping = /^(?:stop|list|behind.|x.|hold)$/u.test(action)
      const waiting = stopping && !blank ? chat['queue_'].filter(row =>
        !row.deliveryWarning && chat['handing'].get(row.id) !== 'pending').map(row => row.text) : []
      const index = 'ABC'.indexOf(action.slice(-1))
      const p = panes[index]
      switch (action.replace(/[ABC]$/u, '')) {
        case 'write': await append(p, false); break
        case 'send': await append(p, true); break
        case 'new': ACTIONS.new(world, p); break
        case 'retry':
          jest.spyOn(AgentProcess.prototype, 'newSession').mockImplementationOnce(() => new Promise(() => {}))
          type(p, box(p))
          await pass()
          enter(p)
          break
        case 'first':
          await start(p)
          world.wait = what => what === 'instructions' ? new Promise(() => {}) : Promise.resolve(true)
          await append(p, true)
          break
        case 'switch': p.view.openNew({ bot: world.bot.room }); break
        case 'behind': await stopTab(p, id); break
        case 'x': await stopTab(p, p.shown); break
        case 'stop': world.manager!.stopRun(run); break
        case 'list': {
          world.openPane()
          await pass()
          const list = world.pane!
          const stops = Array.from(list.el.querySelectorAll<HTMLButtonElement>('[aria-label="Stop and close"]'))
          stops.find(b => !b.closest('.ai-chat__tabs, .view-tabs, [role="tablist"]'))!.click()
          await pass()
          if (world.confirm) ACTIONS.yes(world, list)
          world.closePane()
          break
        }
        case 'hold': chat.stopReply(); break
        case 'edit': buttons(p, 'Edit').at(-1)!.click(); break
        case 'pending': {
          const client = world.processes.at(-1)!
          const steer = client.steer.bind(client)
          jest.spyOn(client, 'steer').mockImplementationOnce(blocks => {
            void steer(blocks, () => {})
            return new Promise(() => {})
          })
          for (const word of words) if (chat.queue[0]?.text.includes(word)) unknown.add(word)
          buttons(p, 'Send now')[0].click()
          break
        }
        case 'now':
          {
            const prompt = chat['toPrompt'].bind(chat)
            chat['toPrompt'] = async (...args) => {
              await pause()
              return prompt(...args)
            }
          }
          buttons(p, 'Send now')[0].click()
          break
        case 'close': close(p); break
        case 'open': panes[index] = await open(); break
        case 'quit': case 'reload': await reboot(action); break
        default: throw new Error(action)
      }
      await pass()
      check()
      if (waiting.length && world.panes.some(view => view.view['conversation'] === chat)) {
        const shown = world.panes.flatMap(view => Array.from(view.el.querySelectorAll(
          '.ai-chat__queued:not(.has-warning) .ai-chat__queued-text'), el => el.textContent))
        // The same live queue can be drawn in two panes. Inspect its contents once.
        const ordered = shown.slice(-waiting.length)
        if (waiting.some((text, i) => text !== ordered[i])) issues.add('order')
      }
    }
    if (stage === 'handed' && chat.deliveries.some(row => row.text === words[0] && row.evidence === 'unknown')) unknown.add(words[0])
    const before = world.panes.map(p => [box(p), queue(p), warnings(p)])
    const saved = device()
    const pane = await reboot(exit)
    while (world.panes.length > 1) close(world.panes[0])
    await pass()
    if (pane.shown !== id && world.manager!.getRun(run)) {
      pane.view.openRun(run)
      await pass()
    } else if (!blank && pane.shown !== id) {
      pane.view.openBotChat(id)
      await pass()
    }
    if (blank && !world.manager!.getRun(run) && !box(pane) && !queue(pane)) {
      const parked = pane.tabs.find(t => t.close && t.id.startsWith('new:'))
      if (parked) {
        parked.button?.click()
        await pass()
      }
      if (!box(pane)) ACTIONS.new(world, pane)
      await pass()
    }
    for (const release of releases) release()
    await pass()
    const found = [box(pane), queue(pane), warnings(pane)]
    for (const word of words) {
      if (before.reduce((n, [input]) => n + count(input, word), 0) > 1) issues.add('copies:' + word)
      const times = count(sent(), word)
      if (times > 1) issues.add('auto:' + word)
      const visible = count(found[0] + found[1], word)
      if (visible > 1) issues.add('duplicate:' + word)
      if (!times && !visible) issues.add('missing:' + word)
      if (times && visible) issues.add('resent:' + word)
      if (unknown.has(word) && (exit === 'quit' || chat.phase.kind === 'ended' || actions.includes('reload') || actions.includes('quit')) && count(found[2], word) !== 1) issues.add('warning:' + word)
    }
    jest.restoreAllMocks()
    world.wait = () => Promise.resolve(true)
    for (let i = 0; i <= words.length; i++) {
      if (box(pane).trim()) enter(pane)
      else {
        const button = buttons(pane, 'Send now').find(b => !b.closest('.ai-chat__queued.has-warning'))
        if (!button) break
        button.click()
      }
      await pass()
      for (const client of world.processes) client.reply()
      await pass()
    }
    const original = world.bot
    world.bot = { ...original, id: original.id + '-other', room: 'Bots/Other' }
    const other = await open()
    ACTIONS.new(world, other)
    await pass()
    const foreign = [box(other), queue(other), warnings(other)]
    close(other)
    world.bot = original
    pane.view.openNew({ host: 'codex', bot: original.room })
    await pass()
    foreign.push(box(pane), queue(pane), warnings(pane))
    if (!past) pane.view.openBotChat('bot-run')
    else ACTIONS.new(world, pane)
    await pass()
    foreign.push(box(pane), queue(pane), warnings(pane))
    for (const word of words) if (foreign.join('').includes(word)) issues.add('foreign:' + word)
    for (const word of words) if (count(sent(), word) !== 1) issues.add('delivery:' + word)
    return { issues: [...issues], before, saved, found, sent: sent() }
  } finally {
    while (world.pane) world.closePane()
    world.turnOff()
    World.leave = 'handled'
    jest.restoreAllMocks()
  }
}

beforeEach(() => { jest.useFakeTimers() })
afterEach(() => { jest.useRealTimers() })

// Only the explicitly chosen scenarios require recovery across a full restart.
// Closing a pane on its own also exercises the unsent text kept in memory.
const cases = ['1', '2'].flatMap(size => ['new', 'past'].flatMap(origin => {
  const chat = size + ' ' + origin + ' '
  const both = ['prepare', 'queue', 'queue pendingA', 'partial', 'partial list', 'partial stop',
    'partial hold', 'partial reload', 'partial quit', ...(origin === 'past' ? ['opening'] : [])]
  const pane = ['handed', 'queue nowA xA', ...(origin === 'new' ? ['opening'] : []),
    ...(size === '2' ? ['queue editB', 'opening writeB'] : [])]
  return [
    ...both.flatMap(action => ['pane', 'quit'].map(exit => ({ path: chat + action, exit }))),
    ...pane.map(action => ({ path: chat + action, exit: 'pane' })),
  ]
}))

const returned = [
  '1 new prepare xA',
  '1 new prepare xA newA',
  '1 new prepare xA newA retryA xA',
  '1 new prepare newA firstA behindA xA',
  '1 new prepare xA newA firstA xA',
  '1 past opening sendA sendA list',
  '2 past opening sendB xA',
  '2 past opening newA sendB stop',
  '2 past queue sendA switchA writeB behindA',
]

test.each([...cases, ...returned.map(path => ({ path, exit: 'pane' }))])(
  'keeps each Bot message once after $path ($exit)', async ({ path, exit }) => {
    expect((await exercise(path, exit)).issues).toEqual([])
  },
)
