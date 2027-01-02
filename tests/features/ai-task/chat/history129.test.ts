import { ChatConversation } from '@/features/ai-task/chat/ChatConversation'
import type { SpawnedProcessHandle } from '@/features/ai-task/services/NodeProcessGateway'
import { READY, IN_AUTO } from './fakeAcpClient'
import { ACTIONS } from '../chatTabs/chatTabsActions'
import { World, type Pane } from '../chatTabs/chatTabsWorld'

jest.mock('obsidian', () => jest.requireActual('../chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')))
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual('../chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual('../chatTabs/fakeShells').FakeFitAddon }))

const visible = (node: Element) => !node.closest('.is-hidden,[hidden],[inert],[aria-hidden="true"]')
const all = (el: Element, selector: string) => Array.from(el.querySelectorAll<HTMLElement>(selector)).filter(visible)
const texts = (el: Element, selector: string) => all(el, selector).map(n => n.textContent)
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
async function setupHistory() {
  const wire: { prompt: unknown; id: number; session: string; text: string; input: (data: object) => void }[] = []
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
            // A past chat is shown in the permission it goes on in, and its agent says so.
            if (method === 'session/resume') reply(IN_AUTO)
            if (method === 'session/prompt' || method === '_session/steering') {
              const text = params.prompt[0].text
              wire.push({ prompt: params.prompt, id, session: params.sessionId, text, input })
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
  expect(ACTIONS['row:a'](w, pane())).toBeTruthy()
  await wait()
  expect(w.manager!.getChatThreads()?.find('claude', 'past-a')).toBeUndefined()
  await say('first')
  const stop = async () => {
    const id = pane().view['chatTab']!.runId!
    w.manager!.stopRun(id)
    await wait()
  }
  return { wire, finish, stop, sent: () => wire.map(r => [r.session, r.text]) }
}

test('a history tab uses the thread created for its first run', async () => {
  const { wire, finish, stop, sent } = await setupHistory()
  await say('two')
  await stop()
  await say('resume')
  await finish()
  expect(held()).toEqual([['two', 'Not sent']])
  await choose('two')
  expect(sent()).toEqual(['first', 'resume', 'two'].map(text => ['past-a', text]))
  expect(wire[2].prompt).toEqual([{ type: 'text', text: 'two' }])
})

test('a new selection in the surviving pane sends just the chosen row', async () => {
  const { finish, stop, sent } = await setupHistory()
  await say('earlier')
  await type(pane(), 'half')
  await stop()
  expect(ACTIONS['row:b'](w, pane())).toBeTruthy()
  await wait()
  w.openPane()
  await wait()
  expect(ACTIONS['row:a'](w, pane())).toBeTruthy()
  await wait()
  await say('next')
  await say('later')
  const second = pane().view['chatTab']!.runId!
  w.closePane()
  await wait()
  w.manager!.stopRun(second)
  await wait()
  expect(ACTIONS['tab:0'](w, pane())).toBeTruthy()
  await wait()
  expect(pane().input?.value).toBe('half')
  await say('resume')
  await finish()
  expect(held()).toEqual([['earlier', 'Not sent'], ['later', 'Not sent']])
  await choose('later')
  expect(sent()).toEqual(['first', 'next', 'resume', 'later'].map(text => ['past-a', text]))
  await finish()
  expect(held()).toEqual([['earlier', 'Not sent']])
  await choose('earlier')
  expect(sent()).toEqual(['first', 'next', 'resume', 'later', 'earlier'].map(text => ['past-a', text]))
})
