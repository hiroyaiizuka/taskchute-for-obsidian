import { AcpClient } from '@/features/ai-task/acp/AcpClient'
import { AcpRequestError } from '@/features/ai-task/acp/AcpConnection'
import type { SpawnedProcessHandle } from '@/features/ai-task/services/NodeProcessGateway'
import { fakeConversation } from './fakeAcpClient'

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
const message = { text: 'Work', attachments: [] }

/** Let the process exit on the same stack as its last line, before promise continuations run. */
function agent(initialize: object = { protocolVersion: 1, agentCapabilities: {} }) {
  const left: string[] = []
  let sessions = 0
  const prompts: { id: number; text: string }[] = []
  let write: (line: string) => void = () => undefined
  let exit: () => void = () => undefined
  const send = (packet: object) => write(JSON.stringify({ jsonrpc: '2.0', ...packet }) + '\n')
  const handle: SpawnedProcessHandle = {
    onStdout(listener) { write = listener },
    onStderr() {},
    onExit(listener) { exit = () => listener(1, null) },
    kill() {},
    writeStdin(line) {
      const { method, id, params } = JSON.parse(line) as { method: string; id: number; params: { sessionId: string; prompt: { text: string }[] } }
      if (method === 'session/cancel' || method === 'session/close') left.push(`${method} ${params.sessionId}`)
      if (method === 'session/cancel') return
      if (method === 'session/prompt') {
        prompts.push({ id, text: params.prompt[0].text })
        return
      }
      const result = method === 'initialize' ? initialize
        : method === 'session/new' ? { sessionId: ++sessions === 1 ? 's' : 'another' } : {}
      queueMicrotask(() => send({ id, result }))
    },
  }
  return {
    handle, prompts, left, send, exit: () => exit(),
    finish: (id = prompts[prompts.length - 1].id) => send({ id, result: { stopReason: 'end_turn' } }),
    partial: (text = 'Half') => send({ method: 'session/update', params: {
      sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
    } }),
  }
}

async function open(peer: ReturnType<typeof agent>) {
  const client = new AcpClient({
    launch: { command: 'agent', args: [], env: {} },
    cwd: '.', clientVersion: '1.0.0',
    gateway: { spawnProcess: () => peer.handle },
    events: { onUpdate() {}, onExit() {}, onPermission: async () => ({ outcome: 'cancelled' }) },
  })
  await client.start()
  await client.newSession()
  return client
}

test.each(['cancelled', 'end_turn'])('switching conversations preserves %s without completing the new turn', async (stopReason) => {
  const peer = agent({ protocolVersion: 1, agentCapabilities: { sessionCapabilities: { close: {} } } })
  const client = await open(peer)
  const completed = jest.fn()
  const previous = client.prompt([{ type: 'text', text: 'wait' }], completed)
  await expect(client.newSession()).resolves.toBe('another')
  expect(peer.left).toEqual(['session/cancel s', 'session/close s'])
  const next = client.prompt([{ type: 'text', text: 'what happened' }], completed)
  peer.send({ id: peer.prompts[0].id, result: { stopReason } })
  await expect(previous).resolves.toBe(stopReason)
  expect(completed).not.toHaveBeenCalled()
  peer.finish()
  await expect(next).resolves.toBe('end_turn')
  expect(completed).toHaveBeenCalledTimes(1)
  peer.exit()
})

test.each([2, undefined])('unconfirmed protocol version %s preserves the result without confirming completion', async (protocolVersion) => {
  const peer = agent({ protocolVersion })
  const client = await open(peer)
  const completed = jest.fn()
  const turn = client.prompt([{ type: 'text', text: 'wait' }], completed)
  peer.finish()
  await expect(turn).resolves.toBe('end_turn')
  expect(completed).not.toHaveBeenCalled()
  peer.exit()
})

test.each([['this session', 1, false, true], ['a session that was left', 1, true, false], ['an unconfirmed protocol version', 2, false, false]])(
  'an error that answers the prompt of %s', async (_what, protocolVersion, leaves, isAnswer) => {
    const peer = agent({ protocolVersion })
    const client = await open(peer)
    const turn = client.prompt([{ type: 'text', text: 'wait' }]).catch((error: unknown) => error)
    if (leaves) await client.newSession()
    peer.send({ id: peer.prompts[0].id, error: { code: -32603, message: 'Overloaded' } })
    const error = await turn
    expect(error).toMatchObject({ message: 'Overloaded' })
    expect(error instanceof AcpRequestError).toBe(isAnswer)
    peer.exit()
  })

