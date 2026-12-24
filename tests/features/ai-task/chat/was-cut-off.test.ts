import { wasCutOff } from '@/features/ai-task/chat/wasCutOff'
import type { AiRunRecord, AiStreamEvent } from '@/features/ai-task/types'
import { fakeConversation, type FakeAcpClient } from './fakeAcpClient'

const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve()
}

/** What is kept of a chat that Obsidian closed on after `act`. */
async function closedAfter(act: (client: FakeAcpClient, send: (text: string) => void) => Promise<void> | void): Promise<Pick<AiRunRecord, 'status' | 'events'>> {
  const events: AiStreamEvent[] = []
  const { chat, clients } = fakeConversation({ onEvent: (event) => events.push(event) })
  chat.start({ text: 'first', attachments: [] })
  await flush()
  await act(clients[0], (text) => chat.send({ text, attachments: [] }))
  await flush()
  return { status: 'interrupted', events: [...events] }
}

describe('a chat Obsidian closed on', () => {
  test.each<[string, boolean, Parameters<typeof closedAfter>[0]]>([
    ['before it answered', true, () => undefined],
    ['in the middle of a reply', true, (client) => client.say('Hel')],
    ['after its reply', false, (client) => { client.say('Hello'); client.finish() }],
    ['after its reply was stopped', false, (client) => client.cancelTurn()],
    ['while it answered the next message', true, async (client, send) => { client.finish(); await flush(); send('second') }],
  ])('%s: cut off is %s', async (_, expected, act) => {
    expect(wasCutOff(await closedAfter(act))).toBe(expected)
  })

  test('one that failed says so itself, and one nothing was sent in owes nothing', () => {
    const init: AiStreamEvent = { kind: 'init', sessionId: 's' }
    expect(wasCutOff({ status: 'interrupted', events: [{ kind: 'user-text', text: 'a' }, { kind: 'stderr', text: 'overloaded' }] })).toBe(false)
    expect(wasCutOff({ status: 'interrupted', events: [{ kind: 'result', isError: false }, init] })).toBe(false)
    expect(wasCutOff({ status: 'interrupted', events: [init] })).toBe(false)
    expect(wasCutOff({ status: 'running', events: [{ kind: 'user-text', text: 'a' }] })).toBe(false)
  })
})
