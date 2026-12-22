import { ChatRecorder } from '@/features/ai-task/chat/chatRecorder'
import type { ChatThread } from '@/features/ai-task/chat/ChatThreadStore'
import { SharedChatStore, type SharedChat } from '@/features/ai-task/chat/SharedChatStore'
import { BotVault } from '@tests/features/bot/botVault'
import { fakeConversation } from './fakeAcpClient'

const FOLDER = 'TaskChute/AI/Chats'
const chat = (over: Partial<SharedChat> = {}): SharedChat => ({
  id: 'one',
  host: 'claude',
  name: 'Draft the page',
  startedAt: 1,
  updatedAt: 2,
  project: 'Projects/Course.md',
  task: 'Tasks/Draft.md',
  outputs: [{ path: 'Docs/draft.md', at: 2 }],
  ...over,
})

const storeOf = (vault: BotVault): SharedChatStore =>
  new SharedChatStore(vault.app, () => FOLDER, (path) => vault.paths.ensureFolderExists(path))

const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve()
}

describe('the chats in the vault', () => {
  test('another device reads what one wrote, the last talked in first', async () => {
    const vault = new BotVault()
    const store = storeOf(vault)
    await store.change('one', () => chat())
    await store.change('two', () => chat({ id: 'two', updatedAt: 5, status: 'succeeded' }))

    const elsewhere = storeOf(vault)
    await elsewhere.reload()

    expect(elsewhere.list()).toEqual([chat({ id: 'two', updatedAt: 5, status: 'succeeded' }), chat()])
  })

  test('a file that cannot be read, or is of a later release, is neither shown nor written over', async () => {
    const vault = new BotVault()
    await vault.paths.ensureFolderExists(FOLDER)
    vault.add(`${FOLDER}/one.json`, '{"version":')
    vault.add(`${FOLDER}/two.json`, JSON.stringify({ ...chat({ id: 'two' }), version: 2 }))
    const store = storeOf(vault)
    await store.reload()
    expect(store.list()).toEqual([])

    await store.change('one', () => chat())
    await store.change('two', () => chat({ id: 'two' }))

    expect(vault.text(`${FOLDER}/one.json`)).toBe('{"version":')
    expect(JSON.parse(vault.text(`${FOLDER}/two.json`))).toMatchObject({ version: 2 })
  })

  test('a renamed folder takes its project, task and files along', async () => {
    const vault = new BotVault()
    const store = storeOf(vault)
    await store.change('one', () => chat())

    await store.rename('Docs', 'Papers')
    await store.rename('Projects/Course.md', 'Projects/Lessons.md')

    expect(store.list()).toEqual([chat({ project: 'Projects/Lessons.md', outputs: [{ path: 'Papers/draft.md', at: 2 }] })])
  })
})

describe('what is written of a chat', () => {
  const thread: ChatThread = { id: 'one', host: 'claude', sessionId: 's', name: 'Draft the page', project: 'Projects/Course.md' }

  async function setUp(over: Partial<ChatThread> = {}) {
    const store = storeOf(new BotVault())
    const { chat: conversation, clients } = fakeConversation()
    const recorder = new ChatRecorder(store, conversation, () => ({ ...thread, ...over }), (path) =>
      path.startsWith('/vault/') ? path.slice('/vault/'.length) : null,
    )
    conversation.onChange(() => recorder.look())
    conversation.start({ text: 'Draft it', attachments: [] })
    await settle()
    const edit = (callId: string, path: string, status: 'completed' | 'failed' = 'completed'): void =>
      clients[0].events.onUpdate({
        sessionUpdate: 'tool_call',
        toolCallId: callId,
        title: `Write ${path}`,
        kind: 'edit',
        status,
        content: [{ type: 'diff', path, newText: 'x' }],
      })
    return { store, conversation, client: clients[0], edit }
  }

  test('its files in the vault that were written, each once, and how the reply ended', async () => {
    const { store, client, edit } = await setUp()
    expect(store.list()[0]).toMatchObject({ id: 'one', project: 'Projects/Course.md', outputs: [] })
    expect(store.list()[0].status).toBeUndefined()

    edit('1', '/vault/Docs/a.md')
    edit('2', '/elsewhere/b.md')
    edit('3', '/vault/Docs/c.md', 'failed')
    edit('4', '/vault/Docs/a.md')
    client.finish()
    await settle()

    expect(store.list()[0].status).toBe('succeeded')
    expect(store.list()[0].outputs.map(({ path }) => path)).toEqual(['Docs/a.md'])
  })

  test.each([
    ['stopped', (client: { cancelTurn(): void }) => client.cancelTurn()],
    ['failed', (client: { die(): void }) => client.die()],
  ] as const)('a reply that was %s says so', async (status, end) => {
    const { store, client } = await setUp()

    end(client)
    await settle()

    expect(store.list()[0].status).toBe(status)
  })

  test('nothing of a chat without a project, or with a Bot', async () => {
    expect((await setUp({ project: undefined })).store.list()).toEqual([])
    expect((await setUp({ bot: 'TaskChute/AI/Bots/Bot 1' })).store.list()).toEqual([])
  })
})