async function start() {
  const agents: ReturnType<typeof agent>[] = []
  const { chat } = fakeConversation({
    createClient: undefined,
    gateway: {
      spawnProcess() {
        const next = agent()
        agents.push(next)
        return next.handle
      },
    },
  })
  chat.start(message)
  await tick()
  const resume = async () => {
    expect(chat.phase.kind).toBe('interrupted')
    const previous = agents.length
    chat.goOn('Continue')
    await tick()
    expect(agents).toHaveLength(previous + 1)
    const sent = agents[previous].prompts.map(({ text }) => text)
    chat.end()
    return sent
  }
  expect(agents[0].prompts.map(({ text }) => text)).toEqual(['Work'])
  return { chat, agents, first: agents[0], resume }
}

test('Continue reopens a completed turn without another prompt even if exit immediately follows its answer', async () => {
  const { first, resume } = await start()
  first.partial()
  first.finish()
  first.exit()
  expect(await resume()).toEqual([])
})

test('a session update without the answer still lets the user ask to continue', async () => {
  const { first, resume } = await start()
  first.partial()
  first.exit()
  expect(await resume()).toEqual(['Continue'])
})

test('a completed long answer explaining a login error needs no further prompt', async () => {
  const { first, resume } = await start()
  first.partial('Your script prints "not logged in" because ')
  first.partial('x'.repeat(200))
  first.finish()
  first.exit()
  expect(await resume()).toEqual([])
})

test('a partial reply and a late answer for the previous identical prompt leave the current turn interrupted', async () => {
  const { chat, first, resume } = await start()
  first.finish()
  await tick()
  chat.send(message)
  await tick()
  expect(first.prompts.map(({ text }) => text)).toEqual(['Work', 'Work'])
  first.partial()
  first.finish(first.prompts[0].id)
  first.exit()
  expect(await resume()).toEqual(['Continue'])
})

test('a stopped turn is not restarted when the process exits before acknowledging cancellation', async () => {
  const { chat, first, resume } = await start()
  chat.stopReply()
  first.exit()
  expect(await resume()).toEqual([])
})

test('a late reply from before sign-in cannot complete the retried prompt with the same request number', async () => {
  const { chat, agents, first, resume } = await start()
  first.send({ id: first.prompts[0].id, error: { code: -32000, message: 'Authentication required' } })
  await tick()
  expect(chat.phase.kind).toBe('signIn')
  await chat.recheckSignIn()
  await tick()
  expect(agents[1].prompts).toEqual(first.prompts)
  first.finish()
  agents[1].exit()
  expect(await resume()).toEqual(['Continue'])
})

test.each([
  { jsonrpc: '1.0' },
  { result: {} },
  { result: { stopReason: 'something_else' } },
  { result: { stopReason: 'end_turn', sessionId: 'another' } },
  { error: { code: -32000, message: 'Authentication required' } },
])('an invalid response is not a completion or a reason to resend after sign-in: %j', async (bad) => {
  const { chat, first } = await start()
  first.send({ id: first.prompts[0].id, result: { stopReason: 'end_turn' }, ...bad })
  await tick()
  expect(chat.phase.kind).toBe('idle')
  expect(chat.items.at(-1)).toMatchObject({ kind: 'notice', tone: 'error' })
  chat.end()
})

test('a matching completion stays received after exit and cannot be resent', async () => {
  const { chat, first, resume } = await start()
  first.finish()
  first.exit()
  const [row] = chat.deliveries
  expect(row).toMatchObject({ text: 'Work', evidence: 'received', attempt: 1 })
  expect(await resume()).toEqual([])
  expect(chat.deliveries).toEqual([row])
})

test('Continue after stopping neither resends the first prompt nor releases later drafts', async () => {
  const { chat, first, resume } = await start()
  chat.stopReply()
  chat.send({ text: 'Later', attachments: [] })
  first.exit()
  expect(chat.deliveries).toMatchObject([
    { text: 'Work', evidence: 'unknown', intent: 'stopped' },
    { text: 'Later', evidence: 'notDelivered', intent: 'stopped' },
  ])
  expect(await resume()).toEqual([])
})

test('Continue answers only the interruption, leaving the interrupted retry unconfirmed', async () => {
  const { chat, first, agents } = await start()
  chat.stopReply()
  first.send({ id: first.prompts[0].id, result: { stopReason: 'cancelled' } })
  await tick()
  const [original] = chat.deliveries
  const retry = chat.prepareResend(original, chat, () => true)!
  expect(retry.warning).toBeTruthy()
  await retry.confirmDuplicate!()
  await tick()
  expect(first.prompts.map(p => p.text)).toEqual(['Work', 'Work'])
  first.partial()
  first.finish(first.prompts[0].id)
  first.exit()
  chat.goOn('Continue')
  await tick()
  const next = agents[1]
  expect(next.prompts.map(p => p.text)).toEqual(['Continue'])
  next.finish()
  await tick()
  await retry.confirmDuplicate!()
  chat.sendQueued()
  await tick()
  expect(next.prompts.map(p => p.text)).toEqual(['Continue'])
  expect(chat.deliveries).toMatchObject([{ id: original.id, evidence: 'unknown', attempt: 2 }])
  const confirm = chat.prepareResend(chat.deliveries[0], chat, () => true)!
  expect(confirm.warning).toBeTruthy()
  expect(confirm.send).toBeUndefined()
  await Promise.all([confirm.confirmDuplicate!(), confirm.confirmDuplicate!()])
  await tick()
  expect(next.prompts.map(p => p.text)).toEqual(['Continue', 'Work'])
  next.finish()
  await tick()
  expect(chat.deliveries).toMatchObject([{ id: original.id, evidence: 'received', attempt: 3 }])
  expect(chat.prepareResend(chat.deliveries[0], chat, () => true)).toBeUndefined()
  chat.end()
})

