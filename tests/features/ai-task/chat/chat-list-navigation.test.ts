import { ACTIONS } from '../chatTabs/chatTabsActions'
import { World } from '../chatTabs/chatTabsWorld'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('../chatTabs/fakeObsidian')>('../chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')),
)
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual<typeof import('../chatTabs/fakeShells')>('../chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual<typeof import('../chatTabs/fakeShells')>('../chatTabs/fakeShells').FakeFitAddon }))

let world: World

beforeEach(async () => {
  jest.useFakeTimers()
  world = new World()
  world.canRead = true
  world.openPane()
  await world.pass(1000)
})

afterEach(() => {
  while (world.panes.length) world.closePane()
  world.manager?.dispose()
  jest.useRealTimers()
})

test('opening a past chat keeps the list at the row that was pressed', async () => {
  const pane = world.pane!
  pane.find('[data-kind="sessions"]')!.click()
  const rows = pane.find('.ai-chat__list-rows')!
  rows.scrollTop = 300
  pane.find('[data-session="past-a"] .ai-chat__row-self')!.click()
  await world.pass(1000)
  expect(pane.shown).toBe('claude:past-a')
  expect(rows.scrollTop).toBe(300)
})

test('sending in the open project chat preserves the manually selected Sessions list', async () => {
  const pane = world.pane!
  pane.find('[data-kind="projects"]')!.click()
  pane.find('[data-session="past-b"] .ai-chat__row-self')!.click()
  await world.pass(1000)
  expect(pane.shown).toBe('claude:past-b')
  pane.find('[data-kind="sessions"]')!.click()
  const rows = pane.find('.ai-chat__list-rows')!
  rows.scrollTop = 240
  pane.input!.value = 'Continue here'
  pane.input!.dispatchEvent(new Event('input'))
  await world.pass(200)
  ACTIONS.send(world, pane)
  await world.pass(1000)
  expect(world.processes.flatMap(process => process.messages)).toEqual(['Continue here'])
  expect(pane.find('[data-kind="sessions"]')!.getAttribute('aria-pressed')).toBe('true')
  expect(rows.scrollTop).toBe(240)
})

async function sendFirst(text: string) {
  const pane = world.pane!
  pane.input!.value = text
  pane.input!.dispatchEvent(new Event('input'))
  await world.pass(200)
  expect(ACTIONS.send(world, pane)).toEqual({ sent: true })
  await world.pass(1000)
}

const project = 'Projects/Course.md'
const selectedKind = () => world.pane!.find('.ai-chat__kinds [aria-pressed="true"]')?.dataset.kind

describe.each(['claude', 'codex'] as const)('a new %s conversation', host => {
  test.each(['goals', 'projects', 'tasks', 'sessions'])('the first message keeps the chosen %s list', async kind => {
    const pane = world.pane!
    const inProject = kind === 'sessions'
    pane.view.openNew({ host, project: inProject ? project : undefined })
    await world.pass(500)
    pane.find(`[data-kind="${kind}"]`)!.click()
    const scroll = pane.find('.ai-chat__list-rows')!
    scroll.scrollTop = 140
    await sendFirst('First question')
    expect(world.processes.map(p => [p.host, p.messages])).toEqual([[host, ['First question']]])
    const run = world.manager!.getRun(pane.shown)!
    expect(run.origin?.project).toBe(inProject ? project : undefined)
    expect(run.origin?.goal).toBeUndefined()
    expect(pane.find(`[data-section="${inProject ? 'projects' : 'sessions'}"] [data-run="${run.id}"] [aria-current]`)).toBeTruthy()
    expect(selectedKind()).toBe(kind)
    expect(scroll.scrollTop).toBe(140)
    const tab = pane.tabs.find(each => each.id === run.id)!
    pane.find('[data-kind="projects"]')!.click()
    pane.find('[data-session="past-b"] .ai-chat__row-self')!.click()
    await world.pass(500)
    expect(pane.shown).toBe('claude:past-b')
    pane.find('[data-kind="goals"]')!.click()
    pane.tabs.find(each => each.id === tab.id)!.button!.click()
    await world.pass(500)
    expect(pane.shown).toBe(run.id)
    expect(selectedKind()).toBe(inProject ? 'projects' : 'sessions')
  })
})

test.each(['B to A', 'already on A'])('the pane plus remembers the last project before a note, the list never inherits it: %s', async route => {
  world.closePane()
  const leaf = (path: string) => ({ view: { chatScope: () => ({ project: path, has: () => false }) } })
  const b = leaf('Projects/B.md')
  const a = leaf(project)
  let recent: object = route === 'B to A' ? b : a
  const listeners: (() => void)[] = []
  Object.assign(world['app'].workspace, {
    on: (event: string, listener: () => void) => {
      if (event === 'active-leaf-change') listeners.push(listener)
      return {}
    },
    getMostRecentLeaf: () => recent,
    iterateAllLeaves: (visit: (entry: object) => void) => [b, a].forEach(visit),
  })
  world.openPane()
  await world.pass(500)
  const pane = world.pane!
  pane.find('[data-kind="tasks"]')!.click()
  for (const next of route === 'B to A' ? [a, { view: {} }] : [{ view: {} }]) {
    recent = next
    listeners.forEach(listener => listener())
  }
  await world.pass(500)
  expect(selectedKind()).toBe('tasks')
  expect(ACTIONS.new(world, pane)).not.toBeNull()
  await sendFirst('From the pane')
  expect(world.manager!.getRun(pane.shown)?.origin).toMatchObject({ project })
  pane.find('.ai-chat__list-nav-button')!.click()
  await sendFirst('From the list')
  const next = world.manager!.getRun(pane.shown)!
  expect(next.origin?.project).toBeUndefined()
  expect(next.origin?.goal).toBeUndefined()
  expect(world.processes.map(p => p.messages)).toEqual([['From the pane'], ['From the list']])
})

test('recent replies update the time without reordering running chats', async () => {
  const pane = world.pane!
  const manager = world.manager!
  const start = (name: string) => manager.startAgentSession({ host: 'claude', name, prompt: name, cwd: '/vault' })
  const older = await start('Older')
  await world.pass(1000)
  const newer = await start('Newer')
  await world.pass(1000)
  pane.find('[data-kind="sessions"]')!.click()
  const order = () => Array.from(pane.el.querySelectorAll<HTMLElement>('[data-section="sessions"] [data-run]'), el => el.dataset.run)
  expect(order()).toEqual([newer.id, older.id])
  const hour = 3_600_000
  jest.setSystemTime(Date.now() + 10 * hour)
  world.processes[0].reply()
  await world.pass(500)
  const time = () => pane.find(`[data-run="${older.id}"] .ai-chat__row-meta span:last-child`)?.textContent
  expect(order()).toEqual([newer.id, older.id])
  expect(time()).toBe('this minute')
  const now = Date.now()
  older.turns = { runId: older.id, startedAt: now - 5 * hour, earlierRunIds: [] }
  older.resumedAt = now - 4 * hour
  older.replyEndedAt = now - 3 * hour
  older.usedAt = now - 2 * hour
  for (const [field, hours] of [['usedAt', 2], ['replyEndedAt', 3], ['resumedAt', 4], ['turns', 5]] as const) {
    pane.view.showList()
    await world.pass(500)
    expect(time()).toBe(`${hours} hours ago`)
    expect(order()).toEqual([newer.id, older.id])
    delete older[field]
  }
  Object.assign(world['far'], { id: older.id, host: older.host, updatedAt: now - hour })
  pane.view.showList()
  await world.pass(500)
  expect(time()).toBe('1 hour ago')
  expect(order()).toEqual([newer.id, older.id])
})

test.each(['claude', 'codex'] as const)('the first %s message stays with its goal or task even when a different kind is selected', async host => {
  const pane = world.pane!
  const manager = world.manager!
  const goal = 'Goals/Read.md'
  const task = 'Tasks/Read.md'
  pane.view['host'].projectName = path => path === goal ? 'Read' : undefined
  pane.view['host'].goalName = path => path === goal ? 'Read' : undefined
  const start = manager.startAgentSession.bind(manager)
  for (const [kind, origin] of [['goals', { goal }], ['tasks', { task }]] as const) {
    jest.spyOn(manager, 'startAgentSession').mockImplementationOnce(async options => {
      const run = await start(options)
      run.origin = origin
      return run
    })
    pane.view.openNew({ host })
    await world.pass(500)
    pane.find('[data-kind="projects"]')!.click()
    await sendFirst(kind)
    const run = manager.getRun(pane.shown)!
    expect(manager.getChatThreads()!.find(host, run.sessionId)).toMatchObject(origin)
    expect(pane.find(`[data-section="${kind}"] [data-run="${run.id}"] [aria-current]`)).toBeTruthy()
    expect(selectedKind()).toBe('projects')
  }
  expect(world.processes.map(p => p.messages)).toEqual([['goals'], ['tasks']])
})
