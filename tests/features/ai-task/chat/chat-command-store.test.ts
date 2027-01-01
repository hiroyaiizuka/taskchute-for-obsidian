import { ChatCommandStore } from '@/features/ai-task/chat/ChatCommandStore'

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
