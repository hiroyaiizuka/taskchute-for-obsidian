import type { SpawnedProcessHandle } from '@/features/ai-task/services/NodeProcessGateway'
import { fakeConversation } from './fakeAcpClient'

const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0))

test.each(['before', 'after'])('end_turn arriving %s Stop keeps the correct right to retry', async order => {
  const requests: { id: number; session: string; text: string }[] = []
  let receive!: (line: string) => void
  const reply = (id: number, result: object) => receive(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n')
  const handle: SpawnedProcessHandle = {
    onStdout(cb) { receive = cb }, onStderr() {}, onExit() {}, kill() {},
    writeStdin(line) {
      const { method, id, params } = JSON.parse(line) as {
        method: string; id: number; params: { sessionId: string; prompt: { text: string }[] }
      }
      if (method === 'initialize') reply(id, { protocolVersion: 1, agentCapabilities: {} })
      if (method === 'session/new') reply(id, { sessionId: 's' })
      if (method === 'session/prompt') requests.push({ id, session: params.sessionId, text: params.prompt[0].text })
    },
  }
  const { chat } = fakeConversation({ createClient: undefined, gateway: { spawnProcess: () => handle } })
  chat.start({ text: 'first', attachments: [] })
  await settle()
  const finish = () => reply(requests[0].id, { stopReason: 'end_turn' })
  if (order === 'before') finish()
  chat.stopReply()
  if (order === 'after') finish()
  await settle()
  const [row] = chat.deliveries
  expect(row.evidence).toBe(order === 'before' ? 'received' : 'unknown')
  expect(chat.queue).toMatchObject(order === 'before' ? [] :
    [{ text: 'first', isHeld: true, deliveryWarning: expect.stringMatching(/duplicate/i) }])
  chat.sendQueued()
  await settle()
  expect(requests).toMatchObject([{ session: 's', text: 'first' }])
  const choose = () => chat.prepareResend(row, chat, () => true)
  if (order === 'before') expect(choose()).toBeUndefined()
  else {
    const old = choose()!
    old.cancel()
    await old.confirmDuplicate!()
    expect(requests).toHaveLength(1)
    const fresh = choose()!
    expect(fresh.send).toBeUndefined()
    await Promise.all([fresh.confirmDuplicate!(), fresh.confirmDuplicate!()])
    expect(requests).toMatchObject([{ session: 's', text: 'first' }, { session: 's', text: 'first' }])
    reply(requests[1].id, { stopReason: 'end_turn' })
    await settle()
    expect(chat.deliveries).toMatchObject([{ id: row.id, attempt: 2, evidence: 'received' }])
  }
  chat.end()
})
