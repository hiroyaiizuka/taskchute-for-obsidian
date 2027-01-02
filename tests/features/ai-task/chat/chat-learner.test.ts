import { Device, shareBotWords } from '../aiRunTurnsHarness'
import { ChatLearner } from '@/features/ai-task/chat/ChatLearner'
import { ChatThreadStore, type ChatThread } from '@/features/ai-task/chat/ChatThreadStore'
import type { SpawnedProcessHandle } from '@/features/ai-task/services/NodeProcessGateway'
import { fakeConversation } from './fakeAcpClient'

const project = 'Projects/Course.md'
const tick = () => jest.advanceTimersByTimeAsync(500)
beforeEach(() => { jest.useFakeTimers() })
afterEach(() => { jest.clearAllTimers(); jest.restoreAllMocks(); jest.useRealTimers() })

// Drive the real ACP client. A notification and the result of the prompt are separate inputs.
function agent(history: string[], delay: boolean) {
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
        if (!delay) input({ id, result: { protocolVersion: 1, agentCapabilities: {} } })
      } else if (method === 'session/new') input({ id, result: { sessionId: 's' } })
      else if (method === 'session/resume') {
        expect(params.sessionId).toBe('s')
        for (const text of history) {
          chunk('user', text)
          chunk('agent', text === 'Before' ? 'Old reply' : text + ' reply')
        }
        // As Claude Code does, it says which permission it is in.
        input({ id, result: { configOptions: [{ id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'default', options: [{ value: 'default', name: 'Manual' }] }] } })
      } else if (method === 'session/prompt') {
        prompts.push({ id, text: params.prompt[0].text })
      } else if (method !== 'session/cancel') throw Error(method)
    },
  }
  return {
    handle, prompts, die: () => die(), say: (text: string) => chunk('agent', text),
    fail: () => input({ id: prompts[prompts.length - 1].id, error: { code: -32603, message: 'Overloaded' } }),
    finish: (stopReason = 'end_turn', index = prompts.length - 1) =>
      input({ id: prompts[index].id, result: { stopReason } }),
  }
}

async function setUp(options: {
  history?: string[]; delay?: boolean; bot?: string; independent?: boolean; learned?: number
} = {}) {
  const device = new Device()
  device.mode = 'chat'
  const { manager, deps } = device.openWindow()
  shareBotWords(device.storage(), deps)
  const threads = deps.chatThreads = new ChatThreadStore(device.storage())
  const learn = jest.fn<Promise<boolean>, [ChatThread, string]>(async () => true)
  const onLearned = jest.fn((t: ChatThread, n: number) => threads.learned(t.host, t.sessionId, n))
  deps.recordChat = (chat, thread) => new ChatLearner(chat, thread, learn, onLearned)
  const clients: ReturnType<typeof agent>[] = []
  deps.chat!.createConversation = params => fakeConversation({
    ...params, createClient: undefined, gateway: {
      spawnProcess() {
        const peer = agent(options.history ?? [], !!options.delay && !clients.length)
        clients.push(peer)
        return peer.handle
      },
    },
  }).chat
  const host = 'claude'
  const cwd = '/vault'
  if (options.history) {
    threads.keep({ host, id: 'one', sessionId: 's', name: 'Draft', project, learned: options.learned })
  }
  const run = options.history
    ? await manager.resumeAgentSession({ host, sessionId: 's', name: 'Draft', cwd })
    : await manager.startAgentSession({
      host, cwd, name: '', prompt: '', bot: options.bot, project: options.independent ? undefined : project,
    })
  const chat = manager.getConversation(run.id)!
  await tick()
  const send = async (text: string) => { chat.send({ text, attachments: [] }); await tick() }
  const close = async () => { manager.stopRun(run.id); await tick() }
  const saved = () => new ChatThreadStore(device.storage()).find(host, 's')
  return { chat, clients, learn, onLearned, send, close, saved }
}

test('a chat that is closed after its reply, once', async () => {
  const x = await setUp()
  await x.send('Draft it')
  x.clients[0].say('Done.')
  expect(x.saved()?.name).toBe('Draft it')
  x.clients[0].finish()
  await tick()
  expect(x.learn).not.toHaveBeenCalled()
  await x.close()
  x.chat.end()
  expect(x.learn).toHaveBeenCalledTimes(1)
  expect(x.learn).toHaveBeenCalledWith(expect.objectContaining({ project }), 'User: Draft it\n\nAI: Done.')
  expect(x.saved()).toMatchObject({ name: 'Draft it', learned: 1 })
})

const ENDED = ['refusal', 'max_tokens', 'max_turn_requests']
async function unfinished(kind: string) {
  const x = await setUp()
  await x.send('Draft it')
  const peer = x.clients[0]
  peer.say('Half of')
  if (kind === 'cancelled') { x.chat.stopReply(); peer.finish('cancelled') }
  if (kind === 'died') peer.die()
  if (ENDED.includes(kind)) peer.finish(kind)
  await tick()
  // An agent that ended the turn by itself has read the message, also when it refused it or ran out of room.
  if (ENDED.includes(kind)) expect(x.chat.deliveries[0].evidence).toBe('received')
  else expect(x.chat.deliveries[0].evidence).not.toBe('received')
  await x.close()
  expect(x.learn).not.toHaveBeenCalled()
  expect(x.saved()).toMatchObject({ name: 'Draft it', learned: 0 })
}

