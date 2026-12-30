/** A chat of a task that ended is gone on with: both of its logs are written, each turn in one of them. */
import { flush } from './aiRunTurnsHarness'
import { Obsidian } from './renamedNoteHarness'


import { FakeAcpClient as Fake } from './chat/fakeAcpClient'
import { Device } from './aiRunTurnsHarness'
let obsidian: Obsidian
let mockDevice: Device | undefined
const takeDevice = (device: Device) => (mockDevice = device)
jest.mock('@/features/ai-task/services/AiTaskManager', () => {
  const actual = jest.requireActual<typeof import('@/features/ai-task/services/AiTaskManager')>('@/features/ai-task/services/AiTaskManager')
  const { ChatThreadStore: Store } = jest.requireActual<typeof import('@/features/ai-task/chat/ChatThreadStore')>('@/features/ai-task/chat/ChatThreadStore')
  // As index.ts does: the manager has the store of the chats when it is made.
  return { ...actual, AiTaskManager: new Proxy(actual.AiTaskManager, {
    construct(Target, args: [import('@/features/ai-task/services/AiTaskManager').AiTaskManagerDeps]) {
      if (mockDevice) Object.assign(args[0], { chatThreads: new Store(mockDevice.storage()) })
      return new Target(...args)
    },
  }) }
})
beforeEach(() => {
  const openWindow = Device.prototype.openWindow
  jest.spyOn(Device.prototype, 'openWindow').mockImplementation(function (this: Device) { return openWindow.call(takeDevice(this)) })
  const prompt = Fake.prototype.prompt
  jest.spyOn(Fake.prototype, 'prompt').mockImplementation(async function (this: Fake, blocks: Parameters<Fake['prompt']>[0], received?: () => void) {
    const reason = await prompt.call(this, blocks)
    if (reason === 'end_turn') received?.()
    return reason
  })
})
beforeEach(() => {
  // AcpClient knows the session it has open.
  const ids = new WeakMap<Fake, string>()
  const { newSession, resumeSession } = Fake.prototype
  jest.spyOn(Fake.prototype, 'newSession').mockImplementation(async function (this: Fake) { const id = await newSession.call(this); ids.set(this, id); return id })
  jest.spyOn(Fake.prototype, 'resumeSession').mockImplementation(async function (this: Fake, id: string) { const r = await resumeSession.call(this, id); ids.set(this, id); return r })
  Object.defineProperty(Fake.prototype, 'currentSessionId', { configurable: true, get(this: Fake) { return ids.get(this) ?? null } })
})
afterEach(() => { obsidian.closeViews(); Reflect.deleteProperty(Fake.prototype, 'currentSessionId'); jest.useRealTimers(); jest.restoreAllMocks() })

