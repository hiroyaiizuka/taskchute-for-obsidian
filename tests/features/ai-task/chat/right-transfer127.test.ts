import { ChatConversation } from '@/features/ai-task/chat/ChatConversation'
import type { SpawnedProcessHandle } from '@/features/ai-task/services/NodeProcessGateway'
import { READY } from './fakeAcpClient'
import { ACTIONS } from '../chatTabs/chatTabsActions'
import { World, type Pane } from '../chatTabs/chatTabsWorld'

jest.mock('obsidian', () => jest.requireActual('../chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')))
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual('../chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual('../chatTabs/fakeShells').FakeFitAddon }))

const visible = (node: Element) => !node.closest('.is-hidden,[hidden],[inert],[aria-hidden="true"]')
const all = (el: Element, selector: string) => Array.from(el.querySelectorAll<HTMLElement>(selector)).filter(visible)
const texts = (el: Element, selector: string) => all(el, selector).map(n => n.textContent)
function rows(el: Element, id: string) {
  return all(el, '[data-run]').filter(n => n.dataset.run === id).flatMap(n => all(n, '.ai-chat__row-self'))
}
function single<T>(items: readonly T[]): T {
  expect(items).toHaveLength(1)
  return items[0]
}
function read(el: Element) {
  return all(el, '.ai-chat__queued').map(row => ({
    label: single(texts(row, '.ai-chat__queued-label')),
    text: single(texts(row, '.ai-chat__queued-text')),
  }))
}
function press(root: Element, label: string) {
  single(all(root, 'button:enabled').filter(b => b.textContent?.trim() === label)).click()
}

let w: World
const wait = () => w.pass(500)
async function type(p: Pane, text: string, send = false) {
  const box = p.input!
  box.value = text
  box.dispatchEvent(new Event('input'))
  if (send) expect(ACTIONS.send(w, p)).toEqual({ sent: true })
  await wait()
}
beforeEach(() => { jest.useFakeTimers(); w = new World() })
afterEach(() => {
  while (w.pane) w.closePane()
  w.manager?.dispose()
  jest.restoreAllMocks()
  jest.useRealTimers()
})

const pane = () => w.pane!
const el = () => pane().el
const say = (text: string) => type(pane(), text, true)
const held = () => read(el()).map(r => [r.text, r.label])
const click = async (label: string, root = el()) => {
  press(root, label)
  await wait()
}
const hold = (text: string) => single(all(el(), '.ai-chat__queued')
  .filter(r => r.querySelector('.ai-chat__queued-text')?.textContent === text))
const choose = async (text: string, label = 'Send now') => click(label, hold(text))
const again = async () => { w.reload(); await wait() }
const open = async (id: string) => {
  const matches = rows(el(), id)
  single(matches).click()
  await wait()
}

async function setup(other = 'more', stopReply = false, attached?: string) {
  const wire: { id: number; session: string; text: string; input: (data: object) => void }[] = []
  let count = 0
  // Keep ChatView, the manager, ChatConversation and AcpClient real. Only the ACP peer is simulated.
  const configure = (m: NonNullable<World['manager']>) => {
    const deps = m['deps']
    const app = w['app']
    Object.assign(app.vault, deps.app.vault)
    Object.assign(deps, { app })
    deps.chat!.createConversation = opts => new ChatConversation({
      ...opts, clientVersion: '1.0.0', resolveLaunch: async () => ({ command: 'test', args: [], env: {} }),
      checkSetup: async () => READY, noteUri: p => 'file:///vault/' + p, readNote: async () => '', noticeText: () => '',
      gateway: { spawnProcess() {
        const peer = ++count
        let receive: (raw: string) => void = () => {}
        const input = (data: object) => receive(JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n')
        const handle: SpawnedProcessHandle = {
          onStdout(cb) { receive = cb }, onStderr() {}, onExit() {}, kill() {},
          writeStdin(line) {
            const { id, method, params } = JSON.parse(line)
            const reply = (result: object) => window.queueMicrotask(() => input({ id, result }))
            if (method === 'initialize') reply({ protocolVersion: 1, _meta: { steering: { supported: true } },
              agentCapabilities: { promptCapabilities: { image: true }, sessionCapabilities: { resume: {} } } })
            if (method === 'session/new') {
              const sid = 'right' + peer
              w.sessions.set(sid, { host: 'claude', id: sid, said: [], at: Date.now() })
              reply({ sessionId: sid, configOptions: [] })
            }
            if (method === 'session/resume') reply({})
            if (method === 'session/prompt' || method === '_session/steering') {
              const text = params.prompt[0].text
              wire.push({ id, session: params.sessionId, text, input })
              w.sessions.get(params.sessionId)?.said.push({ by: 'user', text })
            }
            if (method === 'session/cancel') {
              const request = wire.filter(r => r.input === input).at(-1)
              if (request) window.queueMicrotask(() => input({ id: request.id, result: { stopReason: 'cancelled' } }))
            }
          },
        }
        return handle
      }},
    })
    return m
  }
  const factory = w['newManager'].bind(w)
  Object.assign(w, { newManager: () => configure(factory()) })
  configure(w.manager!)
  w.canRead = true
  w.openPane()
  await wait()
  const finish = async (index = wire.length - 1) => {
    const p = wire[index]
    p.input({ id: p.id, result: { stopReason: 'end_turn' } })
    await wait()
  }
  ACTIONS.new(w, pane())
  await wait()
  await say('first')
  const id = pane().shown
  await say('waits')
  await say(other)
  if (stopReply) {
    const stop = pane().find('.ai-chat__send')!
    expect(stop.getAttribute('aria-label')).toBe('Stop')
    stop.click()
    await wait()
  }
  if (attached) {
    const { host, sessionId } = w.manager!.getRun(id)!
    expect(w.manager!.prepareChatClose({ runId: id, tabId: id, host, sessionId, surface: 'right' },
      attached, 'stopped')).toBe('saved')
  }
  w.manager!.stopRun(id)
  await wait()
  await say('two')
  await finish()
  const saved = () => w.manager!.chatRecovery(id)!
  return { id, saved, finish, wire, sent: () => wire.map(r => r.text) }
}

test('stale after a confirmed transfer', async () => {
  const { id, saved, finish, sent, wire } = await setup()
  const original = saved()
  await choose('waits')
  const reservation = saved()
  await finish()
  const transferred = sent()
  await again()
  await open(id)
  const displayed = held()
  if (all(el(), 'button:enabled').some(b => b.textContent === 'Resume conversation')) await click('Resume conversation')
  await open(id)
  const stale = all(el(), '.ai-chat__queued').find(r => r.querySelector('.ai-chat__queued-text')?.textContent === 'waits')
  stale?.querySelector<HTMLButtonElement>('button:enabled')?.click()
  await wait()
  expect(sent()).toEqual(['first', 'two', 'waits'])
  expect(transferred).toEqual(sent())
  expect(new Set(wire.map(r => r.session))).toEqual(new Set(['right1']))
  const chosen = original.rows.find(r => r.text === 'waits')!
  expect(reservation.rows.find(r => r.id === chosen.id)).toMatchObject({
    attempt: chosen.attempt + 1, evidence: 'unknown', intent: 'unverified',
  })
  expect(saved().rows).toEqual(original.rows.filter(r => r.id !== chosen.id))
  expect(displayed).toEqual([['first', 'Delivery unconfirmed'], ['more', 'Not sent']])
  expect(held()).toEqual(displayed)
})

test('only the second identical row is reserved despite double click and a late response', async () => {
  const { id, saved, sent, finish } = await setup('waits')
  const original = saved()
  const equal = original.rows.filter(r => r.text === 'waits')
  expect(equal).toHaveLength(2)
  const actions = all(el(), '.ai-chat__queued-send')
  expect(actions).toHaveLength(2)
  actions[1].click()
  actions[1].click()
  await wait()
  const reserved = saved()
  expect(reserved.revision).toBe(original.revision + 1)
  expect(reserved.rows.filter(r => r.text === 'waits')).toEqual([equal[0],
    { ...equal[1], attempt: 2, evidence: 'unknown', intent: 'unverified' }])
  await finish(0)
  expect(saved()).toEqual(reserved)
  await finish()
  await again()
  await open(id)
  expect(sent()).toEqual(['first', 'two', 'waits'])
  expect(saved().rows.filter(r => r.text === 'waits')).toEqual([equal[0]])
  expect(held().filter(([text]) => text === 'waits')).toHaveLength(1)
})

test('the original warning survives transfer and requires a new confirmation', async () => {
  const { id, saved, sent, finish } = await setup('more', true)
  const original = saved()
  expect(held()).toContainEqual(['first', 'Delivery unconfirmed'])
  await choose('first', 'Resend')
  expect(w.confirm?.textContent).toMatch(/duplicate/i)
  await click('Cancel', w.confirm)
  expect(saved()).toEqual(original)
  expect(sent()).toEqual(['first', 'two'])
  await choose('first', 'Resend')
  await click('Resend', w.confirm)
  expect(sent()).toEqual(['first', 'two', 'first'])
  await finish()
  await again()
  await open(id)
  expect(saved().rows).toEqual(original.rows.filter(r => r.text !== 'first'))
  expect(held()).toEqual([['waits', 'Not sent'], ['more', 'Not sent']])
})

test.each(['reserve write', 'reserve read', 'cleanup write', 'cleanup read'])('%s failure', async fault => {
  const { id, saved, sent, finish } = await setup()
  const initial = saved()
  const store = w['storage']
  const key = 'taskchute-plus.258-local47'
  const write = store.set.bind(store)
  const read = store.get.bind(store)
  const cleanup = fault.startsWith('cleanup')
  const revision = initial.revision + (cleanup ? 2 : 1)
  let unreadable = false
  let failed = 0
  const writes = jest.spyOn(store, 'set').mockImplementation((name, value) => {
    if (name === key && Array.isArray(value) && value.some(r => r.owner?.runId === id && r.revision === revision)) {
      if (fault.endsWith('write')) { failed++; throw new Error('write') }
      unreadable = true
    }
    return write(name, value)
  })
  const reads = jest.spyOn(store, 'get').mockImplementation(name => {
    if (name === key && unreadable) {
      unreadable = false
      failed++
      throw new Error('read')
    }
    return read(name)
  })
  await choose('waits')
  if (cleanup) await finish()
  if (fault === 'reserve read') {
    expect(held()).toContainEqual(['waits', 'Delivery unconfirmed'])
    expect(all(hold('waits'), 'button:enabled')).toHaveLength(0)
  }
  writes.mockRestore()
  reads.mockRestore()
  expect(failed).toBeGreaterThan(0)
  expect(sent()).toEqual(cleanup ? ['first', 'two', 'waits'] : ['first', 'two'])
  const prior = read(key) as typeof initial[]
  const row = prior.find(r => r.owner.runId === id)!.rows.find(r => r.text === 'waits')
  if (fault === 'reserve write') expect(row).toEqual(initial.rows.find(r => r.text === 'waits'))
  else if (fault === 'cleanup read') expect(row).toBeUndefined()
  else expect(row).toMatchObject({ attempt: 2, evidence: 'unknown', intent: 'unverified' })
  if (cleanup) expect(saved().rows.some(r => r.text === 'waits')).toBe(false)
  await again()
  await open(id)
  expect(saved().rows.find(r => r.text === 'more')).toEqual(initial.rows.find(r => r.text === 'more'))
  if (fault !== 'reserve write') expect(held()).not.toContainEqual(['waits', 'Not sent'])
  expect(sent()).toEqual(cleanup ? ['first', 'two', 'waits'] : ['first', 'two'])
})

test('the first copy does not swallow a new row from a later continuation', async () => {
  const { sent, finish, saved } = await setup()
  const original = saved()
  const continued = pane().view['chatTab']!.runId!
  await say('third')
  await say('later')
  w.manager!.stopRun(continued)
  await wait()
  await say('fourth')
  await finish()
  await choose('later')
  expect(sent()).toEqual(['first', 'two', 'third', 'fourth', 'later'])
  await finish()
  expect(saved()).toEqual(original)
  await choose('waits')
  expect(sent()).toEqual(['first', 'two', 'third', 'fourth', 'later', 'waits'])
  await finish()
  expect(saved().rows).toEqual(original.rows.filter(r => r.text !== 'waits'))
})

test('leaving the tab during confirmation invalidates the old selection', async () => {
  const { sent, saved } = await setup('more', true)
  const original = saved()
  await choose('first', 'Resend')
  const confirm = w.confirm
  expect(confirm?.textContent).toMatch(/duplicate/i)
  ACTIONS.new(w, pane())
  await wait()
  if (!confirm) throw new Error('Missing confirmation')
  await click('Resend', confirm)
  expect(sent()).toEqual(['first', 'two'])
  expect(saved()).toEqual(original)
})

const drafts = () => Object.values((w['storage'].get('taskchute-plus.ai-chat-drafts.v1') ?? {}) as Record<string, string>)
async function continuedDraft() {
  const state = await setup('more', false, 'earlier')
  const continued = pane().view['chatTab']!.runId!
  await type(pane(), 'half')
  await choose('waits')
  await state.finish()
  expect(pane().input?.value).toBe('half')
  expect(state.saved().draft).toBe('earlier')
  expect(drafts()).toEqual(['half'])
  await again()
  return { ...state, continued }
}

test('the attached draft and new writing on the continuation survive separately', async () => {
  const { id, continued, saved, sent } = await continuedDraft()
  const original = saved()
  await open(id)
  expect(pane().input?.value).toBe('earlier')
  expect(held()).toEqual([['first', 'Delivery unconfirmed'], ['more', 'Not sent']])
  await open(continued)
  expect(pane().input?.value).toBe('half')
  expect(held().some(([text]) => text === 'waits')).toBe(false)
  await type(pane(), 'edited half')
  expect(drafts()).toEqual(['edited half'])
  single(pane().tabs.filter(t => t.id === continued)).close!.click()
  await wait()
  await again()
  await open(id)
  expect(pane().input?.value).toBe('earlier')
  expect(held()).toEqual([['first', 'Delivery unconfirmed'], ['more', 'Not sent']])
  expect(saved()).toEqual(original)
  expect(drafts()).toEqual(['edited half'])
  await open(continued)
  expect(pane().input?.value).toBe('edited half')
  expect(sent()).toEqual(['first', 'two', 'waits'])
})

test('automatic display cannot acquire the interrupted continuation draft', async () => {
  const { continued, sent } = await continuedDraft()
  pane().view.openRun(continued)
  await wait()
  expect(pane().input?.value).toBe('')
  await type(pane(), 'not selected')
  expect(drafts()).toEqual(['half'])
  await type(pane(), '')
  await open(continued)
  expect(pane().input?.value).toBe('half')
  expect(sent()).toEqual(['first', 'two', 'waits'])
})

test('an expired selection cannot save, erase or submit a restored draft', async () => {
  const { continued, sent, saved } = await continuedDraft()
  await open(continued)
  expect(pane().input?.value).toBe('half')
  const original = saved()
  const next = { ...original, revision: original.revision + 1, draft: 'newer' }
  expect(w.manager!['deps'].sessionState!.writeClosed!(next)).toBe('saved')
  await type(pane(), '')
  await type(pane(), 'expired', true)
  expect(drafts()).toEqual(['half'])
  expect(saved()).toEqual(next)
  expect(sent()).toEqual(['first', 'two', 'waits'])
})

test('a same-name replacement of the thread cannot read the continuation draft', async () => {
  const { continued, sent } = await continuedDraft()
  const threads = w.manager!.getChatThreads()!
  const current = threads.find('claude', 'right1')!
  const clone = { ...current }
  const find = threads.find.bind(threads)
  jest.spyOn(threads, 'find').mockImplementation((host, session) => {
    const existing = find(host, session)
    return existing === current ? clone : existing
  })
  await open(continued)
  expect(pane().input?.value).toBe('')
  await type(pane(), 'replacement')
  expect(drafts()).toEqual(['half'])
  expect(sent()).toEqual(['first', 'two', 'waits'])
})

test('a failed edit keeps the text in place until close can save it', async () => {
  const { id, saved, continued, sent } = await continuedDraft()
  await open(continued)
  const store = w['storage']
  const write = store.set.bind(store)
  const writes = jest.spyOn(store, 'set').mockImplementation((name, value) => {
    if (name === 'taskchute-plus.ai-chat-drafts.v1') throw new Error('write')
    return write(name, value)
  })
  await type(pane(), 'new half')
  single(pane().tabs.filter(t => t.id === continued)).close!.click()
  await wait()
  expect(pane().input?.value).toBe('new half')
  expect(drafts()).toEqual(['half'])
  writes.mockRestore()
  await open(id)
  expect(drafts()).toEqual(['new half'])
  expect(saved().draft).toBe('earlier')
  expect(sent()).toEqual(['first', 'two', 'waits'])
})

test('another pane cannot read or overwrite the selected interrupted draft', async () => {
  const { continued, saved, sent } = await continuedDraft()
  await open(continued)
  const selected = pane()
  expect(selected.input?.value).toBe('half')
  w.openPane()
  await wait()
  await open(continued)
  expect(pane().input?.value).toBe('')
  await type(pane(), 'second pane')
  await type(pane(), '')
  expect(drafts()).toEqual(['half'])
  expect(selected.input?.value).toBe('half')
  expect(saved().draft).toBe('earlier')
  expect(sent()).toEqual(['first', 'two', 'waits'])
})

test('a different persisted run for the same session cannot expose the draft', async () => {
  const { continued, sent } = await continuedDraft()
  const state = w['storage'].get('taskchute-plus.ai-run-session-state.v1') as { runs: { record: { id: string } }[] }
  const persisted = single(state.runs.filter(r => r.record.id === continued))
  persisted.record.id += '-other'
  await open(continued)
  expect(pane().input?.value).toBe('')
  await type(pane(), 'different run')
  expect(drafts()).toEqual(['half'])
  expect(sent()).toEqual(['first', 'two', 'waits'])
})

test('a changed owner revision during resume cancels submission from the old editor', async () => {
  const { continued, sent, saved } = await continuedDraft()
  await open(continued)
  expect(pane().input?.value).toBe('half')
  const original = saved()
  w.holding = 'disk'
  expect(ACTIONS.send(w, pane())).toEqual({ sent: true })
  await wait()
  const pending = single(w.waits.filter(item => item.what === 'task start'))
  const next = { ...original, revision: original.revision + 1, draft: 'newer' }
  expect(w.manager!['deps'].sessionState!.writeClosed!(next)).toBe('saved')
  w.holding = null
  pending.answer(true)
  await wait()
  expect(saved()).toEqual(next)
  expect(drafts()).toEqual(['half'])
  expect(sent()).toEqual(['first', 'two', 'waits'])
})

test('an authorized editor may continue the interrupted chat with a new message', async () => {
  const { continued, sent } = await continuedDraft()
  await open(continued)
  expect(pane().input?.value).toBe('half')
  await type(pane(), 'legitimate', true)
  expect(sent()).toEqual(['first', 'two', 'waits', 'legitimate'])
})