test('unconfirmed protocol preserves sign-in without authorizing automatic replay', async () => {
  const peer = agent({ protocolVersion: 2, agentCapabilities: {} })
  const client = await open(peer)
  const completed = jest.fn()
  const turn = client.prompt([{ type: 'text', text: 'wait' }], completed)
  peer.send({ id: peer.prompts[0].id, error: { code: -32000, message: 'Sign in' } })
  await expect(turn).rejects.toMatchObject({ name: 'AcpAuthRequiredError', refused: false })
  expect(completed).not.toHaveBeenCalled()
  expect(peer.prompts).toHaveLength(1)
  peer.exit()
})

test.each([
  { code: -32000, message: 'Sign in', cancel: true, evidence: 'authRefused' },
  { code: -32603, message: 'Not logged in', cancel: false, evidence: 'unknown' },
])('sign-in after $evidence does not bypass the hold', async ({ code, message, cancel, evidence }) => {
  const { chat, first, agents } = await start()
  first.send({ id: first.prompts[0].id, error: { code, message } })
  await tick()
  expect(chat.phase.kind).toBe('signIn')
  if (cancel) chat.cancelSignIn()
  await chat.recheckSignIn()
  await tick()
  expect(chat.deliveries).toMatchObject([{ text: 'Work', evidence }])
  expect(chat.queue).toMatchObject([{ text: 'Work', isHeld: true }])
  if (!cancel) expect(chat.queue[0].deliveryWarning).toMatch(/duplicate/i)
  chat.sendQueued()
  await tick()
  expect(agents[1].prompts).toEqual([])
  chat.end()
})

test.each(['unknown', 'notDelivered'])('only the selected moved %s message can be handed off and confirmed', async evidence => {
  const { chat, first } = await start()
  chat.send({ text: 'waits', attachments: [] })
  chat.send({ text: 'more', attachments: [] })
  chat.stopReply()
  first.send({ id: first.prompts[0].id, result: { stopReason: 'cancelled' } })
  await tick()
  chat.end()
  const peer = agent()
  const { chat: target } = fakeConversation({
    createClient: undefined, sessionId: 's', gateway: { spawnProcess: () => peer.handle },
  })
  target.takeQueue(chat)
  target.start({ text: 'two', attachments: [] })
  await tick()
  expect(peer.prompts.map(p => p.text)).toEqual(['two'])
  peer.finish()
  await tick()
  const selected = evidence === 'unknown' ? 'Work' : 'waits'
  const row = target.deliveries.find(r => r.text === selected)!
  const owns = () => target.transferredFrom(row) === chat
  expect(row).toMatchObject({ attempt: 1, evidence })
  const cancelled = target.prepareResend(row, target, owns)!
  cancelled.cancel()
  await (cancelled.send ?? cancelled.confirmDuplicate)!()
  expect(peer.prompts.map(p => p.text)).toEqual(['two'])
  const choice = target.prepareResend(row, target, owns)!
  const send = evidence === 'unknown' ? choice.confirmDuplicate! : choice.send!
  first.finish()
  await Promise.all([send(), send()])
  await tick()
  expect(peer.prompts.map(p => p.text)).toEqual(['two', selected])
  peer.finish(peer.prompts[0].id)
  await tick()
  const current = () => target.deliveries.find(r => r.id === row.id)!
  expect(current()).toMatchObject({ attempt: 2, handed: true, evidence: 'unknown' })
  peer.finish()
  await tick()
  expect(current()).toMatchObject({ attempt: 2, handed: true, evidence: 'received' })
  expect(target.prepareResend(current(), target, () => true)).toBeUndefined()
  expect(target.deliveries.find(r => r.text === 'more')).toMatchObject({ attempt: 1, handed: false })
  expect(target.queue.map(r => r.text)).toEqual([evidence === 'unknown' ? 'waits' : 'Work', 'more'])
  await send()
  expect(peer.prompts.map(p => p.text)).toEqual(['two', selected])
  target.end()
})
