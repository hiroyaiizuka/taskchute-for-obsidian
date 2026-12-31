import { taskFile } from '@tests/features/ai-task/aiRunTurnsHarness'
import { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import { Device } from '@tests/features/ai-task/aiRunTurnsHarness'
import { ChatLearner } from '@/features/ai-task/chat/ChatLearner'
import { ChatThreadStore } from '@/features/ai-task/chat/ChatThreadStore'
import type { SpawnedProcessHandle } from '@/features/ai-task/services/NodeProcessGateway'
import { fakeConversation } from '@tests/features/ai-task/chat/fakeAcpClient'

const project = 'Projects/Course.md'
const tick = () => jest.advanceTimersByTimeAsync(500)
beforeEach(() => { jest.useFakeTimers() })
afterEach(() => { jest.clearAllTimers(); jest.restoreAllMocks(); jest.useRealTimers() })

// Drive the real ACP client. A notification and the result of the prompt are separate inputs.
type Turn = { user: string; reply: string }
function agent(history: Turn[]) {
  let write: (line: string) => void = () => undefined
  let die = () => {}
  const input = (message: object) => write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
  const chunk = (role: string, text: string) => input({
    method: 'session/update', params: { sessionId: 's', update: {
      sessionUpdate: role + '_message_chunk', content: { type: 'text', text },
    } },
  })
  const prompts: { id: number; text: string }[] = []
  const handle: SpawnedProcessHandle = {
    onStdout(cb) { write = cb },
    onStderr() {},
    onExit(cb) { die = () => cb(1, null) },
    kill() {},
    writeStdin(line) {
      const { method, id, params } = JSON.parse(line)
      if (method === 'initialize') {
        input({ id, result: { protocolVersion: 1, agentCapabilities: {} } })
      } else if (method === 'session/new') input({ id, result: { sessionId: 's' } })
      else if (method === 'session/resume') {
        expect(params.sessionId).toBe('s')
        for (const { user, reply } of [...history]) { chunk('user', user); if (reply) chunk('agent', reply) }
        input({ id, result: {} })
      } else if (method === 'session/prompt') {
        prompts.push({ id, text: params.prompt[0].text }); history.push({ user: params.prompt[0].text, reply: '' })
      } else if (method !== 'session/cancel') throw Error(method)
    },
  }
  return {
    handle, prompts, die: () => die(), say: (text: string) => { history[history.length - 1].reply += text; chunk('agent', text) },
    finish: (stopReason = 'end_turn', index = prompts.length - 1) =>
      input({ id: prompts[index].id, result: { stopReason } }),
  }
}


const gone = new Set<object>(); const failed: string[] = []
const host = 'claude' as const, cwd = '/vault'
function world() {
  const device = new Device()
  device.mode = 'chat'
  const history: Turn[] = []
  const learned: string[] = []
  const open = () => {
    const { deps } = device.openWindow()
    const threads = new ChatThreadStore(device.storage())
    deps.chatThreads = threads
    deps.recordChat = (chat, thread) => new ChatLearner(chat, thread, async (_t, talk) => { if (gone.has(device)) { failed.push(talk); return false } learned.push(talk); return true }, (t, n) => threads.learned(t.host, t.sessionId, n))
    const clients: ReturnType<typeof agent>[] = []
    deps.chat!.createConversation = params => fakeConversation({ ...params, createClient: undefined, gateway: { spawnProcess() { const p = agent(history); clients.push(p); return p.handle } } }).chat
    const manager = new AiTaskManager(deps)
    return { manager, threads, clients }
  }
  return { open, learned, history, device }
}
type W = ReturnType<ReturnType<typeof world>['open']>
const chatOf = (w: W) => { const r = w.manager.getRuns().filter(x => x.status === 'running').pop()!; return { run: r, chat: w.manager.getConversation(r.id)! } }
const start = async (w: W) => { await w.manager.startAgentSession({ host, cwd, name: '', prompt: '', project }); await tick() }
const resume = async (w: W) => { await w.manager.resumeAgentSession({ host, sessionId: 's', name: 'Draft', cwd }); await tick() }
const send = async (w: W, text: string) => { chatOf(w).chat.send({ text, attachments: [] }); await tick() }
const reply = async (w: W, text: string, finish = true) => { const c = w.clients[w.clients.length - 1]; c.say(text); if (finish) c.finish(); await tick() }
const seen: string[] = []
const close = async (w: W) => { seen.push(chatOf(w).chat.phase.kind + ' ' + chatOf(w).chat.items.map(i => i.kind).join()); w.manager.stopRun(chatOf(w).run.id); await tick() }


const TASK_FILE = 'TaskChute/Task/Report.md'
const startTask = async (w: W, sessionId?: string) => {
  const file = Object.assign(taskFile(TASK_FILE), { stat: { mtime: 1, size: 1, ctime: 1 } })
  const deps = w.manager['deps'] as unknown as { app: { vault: object }; chatOriginProvider?: object }
  Object.assign(deps.app.vault, { getAbstractFileByPath: (p: string) => (p === TASK_FILE ? file : null), getFileByPath: (p: string) => (p === TASK_FILE ? file : null), getMarkdownFiles: () => [file] })
  deps.chatOriginProvider = { getInstructions: async () => undefined, getOrigin: () => ({ project }) }
  const prepared = sessionId === undefined ? await w.manager.prepareRun(file, { mode: 'chat' })
    : await w.manager.prepareSessionRun(file, { host, modelId: '', effort: 'automatic', mode: 'brainstorm', session: { cwd, prompt: 'NEXT', resumeSessionId: sessionId } } as never)
  await w.manager.startPreparedRun(prepared, { instanceId: 'x' })
  await tick()
}
const words = ['ONE', 'WHOLE', 'NEXT', 'AGAIN', 'NEW', 'ANSWER', 'Do the thing']
const failing = async (x: ReturnType<typeof world>, w: W) => { gone.add(x.device); await close(w); gone.delete(x.device) }
const goOn = async (w: W) => { await resume(w); await send(w, 'NEW'); await reply(w, 'ANSWER'); await close(w) }
const chatFirst = async (x: ReturnType<typeof world>) => { const w = x.open(); await start(w); await send(w, 'ONE'); await reply(w, 'WHOLE'); return w }
const taskFirst = async (x: ReturnType<typeof world>) => { const w = x.open(); await startTask(w); await reply(w, 'WHOLE'); return w }
const again = async (x: ReturnType<typeof world>, w: W) => { w.manager.prepareForRendererReload(); await tick(); const y = x.open(); await tick(); return y }
const stories: Record<string, (x: ReturnType<typeof world>) => Promise<void>> = {
  'a chat, closed, gone on with, closed': async (x) => { const w = await chatFirst(x); await close(w); await goOn(w) },
  'a chat, the learning fails once, gone on with': async (x) => { const w = await chatFirst(x); await failing(x, w); await goOn(w) },
  'a chat, the learning fails once, Obsidian again, gone on with': async (x) => { const w = await chatFirst(x); await failing(x, w); await goOn(await again(x, w)) },
  'a task, closed': async (x) => { await close(await taskFirst(x)) },
  'a task, closed, gone on with by its timer, closed': async (x) => { const w = await taskFirst(x); await close(w); await startTask(w, 's'); await reply(w, 'AGAIN'); await close(w) },
  'a task, closed, gone on with as a chat, closed': async (x) => { const w = await taskFirst(x); await close(w); await goOn(w) },
  'a task, the learning fails once, gone on with as a chat': async (x) => { const w = await taskFirst(x); await failing(x, w); await goOn(w) },
}

const wanted: Record<string, string[]> = {
  'a chat, closed, gone on with, closed': ['ONE+WHOLE', 'NEW+ANSWER'],
  'a chat, the learning fails once, gone on with': ['ONE+WHOLE+NEW+ANSWER'],
  'a chat, the learning fails once, Obsidian again, gone on with': ['ONE+WHOLE+NEW+ANSWER'],
  'a task, closed': ['WHOLE+Do the thing'],
  'a task, closed, gone on with as a chat, closed': ['WHOLE+Do the thing', 'NEW+ANSWER'],
  'a task, the learning fails once, gone on with as a chat': ['WHOLE+NEW+ANSWER+Do the thing'],
}
test.each(Object.keys(wanted))('%s: each turn is learned once', async (story) => {
  const x = world()
  failed.length = 0
  await stories[story](x)
  expect(x.learned.map((talk) => words.filter((word) => talk.includes(word)).join('+'))).toEqual(wanted[story])
})

/** Obsidian is closed with the chat open, when no AI can be asked any more, and the chat is opened again in the next one. */
const reopen = async (x: ReturnType<typeof world>, w: W, change: (history: Turn[]) => void = () => undefined) => {
  gone.add(x.device)
  w.manager.prepareForRendererReload()
  await tick()
  gone.delete(x.device)
  change(x.history)
  const next = x.open()
  await tick()
  if (!next.manager.getRuns().some((run) => run.status === 'running')) await resume(next)
  return next
}
const turn = async (w: W, user: string, answer: string) => { await send(w, user); await reply(w, answer) }

test('also what Obsidian was closed on before it could be learned', async () => {
  const x = world()
  const w = x.open()
  await start(w)
  await turn(w, 'First', 'First reply')
  await close(w)
  await resume(w)
  await turn(w, 'Second', 'Second reply')
  await close(await reopen(x, w))
  expect(x.learned).toEqual(['User: First\n\nAI: First reply', 'User: Second\n\nAI: Second reply'])
  await close(await reopen(x, w))
  expect(x.learned).toHaveLength(2)
})

test.each([['at once', false], ['after Obsidian was closed', true]])('only the replies that came to their end, %s', async (_when, later) => {
  const x = world()
  let w = x.open()
  await start(w)
  await turn(w, 'one', 'first')
  await send(w, 'two')
  await reply(w, 'half', false)
  chatOf(w).chat.stopReply()
  w.clients[0].finish('cancelled')
  await tick()
  await turn(w, 'three', 'third')
  await send(w, 'four')
  await reply(w, 'cut', false)
  if (later) w = await reopen(x, w)
  await close(w)
  expect(x.learned).toEqual(['User: one\n\nAI: first\n\nUser: three\n\nAI: third'])
})

test.each([['a chat', start], ['a task', startTask]] as const)('%s, closed by Obsidian in the middle of a reply with one that waits: each finished turn is learned once', async (_what, begin) => {
  const x = world()
  const w = x.open()
  await begin(w)
  if (begin === startTask) await reply(w, 'WHOLE')
  else await turn(w, 'ONE', 'WHOLE')
  await send(w, 'cut')
  await send(w, 'waits')
  await reply(w, 'half', false)
  const next = await reopen(x, w)
  expect(next.clients.at(-1)!.prompts).toEqual([])
  await turn(next, 'waits', 'ANSWER')
  await close(next)
  await close(await reopen(x, next))
  const all = x.learned.join('\n')
  expect(all.match(/WHOLE|waits|ANSWER/gu)).toEqual(['WHOLE', 'waits', 'ANSWER'])
  expect(all).not.toMatch(/cut|half/u)
})

test('a message that was put in while the AI answered is learned with the reply', async () => {
  const x = world()
  const w = x.open()
  await start(w)
  await send(w, 'one')
  const { chat } = chatOf(w)
  chat['client']!.steer = async (_prompt, onTaken) => { onTaken?.(); return true }
  Object.defineProperty(chat, 'canSendNow', { value: () => true })
  await reply(w, 'first', false)
  await send(w, 'two')
  await chat.sendNow(chat.queue[0].id)
  await reply(w, 'both')
  expect(chat.deliveries.map(({ text, evidence }) => [text, evidence])).toEqual([['one', 'received'], ['two', 'received']])
  await close(w)
  const once = ['User: one\n\nAI: first\n\nUser: two\n\nAI: both']
  expect(x.learned).toEqual(once)
  await close(await reopen(x, w))
  expect(x.learned).toEqual(once)
})

describe('a history that is another one when the chat is opened again', () => {
  const open = async (before: Turn[], change: (history: Turn[]) => void) => {
    const x = world()
    const w = x.open()
    await start(w)
    for (const { user, reply: answer } of before) await turn(w, user, answer)
    await close(await reopen(x, w, change))
    return x
  }
  const A = { user: 'a', reply: 'Done.' }
  const B = { user: 'b', reply: 'Done.' }

  test('its AI left out the start of it', async () => {
    const x = await open([A, B], (history) => history.splice(0, 1))
    expect(x.learned).toEqual(['User: b\n\nAI: Done.'])
  })
  test('it was gone on with on another device', async () => {
    const x = await open([A], (history) => history.push({ user: 'elsewhere', reply: 'Yes.' }))
    expect(x.learned).toEqual(['User: a\n\nAI: Done.'])
  })
  test('another turn has the place of the one that was finished', async () => {
    const x = await open([A], (history) => history.splice(0, 1, B))
    expect(x.learned).toEqual([])
  })
  test('the same words, twice, at other places than they had: which one it was cannot be told', async () => {
    const x = await open([{ ...A }], (history) => history.splice(0, 1, B, { ...A }, { ...A }))
    expect(x.learned).toEqual([])
  })
  test('the same words, twice, at the places they had', async () => {
    const x = await open([{ ...A }, { ...A }], () => undefined)
    expect(x.learned).toEqual(['User: a\n\nAI: Done.\n\nUser: a\n\nAI: Done.'])
  })
})

test('a chat that is closed again while it is being learned from is learned once; its record has no words', async () => {
  const x = world()
  const w = x.open()
  const talks: string[] = []
  let finish: (done: boolean) => void = () => undefined
  w.manager['deps'].recordChat = (chat, thread) => new ChatLearner(chat, thread, (_t, talk) => {
    talks.push(talk)
    return new Promise((resolve) => (finish = resolve))
  }, (t, n) => w.threads.learned(t.host, t.sessionId, n))
  await start(w)
  await turn(w, 'secret words', 'secret answer')
  const kept = () => new ChatThreadStore(x.device.storage()).find(host, 's')?.finished
  expect(kept()).toEqual([[1, expect.stringMatching(/^[0-9a-z]{1,7}$/u)]])
  await close(w)
  await resume(w)
  await close(w)
  expect(talks).toEqual(['User: secret words\n\nAI: secret answer'])
  finish(true)
  await tick()
  expect(kept()).toEqual([])
  await resume(w)
  await close(w)
  expect(talks).toHaveLength(1)
})

test('a reply that is under the line of another message is not taken for the answer to that one', async () => {
  const x = world()
  const w = x.open()
  await start(w)
  await turn(w, 'zero', 'to zero')
  const { chat } = chatOf(w)
  await send(w, 'one')
  chat.stopReply()
  w.clients[0].finish('cancelled')
  await tick()
  await turn(w, 'two', 'to two')
  const unsure = chat.deliveries.find((row) => row.text === 'one')!
  const choice = chat.prepareResend(unsure, chat, () => true)!
  await choice.confirmDuplicate!()
  await tick()
  await reply(w, 'to one')
  expect(chat.items.flatMap((item) => (item.kind === 'user' || item.kind === 'reply' ? [item.text] : [])))
    .toEqual(['zero', 'to zero', 'one', 'two', 'to two', 'to one'])
  await close(w)
  expect(x.learned).toEqual(['User: zero\n\nAI: to zero'])
})

/** As index.ts when the plugin was updated, or turned off and on: the manager stays, with the parts of the new one. */
function update(x: ReturnType<typeof world>, w: W): void {
  const deps: W['manager']['deps'] = { ...w.manager['deps'], chatThreads: new ChatThreadStore(x.device.storage()) }
  deps.recordChat = (chat, thread) => new ChatLearner(chat, thread, async (_t, talk) => { x.learned.push(talk); return true },
    (t, count) => deps.chatThreads?.learned(t.host, t.sessionId, count))
  w.manager.rebindRuntimeDependencies(deps)
}

test('the plugin was turned off and on with a chat open: its turns are learned once, and this and a new chat are still there afterwards', async () => {
  const x = world()
  const w = x.open()
  await start(w)
  await turn(w, 'ONE', 'first')
  update(x, w)
  await turn(w, 'TWO', 'second')
  await close(w)
  w.manager.getChatThreads()!.keep({ id: 'other', host, sessionId: 'other', name: 'Another chat', project })
  expect(new ChatThreadStore(x.device.storage()).list().map(({ sessionId, learned }) => ({ sessionId, learned })))
    .toEqual(expect.arrayContaining([expect.objectContaining({ sessionId: 's', learned: 2 }), expect.objectContaining({ sessionId: 'other' })]))

  // Opened again after Obsidian was started again, and closed: nothing of it is new.
  w.manager.prepareForRendererReload()
  await tick()
  const next = x.open()
  await tick()
  await resume(next)
  await close(next)
  const talks = x.learned.join('\n')
  expect(talks.split('first')).toHaveLength(2)
  expect(talks.split('second')).toHaveLength(2)
})
