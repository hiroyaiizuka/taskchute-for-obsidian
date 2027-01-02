import { AcpAuthRequiredError } from '@/features/ai-task/acp/AcpClient'
import { AcpRequestError } from '@/features/ai-task/acp/AcpConnection'
import { CHOSEN_MODES_STORAGE_KEY } from '@/features/ai-task/chat/ChosenModes'
import { CHAT_THREADS_STORAGE_KEY } from '@/features/ai-task/chat/ChatThreadStore'
import { claudeSessions } from '@/features/ai-task/sessions/claudeSessions'
import { createCodexSessions } from '@/features/ai-task/sessions/codexSessions'
import type { AiTaskHost } from '@/features/ai-task/types'
import { jsonl, memorySessionFs } from '../sessions/memorySessionFs'
import { MANUAL_MODE_OPTION } from '@/features/ai-task/acp/acpAgents'
import { ACTIONS } from '../chatTabs/chatTabsActions'
import { AgentProcess, World, type Pane } from '../chatTabs/chatTabsWorld'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('../chatTabs/fakeObsidian')>('../chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')),
)
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual<typeof import('../chatTabs/fakeShells')>('../chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual<typeof import('../chatTabs/fakeShells')>('../chatTabs/fakeShells').FakeFitAddon }))

type Host = 'claude' | 'codex'
type Place = 'right' | 'bot' | 'home'

const PLACES: readonly Place[] = ['right', 'bot', 'home']
const MODES: Readonly<Record<Host, Readonly<Record<string, string>>>> = {
  claude: { default: 'Manual', auto: 'Auto', acceptEdits: 'Accept edits', plan: 'Plan', bypassPermissions: 'Bypass permissions' },
  codex: { 'read-only': 'Read-only', 'workspace-write': 'Workspace access', agent: 'Auto review', 'agent-full-access': 'Full access' },
}
/** What an agent starts every chat in, also one that was in another. */
const WIDE: Readonly<Record<Host, string>> = { claude: 'auto', codex: 'agent' }
const ASKS: Readonly<Record<Host, string>> = { claude: 'default', codex: 'workspace-write' }
const ALL: Readonly<Record<Host, string>> = { claude: 'bypassPermissions', codex: 'agent-full-access' }
/** Neither of the two a chat may start in by itself. */
const OTHER: Readonly<Record<Host, string>> = { claude: 'acceptEdits', codex: 'read-only' }
const WHERE = PLACES.flatMap((place) => (['claude', 'codex'] as const).map((host) => ({ place, host })))

let world: World
/** Each message an agent got, with the permission it was in. */
let told: [mode: unknown, text: string][]
/** What an agent does with a change of its permission, other than making it. */
let onChange: ((agent: AgentProcess, value: string) => Promise<void>) | undefined
/** The permissions it offers; all of them otherwise. */
let offered: readonly string[] | undefined
/** The permission it starts in; its wide one otherwise. */
let startsIn: string | undefined

const modeOf = (agent: AgentProcess) => agent.configOptions.find(({ category }) => category === 'mode')?.currentValue

beforeAll(() => {
  jest.useFakeTimers()
})

beforeEach(() => {
  told = []
  onChange = undefined
  offered = undefined
  startsIn = undefined
  world = new World(['claude', 'codex', 'cursor', 'antigravity'])
  world.listsCursor = true
  world.canRead = true
  world.prepare = (agent) => {
    const host = agent.host as Host
    if (host in MODES) {
      const options = Object.entries(MODES[host]).filter(([value]) => offered?.includes(value) ?? true).map(([value, name]) => ({ value, name }))
      agent.configOptions = [{ id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: startsIn ?? WIDE[host], options }]
    }
    const { prompt, setConfigOption, resumeSession } = agent
    // As AcpClient does for an agent that tells of no permission.
    agent.resumeSession = (id, _meta?: unknown, isManual?: boolean) => {
      if (isManual) agent.configOptions = [MANUAL_MODE_OPTION]
      return resumeSession.call(agent, id)
    }
    agent.prompt = (blocks, ...rest) => {
      told.push([modeOf(agent), blocks[0]?.type === 'text' ? blocks[0].text : ''])
      return prompt.call(agent, blocks, ...rest)
    }
    agent.setConfigOption = (id, value) => onChange?.(agent, value) ?? setConfigOption.call(agent, id, value)
  }
})

afterEach(() => {
  while (world.panes.length) world.closePane()
  world.turnOff()
  jest.restoreAllMocks()
})

const pass = () => world.pass(600)

/** Opens a chat whose record ends in `mode`; null when the record does not say, an error when it cannot be read. */
async function openPast(place: Place, host: AiTaskHost, mode: string | null | Error): Promise<Pane> {
  const id = place === 'right' ? 'past-a' : 'past-bot'
  Object.assign(world.sessions.get(id)!, { host, mode })
  const threads = world['storage'].get(CHAT_THREADS_STORAGE_KEY) as { threads: { id: string; host: string }[] }
  threads.threads.find((thread) => thread.id === 'bot-run')!.host = host
  if (place === 'bot') world.reopenBotThread()
  if (place === 'home') {
    world['storage'].set('taskchute-plus.bot-home-chat.v1', [{ botId: world.bot.id, createdAt: world.bot.createdAt, id: 'bot-run', defaultHost: host }])
  }
  // The list of chats is read once by a manager.
  world.reload()
  world.openPane(place !== 'right')
  await pass()
  if (place === 'right') {
    expect(ACTIONS['row:a'](world, world.pane!)).not.toBeNull()
    await pass()
  }
  expect(world.pane!.el.textContent).toContain(`Question of ${id}`)
  expect(world.processes).toHaveLength(0)
  return world.pane!
}

const shownMode = (pane: Pane) => pane.find('.ai-chat-mode__trigger')
const label = (pane: Pane) => shownMode(pane)?.textContent
const isDanger = (pane: Pane) => shownMode(pane)?.matches('.is-danger') || !!shownMode(pane)?.querySelector('.is-danger')
const waiting = (pane: Pane) => Array.from(pane.el.querySelectorAll('.ai-chat__queued-text'), ({ textContent }) => textContent)
const button = (pane: Pane, text: string) => Array.from(pane.el.querySelectorAll<HTMLButtonElement>('button')).find(({ textContent }) => textContent === text)

async function say(pane: Pane, text: string): Promise<void> {
  pane.input!.value = text
  pane.input!.dispatchEvent(new Event('input'))
  expect(ACTIONS.send(world, pane)).not.toBeNull()
  await pass()
}

async function sendNow(pane: Pane): Promise<void> {
  button(pane, 'Send now')!.click()
  await pass()
}

async function connect(pane: Pane): Promise<void> {
  shownMode(pane)!.click()
  await pass()
  Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(({ textContent }) => textContent === 'Connect to check')!.click()
  await pass()
}

async function pick(pane: Pane, name: string): Promise<void> {
  shownMode(pane)!.click()
  await pass()
  Array.from(document.querySelectorAll<HTMLButtonElement>('.ai-chat-mode__row')).find((row) => row.textContent?.includes(name))!.click()
  await pass()
}

const refuse = () => Promise.reject(new AcpRequestError(-32602, 'Not allowed'))

describe.each(WHERE)('a past chat of $host in $place', ({ place, host }) => {
  const asks = MODES[host][ASKS[host]]
  const wide = MODES[host][WIDE[host]]

  test('shows the permission it was in and goes on in it', async () => {
    const pane = await openPast(place, host, ASKS[host])
    expect(label(pane)).toBe(asks)
    expect(isDanger(pane)).toBe(false)
    await say(pane, 'next')
    expect(told).toEqual([[ASKS[host], 'next']])
    expect(waiting(pane)).toEqual([])
    expect(label(pane)).toBe(asks)
    world.processes[0].reply()
    await pass()
    await say(pane, 'after')
    expect(told).toEqual([[ASKS[host], 'next'], [ASKS[host], 'after']])
    expect(world.processes).toHaveLength(1)
  })

  test('hands nothing over in another permission than the one shown', async () => {
    onChange = async () => undefined
    const pane = await openPast(place, host, ASKS[host])
    await say(pane, 'first')
    expect(told).toEqual([])
    expect(waiting(pane)).toEqual(['first'])
    expect(label(pane)).toBe(wide)
    expect(pane.el.textContent).toContain(`permissions started as ${wide}, not ${asks}`)
    await sendNow(pane)
    expect(told).toEqual([[WIDE[host], 'first']])
    world.processes[0].reply()
    await pass()
    await say(pane, 'second')
    expect(told).toEqual([[WIDE[host], 'first'], [WIDE[host], 'second']])
  })

  test.each(['refused', 'not offered', 'no answer'])('keeps the message when the permission cannot be taken over: %s', async (why) => {
    if (why === 'refused') onChange = refuse
    if (why === 'no answer') onChange = () => new Promise(() => undefined)
    if (why === 'not offered') offered = [WIDE[host]]
    const pane = await openPast(place, host, ASKS[host])
    await say(pane, 'first')
    expect(told).toEqual([])
    expect(pane.el.textContent).toContain('first')
    if (why === 'no answer') return
    expect(waiting(pane)).toEqual(['first'])
    expect(label(pane)).toContain(wide)
    await sendNow(pane)
    expect(told).toEqual([[WIDE[host], 'first']])
  })

  test('full access is shown as such and kept, in no other chat', async () => {
    const pane = await openPast(place, host, ALL[host])
    expect(label(pane)).toBe(MODES[host][ALL[host]])
    expect(isDanger(pane)).toBe(true)
    await say(pane, 'next')
    expect(told).toEqual([[ALL[host], 'next']])
    if (place !== 'right') return
    expect(ACTIONS['row:b'](world, pane)).not.toBeNull()
    await pass()
    expect(pane.el.textContent).toContain('Question of past-b')
    expect(label(pane)).toBe('Auto')
    expect(isDanger(pane)).toBe(false)
  })

  test.each(['not written down', 'not readable'])('says and asks for its first permission when the last one is %s', async (why) => {
    startsIn = OTHER[host]
    const pane = await openPast(place, host, why === 'not readable' ? new Error('EACCES') : null)
    const first = place === 'right' ? ASKS[host] : WIDE[host]
    expect(label(pane)).toBe(MODES[host][first])
    await say(pane, 'first')
    expect(told).toEqual([[first, 'first']])
    expect(waiting(pane)).toEqual([])
    expect(label(pane)).toBe(MODES[host][first])
  })

  test('a permission changed in another window is not passed by', async () => {
    const pane = await openPast(place, host, ASKS[host])
    const session = world.sessions.get(place === 'right' ? 'past-a' : 'past-bot')!
    session.mode = WIDE[host]
    session.said.push({ by: 'user', text: 'Elsewhere' }, { by: 'agent', text: 'Done' })
    expect(label(pane)).toBe(asks)
    await say(pane, 'first')
    expect(told).toEqual([])
    expect(waiting(pane)).toEqual(['first'])
    expect(label(pane)).toBe(wide)
    await sendNow(pane)
    expect(told).toEqual([[WIDE[host], 'first']])
  })

  test('opening and connecting send nothing, and connecting takes the permission over', async () => {
    const pane = await openPast(place, host, ASKS[host])
    await connect(pane)
    expect(world.processes).toHaveLength(1)
    expect(told).toEqual([])
    expect(label(pane)).toBe(asks)
    await say(pane, 'next')
    expect(told).toEqual([[ASKS[host], 'next']])
  })

  test('connecting alone does not make a chat that asks a wider one', async () => {
    onChange = refuse
    const pane = await openPast(place, host, ASKS[host])
    await connect(pane)
    expect(label(pane)).toBe(wide)
    await say(pane, 'first')
    expect(told).toEqual([])
    expect(waiting(pane)).toEqual(['first'])
  })

  test('a chat on screen when Obsidian was opened again goes on in its permission', async () => {
    await openPast(place, host, ASKS[host])
    await say(world.pane!, 'before')
    world.processes[0].reply()
    await pass()
    world.reload()
    await pass()
    const pane = world.pane!
    expect(world.processes).toHaveLength(1)
    expect(label(pane)).toBe(asks)
    await say(pane, 'after')
    expect(told).toEqual([[ASKS[host], 'before'], [ASKS[host], 'after']])
  })

  test('a message after a refused change goes out in the permission that is shown', async () => {
    const pane = await openPast(place, host, WIDE[host])
    await say(pane, 'one')
    world.processes[0].reply()
    await pass()
    let answer!: (error: Error) => void
    onChange = () => new Promise((_resolve, reject) => { answer = reject })
    await pick(pane, asks)
    expect(label(pane)).toBe(`Pending: ${asks}`)
    answer(new AcpRequestError(-32602, 'Not allowed'))
    // Less than the time between two draws: both are there before anything can be sent.
    await world.pass(1)
    expect([label(pane), pane.el.textContent?.includes('Not allowed')]).toEqual([wide, true])
    await say(pane, 'two')
    expect(told).toEqual([[WIDE[host], 'one'], [WIDE[host], 'two']])
    expect(waiting(pane)).toEqual([])
  })

  test.each(['closed', 'behind another one'])('a change that is refused while the pane is %s holds the next message once', async (where) => {
    const pane = await openPast(place, host, WIDE[host])
    await say(pane, 'one')
    world.processes[0].reply()
    await pass()
    let answer!: (error: Error) => void
    onChange = () => new Promise((_resolve, reject) => { answer = reject })
    await pick(pane, asks)
    if (where === 'closed') world.closePane()
    else pane.el.style.display = 'none'
    answer(new AcpRequestError(-32602, 'Not allowed'))
    await pass()
    if (where === 'closed') world.openPane(place !== 'right')
    else pane.el.style.display = ''
    await pass()
    const again = world.pane!
    expect([label(again), again.el.textContent?.includes('Not allowed')]).toEqual([wide, true])
    await say(again, 'two')
    expect(told).toEqual([[WIDE[host], 'one']])
    expect(waiting(again)).toEqual(['two'])
    expect(again.el.textContent).toContain(`permissions are still ${wide}, not ${asks}`)
    await sendNow(again)
    world.processes[0].reply()
    await pass()
    await say(again, 'three')
    expect(told.slice(1)).toEqual([[WIDE[host], 'two'], [WIDE[host], 'three']])
  })

  test('is not widened by the connection made after it broke', async () => {
    const pane = await openPast(place, host, ASKS[host])
    await say(pane, 'one')
    world.processes[0].reply()
    await pass()
    world.processes[0].die()
    await pass()
    onChange = refuse
    button(pane, 'Continue')!.click()
    await pass()
    await say(pane, 'two')
    expect(told).toEqual([[ASKS[host], 'one']])
    expect(waiting(pane)).toEqual(['two'])
  })

  test('is not widened by signing in again', async () => {
    const pane = await openPast(place, host, ASKS[host])
    jest.spyOn(AgentProcess.prototype, 'resumeSession').mockImplementationOnce(() => Promise.reject(new AcpAuthRequiredError('', [])))
    onChange = refuse
    await say(pane, 'one')
    expect(told).toEqual([])
    button(pane, 'Check again')!.click()
    await pass()
    await pass()
    expect(told).toEqual([])
    expect(pane.el.textContent).toContain('one')
  })
})

/** What the reader says of a chat that left a plan (Claude Code), or that does not say who reviews (Codex). */
async function unsaid(host: Host): Promise<string | null> {
  const [source, path, lines] = host === 'claude'
    ? [claudeSessions, '/home/me/.claude/projects/-v/11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jsonl', [
      { type: 'user', cwd: '/v', permissionMode: 'plan', message: { role: 'user', content: 'Go on' } },
      { type: 'attachment', attachment: { type: 'plan_mode_exit' } },
    ]] as const
    : [createCodexSessions(), '/home/me/.codex/sessions/2026/12/31/rollout-2026-12-31T10-00-00-22222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb.jsonl', [
      { type: 'turn_context', payload: { cwd: '/v', approval_policy: 'on-request', sandbox_policy: { type: 'workspace-write' } } },
    ]] as const
  const { fs } = memorySessionFs('/home/me', { [path]: { content: jsonl(...lines) } })
  const [file] = await source.listFiles(fs)
  return (await source.lastMode?.(fs, file))?.mode ?? null
}

describe.each(WHERE.flatMap((where) => (['recorded', 'not recorded', 'not readable', 'left a plan'] as const).flatMap((record) =>
  (['possible', 'not offered', 'refused', 'ignored'] as const).map((how) => ({ ...where, record, how })))))(
  'a past chat of $host in $place, $record, permission $how', ({ place, host, record, how }) => {
    test('is handed over only in the permission on screen', async () => {
      const known = { recorded: ASKS[host], 'not recorded': null, 'not readable': new Error('EACCES'), 'left a plan': await unsaid(host) }[record]
      const first = record === 'recorded' || place === 'right' ? ASKS[host] : WIDE[host]
      const other = OTHER[host]
      startsIn = other
      if (how === 'not offered') offered = [other]
      if (how === 'refused') onChange = refuse
      if (how === 'ignored') onChange = async () => undefined
      const pane = await openPast(place, host, known)
      expect(label(pane)).toBe(MODES[host][first])
      await say(pane, 'first')
      expect(pane.el.textContent).not.toContain('Not connected')
      if (how === 'possible') {
        expect(told).toEqual([[first, 'first']])
        return
      }
      expect(told).toEqual([])
      expect(waiting(pane)).toEqual(['first'])
      expect(label(pane)).toContain(MODES[host][other])
      expect(pane.el.textContent).toContain(`permissions started as ${MODES[host][other]}, not ${MODES[host][first]}`)
      await sendNow(pane)
      expect(told).toEqual([[other, 'first']])
    })
  })

describe.each(PLACES)('a chat of an agent with one permission in %s', (place) => {
  test.each(['cursor', 'antigravity'] as const)('%s is shown as asking before and after it is connected', async (host) => {
    const pane = await openPast(place, host, null)
    expect(label(pane)).toBe('Manual (fixed)')
    await say(pane, 'first')
    expect(told).toEqual([['manual', 'first']])
    expect(label(pane)).toBe('Manual (fixed)')
  })
})

describe.each(WHERE)('a new chat of $host beside a past one in $place', ({ place, host }) => {
  test('starts in Auto, whatever the past one goes on in', async () => {
    const pane = await openPast(place, host, null)
    expect(ACTIONS.new(world, pane)).not.toBeNull()
    await pass()
    expect(label(pane)).toBe('Auto')
    await say(pane, 'hello')
    expect(told).toEqual([['auto', 'hello']])
  })
})

const choices = () => Array.from(document.querySelectorAll<HTMLButtonElement>('.ai-chat-mode__row'))
const nameOf = (row: HTMLElement) => row.querySelector('span > span')?.textContent

/** Opens the choices and takes one, which is not connected to anything yet. */
async function choose(pane: Pane, name: string): Promise<void> {
  shownMode(pane)!.click()
  await pass()
  choices().find((row) => nameOf(row) === name)!.click()
  await pass()
}

describe.each(WHERE)('a permission chosen in a past chat of $host in $place before it is connected', ({ place, host }) => {
  const names = MODES[host]

  test('offers what its agent can start in, and the one it is in', async () => {
    const pane = await openPast(place, host, OTHER[host])
    shownMode(pane)!.click()
    await pass()
    expect(choices().map(nameOf)).toEqual([ASKS[host], WIDE[host], OTHER[host], ALL[host]].map((mode) => names[mode]))
    expect(choices().filter((row) => row.getAttribute('aria-pressed') === 'true').map(nameOf)).toEqual([names[OTHER[host]]])
    expect(document.querySelector('.ai-chat-mode')?.textContent).toContain('Connect to check')
    expect(world.processes).toHaveLength(0)
  })

  test.each([['wider', ASKS[host], WIDE[host]], ['narrower', WIDE[host], ASKS[host]]])('a %s one is on screen at once, starts nothing, and is what the message goes out in', async (_name, was, next) => {
    const pane = await openPast(place, host, was)
    await choose(pane, names[next])
    expect(label(pane)).toBe(names[next])
    expect(world.processes).toHaveLength(0)
    await say(pane, 'next')
    expect(told).toEqual([[next, 'next']])
    expect(waiting(pane)).toEqual([])
    expect(label(pane)).toBe(names[next])
  })

  test('is under the input before the chat is drawn again', async () => {
    const pane = await openPast(place, host, WIDE[host])
    shownMode(pane)!.click()
    await pass()
    choices().find((row) => nameOf(row) === names[ASKS[host]])!.click()
    expect(label(pane)).toBe(names[ASKS[host]])
  })

  test('the message waits when the agent does not take it', async () => {
    onChange = refuse
    const pane = await openPast(place, host, WIDE[host])
    await choose(pane, names[ASKS[host]])
    await say(pane, 'next')
    expect(told).toEqual([])
    expect(waiting(pane)).toEqual(['next'])
    expect(label(pane)).toBe(names[WIDE[host]])
  })

  test('full access only after it was confirmed', async () => {
    const pane = await openPast(place, host, ASKS[host])
    await choose(pane, names[ALL[host]])
    button({ el: document.body } as unknown as Pane, 'Back')!.click()
    await pass()
    expect(label(pane)).toBe(names[ASKS[host]])
    choices().find((row) => nameOf(row) === names[ALL[host]])!.click()
    button({ el: document.body } as unknown as Pane, 'Allow everything')!.click()
    await pass()
    expect(label(pane)).toBe(names[ALL[host]])
    expect(isDanger(pane)).toBe(true)
    expect(world.processes).toHaveLength(0)
    await say(pane, 'next')
    expect(told).toEqual([[ALL[host], 'next']])
  })

  test('connecting alone puts it in that one and sends nothing', async () => {
    const pane = await openPast(place, host, WIDE[host])
    await choose(pane, names[ASKS[host]])
    await connect(pane)
    expect(world.processes).toHaveLength(1)
    expect(told).toEqual([])
    expect(label(pane)).toBe(names[ASKS[host]])
  })

  test('another window does not take it back', async () => {
    const pane = await openPast(place, host, ASKS[host])
    await choose(pane, names[WIDE[host]])
    const session = world.sessions.get(place === 'right' ? 'past-a' : 'past-bot')!
    session.said.push({ by: 'user', text: 'Elsewhere' }, { by: 'agent', text: 'Done' })
    await say(pane, 'next')
    expect(told).toEqual([[WIDE[host], 'next']])
  })

  test('is used by Continue', async () => {
    const pane = await openPast(place, host, WIDE[host])
    await say(pane, 'one')
    world.processes[0].reply()
    await pass()
    world.processes[0].die()
    await pass()
    await choose(pane, names[ASKS[host]])
    button(pane, 'Continue')!.click()
    await pass()
    await say(pane, 'two')
    expect(told).toEqual([[WIDE[host], 'one'], [ASKS[host], 'two']])
  })
})

/** Closes the chat and opens it again, as a person does, or has Obsidian opened again with it on screen. */
async function openAgain(place: Place, how: 'closed' | 'restarted'): Promise<Pane> {
  if (how === 'restarted') world.reload()
  else {
    // The chat called Home comes first with a Bot.
    expect(ACTIONS[place === 'bot' ? 'x:1' : 'x:0'](world, world.pane!)).not.toBeNull()
    await pass()
    ACTIONS.yes(world, world.pane!)
    await pass()
    if (place === 'bot') ACTIONS.past(world, world.pane!)
    await pass()
    // One with a message that was not sent has a row of its own.
    const rows = place === 'bot' ? ['past:first'] as const : ['row:live', 'row:a'] as const
    expect(rows.some((row) => ACTIONS[row](world, world.pane!))).toBe(true)
  }
  await pass()
  return world.pane!
}

const AGAIN = WHERE.flatMap((where) => (['closed', 'restarted'] as const).filter((how) => how === 'restarted' || where.place !== 'home').map((how) => ({ ...where, how })))
const chosenModes = () => (world['storage'].get(CHOSEN_MODES_STORAGE_KEY) as { chats: Record<string, { mode: string; at: number }> } | undefined)?.chats ?? {}

describe.each(AGAIN)('a past chat of $host in $place that was $how after a permission was chosen', ({ place, host, how }) => {
  const names = MODES[host]
  const key = `${host}:${place === 'right' ? 'past-a' : 'past-bot'}`

  test('goes on in it, though nothing was said in it', async () => {
    const pane = await openPast(place, host, WIDE[host])
    await say(pane, 'one')
    world.processes[0].reply()
    await pass()
    await pick(pane, names[ASKS[host]])
    await world.pass(6000)
    const again = await openAgain(place, how)
    expect(label(again)).toBe(names[ASKS[host]])
    await say(again, 'two')
    expect(told).toEqual([[WIDE[host], 'one'], [ASKS[host], 'two']])
    expect(waiting(again)).toEqual([])
  })

  test.each([[WIDE, ASKS], [ASKS, WIDE]])('goes on in one chosen before it was connected', async (was, next) => {
    const pane = await openPast(place, host, was[host])
    await choose(pane, names[next[host]])
    const again = await openAgain(place, how)
    expect(world.processes).toHaveLength(0)
    expect(label(again)).toBe(names[next[host]])
    await say(again, 'two')
    expect(told).toEqual([[next[host], 'two']])
  })

  test('a message that waits since it started in a wider one is not handed over in that', async () => {
    onChange = refuse
    const pane = await openPast(place, host, WIDE[host])
    await choose(pane, names[ASKS[host]])
    await say(pane, 'one')
    expect(waiting(pane)).toEqual(['one'])
    const again = await openAgain(place, how)
    // On the right, what was not sent is shown without an input, and so without the permission.
    const hasInput = place !== 'right' || how === 'restarted'
    if (hasInput) expect(label(again)).toBe(names[ASKS[host]])
    button(again, 'Resume conversation')?.click()
    await pass()
    if (button(again, 'Send now')) await sendNow(again)
    else await say(again, 'one')
    expect(told).toEqual([])
    expect(waiting(again)).toEqual(['one'])
    if (hasInput) expect(label(again)).toBe(names[WIDE[host]])
    expect(again.el.textContent).toContain(`permissions started as ${names[WIDE[host]]}, not ${names[ASKS[host]]}`)
    await sendNow(again)
    expect(told).toEqual([[WIDE[host], 'one']])
  })

  test('goes on in the one of a later message', async () => {
    const pane = await openPast(place, host, WIDE[host])
    await choose(pane, names[ASKS[host]])
    await world.pass(6000)
    await say(pane, 'one')
    world.processes[0].reply()
    await pass()
    Object.assign(world.sessions.get(key.split(':')[1])!, { mode: OTHER[host], saidAt: Date.now() + 6000 })
    const again = await openAgain(place, how)
    expect(label(again)).toBe(names[OTHER[host]])
    expect(chosenModes()).toEqual({})
  })

  test('what its agent changes by itself, or says as it ends, is no choice', async () => {
    const pane = await openPast(place, host, ASKS[host])
    await say(pane, 'one')
    const [agent] = world.processes
    await agent.setConfigOption('mode', WIDE[host])
    await pass()
    expect(label(pane)).toBe(names[WIDE[host]])
    agent.reply()
    await pass()
    agent.die()
    await pass()
    expect(chosenModes()).toEqual({})
    expect(label(await openAgain(place, how))).toBe(names[ASKS[host]])
  })

  test('one that cannot be read makes it no wider', async () => {
    world['storage'].set(CHOSEN_MODES_STORAGE_KEY, 'broken')
    await openPast(place, host, ASKS[host])
    expect(label(await openAgain(place, how))).toBe(names[ASKS[host]])
  })

  test('full access is shown as such, as from its record', async () => {
    const pane = await openPast(place, host, ASKS[host])
    await choose(pane, names[ALL[host]])
    button({ el: document.body } as unknown as Pane, 'Allow everything')!.click()
    await pass()
    const again = await openAgain(place, how)
    expect(label(again)).toBe(names[ALL[host]])
    expect(isDanger(again)).toBe(true)
  })
})

describe.each(WHERE)('a past chat of $host in $place, open in two windows', ({ place, host }) => {
  const names = MODES[host]
  const key = `${host}:${place === 'right' ? 'past-a' : 'past-bot'}`
  const elsewhere = (mode: string) => world['storage'].set(CHOSEN_MODES_STORAGE_KEY, { chats: { [key]: { mode, at: Date.now() } } })

  test.each(['nothing', 'another one'])('holds the message when another was chosen in the other since, and keeps that: chosen here %s', async (here) => {
    const pane = await openPast(place, host, WIDE[host])
    if (here !== 'nothing') await choose(pane, names[ALL[host]])
    if (here !== 'nothing') button({ el: document.body } as unknown as Pane, 'Allow everything')!.click()
    await pass()
    elsewhere(ASKS[host])
    const before = chosenModes()
    await say(pane, 'one')
    expect(told).toEqual([])
    expect(waiting(pane)).toEqual(['one'])
    expect(label(pane)).toBe(names[ASKS[host]])
    expect(chosenModes()).toEqual(before)
    await sendNow(pane)
    expect(told).toEqual([[ASKS[host], 'one']])
  })

  test.each(['written', 'not written'])('holds the message when the one chosen in the other is refused, as it was %s before the chat was connected', async (when) => {
    onChange = refuse
    const pane = await openPast(place, host, WIDE[host])
    elsewhere(ASKS[host])
    if (when === 'not written') await connect(pane)
    await say(pane, 'one')
    expect(told).toEqual([])
    expect(waiting(pane)).toEqual(['one'])
    expect(label(pane)).toBe(names[WIDE[host]])
    expect(pane.el.textContent).toContain(`permissions are still ${names[WIDE[host]]}, not ${names[ASKS[host]]}`)
    await sendNow(pane)
    expect(told).toEqual([[WIDE[host], 'one']])
  })
})

test.each(['cursor', 'antigravity'] as const)('nothing is kept of %s, which has one permission and tells of none', async (host) => {
  const pane = await openPast('right', host, null)
  await say(pane, 'one')
  world.processes[0].reply()
  await pass()
  expect(chosenModes()).toEqual({})
  const again = await openAgain('right', 'restarted')
  expect(label(again)).toBe('Manual (fixed)')
  await say(again, 'two')
  expect(told.map(([, text]) => text)).toEqual(['one', 'two'])
})

test('a permission chosen in a past chat stays with that chat', async () => {
  const pane = await openPast('right', 'claude', 'auto')
  await choose(pane, 'Manual')
  expect(ACTIONS['row:b'](world, pane)).not.toBeNull()
  await pass()
  expect(pane.el.textContent).toContain('Question of past-b')
  expect(label(pane)).toBe('Auto')
  await say(pane, 'b')
  expect(told).toEqual([['auto', 'b']])
  expect(ACTIONS.new(world, pane)).not.toBeNull()
  await pass()
  expect(label(pane)).toBe('Auto')
})

describe.each(PLACES)('a permission chosen in a new chat in %s before it is connected', (place) => {
  test.each([['Manual', 'default'], ['Bypass permissions', 'bypassPermissions']])('%s is what it starts in, and no other new chat', async (name, mode) => {
    const pane = await openPast(place, 'claude', 'auto')
    const start = async () => {
      expect(ACTIONS.new(world, pane)).not.toBeNull()
      await pass()
    }
    await start()
    await choose(pane, name)
    if (mode === 'bypassPermissions') {
      expect(label(pane)).toBe('Auto')
      button({ el: document.body } as unknown as Pane, 'Allow everything')!.click()
      await pass()
    }
    expect(label(pane)).toBe(name)
    expect(world.processes).toHaveLength(0)
    await say(pane, 'hello')
    expect(told).toEqual([[mode, 'hello']])
    expect(label(pane)).toBe(name)
    world.processes[0].reply()
    await pass()
    await start()
    expect(label(pane)).toBe('Auto')
    await say(pane, 'other')
    expect(told.slice(1)).toEqual([['auto', 'other']])
  })

  test('connecting alone puts it in that one', async () => {
    const pane = await openPast(place, 'claude', 'auto')
    expect(ACTIONS.new(world, pane)).not.toBeNull()
    await pass()
    await choose(pane, 'Manual')
    await connect(pane)
    expect(world.processes).toHaveLength(1)
    expect(told).toEqual([])
    expect(label(pane)).toBe('Manual')
    await say(pane, 'hello')
    expect(told).toEqual([['default', 'hello']])
  })

  test('the message waits when the agent does not take it', async () => {
    onChange = (_agent, value) => (value === 'default' ? refuse() : undefined) as Promise<void>
    const pane = await openPast(place, 'claude', 'auto')
    expect(ACTIONS.new(world, pane)).not.toBeNull()
    await pass()
    await choose(pane, 'Manual')
    await say(pane, 'hello')
    expect(told).toEqual([])
    expect(waiting(pane)).toEqual(['hello'])
    expect(label(pane)).toBe('Auto')
  })
})

describe.each(PLACES)('a permission chosen in a new chat in %s that its agent does not have', (place) => {
  async function chosen(name: string): Promise<Pane> {
    const pane = await openPast(place, 'claude', 'auto')
    expect(ACTIONS.new(world, pane)).not.toBeNull()
    await pass()
    await choose(pane, name)
    expect(label(pane)).toBe(name)
    return pane
  }
  /** What is written connects the chat, and is sent only after that. */
  async function write(pane: Pane): Promise<void> {
    pane.input!.value = 'hello'
    pane.input!.dispatchEvent(new Event('input'))
    await world.pass(3000)
    expect(world.processes).toHaveLength(1)
  }

  test.each(['written', 'connected'])('holds the message once when it starts in a wider one, as the chat was %s first', async (first) => {
    offered = ['auto', 'bypassPermissions']
    const pane = await chosen('Manual')
    await (first === 'written' ? write(pane) : connect(pane))
    expect(label(pane)).toBe('Auto')
    await say(pane, 'hello')
    expect(told).toEqual([])
    expect(waiting(pane)).toEqual(['hello'])
    expect(pane.el.textContent).toContain('permissions started as Auto, not Manual')
    await sendNow(pane)
    expect(told).toEqual([['auto', 'hello']])
  })

  test('goes on when it starts in a narrower one, which is on screen', async () => {
    offered = [startsIn = 'default', 'plan']
    const pane = await chosen('Auto')
    await connect(pane)
    expect(label(pane)).toBe('Manual')
    await say(pane, 'hello')
    expect(told).toEqual([['default', 'hello']])
  })
})