import { AiTaskLogWriter } from '@/features/ai-task/services/AiTaskLogWriter'
const agent = () => obsidian.agents[obsidian.agents.length - 1]
const last = () => { const runs = obsidian.manager.getRuns(); return runs[runs.length - 1] }
const stop = async () => { for (const run of obsidian.manager.getRuns()) if (run.status === 'running') obsidian.manager.stopRun(run.id); await flush(); await flush() }
const answer = async (text: string) => { agent().say(text); agent().finish(); await flush() }
let note: string
const goOn = async (sessionId: string) => {
  obsidian.wait(10)
  const m = obsidian.manager
  const file = obsidian['vault'].app.vault.getAbstractFileByPath(note)
  const prepared = await m.prepareSessionRun(file as never, { host: 'claude', modelId: '', effort: 'automatic', mode: 'brainstorm', session: { cwd: '/vault', prompt: 'NEXT', resumeSessionId: sessionId } } as never)
  await m.startPreparedRun(prepared, { instanceId: 'again' })
  await flush()
  await answer('AGAIN')
}
const failOnce = () => {
  const { writeRunLog } = AiTaskLogWriter.prototype
  let left = 1
  jest.spyOn(AiTaskLogWriter.prototype, 'writeRunLog').mockImplementation(function (this: AiTaskLogWriter, ...args) {
    if (left-- > 0) return Promise.reject(new Error('disk full'))
    return writeRunLog.apply(this, args)
  })
}
const reload = async () => { await obsidian.reload(); await flush(); await flush() }
const half = async () => { agent().say('HALF'); await flush() }
const stories: Record<string, () => Promise<void>> = {
  'ended, gone on with, ended': async () => { await answer('WHOLE'); const id = last().sessionId!; await stop(); await goOn(id); await stop() },
  'ended, Obsidian again, gone on with, ended': async () => { await answer('WHOLE'); const id = last().sessionId!; await stop(); await reload(); await goOn(id); await stop() },
  'Obsidian closed after the reply, gone on with, ended': async () => { await answer('WHOLE'); const id = last().sessionId!; await reload(); await goOn(id); await stop() },
  'ended, gone on with, Obsidian closed, opened': async () => { await answer('WHOLE'); const id = last().sessionId!; await stop(); await goOn(id); await reload() },
  'the write fails, nothing more': async () => { failOnce(); await answer('WHOLE'); await stop() },
  'the write fails, Obsidian again': async () => { failOnce(); await answer('WHOLE'); await stop(); await reload() },
  'the write fails, gone on with, ended': async () => { failOnce(); await answer('WHOLE'); const id = last().sessionId!; await stop(); await goOn(id); await stop() },
  'closed by Obsidian, the write fails as it opens, Obsidian again': async () => { await answer('WHOLE'); failOnce(); await reload(); await reload() },
  'closed by Obsidian, the write fails as it opens, twice again': async () => { await answer('WHOLE'); failOnce(); await reload(); await reload(); await reload() },
  'in the middle, closed by Obsidian, the write fails as it opens, Obsidian again': async () => { await half(); failOnce(); await reload(); await reload() },
}

test.each(Object.keys(stories).filter((story) => !story.includes('fails') || story.includes('gone on')))('both turns are in the logs, once: %s', async (story) => {
  obsidian = new Obsidian('chat')
  note = obsidian.aiTask('Report', 'tc-report')
  await obsidian.openView()
  await obsidian.play(note)
  obsidian.wait(10)
  await stories[story]()
  const logs = Object.values(obsidian.aiLogs()).map(String)
  // The note of a turn whose write failed is not written later, also not at caf84845.
  if (!story.includes('fails')) expect(logs.filter((log) => log.includes('WHOLE'))).toHaveLength(1)
  expect(logs.filter((log) => log.includes('AGAIN'))).toHaveLength(1)
})

test('a message that was given in the middle of the reply is in the log once, with the reply, also after Obsidian was opened again', async () => {
  obsidian = new Obsidian('chat')
  note = obsidian.aiTask('Report', 'tc-report')
  await obsidian.openView()
  await obsidian.play(note)
  agent().steering = async () => true
  await half()
  const chat = obsidian.manager.getConversation(last().id)!
  chat.send({ text: 'PUT IN', attachments: [] })
  await flush()
  await chat.sendNow(chat.queue[0].id)
  await answer('BOTH')
  await stop()
  await reload()
  const logs = Object.values(obsidian.aiLogs()).map(String)
  expect(logs.join('\n').match(/HALF|PUT IN|BOTH/gu)).toEqual(['HALF', 'PUT IN', 'BOTH'])
  expect(logs).toHaveLength(1)
})

test('a chat of no task that Obsidian was closed on in the middle of a reply has no log, as before it was closed', async () => {
  obsidian = new Obsidian('chat')
  await obsidian.openView()
  await obsidian.manager.startAgentSession({ host: 'claude', cwd: '/vault', name: '', prompt: 'ASKED' })
  await flush()
  await answer('WHOLE')
  obsidian.manager.getConversation(last().id)!.send({ text: 'SECOND', attachments: [] })
  await flush()
  await half()
  expect(obsidian.aiLogs()).toEqual({})
  await reload()
  await reload()
  expect(last().status).toBe('interrupted')
  expect(obsidian.aiLogs()).toEqual({})
})
