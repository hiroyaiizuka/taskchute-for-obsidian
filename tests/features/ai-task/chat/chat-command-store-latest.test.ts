import { ChatCommandStore } from '@/features/ai-task/chat/ChatCommandStore'

function makeStore() {
  let stored: unknown = null
  return new ChatCommandStore({
    loadLocalStorage: () => stored,
    saveLocalStorage: (_key, value) => {
      stored = value
    },
  })
}

describe('ChatCommandStore.readLatest', () => {
  test('returns the newest commands for the matching AI and working folder', () => {
    const store = makeStore()
    expect(store.readLatest({ host: 'claude', cwd: '/vault' })).toBeUndefined()
    expect(store.readLatest({ host: 'claude', cwd: '' })).toBeUndefined()

    const first = [{ name: 'old', description: 'Old skill' }]
    const second = [{ name: 'tidy', description: 'Tidy finished tasks' }]
    const codexList = [{ name: 'review', description: 'Codex review' }]
    const otherFolder = [{ name: 'deploy', description: 'Other folder' }]

    store.save({ host: 'claude', cwd: '/vault', sessionId: 's1' }, first)
    store.save({ host: 'claude', cwd: '/vault', sessionId: 's2' }, second)
    store.save({ host: 'codex', cwd: '/vault', sessionId: 's3' }, codexList)
    store.save({ host: 'claude', cwd: '/other', sessionId: 's4' }, otherFolder)

    expect(store.readLatest({ host: 'claude', cwd: '/vault' })).toEqual(second)
    expect(store.readLatest({ host: 'codex', cwd: '/vault' })).toEqual(codexList)
    expect(store.readLatest({ host: 'claude', cwd: '/missing' })).toBeUndefined()

    const updatedFirst = [{ name: 'refreshed', description: 'Updated first session' }]
    store.save({ host: 'claude', cwd: '/vault', sessionId: 's1' }, updatedFirst)
    expect(store.readLatest({ host: 'claude', cwd: '/vault' })).toEqual(updatedFirst)
  })
})
