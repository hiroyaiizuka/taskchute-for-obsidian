/**
 * What the tabs of the chats keep, in whatever order things happen: the real
 * ChatView and AiTaskManager go through many orders of actions, and after each
 * action the eight rules of `chatTabsRules.ts` are looked at.
 *
 * More of them, on GitHub Actions or at the desk:
 *   CHAT_TABS_RUNS=20000   orders that are drawn (300)
 *   CHAT_TABS_SEED=1       the seed of the first one; the next has the next seed
 *   CHAT_TABS_LENGTH=4     how many steps all orders are tried of (3)
 *   CHAT_TABS_KNOWN=none   what is known to break counts as broken too
 *   CHAT_TABS_TRY="row:a, ~send, disk"   only this order
 *   CHAT_TABS_LOG=1        says how often each thing broke
 */
import { ACTIONS, nameOf, type Step } from './chatTabs/chatTabsActions'
import { everyOrder, orderOf, shortest } from './chatTabs/chatTabsOrders'
import { run } from './chatTabs/chatTabsRules'
import { AgentProcess } from './chatTabs/chatTabsWorld'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('./chatTabs/fakeObsidian')>('./chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')),
)
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual<typeof import('./chatTabs/fakeShells')>('./chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual<typeof import('./chatTabs/fakeShells')>('./chatTabs/fakeShells').FakeFitAddon }))

/**
 * What breaks now, each with the shortest order. Once one is repaired its test
 * fails: take it off here, and it is kept from then on.
 */
const KNOWN: readonly { key: string; steps: readonly Step[] }[] = [
  // A title that changes again and again keeps the row from being drawn.
  { key: '1:a tab without its terminal while a title counts up', steps: ['term', 'make', 'term', 'exit'] },
  { key: '1:no tab while it runs and a title counts up', steps: ['term', 'make', 'pane:2', 'term'] },
  // xterm is given the old output again when it is drawn anew, and answers the questions in it.
  { key: '7:a program is answered again after open', steps: ['term', 'top', 'close'] },
  { key: '7:a program is answered again after pane:2', steps: ['term', 'top', 'pane:2'] },
  { key: '7:a program is answered again after reload', steps: ['term', 'top', 'reload'] },
]

/** What goes well, with nothing left out: each step finds something to press. */
const KEPT: readonly (readonly Step[])[] = [
  ['row:a', 'put', 'enter', 'wait', 'x:1'],
  ['row:b', 'put', 'x:1'],
  ['row:b', 'term:plain', 'tab:0', 'put'],
  ['row:a', 'write', 'row:b', 'write', 'tab:0', 'send', 'tab:1', 'send', 'reply'],
  ['new', 'write', 'send', 'list', 'reply', 'row:live', 'write', 'send', 'reply'],
  ['new', 'write', 'send', 'x:0', 'no', 'reply', 'write', 'send', 'x:0', 'yes'],
  ['new', 'write', 'send', 'agent ends', 'x:0', 'yes'],
  ['new', 'write', 'send', 'reload', 'row:live', 'x:0'],
  ['row:b', 'row:a', 'write', '~send', 'x:1', 'yes', 'disk', 'row:a', 'send', 'reply'],
  ['new', 'write', 'send', 'agent ends', 'write', 'row:a', 'tab:0', 'card:go on', 'reply', 'send'],
  ['new', 'write', 'send', 'agent ends', 'card:list'],
  // The row leads to what may not have arrived.
  ['new', 'write', 'send', 'x:0', 'yes', 'row:live', 'resume'],
  ['new', 'write', 'send', 'reload', 'row:live', 'resume'],
  // To the list of a narrow pane, and back with the same button.
  ['narrow', 'row:a', 'write', 'list', 'back', 'send', 'reply'],
  ['narrow', 'row:a', 'term', 'key', 'list', 'back', 'key'],
  ['term', 'sleep', 'wait', 'x:0', 'no', 'x:0', 'yes'],
  ['term', 'sleep', 'close', 'open', 'tab:0', 'wait', 'x:0', 'yes'],
  ['term', 'term', 'key', 'reload', 'tab:1', 'key', 'close', 'open', 'tab:1', 'key', 'x:0'],
  ['term', 'key', 'pane:2', 'tab:0', 'key', 'pane:other', 'key'],
  ['row:a', 'row:b', 'term', 'tab:0', 'tab:2', 'x:2', 'x:1'],
  ['row:a', 'row:b', 'x:0'],
  ['row:a', 'row:b', 'close'],
  ['row:a', 'write', 'new', '~tab:0', 'disk:no'],
  ['row:a', 'write', 'row:b', '~tab:0', '~disk:no', 'tab:1', 'disk', 'disk'],
  // The row leads to what was not sent, and has no button to close it: the tab has.
  ['new', 'write', 'send', 'write', 'send', 'off', 'on', 'x:0'],
  // A new chat in one pane leaves the one that is being written in the other.
  ['new', 'write', 'row:a', 'pane:2', 'new:codex', 'pane:other', 'tab:0', 'send'],
  ['new', 'write', 'row:a', 'middle', 'new', 'write', 'pane:other', 'tab:0', 'send', 'reply', 'pane:other', 'send'],
  ['middle', 'new', 'write', 'past', 'past:first', 'pane:other', 'new', 'pane:other', 'tab:1', 'send'],
  ['middle', 'new', 'write', 'send', 'reply', 'new', 'write', 'tab:1', 'write', 'tab:2', 'send', 'x:1', 'x:1', 'yes'],
  ['middle', 'past', 'past:first', 'write', 'new', 'write', 'tab:1', 'send', 'reply', 'tab:2', 'new:codex', 'send'],
  ['row:a', 'write', 'middle', 'past', 'past:first', 'write', 'put', 'pane:other', 'enter', 'tab:0', 'send', 'reply'],
  ['middle', 'past', 'past:first', 'put', 'reload', 'close', 'middle', 'write', 'send'],
  // One that nothing was sent in before is not among the chats that are known yet.
  ['middle', 'new', 'reload', 'write', '~send', 'past', 'past:first', 'disk:no'],
  ['files', 'middle', 'past', 'past:first', 'write', '~send', 'close', 'middle', 'disk:no'],
  // A tab in the middle that was not opened since its pane was made.
  ['files', 'close', 'middle', 'past', 'past:first', 'write', 'send', 'write', 'send', 'new', 'reload', 'x:1'],
  // A chat with the Bot is closed on the right, while another one is open in the middle.
  ['files', 'middle', 'new', 'pane:other', 'row:bot', 'write', 'send', 'write', 'send', 'row:close', 'yes'],
  // The buttons of a waiting message are pressed twice before the row is drawn again.
  ['row:a', 'write', 'send', 'write', 'send', 'now:twice', 'reply'],
  ['row:a', 'write', 'send', 'write', 'send', '~now:edit', 'disk:no', 'reply'],
  // A chat that is over goes on in both panes.
  ['files', 'middle', 'past', 'past:first', 'write', 'send', 'pane:other', 'reload', 'row:live', 'write', 'send', 'pane:other', 'write', 'send'],
  // The chat that is to come on screen ends before it does: what is being written stays where it is.
  ['new', 'write', '~new:course', 'middle', 'new', 'disk'],
  // Start both right-hand chats with input. The second ends the first while its instructions and the past chat are still pending.
  ['middle', 'new', 'pane:other', 'bot', 'new:codex', 'write', 'pane:other', 'past', 'past:first', 'tab:1', 'write', '~new:codex', '~tab:2', 'pane:other', 'new:course', 'write', 'disk', 'disk'],
]

const env = (name: string, otherwise: number): number => Number(process.env[`CHAT_TABS_${name}`] ?? otherwise)
const RUNS = env('RUNS', 300)
const SEED = env('SEED', 1)
const LENGTH = env('LENGTH', 3)
const TRY = process.env.CHAT_TABS_TRY
const known = new Set(process.env.CHAT_TABS_KNOWN === 'none' ? [] : KNOWN.map(({ key }) => key))

/** All orders of these, after what makes them possible. */
const FAMILIES: Record<string, { first: Step[]; actions: Step[] }> = {
  'what was pressed last': { first: ['row:b'], actions: ['~row:a', '~tab:0', '~new:course', 'term', 'list', 'disk', 'disk:last'] },
  'what is being written': { first: ['new', 'write'], actions: ['row:a', 'new:codex', 'new:course', 'row:far', 'tab:0', 'write', 'term'] },
  'a message that is sent late': { first: ['row:a', 'write', '~send'], actions: ['term', 'row:b', 'tab:0', 'write', 'x:0', 'yes', 'disk', 'disk:no'] },
  'chats that are only looked at': { first: ['row:a'], actions: ['row:b', 'tab:0', 'x:1', 'close', 'open', 'list'] },
  'commands for a terminal': { first: ['row:b', 'term:plain'], actions: ['tab:0', 'put', 'row:a', '!sleep', 'enter', 'program ends'] },
  'terminals that end': { first: ['row:a', 'term:lingers', 'sleep', 'wait'], actions: ['x:1', 'yes', 'no', 'tab:0', 'put', 'program ends', 'exit', 'reload'] },
  'chats in the middle and on the right': { first: ['new', 'write', 'row:a', 'write', 'middle'], actions: ['new', 'write', 'pane:other', 'new:course', 'tab:0', 'x:0', 'send'] },
  'a chat with the Bot in both': { first: ['middle', 'new', 'write', 'open', 'bot'], actions: ['write', 'send', 'pane:other', 'new', 'new:codex', 'tab:0', 'x:0'] },
  'back to an empty chat with the Bot': { first: ['middle', 'new', 'pane:other', 'bot', 'new:codex', 'pane:other', 'write', '~new:codex'], actions: ['write', 'new', 'tab:0', '~new:codex', 'disk'] },
  'commands of the middle': { first: ['row:a', 'write', 'middle', 'past', 'past:first'], actions: ['put', 'write', 'pane:other', 'tab:0', 'term', 'new', 'close'] },
  'past chats in the middle and on the right, without their AIs': { first: ['files', 'row:a', 'write', 'middle', 'past', 'past:first'], actions: ['write', 'send', 'pane:other', 'new', 'reply', 'tab:0', 'x:0'] },
  'one past chat in both, without its AI': { first: ['files', 'row:bot', 'write', 'middle', 'past', 'past:first', 'write', 'send'], actions: ['pane:other', 'send', 'write', 'reply', 'x:0', 'row:live', 'row:bot'] },
  'a message to a Bot that is sent late': { first: ['files', 'middle', 'past', 'past:first', 'write', '~send'], actions: ['close', 'middle', 'new', 'tab:0', 'write', 'disk', 'disk:no'] },
  'a tab in the middle that was not opened since': { first: ['files', 'close', 'middle', 'past', 'past:first', 'write', 'send', 'write', 'send', 'new', 'close', 'middle'], actions: ['x:0', 'yes', 'reload', 'tab:0', 'reply', 'open'] },
  'a chat that is over, in both': { first: ['files', 'row:bot', 'middle', 'past', 'past:first', 'write', 'send', 'pane:other', 'row:close', 'yes', 'row:bot', 'write', 'pane:other', 'write', 'pane:other'], actions: ['send', 'pane:other', 'reply', 'x:0', 'row:live', 'reload'] },
  'the buttons of a message that is handed over': { first: ['row:a', 'write', 'send', 'write', 'send'], actions: ['~now', 'now:twice', '~now:twice', '~now:edit', 'reply', 'disk', 'disk:no'] },
  'a message that is handed over in the middle of a reply': { first: ['row:a', 'write', 'send', 'write', 'send', '~now'], actions: ['row:close', 'yes', 'off', 'x:0', 'agent ends', 'reply', 'disk', 'disk:no'] },
  'a chat with the Bot that is closed on the right': { first: ['files', 'middle', 'new', 'pane:other', 'row:bot', 'write', 'send', 'write', 'send'], actions: ['row:close', 'yes', 'reply', 'x:0', 'pane:other', 'tab:0', 'row:bot'] },
  'AIs that go on until they are closed': { first: ['new', 'write', 'send'], actions: ['reply', 'x:0', 'row:live', 'row:close', 'yes', 'row:b', 'close', 'open'] },
}

const later = window.setTimeout.bind(window)
const now = (): number => jest.getRealSystemTime()
const pressed = new Set<string>()
const counts = new Map<string, number>()
let orders = 0

/** Goes through the orders, and says the shortest of each new way in which they break. */
async function lookAt(all: (look: (steps: Step[], from: string) => Promise<number | undefined>) => Promise<void>): Promise<void> {
  const found = new Map<string, { steps: Step[]; from: string; detail: string }>()
  const began = now()
  await all(async (steps, from) => {
    // Lets Jest, and rejections nobody waits for, have their turn.
    await new Promise((resolve) => later(resolve, 0))
    const { broken, idle, did } = await run(steps)
    orders += 1
    for (const step of did) pressed.add(nameOf(step))
    for (const { key, detail } of broken) {
      counts.set(key, (counts.get(key) ?? 0) + 1)
      const shorter = !found.has(key) || (found.get(key)?.steps.length ?? 0) > steps.length
      if (!known.has(key) && shorter) found.set(key, { steps, from, detail })
    }
    return idle
  })
  if (process.env.CHAT_TABS_LOG) {
    const lines = [...counts].sort().map(([key, count]) => `  ${count} × ${key}`)
    process.stdout.write(`${orders} orders so far, these in ${now() - began} ms\n${lines.join('\n')}\n`)
  }
  const said: string[] = []
  for (const [key, { steps, from, detail }] of [...found].sort(([left], [right]) => (left < right ? -1 : 1))) {
    said.push(`${key}\n    ${(await shortest(steps, key)).join(', ')}\n    ${detail} (${from}: ${steps.join(', ')})`)
  }
  if (said.length > 0) throw new Error(`These orders break what the tabs keep:\n\n${said.join('\n')}`)
}

beforeAll(() => {
  jest.useFakeTimers()
})

const isAll = TRY === undefined
const LONG = 3_600_000

;(isAll ? test.skip : test)('the order that was asked for', async () => {
  await lookAt(async (look) => void (await look((TRY ?? '').split(',').map((step) => step.trim() as Step), 'asked for')))
})

if (isAll && known.size > 0) {
  test.each(KNOWN)('known, and still so: $key', async ({ key, steps }) => {
    const { broken } = await run(steps)
    // Repaired, when it is not there: take it off KNOWN.
    expect(broken.map((each) => each.key)).toContain(key)
  })
}

;(isAll ? test : test.skip)('applying Codex again after sending keeps the same chat in the middle', async () => {
  const steps: Step[] = ['middle', 'new', 'write', 'new:codex', 'send', 'new:codex']
  const { did, broken } = await run(steps)
  expect(did).toEqual(steps)
  expect(broken).toEqual([])
})

if (isAll) {
  const seed288: Step[] = ['pane:other', '~now:twice', 'reload', 'write', 'make', 'enter', 'new', 'new:codex', 'send', 'disk', '~now', '~now:twice']
  const switchAndSend: Step[] = ['write', 'new:codex', 'send']
  const twoPanes: Step[] = ['write', 'new:codex', 'pane:2', 'pane:other', 'send']
  test.each<{ steps: Step[]; pressed: Step[] }>([
    { steps: seed288, pressed: ['reload', 'write', 'new', 'new:codex', 'send'] },
    { steps: switchAndSend, pressed: switchAndSend },
    { steps: twoPanes, pressed: twoPanes },
  ])('the first send belongs to the selected Codex tab: $steps', async ({ steps, pressed }) => {
    const send = ACTIONS.send
    let text = ''
    const enter = jest.spyOn(ACTIONS, 'send').mockImplementationOnce((world, pane) => {
      expect(pane.shown).toMatch(/^new:codex:\d+$/u)
      expect(world.processes.map((agent) => agent.host)).toEqual(['claude'])
      text = pane.input!.value
      expect(text).not.toBe('')
      return send(world, pane)
    })
    try {
      const { did, broken } = await run(steps)
      expect(did).toEqual(pressed)
      expect(broken).toEqual([])
      expect(enter).toHaveBeenCalledTimes(1)
      const [[world]] = enter.mock.calls
      expect(world.processes.map(({ host, sent }) => [host, sent])).toEqual([['claude', []], ['codex', [text]]])
    } finally {
      enter.mockRestore()
    }
  })

  test.each(['another AI', 'twice', 'another pane', 'another tab'] as const)('first send detects delivery or display in error: %s', async (fault) => {
    const steps: Step[] = fault === 'another pane' ? twoPanes : fault === 'another tab' ? ['row:a', 'new', ...switchAndSend] : switchAndSend
    const send = ACTIONS.send
    try {
      jest.spyOn(ACTIONS, 'send').mockImplementationOnce((world, pane) => {
        if (fault === 'another pane') {
          const other = world.panes[0]
          expect(other).not.toBe(pane)
          expect(other.shown).toBe(pane.shown)
          other.input!.value = pane.input!.value
          pane.input!.value = ''
          return send(world, other)
        }
        if (fault === 'another AI') {
          const manager = world.manager!
          const start = manager.startAgentSession.bind(manager)
          jest.spyOn(manager, 'startAgentSession').mockImplementationOnce((options) => start({ ...options, host: 'claude' }))
          // In the permission that was shown, or the message waits and no fault is left to detect.
          const newSession = AgentProcess.prototype.newSession
          jest.spyOn(AgentProcess.prototype, 'newSession').mockImplementationOnce(function (this: AgentProcess) {
            this.startingMode = 'agent'
            return newSession.call(this)
          })
        }
        if (fault === 'twice') {
          const prompt = AgentProcess.prototype.prompt
          jest.spyOn(AgentProcess.prototype, 'prompt').mockImplementationOnce(function (this: AgentProcess, blocks) {
            void prompt.call(this, blocks)
            return prompt.call(this, blocks)
          })
        }
        const done = send(world, pane)
        if (fault === 'another tab') {
          const settle = world.settle.bind(world)
          jest.spyOn(world, 'settle').mockImplementationOnce(async () => {
            await settle()
            const other = pane.tabs[0]
            expect(other.id).not.toBe(pane.shown)
            other.button!.click()
            await settle()
            expect(pane.shown).toBe(other.id)
          })
        }
        return done
      })
      const { did, broken } = await run(steps)
      expect(did).toEqual(steps)
      const key = fault === 'twice' ? '5:sent twice' : fault === 'another tab' ? '6:send takes the screen' : '5:sent to another chat'
      expect(broken).toContainEqual(expect.objectContaining({ key }))
    } finally {
      jest.restoreAllMocks()
    }
  })

  // Keep the shortest orders, then require both original tabs and the delayed answer to be reachable.
  const otherTab: Step[] = ['new:course', 'row:a', 'pane:2', 'new:codex']
  const lateOpen: Step[] = ['~new:course', 'pane:2', 'new']
  test.each<{ steps: Step[] }>([
    { steps: otherTab },
    { steps: [...otherTab, 'pane:other', 'tab:0', 'tab:1'] },
    { steps: lateOpen },
    { steps: [...lateOpen, 'disk'] },
  ])('two panes keep their chats: $steps', async ({ steps }) => {
    const { did, broken } = await run(steps)
    expect(did).toEqual(steps)
    expect(broken).toEqual([])
  })
}

;(isAll ? test : test.skip)('orders that go well', async () => {
  for (const steps of KEPT) {
    const { broken, did } = await run(steps)
    for (const step of did) pressed.add(nameOf(step))
    expect({ steps, did, broken: broken.filter(({ key }) => !known.has(key)) }).toEqual({ steps, did: steps, broken: [] })
  }
})

;(isAll ? describe : describe.skip)('whatever the order', () => {
  test.each(Object.entries(FAMILIES))(
    'all orders of a few: %s',
    (name, { first, actions }) => lookAt((look) => everyOrder(first, actions, LENGTH, (steps) => look(steps, name))),
    LONG,
  )

  test(
    'orders that are drawn',
    () =>
      lookAt(async (look) => {
        for (let seed = SEED; seed < SEED + RUNS; seed += 1) await look(orderOf(seed), `seed ${seed}`)
      }),
    LONG,
  )

  ;(RUNS < 300 ? test.skip : test)('each action found something to press', () => {
    expect(Object.keys(ACTIONS).filter((name) => !pressed.has(name))).toEqual([])
  })
})
