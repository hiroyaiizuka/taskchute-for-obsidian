import { AcpAuthRequiredError } from '@/features/ai-task/acp/AcpClient'
import { ACTIONS } from '../chatTabs/chatTabsActions'
import { AgentProcess, World, type Pane } from '../chatTabs/chatTabsWorld'
import { FakeAcpClient } from './fakeAcpClient'

jest.mock('obsidian', () => jest.requireActual('../chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')))
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual('../chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual('../chatTabs/fakeShells').FakeFitAddon }))

const visible = (node: Element) => !node.closest('.is-hidden,[hidden],[inert],[aria-hidden="true"]')
const all = (el: Element, selector: string) => Array.from(el.querySelectorAll<HTMLElement>(selector)).filter(visible)
const texts = (el: Element, selector: string) => all(el, selector).map(n => n.textContent)
function single<T>(items: T[]): T {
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

const state = (p: Pane) => p.view['chatTab']!
let w: World
const wait = () => w.pass(500)
async function type(p: Pane, text: string, send = false) {
  const box = p.input!
  box.value = text
  box.dispatchEvent(new Event('input'))
  if (send) expect(ACTIONS.send(w, p)).toEqual({ sent: true })
  await wait()
}
async function fresh(p: Pane) {
  expect(ACTIONS.new(w, p)).not.toBeNull()
  await wait()
  expect(p.shown).toMatch(/^new:claude:/)
  return state(p)
}
function bound(p: Pane, id: string) {
  const tab = state(p)
  expect([p.shown, tab.runId, tab.record?.id, tab.host, tab.origin?.project, tab.origin?.bot])
    .toEqual([id, id, id, 'claude', undefined, undefined])
  expect(w.manager!.getRun(id)).toBe(tab.record)
}

beforeEach(() => { jest.useFakeTimers(); w = new World() })
afterEach(() => {
  while (w.pane) w.closePane()
  w.manager?.dispose()
  jest.restoreAllMocks()
  jest.useRealTimers()
})

test('after a real Stop and Continue only what was written since goes out, a late old opening submits nothing, and a double select sends the first once', async () => {
  w.openPane()
  await wait()
  const p = w.pane!
  await fresh(p)
  let late!: (value: string) => void
  jest.spyOn(AgentProcess.prototype, 'newSession').mockImplementationOnce(() => new Promise<string>(resolve => { late = resolve }))
  await type(p, 'first', true)
  const id = p.shown
  const chat = w.manager!.getConversation(id)!
  expect(chat.phase.kind).toBe('opening')
  const stop = p.find('.ai-chat__send')!
  expect(stop.getAttribute('aria-label')).toBe('Stop')
  stop.click()
  await wait()
  await type(p, 'next', true)
  await type(p, 'draft')
  expect(ACTIONS['card:go on'](w, p)).not.toBeNull()
  await wait()
  const active = w.processes[1]
  const session = active.session!.id
  expect(w.processes.flatMap(x => x.messages)).toEqual(['next'])
  active.reply()
  await wait()
  expect(chat.phase.kind).toBe('idle')
  late('stale')
  await wait()
  bound(p, id)
  expect(chat.sessionId).toBe(session)
  expect(w.processes.flatMap(x => x.messages)).toEqual(['next'])
  expect(read(p.el)).toEqual([{ label: 'Not sent', text: 'first' }])
  const row = single(all(p.el, '.ai-chat__queued').filter(el => el.querySelector('.ai-chat__queued-text')?.textContent === 'first'))
  const button = single(all(row, 'button:enabled').filter(n => n.textContent === 'Send now'))
  button.click()
  button.click()
  await wait()
  expect(active.messages).toEqual(['next', 'first'])
  active.reply()
  await wait()
  button.click()
  await wait()
  expect(w.processes.flatMap(x => x.messages)).toEqual(['next', 'first'])
  expect(w.processes.flatMap(x => x.prompts)).toHaveLength(2)
  expect(w.processes.flatMap(x => x.steered)).toHaveLength(0)
  expect(read(p.el)).toEqual([])
  expect(p.input?.value).toBe('draft')
})

test('real Check again after cancelling x continues once with no explicit resend', async () => {
  w.openPane()
  await wait()
  const p = w.pane!
  await fresh(p)
  jest.spyOn(AgentProcess.prototype, 'prompt').mockImplementationOnce(function(this: AgentProcess, blocks) {
    return FakeAcpClient.prototype.prompt.call(this, blocks)
  })
  await type(p, 'first', true)
  const id = p.shown
  const agent = single(w.processes)
  await type(p, 'draft')
  agent.fail(new AcpAuthRequiredError('sign in', []))
  await wait()
  expect(texts(p.el, '.ai-chat__card button')).toContain('Check again')
  expect(texts(p.el, '.ai-chat__user-text')).toEqual(['first'])
  expect(agent.messages).toEqual([])
  expect(agent.prompts).toHaveLength(1)
  single(p.tabs.filter(t => t.id === id)).close!.click()
  await wait()
  press(w.confirm!, 'Cancel')
  await wait()
  press(p.el, 'Check again')
  await wait()
  bound(p, id)
  expect(w.processes.map(a => a.messages)).toEqual([[], ['first']])
  expect(w.processes.map(a => a.prompts.length)).toEqual([1, 1])
  expect(w.processes[1].session?.id).toBe(w.manager!.getConversation(id)?.sessionId)
  expect(p.input?.value).toBe('draft')
})
