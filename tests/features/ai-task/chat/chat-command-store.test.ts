import { ChatCommandStore } from '@/features/ai-task/chat/ChatCommandStore'
import { fakeConversation } from './fakeAcpClient'

const scope = { host: 'claude', cwd: '/example', sessionId: 'one' } as const
const command = { name: 'review', description: 'Review', input: { hint: 'branch' } }

test('remembers only the visible fields in the same conversation, folder, AI and vault', () => {
  const data = new Map<string, unknown>()
  const storage = { loadLocalStorage: (key: string) => data.get(key), saveLocalStorage: (key: string, value: unknown) => data.set(key, value) }
  const store = new ChatCommandStore(storage)
  store.save(scope, [{ ...command, _meta: { path: 'private' }, input: { ...command.input, _meta: { path: 'private' } } }])
  expect(JSON.stringify([...data])).not.toContain('private')
  expect(new ChatCommandStore(storage).read(scope)).toEqual([command])
  expect(store.read({ ...scope, host: 'codex' })).toBeUndefined()
  expect(store.read({ ...scope, cwd: '/other' })).toBeUndefined()
  expect(store.read({ ...scope, sessionId: 'two' })).toBeUndefined()
  expect(store.read({ ...scope, sessionId: undefined })).toBeUndefined()
  expect(new ChatCommandStore({ ...storage, loadLocalStorage: () => null }).read(scope)).toBeUndefined()
  store.save(scope, [])
  expect(store.read(scope)).toBeUndefined()
})

test('missing identity or unreadable storage leaves no candidates and does not replace the stored value', () => {
  const saveLocalStorage = jest.fn()
  for (const loadLocalStorage of [() => 'invalid', () => { throw Error('unavailable') }]) {
    const store = new ChatCommandStore({ loadLocalStorage, saveLocalStorage })
    store.save(scope, [command])
    expect(store.read(scope)).toBeUndefined()
  }
  const store = new ChatCommandStore({ loadLocalStorage: () => null, saveLocalStorage })
  store.save({ ...scope, cwd: '' }, [command])
  store.save({ ...scope, sessionId: undefined }, [command])
  expect(saveLocalStorage).not.toHaveBeenCalled()
})

test('a notification during newSession is saved under the assigned ID and replaced only by the current connection', async () => {
  let data: unknown
  const storage = { loadLocalStorage: () => data, saveLocalStorage: (_key: string, value: unknown) => { data = value } }
  const commandStore = new ChatCommandStore(storage)
  const flush = () => new Promise(resolve => setTimeout(resolve, 0))
  const { chat, clients } = fakeConversation({
    commandStore, setUp: client => {
      client.newSession = async () => {
        client.events.onUpdate({ sessionUpdate: 'available_commands_update', availableCommands: [command] })
        return 'assigned'
      }
    },
  })
  chat.start()
  await flush()
  expect(chat.commandList({ kind: 'connected' })).toEqual({ source: 'live', commands: [command] })
  const connection = { kind: 'disconnected', connect: jest.fn() } as const
  const loaded = (sessionId: string, cwd = '/vault', host: 'claude' | 'cursor' = 'claude') =>
    fakeConversation({ commandStore: new ChatCommandStore(storage), host, cwd, sessionId }).chat.commandList(connection)
  expect(loaded('assigned')).toEqual({ source: 'saved', commands: [command], connection })
  for (const list of [loaded('other'), loaded('assigned', '/elsewhere'), loaded('assigned', '/vault', 'cursor')]) {
    expect(list).toEqual({ source: 'unknown', commands: [], connection })
  }
  clients[0].die()
  expect(chat.commandList(connection).source).toBe('saved')
  chat.retryConnection()
  await flush()
  clients[1].events.onUpdate({ sessionUpdate: 'available_commands_update', availableCommands: [] })
  clients[0].events.onUpdate({ sessionUpdate: 'available_commands_update', availableCommands: [command] })
  expect(chat.commandList({ kind: 'connected' })).toEqual({ source: 'live', commands: [] })
  expect(loaded('assigned').source).toBe('unknown')
})
