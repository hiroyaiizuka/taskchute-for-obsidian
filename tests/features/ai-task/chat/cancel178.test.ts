import { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import { AiRunSessionStateStore } from '@/features/ai-task/services/AiRunSessionStateStore'
import { ChatThreadStore } from '@/features/ai-task/chat/ChatThreadStore'
import type { SpawnedProcessHandle } from '@/features/ai-task/services/NodeProcessGateway'
import { Device } from '../aiRunTurnsHarness'
import { fakeConversation } from './fakeAcpClient'

beforeEach(() => { jest.useFakeTimers() })
afterEach(() => { jest.clearAllTimers(); jest.restoreAllMocks(); jest.useRealTimers() })
const tick = (ms = 500) => jest.advanceTimersByTimeAsync(ms)
const host = 'claude'
const folder = '/vault'
const storageKey = 'taskchute-plus.ai-chat-recovery.v1.before'

function fixture() {
  const device = new Device()
  device.mode = 'chat'
  const disk = device.storage()
  const { saveLocalStorage, loadLocalStorage } = disk
  let fault = ''
  let unreadable = false
  disk.saveLocalStorage = (key, value) => {
    if (key === storageKey && fault === 'write') throw Error('quota')
    if (key === storageKey && fault === 'read') unreadable = true
    return saveLocalStorage(key, value)
  }
  disk.loadLocalStorage = key => {
    if (key === storageKey && unreadable) { unreadable = false; throw Error('readback') }
    return loadLocalStorage(key)
  }
  const store = new AiRunSessionStateStore(disk)
  const owner = { host, runId: 'original', tabId: window.crypto.randomUUID(), surface: 'right' as const }
  const rows = ['A', 'B', 'C'].map(text => ({ text, id: window.crypto.randomUUID(), attempt: 1,
    evidence: 'notDelivered' as const, intent: 'closed' as const, hasImage: false }))
  const initial = { owner, rows, draft: 'writing', revision: 1, unissued: true as const }
  expect(store.saveBeforeFirst(initial)).toBe('saved')
  const base = device.openWindow().deps
  Object.assign(base.app.vault, { adapter: { getBasePath: () => folder } })
  const prompts: { id: number; session: string; text: string }[] = []
  const received: number[] = []
  const open = () => {
    const session = window.crypto.randomUUID()
    let write: (chunk: string) => void = () => {}
    const reply = (id: number, result: object) => write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n')
    let pending: number | undefined
    const handle: SpawnedProcessHandle = {
      onStdout(cb) { write = cb }, onStderr() {}, onExit() {}, kill() {},
      writeStdin(line) {
        const { method, id, params } = JSON.parse(line)
        if (method === 'initialize') reply(id, { protocolVersion: 1, agentCapabilities: {} })
        else if (method === 'session/new') {
          expect(params.cwd === folder).toBe(true)
          pending = id
        } else if (method === 'session/prompt') prompts.push({ id, session: params.sessionId, text: params.prompt[0].text })
        else if (method !== 'session/cancel') throw Error('unexpected operation')
      },
    }
    const manager = new AiTaskManager({ ...base, sessionState: new AiRunSessionStateStore(disk),
      chatThreads: new ChatThreadStore(disk), chat: { ...base.chat!, createConversation: options =>
        fakeConversation({ ...options, createClient: undefined, gateway: { spawnProcess: () => handle } }).chat } })
    let current: object | undefined
    const view = { host: { app: base.app, manager: () => manager, settings: () => ({ aiTaskEnabledHosts: [host] }) },
      get chatTab() { return current }, get paneTabs() { return [current] } }
    Object.assign(base.app, { workspace: { getLeavesOfType: () => [{ view }] } })
    const surface = manager.registerDraftSurface(view, () => current)!
    const item = surface.pending({ host })![0]
    const value = surface.recover(item)!
    const tab = { kind: 'chat', host, id: owner.runId, runId: owner.runId, recovery: value }
    current = tab
    return { manager, surface, session, value, tab,
      show: (next: object) => { current = next },
      pick: (n: number) => surface.prepareFirst(value, tab, value.rows[n]),
      issue: async () => {
        expect(pending).toBeDefined()
        reply(pending!, { sessionId: session })
        await tick()
      },
      receive: async () => {
        const p = prompts[prompts.length - 1]
        expect(p.session).toBe(session)
        received.push(p.id)
        reply(p.id, { stopReason: 'end_turn' })
        await tick()
      },
    }
  }
  return { initial, open, store, prompts, received, disk, fail: (next: string) => { fault = next } }
}

test('explicit close before issue at 50 and 500 ms leaves only the new choice able to send', async () => {
  for (const delay of [50, 500]) {
    const f = fixture()
    const x = f.open()
    const a = x.pick(0)!
    const sending = a.send()
    const reserved = f.store.readBeforeFirst()![0]
    expect(reserved).toMatchObject({ revision: 2, rows: [
      { ...f.initial.rows[0], attempt: 2, evidence: 'unknown', intent: 'unverified' }, ...f.initial.rows.slice(1)] })
    await tick(delay)
    expect(a.cancelBeforeHandoff()).toBe('saved')
    const [cancelled] = f.store.readBeforeFirst()!
    expect(cancelled).toEqual({ ...f.initial, revision: 3, rows: [
      { ...f.initial.rows[0], attempt: 2, intent: 'cancelled' }, ...f.initial.rows.slice(1)] })
    x.surface.release()
    await x.issue()
    await sending
    await a.send()
    expect(a.cancelBeforeHandoff()).toBe('unavailable')
    x.manager.prepareForRendererReload()
    const y = f.open()
    expect(y.value).toEqual(cancelled)
    expect(f.prompts).toHaveLength(0)
    const b = y.pick(1)!
    const next = b.send()
    await b.send()
    await tick()
    expect(f.store.readBeforeFirst()?.[0].revision).toBe(4)
    await y.issue()
    await next
    expect(f.prompts).toEqual([{ id: expect.any(Number), text: 'B', session: y.session }])
    expect(b.cancelBeforeHandoff()).toBe('unavailable')
    await y.receive()
    expect(f.received).toHaveLength(1)
    expect(f.store.readBeforeFirst()).toEqual([])
    expect(f.store.readClosed()).toMatchObject([{ owner: { host, sessionId: y.session }, draft: f.initial.draft,
      rows: [cancelled.rows[0], cancelled.rows[2]] }])
  }
})

test('only the same explicit close can retry a write or an uncertain readback', async () => {
  for (const fault of ['write', 'read']) {
    const f = fixture()
    const x = f.open()
    const a = x.pick(0)!
    const sending = a.send()
    await tick()
    f.fail(fault)
    expect(a.cancelBeforeHandoff()).toBe('unsaved')
    await x.issue()
    await sending
    await a.send()
    expect(f.prompts).toHaveLength(0)
    f.fail('')
    expect(f.store.readBeforeFirst()?.[0].revision).toBe(fault === 'write' ? 2 : 3)
    expect(a.cancelBeforeHandoff()).toBe('saved')
    expect(f.store.readBeforeFirst()).toEqual([{ ...f.initial, revision: 3, rows: [
      { ...f.initial.rows[0], attempt: 2, intent: 'cancelled' }, ...f.initial.rows.slice(1)] }])
    expect(f.prompts).toHaveLength(0)
  }
})

test('repeated closes increment only the selected attempt and correlate its receipt', async () => {
  const f = fixture()
  for (const attempt of [2, 3]) {
    const x = f.open()
    const a = x.pick(0)!
    const sending = a.send()
    await tick()
    expect(a.cancelBeforeHandoff()).toBe('saved')
    await sending
    expect(f.store.readBeforeFirst()?.[0].rows[0]).toMatchObject({ attempt, intent: 'cancelled' })
    x.surface.dispose()
    x.manager.prepareForRendererReload()
  }
  const z = f.open()
  const next = z.pick(0)!
  const send = next.send()
  await tick()
  await z.issue()
  await send
  expect(f.store.readBeforeFirst()?.[0]).toMatchObject({ revision: 7, rows: [
    { attempt: 4, intent: 'unverified' }, ...f.initial.rows.slice(1)] })
  expect(f.prompts.map(r => r.text)).toEqual(['A'])
  await z.receive()
  expect(f.store.readClosed()).toMatchObject([{ rows: f.initial.rows.slice(1), draft: f.initial.draft }])
})

test('implicit release, competing write, ownership loss and old input never unlock the old reservation', async () => {
  for (const mode of ['release', 'dispose', 'forced', 'changed', 'screen', 'cancel']) {
    const f = fixture()
    const x = f.open()
    const a = x.pick(0)!
    const sending = a.send()
    await tick()
    if (mode === 'changed') f.disk.saveLocalStorage(storageKey, [{ ...f.store.readBeforeFirst()![0], draft: 'other' }])
    if (mode === 'release') x.surface.release()
    if (mode === 'dispose') x.surface.dispose()
    if (mode === 'forced') x.manager.prepareForRendererReload()
    if (mode === 'screen') x.show({ ...x.tab })
    if (mode === 'cancel') a.cancel()
    const snapshot = f.store.readBeforeFirst()!
    expect(snapshot[0].revision).toBe(2)
    expect(a.cancelBeforeHandoff()).toBe('unavailable')
    x.surface.release()
    await x.issue()
    await sending
    await a.send()
    expect(f.prompts).toHaveLength(0)
    // It ended before anything was handed over, unless another has written the copy.
    expect(f.store.readBeforeFirst()).toEqual(mode === 'changed' ? snapshot : [{ ...snapshot[0], revision: 3, rows: [{ ...snapshot[0].rows[0], evidence: 'notDelivered', intent: 'cancelled' }, ...snapshot[0].rows.slice(1)] }])
    expect(f.store.readClosed()).toEqual([])
  }
})

test('forced reload cannot settle an unlinked reservation or choose B', async () => {
  const f = fixture()
  const x = f.open()
  const a = x.pick(0)!
  const waiting = a.send()
  await tick()
  const before = f.store.readBeforeFirst()!
  x.surface.release()
  x.manager.prepareForRendererReload()
  await waiting
  const y = f.open()
  expect(a.cancelBeforeHandoff()).toBe('unavailable')
  await a.send()
  expect(f.store.readBeforeFirst()).toEqual([{ ...before[0], revision: 3, rows: [{ ...before[0].rows[0], evidence: 'notDelivered', intent: 'cancelled' }, ...before[0].rows.slice(1)] }])
  expect(f.prompts).toHaveLength(0)
  const again = y.pick(0)!
  const sending = again.send()
  await tick()
  await y.issue()
  await sending
  expect(f.prompts.map(({ text }) => text)).toEqual(['A'])
})

test('a lost tab or competing draft after a failed close cannot reuse the retry', async () => {
  for (const swap of [true, false]) {
    const f = fixture()
    const x = f.open()
    const a = x.pick(0)!
    const waiting = a.send()
    await tick()
    f.fail('write')
    expect(a.cancelBeforeHandoff()).toBe('unsaved')
    f.fail('')
    if (swap) x.show({ ...x.tab })
    else f.disk.saveLocalStorage(storageKey, [{ ...f.store.readBeforeFirst()![0], draft: 'new' }])
    const snapshot = f.store.readBeforeFirst()
    expect(a.cancelBeforeHandoff()).toBe('unavailable')
    x.show(x.tab)
    expect(a.cancelBeforeHandoff()).toBe('unavailable')
    await x.issue()
    await waiting
    expect(f.store.readBeforeFirst()).toEqual(swap ? [{ ...snapshot![0], revision: 3, rows: [{ ...snapshot![0].rows[0], evidence: 'notDelivered', intent: 'cancelled' }, ...snapshot![0].rows.slice(1)] }] : snapshot)
    expect(f.prompts).toHaveLength(0)
  }
})

test('cleanup failure after handoff preserves the linked reservation', async () => {
  const f = fixture()
  const x = f.open()
  const a = x.pick(0)!
  const sending = a.send()
  await tick()
  await x.issue()
  await sending
  const [linked] = f.store.readBeforeFirst()!
  expect(linked.targetRun).toBeDefined()
  expect(a.cancelBeforeHandoff()).toBe('unavailable')
  const save = f.disk.saveLocalStorage
  let failures = 0
  f.disk.saveLocalStorage = (key, value) => {
    if (key === storageKey) { failures++; throw Error('quota') }
    return save(key, value)
  }
  x.surface.release()
  x.manager.stopRun(linked.targetRun!)
  await tick()
  expect(failures).toBeGreaterThan(0)
  expect(f.store.readBeforeFirst()).toEqual([linked])
  await a.send()
  expect(f.prompts).toHaveLength(1)
  // Its own copy has all of it, and what may have arrived is said to be so.
  expect(x.manager.chatRecovery(linked.targetRun!)).toMatchObject({ draft: f.initial.draft,
    rows: [{ ...f.initial.rows[0], attempt: 2, evidence: 'unknown', intent: 'stopped' }, ...f.initial.rows.slice(1)] })
})
