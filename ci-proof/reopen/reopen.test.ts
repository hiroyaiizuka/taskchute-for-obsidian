import { act, type ActionName } from '../chatTabs/chatTabsActions'
import { World } from '../chatTabs/chatTabsWorld'
import { note, observeAgents, read, saved, words, type Storage } from './observe'

jest.mock('obsidian', () => jest.requireActual('../chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')))
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual('../chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual('../chatTabs/fakeShells').FakeFitAddon }))

const release = process.env['SIDE'] === 'release'
const cases: string[] = []
for (const kind of ['prompt', 'typed', ...(release ? ['task'] : [])]) {
  for (const stage of kind === 'typed' ? 'A' : kind === 'task' ? 'ABC' : 'ABCD') {
    for (const way of kind === 'task' ? ['reload'] : ['pane', 'x', 'reload', 'stay']) {
      for (const mode of release ? ['plain', 'stop'] : ['plain']) {
        if (way === 'stay' && mode !== 'stop') continue
        cases.push([kind, stage, way, mode].join(' '))
      }
    }
  }
}
cases.push('bot draft pane plain')

let world: World
let task: ReturnType<typeof import('./task').taskIn> | undefined
beforeEach(() => {
  jest.useFakeTimers()
  world = new World()
})
afterEach(() => {
  while (world.pane) world.closePane()
  world.manager?.dispose()
  task?.end()
  task = undefined
  jest.restoreAllMocks()
  jest.useRealTimers()
})

test.each(cases)('%s', async name => {
  const [kind, stage, way, mode] = name.split(' ')
  const bot = kind === 'bot'
  const stop = mode === 'stop'
  if (kind === 'task') task = jest.requireActual('./task').taskIn(world)
  const agents = observeAgents()
  const storage = task?.storage ?? (world as unknown as { storage: Storage }).storage
  const pane = () => world.pane!
  const manager = () => world.manager!
  const wait = async () => task ? new Promise<void>(resolve => setTimeout(resolve, 400)) : world.pass(500)
  async function press(action: ActionName) {
    expect(act(action, world)).not.toBeNull()
    await wait()
  }
  function write(text: string) {
    const input = pane().input!
    input.value = text
    input.dispatchEvent(new Event('input'))
  }
  async function say(text: string) {
    write(text)
    await press('send')
  }
  async function start(prompt: string) {
    const host = world.sessions.get('past-a')!.host
    const run = await manager().startAgentSession({ host, cwd: '/vault', name: 'Draft ' + prompt.length, prompt, extraArgs: ['--model', 'large'] })
    await wait()
    return run
  }
  function row(id: string, session?: string) {
    const match = (key: string, value: string) => pane().find('[data-' + key + '="' + value + '"]:not(.is-hidden) .ai-chat__row-self')
    return match('run', id) ?? (session ? match('session', session) : undefined)
  }
  async function open(id: string, session?: string) {
    const target = row(id, session)
    if (!target) return false
    target.click()
    await wait()
    return true
  }

  world.openPane()
  await wait()
  const other = await start('other')
  pane().view.openRun(other.id)
  await wait()
  agents.answer()
  await wait()
  const side = agents.deliveries[0].session
  expect(read(pane()).said).toContain('other')
  agents.stall(stage)
  let id = ''
  if (bot) {
    await press('middle')
    await press('past')
    await press('past:first')
    expect(pane().input).toBeDefined()
  } else if (kind === 'typed') {
    await press('new')
    id = pane().shown
    await say('first')
  } else {
    id = (task ? await task.start() : await start('first')).id
    pane().view.openRun(id)
    await wait()
  }
  const session = manager().getRun(id)?.sessionId
  if (stage === 'D') {
    agents.answer()
    await wait()
  } else if (!bot) await say('before')
  const button = pane().find('.ai-chat__send')
  const canStop = button?.getAttribute('aria-label') === 'Stop'
  const impossible = stop && !canStop
  if (stop && canStop) {
    button!.click()
    await wait()
    await say('after')
  }
  write('half')
  await wait()
  const needed = ['half']
  if (!bot) needed.push('first')
  if (!bot && stage !== 'D') needed.push('before')
  if (stop && canStop) needed.push('after')
  let opened = true
  let confirmed = false
  const issues: string[] = []
  function checkNeighbor(screen: ReturnType<typeof read>) {
    expect(screen.said).toContain('other')
    for (const word of words.slice(0, 4)) {
      if ([screen.box, ...screen.said, ...screen.waits.map(d => d.text)].some(text => text.includes(word))) issues.push(word + ' in neighbor')
    }
  }
  function snapshot(at: string, continued = false) {
    const screen = opened ? read(pane()) : null
    const current = manager().getRuns().find(run => run.id !== other.id)
    const seen = {
      screen, listed: bot ? null : !!row(current?.id ?? id, current?.sessionId ?? session), opened, canStop, confirmed, continued,
      unavailable: impossible ? 'no Stop' : !opened ? 'no row' : null,
      saved: saved(storage), got: agents.deliveries, counts: agents.counts(), side, target: session ?? null,
    }
    note(at, seen)
    if (screen && JSON.stringify(screen).includes('other')) issues.push('other in target')
    return screen
  }
  const before = snapshot('before')
  expect(before?.box).toBe('half')
  expect(agents.counts().other).toBe(1)
  expect(agents.counts().first).toBe(['C', 'D'].includes(stage) ? 1 : 0)
  if (stage === 'A' || stage === 'B') expect(agents.blocked).toBe(stage)
  if (!bot) expect(!!session).toBe(stage !== 'A')
  if (stage !== 'D' && !bot) expect(before?.waits.map(d => d.text)).toContain('before')
  if (stage === 'D') expect(canStop).toBe(false)
  if (stop && !impossible && stage !== 'C') expect(before?.waits.map(d => d.text)).toContain('after')

  async function reload() {
    if (task) await task.reload()
    else world.reload()
    await wait()
  }
  if (!impossible && way !== 'stay') {
    if (way === 'reload') await reload()
    if (way === 'pane') {
      await press('close')
      await press(bot ? 'middle' : 'open')
    }
    if (way === 'x') {
      const index = pane().tabs.findIndex(tab => tab.id === id)
      expect(index).toBeGreaterThanOrEqual(0)
      await press(index === 0 ? 'x:0' : 'x:1')
      if (world.confirm) {
        await press('yes')
        confirmed = true
      }
      expect(pane().tabs.some(tab => tab.id === id)).toBe(false)
      const visible = read(pane())
      note('neighbor after x', visible)
      checkNeighbor(visible)
      await press('list')
    }
    opened = bot || await open(id, session)
  }
  const again = snapshot('reopened')
  if (task) expect(again?.card).toBe(true)
  if (bot) expect(pane().input).toBeDefined()
  agents.free()
  async function finish() {
    const pressed = opened && act('card:go on', world) !== null
    await wait()
    for (let i = 0; i < 4; i++) {
      agents.answer()
      if (task) await new Promise(resolve => setTimeout(resolve, 40))
      else await wait()
    }
    if (task) await wait()
    return pressed
  }
  const last = snapshot('finished', await finish())
  const counts = agents.counts()
  if (way === 'reload' && ['B', 'C'].includes(stage)) {
    snapshot('retry', await finish())
    const run = manager().getRuns().find(run => run.sessionId === session)
    await reload()
    opened = await open(run?.id ?? id, session)
    snapshot('reload again')
    if (JSON.stringify(agents.counts()) !== JSON.stringify(counts)) issues.push('count increased')
  }
  if (bot) await press('close')
  const neighbor = pane().tabs.find(tab => tab.id === other.id)
  if (neighbor?.button) {
    neighbor.button.click()
    await wait()
  } else await open(other.id, side)
  const external = read(pane())
  note('neighbor', external)
  checkNeighbor(external)
  const contents = (screen: typeof external | null) => [screen?.box, ...screen?.waits.map(d => d.text) ?? []].join('\n')
  for (const { text, session: to } of agents.deliveries) {
    if (text === 'other' ? to !== side : to === side || to === '?' || (stage === 'C' && to !== session)) issues.push(text + ' wrong session')
  }
  for (const word of words) {
    if (agents.counts()[word] > 1) issues.push(word + ' duplicate')
    if (word === 'half' && counts[word]) issues.push('half sent')
    if (word === 'before' && stop && counts[word]) issues.push('before sent after Stop')
    if (impossible || !needed.includes(word) || counts[word] || contents(last).includes(word)) continue
    const shown = [again, last].some(screen => screen?.said.some(text => text.includes(word)))
    issues.push(word + (shown ? ' shown but undelivered' : ' lost'))
  }
  note('verdict', { issues })
  expect(issues).toEqual([])
}, 45000)