test('not a chat closed while it answers with only a notification', () => unfinished('closed'))
test('not a chat whose reply was stopped', () => unfinished('cancelled'))
test('not a chat whose agent failed', () => unfinished('died'))
test.each(ENDED)('not a reply that was ended early: %s', unfinished)

test('not a turn that ended with an error, though it got there', async () => {
  const x = await setUp()
  await x.send('Draft it')
  x.clients[0].say('Half of')
  x.clients[0].fail()
  await tick()
  expect(x.chat.deliveries[0].evidence).toBe('received')
  await x.send('More')
  x.clients[0].say('Done.')
  x.clients[0].finish()
  await tick()
  await x.close()
  expect(x.learn.mock.calls.map(([, talk]) => talk)).toEqual(['User: More\n\nAI: Done.'])
})

async function excluded(options: { bot?: string; independent?: boolean }) {
  const x = await setUp(options)
  await x.send('Hello')
  x.clients[0].say('Hi.')
  x.clients[0].finish()
  await tick()
  expect(x.chat.deliveries[0].evidence).toBe('received')
  await x.close()
  expect(x.learn).not.toHaveBeenCalled()
  expect(x.saved()?.finished).toBeUndefined()
}

test('not a chat of no project', () => excluded({ independent: true }))
test('not a chat with a Bot', () => excluded({ bot: 'Bots/one' }))

test('only what was said since a chat was opened again', async () => {
  const history = ['Before']
  const looked = await setUp({ history })
  await looked.close()
  expect(looked.learn).not.toHaveBeenCalled()
  const x = await setUp({ history, learned: 1 })
  await x.send('More')
  x.clients[0].say('New reply')
  x.clients[0].finish()
  await tick()
  await x.close()
  expect(x.learn).toHaveBeenCalledWith(expect.anything(), 'User: More\n\nAI: New reply')
  expect(x.onLearned).toHaveBeenCalledWith(expect.anything(), 2)
})

test('replayed history beyond the old cursor has no corresponding receipt', async () => {
  const x = await setUp({ learned: 1, history: ['First', 'Second'] })
  expect(x.chat.items).toEqual(expect.arrayContaining([expect.objectContaining({ text: 'Second reply' })]))
  await x.close()
  expect(x.learn).not.toHaveBeenCalled()
  expect(x.saved()?.learned).toBe(1)
})

test('a confirmed turn survives its agent restarting in between', async () => {
  const x = await setUp({ history: [] })
  await x.send('One')
  x.clients[0].say('First reply')
  x.clients[0].finish()
  await tick()
  x.clients[0].die()
  await tick()
  x.chat.goOn('Go on')
  await tick()
  expect(x.clients[1].prompts).toEqual([])
  await x.close()
  expect(x.learn).toHaveBeenCalledWith(expect.anything(), 'User: One\n\nAI: First reply')
})

test('only the newly selected part after stopping during opening and continuing (LEV-763)', async () => {
  const x = await setUp({ learned: 1, history: ['Before'], delay: true })
  await x.send('More')
  x.chat.stopReply()
  expect(x.chat.phase.kind).toBe('interrupted')
  x.chat.goOn('Go on')
  await tick()
  expect(x.clients[1].prompts).toEqual([])
  await x.chat.sendNow(x.chat.queue[0].id)
  await tick()
  expect(x.clients[1].prompts.map(p => p.text)).toEqual(['More'])
  x.clients[1].say('New reply')
  x.clients[1].finish()
  await tick()
  await x.close()
  expect(x.learn.mock.calls.map(([, talk]) => talk)).toEqual(['User: More\n\nAI: New reply'])
})

test('after interruption learn the next confirmed user turn, excluding partial, late and automatic messages', async () => {
  const x = await setUp({ learned: 1, history: ['Before'] })
  await x.send('More')
  x.clients[0].say('Half of')
  x.clients[0].die()
  await tick()
  x.chat.goOn('Go on')
  await tick()
  expect(x.clients[1].prompts.map(p => p.text)).toEqual(['Go on'])
  x.clients[0].finish()
  expect(x.chat.deliveries[0].evidence).not.toBe('received')
  x.clients[1].say('The rest')
  x.clients[1].finish()
  await tick()
  expect(x.chat.phase.kind).toBe('idle')
  expect(x.chat.items).toEqual(expect.arrayContaining([expect.objectContaining({ text: 'The rest' })]))
  // The generated continuation has no message and attempt of its own.
  expect(x.chat.deliveries.map(r => r.text)).toEqual(['More'])
  expect(x.chat.deliveries[0].evidence).not.toBe('received')
  await x.send('New')
  x.clients[1].say('Real')
  x.clients[1].finish()
  await tick()
  await x.close()
  expect(x.learn.mock.calls.map(([, talk]) => talk)).toEqual(['User: New\n\nAI: Real'])
})

test('what could not be learned now is not marked as learned', async () => {
  const x = await setUp()
  x.learn.mockResolvedValue(false)
  await x.send('Draft it')
  x.clients[0].say('Done.')
  x.clients[0].finish()
  await tick()
  await x.close()
  expect(x.learn).toHaveBeenCalledTimes(1)
  expect(x.onLearned).not.toHaveBeenCalled()
  expect(x.saved()?.learned).toBe(0)
})
