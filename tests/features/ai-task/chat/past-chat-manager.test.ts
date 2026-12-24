import { AgentSessionHistory } from '@/features/ai-task/sessions/AgentSessionHistory'
import { claudeSessions } from '@/features/ai-task/sessions/claudeSessions'
import { SessionArchiveStore } from '@/features/ai-task/sessions/SessionArchiveStore'
import { jsonl, memorySessionFs } from '@tests/features/ai-task/sessions/memorySessionFs'
import { Device, flush } from '../aiRunTurnsHarness'

const IDS = Array.from({ length: 5 }, (_, n) => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`)
const pathOf = (id: string) => `/home/u/.claude/projects/-vault/${id}.jsonl`
const line = (type: 'user' | 'assistant', uuid: string, parentUuid: string | null, text: string) => ({
  type, uuid, parentUuid, message: { id: uuid, role: type, content: [{ type: 'text', text }] },
})

/** The real manager over files of past chats. */
function pastChats() {
  const content = jsonl(line('user', 'a', null, 'asked'), line('assistant', 'b', 'a', 'answered'))
  const memory = memorySessionFs('/home/u', Object.fromEntries(IDS.map((id) => [pathOf(id), { content, mtimeMs: 1 }])))
  const device = new Device()
  device.mode = 'chat'
  const window = device.openWindow()
  window.deps.sessionHistory = new AgentSessionHistory(memory.fs, new Map([['claude', claudeSessions]]), new SessionArchiveStore({}))
  const { manager, agents } = window
  const sendOnly = async (id: string, text: string) => {
    const { id: runId } = await manager.resumeAgentSession({ host: 'claude', sessionId: id, cwd: '/vault', name: 'Plan' })
    manager.getConversation(runId)?.send({ text, attachments: [] })
    return runId
  }
  return {
    ...memory,
    agents,
    sendOnly,
    /** AI is turned off and on. */
    turnOffAndOn: () => {
      manager.dispose()
      return device.openWindow().manager
    },
    view: async (id: string) =>
      manager.viewConversation({ host: 'claude', sessionId: id, cwd: '/vault' }, await manager.readPastChat({ host: 'claude', id, cwd: '/vault', path: pathOf(id) })),
    /** As the pane does when something is sent. */
    send: async (id: string, text: string) => {
      const chat = manager.getConversation(await sendOnly(id, text))
      const atOnce = said(chat)
      await flush()
      return { atOnce, chat }
    },
  }
}

const said = (chat: { items: readonly object[] } | undefined) => chat?.items.map((item) => ('text' in item ? item.text : ''))

describe('the manager and past chats', () => {
  test('starts no agent while they are looked at, and one when something is sent', async () => {
    const { agents, view, send } = pastChats()
    for (const id of IDS) expect(said(await view(id))).toEqual(['asked', 'answered'])
    await flush()
    expect(agents).toHaveLength(0)

    const { atOnce, chat } = await send(IDS[4], 'go on')
    expect(atOnce).toEqual(['asked', 'answered', 'go on'])
    expect(said(chat)).toEqual(atOnce)
    expect(agents).toHaveLength(1)
    expect(agents[0].sessions).toEqual([IDS[4]])
    expect(agents[0].prompts).toHaveLength(1)
  })

  test('goes on with what the file holds by then', async () => {
    const { agents, view, send, append } = pastChats()
    await view(IDS[0])
    append(pathOf(IDS[0]), jsonl(line('user', 'c', 'b', 'elsewhere'), line('assistant', 'd', 'c', 'done')), 2)
    expect(said((await send(IDS[0], 'go on')).chat)).toEqual(['asked', 'answered', 'elsewhere', 'done', 'go on'])
    expect(agents).toHaveLength(1)
  })

  test('keeps a message whose agent had not started when AI was turned off', async () => {
    const { view, sendOnly, turnOffAndOn } = pastChats()
    await view(IDS[0])
    const runId = await sendOnly(IDS[0], 'go on')
    const manager = turnOffAndOn()
    expect(said(manager.getConversation(runId))).toContain('go on')
  })
})
