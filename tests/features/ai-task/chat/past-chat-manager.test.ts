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
    manager,
    sendOnly,
    more: (runId: string, text: string) => manager.getConversation(runId)?.send({ text, attachments: [] }),
    leave: {
      'AI is turned off and on': () => {
        manager.dispose()
        return device.openWindow().manager
      },
      'Obsidian is reloaded': () => window.reload().manager,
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

  describe.each(['AI is turned off and on', 'Obsidian is reloaded'] as const)('when %s', (how) => {
    test('keeps the messages whose agent had not started', async () => {
      const { view, sendOnly, leave, more } = pastChats()
      await view(IDS[0])
      const runId = await sendOnly(IDS[0], 'go on')
      more(runId, 'and on')
      expect(said(leave[how]().getConversation(runId))).toEqual(['go on', 'and on', 'Not sent'])
    })

    test('knows which of them the agent never got, with their notes', async () => {
      const { view, sendOnly, leave, manager } = pastChats()
      await view(IDS[0])
      const runId = await sendOnly(IDS[0], 'go on')
      await flush()
      const note = { kind: 'note', path: 'Plan.md', name: 'Plan' } as const
      const image = { kind: 'image', name: 'a.png', mimeType: 'image/png', data: 'AAAA' } as const
      manager.getConversation(runId)?.send({ text: 'second', attachments: [note, image] })
      manager.getConversation(runId)?.send({ text: '', attachments: [image] })
      const next = leave[how]()
      expect(JSON.stringify(next.getConversation(runId)?.takeUndelivered())).toBe(JSON.stringify({ text: 'second', attachments: [note], hadImages: true }))
    })

    test('keeps what waited behind a reply', async () => {
      const { agents, view, sendOnly, leave, more } = pastChats()
      await view(IDS[0])
      const runId = await sendOnly(IDS[0], 'go on')
      more(runId, 'second')
      more(runId, 'third')
      await flush()
      expect(agents[0].prompts).toHaveLength(1)
      agents[0].say('Half')
      const kept = said(leave[how]().getConversation(runId))
      const unsure = 'Delivery unconfirmed. Resending may create a duplicate.'
      expect(kept?.filter((text) => text !== 'Half' && text !== unsure)).toEqual(['go on', 'second', 'third', 'Not sent'])
      // Behind the first one is what the AI began to say, or that nobody knows whether the AI has it.
      expect(['Half', unsure]).toContain(kept?.[1])
    })
  })
})
