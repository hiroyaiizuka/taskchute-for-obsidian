import { AcpAuthRequiredError } from '@/features/ai-task/acp/AcpClient'
import { AcpRequestError } from '@/features/ai-task/acp/AcpConnection'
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

  test('a message after a refused change does not go out in the wider permission', async () => {
    const pane = await openPast(place, host, WIDE[host])
    await say(pane, 'one')
    world.processes[0].reply()
    await pass()
    onChange = refuse
    await pick(pane, asks)
    expect(label(pane)).toBe(wide)
    await say(pane, 'two')
    expect(told).toEqual([[WIDE[host], 'one']])
    expect(waiting(pane)).toEqual(['two'])
    expect(pane.el.textContent).toContain(`permissions are still ${wide}, not ${asks}`)
    await sendNow(pane)
    world.processes[0].reply()
    await pass()
    await say(pane, 'three')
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
  return await source.lastMode?.(fs, file) ?? null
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
