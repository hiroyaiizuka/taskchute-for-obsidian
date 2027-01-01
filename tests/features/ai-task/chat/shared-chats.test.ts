import { ChatRecorder } from '@/features/ai-task/chat/chatRecorder'
import type { ChatConversation } from '@/features/ai-task/chat/ChatConversation'
import type { ChatThread } from '@/features/ai-task/chat/ChatThreadStore'
import { SharedChatStore, type SharedChat } from '@/features/ai-task/chat/SharedChatStore'
import { vaultPathOf } from '@/features/ai-task/ui/chat/vaultLink'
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
  test('reload never reads chats from the marks subtree', async () => {
    const vault = new BotVault()
    const store = storeOf(vault)
    const read = jest.spyOn(vault.app.vault, 'read')
    const add = (path: string, id: string) => vault.add(`${FOLDER}/${path}.json`, JSON.stringify({ version: 1, ...chat({ id }) }))
    add('marks/one', 'hidden')
    add('marks', 'marks')
    add('marks-old/two', 'two')
    add('archive/marks/three', 'three')

    await store.reload()
    expect(store.list().map(({ id }) => id).sort()).toEqual(['marks', 'three', 'two'])
    expect(read).toHaveBeenCalledTimes(3)

    read.mockClear()
    add('marks/nested/four', 'four')
    await store.reload()
    expect(read).not.toHaveBeenCalled()
  })

  test('watch ignores marks changes and follows the current chat folder', async () => {
    const vault = new BotVault()
    let folder = FOLDER
    const store = new SharedChatStore(vault.app, () => folder, (path) => vault.paths.ensureFolderExists(path))
    const reload = jest.spyOn(store, 'reload')
    jest.useFakeTimers()
    const stop = store.watch()
    try {
      await jest.runOnlyPendingTimersAsync()
      expect(reload).toHaveBeenCalledTimes(1)
      reload.mockClear()

      const mark = vault.add(`${folder}/marks/one.json`, '{}')
      vault.write(mark.path, '{"pinnedAt":1}')
      await vault.app.fileManager.trashFile(mark)
      const marks = vault.app.vault.getAbstractFileByPath(`${folder}/marks`)
      if (!marks) throw new Error('Missing marks folder')
      await vault.app.fileManager.trashFile(marks)
      await jest.runOnlyPendingTimersAsync()
      expect(reload).not.toHaveBeenCalled()

      folder = 'Elsewhere/AI/Chats'
      vault.add(`${FOLDER}/one.json`, '{}')
      vault.add(`${folder}/marks/nested/two.json`, '{}')
      await jest.runOnlyPendingTimersAsync()
      expect(reload).not.toHaveBeenCalled()

      vault.add(`${folder}/marks.json`, JSON.stringify({ version: 1, ...chat({ id: 'marks' }) }))
      await jest.runOnlyPendingTimersAsync()
      expect(store.list()).toEqual([chat({ id: 'marks' })])
    } finally {
      stop()
      jest.useRealTimers()
    }
  })

  test('another device reads what one wrote, the last talked in first', async () => {
    const vault = new BotVault()
    const store = storeOf(vault)
    await store.change('one', () => chat())
    expect(JSON.parse(vault.text(`${FOLDER}/one.json`))).toEqual({ version: 1, ...chat() })
    await store.change('two', () => chat({ id: 'two', updatedAt: 5, status: 'succeeded' }))

    const elsewhere = storeOf(vault)
    await elsewhere.reload()

    expect(elsewhere.list()).toEqual([chat({ id: 'two', updatedAt: 5, status: 'succeeded' }), chat()])
  })

  test('a file that cannot be read, or is of a later release, is neither shown nor written over', async () => {
    const vault = new BotVault()
    await vault.paths.ensureFolderExists(FOLDER)
    vault.add(`${FOLDER}/one.json`, '{"version":')
    vault.add(`${FOLDER}/two.json`, JSON.stringify({ ...chat({ id: 'two' }), version: 3 }))
    const store = storeOf(vault)
    await store.reload()
    expect(store.list()).toEqual([])

    await store.change('one', () => chat())
    await store.change('two', () => chat({ id: 'two' }))

    expect(vault.text(`${FOLDER}/one.json`)).toBe('{"version":')
    expect(JSON.parse(vault.text(`${FOLDER}/two.json`))).toMatchObject({ version: 3 })
  })

  test.each([
    [1, 'future'], [1, null], [1, 1], [1, 'coordinator'], [1, 'asked'],
    [2, undefined], [2, 'future'], [2, null], [2, 1], [3, 'asked'],
  ] as const)('does not read or replace version %i with role %p', async (version, role) => {
    const vault = new BotVault()
    const store = storeOf(vault)
    await store.change('two', () => chat({ id: 'two' }))
    const original = JSON.stringify({ version, ...chat(), role })
    vault.add(`${FOLDER}/one.json`, original)
    await store.reload()
    expect(store.list()).toEqual([chat({ id: 'two' })])
    await store.change('one', () => chat({ name: 'Replacement' }))
    expect(vault.text(`${FOLDER}/one.json`)).toBe(original)
    await store.rename('Projects', 'Moved')
    expect(vault.text(`${FOLDER}/one.json`)).toBe(original)
    expect(store.list()).toEqual([chat({ id: 'two', project: 'Moved/Course.md' })])
  })

  test('change cannot replace, drop or add a role on an existing chat', async () => {
    const store = storeOf(new BotVault())
    await store.change('one', () => chat({ role: 'asked' }))
    await store.change('two', () => chat({ id: 'two' }))
    await store.change('one', () => chat({ role: 'coordinator' }))
    await store.change('one', () => chat())
    await store.change('two', () => chat({ id: 'two', role: 'asked' }))
    await store.reload()
    expect(store.list()).toEqual([chat({ role: 'asked' }), chat({ id: 'two' })])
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

test('two renames in a row leave every chat at the last name', async () => {
  const store = storeOf(new BotVault())
  for (const id of ['one', 'two', 'three']) await store.change(id, () => chat({ id }))

  await Promise.all([store.rename('Projects/Course.md', 'Projects/B.md'), store.rename('Projects/B.md', 'Projects/C.md')])

  expect(store.list().map(({ project }) => project)).toEqual(['Projects/C.md', 'Projects/C.md', 'Projects/C.md'])
})

test.each([
  ['/vault/a/../b/./c.md', 'b/c.md'],
  ['/vault/../c.md', null],
  ['../c.md', null],
  ['/vault/\u30ab\u3099.md', '\u30ac.md'],
  ['/other/c.md', null],
])('%s is %s in the vault', (path, expected) => {
  expect(vaultPathOf(path, '/vault', false)).toBe(expected)
})

describe('what is written of a chat', () => {
  const thread: ChatThread = { id: 'one', host: 'claude', sessionId: 's', name: 'Draft the page', project: 'Projects/Course.md' }

  async function setUp(over: Partial<ChatThread> = {}, store = storeOf(new BotVault())) {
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

  test.each(['coordinator', 'asked'] as const)('shares only the %s role in addition to ordinary metadata', async (role) => {
    const vault = new BotVault()
    const { store, client } = await setUp({ role, startedAt: 1, passed: [{ kind: 'memory', path: 'private.md' }] }, storeOf(vault))
    const initial = {
      id: 'one', host: 'claude', name: thread.name, startedAt: 1, updatedAt: expect.any(Number) as number,
      project: thread.project, role, outputs: [],
    }
    expect(JSON.parse(vault.text(`${FOLDER}/one.json`))).toEqual({ version: 2, ...initial })
    client.finish()
    await settle()
    await store.rename('Projects', 'Moved')
    const expected = { ...initial, project: 'Moved/Course.md', status: 'succeeded' }
    expect(JSON.parse(vault.text(`${FOLDER}/one.json`))).toEqual({ version: 2, ...expected })
    const elsewhere = storeOf(vault)
    await elsewhere.reload()
    expect(elsewhere.list()).toEqual([expected])
  })

  test.each([
    ['asked', 'coordinator'], [undefined, 'asked'], ['coordinator', undefined],
  ] as const)('does not mix local role %s into stored role %s', async (local, stored) => {
    const vault = new BotVault()
    const store = storeOf(vault)
    await store.change('one', () => chat({ role: stored }))
    const original = vault.text(`${FOLDER}/one.json`)
    const { client } = await setUp({ role: local }, store)
    client.finish()
    await settle()
    expect(vault.text(`${FOLDER}/one.json`)).toBe(original)
  })

  test('its files in the vault that were written, each once, and how the reply ended', async () => {
    const { store, client, edit } = await setUp()
    expect(store.list()[0]).toMatchObject({ id: 'one', project: 'Projects/Course.md', outputs: [] })
    expect(store.list()[0]).not.toHaveProperty('role')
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

  test('the history told again after a sign-in is not written as new', async () => {
    const store = storeOf(new BotVault())
    const tool = { kind: 'tool', id: 1, callId: '1', title: '', toolKind: 'edit', status: 'completed', content: [{ type: 'diff', path: '/vault/a.md', newText: '' }] }
    const conversation = { phase: { kind: 'signIn' }, items: [] as unknown[] }
    const recorder = new ChatRecorder(store, conversation as unknown as ChatConversation, () => thread, (path) => path)
    recorder.look()
    conversation.items = [tool]
    recorder.look()
    conversation.phase = { kind: 'idle' }
    recorder.look()
    conversation.phase = { kind: 'working' }
    recorder.look()
    await settle()

    expect(store.list()[0].outputs).toEqual([])
  })

  test('nothing of a chat without a project, or with a Bot', async () => {
    expect((await setUp({ project: undefined })).store.list()).toEqual([])
    expect((await setUp({ bot: 'TaskChute/AI/Bots/Bot 1' })).store.list()).toEqual([])
  })

  const publish = (client: Awaited<ReturnType<typeof setUp>>['client'], callId: string, input: object): void =>
    client.events.onUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: callId,
      title: 'Artifact',
      status: 'completed',
      rawInput: input,
      content: [{ type: 'content', content: { type: 'text', text: 'Published at https://claude.ai/code/artifact/Ab-1 (version 2)' } }],
      _meta: { claudeCode: { toolName: 'Artifact' } },
    })

  test('a page on claude.ai once, with the title it was given first', async () => {
    const { store, client } = await setUp()
    publish(client, '1', { title: 'Prices' })
    await settle()
    publish(client, '2', {})
    await settle()
    expect(store.list()[0].artifacts).toEqual([{ url: 'https://claude.ai/code/artifact/Ab-1', title: 'Prices', at: expect.any(Number) as number }])
  })

  test('the title stays when the page is changed from its file', async () => {
    const { store, client } = await setUp()
    publish(client, '1', { file_path: '/tmp/test.html', title: 'Prices' })
    publish(client, '2', { file_path: '/tmp/test.html', edits: [] })
    await settle()
    publish(client, '3', { file_path: '/tmp/test.html', edits: [] })
    await settle()
    expect(store.list()[0].artifacts).toMatchObject([{ title: 'Prices' }])
  })

  test('a chat with a Bot is kept once it made something, with the Bot instead of a project', async () => {
    const { store, edit } = await setUp({ project: undefined, bot: 'TaskChute/Bots/Manager' })
    expect(store.list()).toEqual([])
    edit('1', '/vault/Docs/a.md')
    await settle()
    expect(store.list()[0]).toMatchObject({ bot: 'TaskChute/Bots/Manager', outputs: [{ path: 'Docs/a.md' }] })
    expect(store.list()[0].project).toBeUndefined()
    await store.rename('TaskChute/Bots/Manager', 'TaskChute/Bots/Boss')
    expect(store.list()[0].bot).toBe('TaskChute/Bots/Boss')
    await store.reload()
    expect(store.list()[0].bot).toBe('TaskChute/Bots/Boss')
  })
})

test('a synced file does not bring a link to anywhere else', async () => {
  const vault = new BotVault()
  await vault.paths.ensureFolderExists(FOLDER)
  const artifacts = [
    { url: 'https://claude.ai/artifact/a', title: 'A', at: 1 },
    { url: 'https://example.com/artifact/b', title: 'B', at: 1 },
  ]
  vault.add(`${FOLDER}/one.json`, JSON.stringify({ version: 1, ...chat(), artifacts }))
  const store = storeOf(vault)
  await store.reload()
  expect(store.list()[0].artifacts).toEqual([artifacts[0]])
})
