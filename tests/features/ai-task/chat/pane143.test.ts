import { ChatThreadStore } from '@/features/ai-task/chat/ChatThreadStore'
import { Device } from '../aiRunTurnsHarness'

test('only a fresh selection in the surviving registered pane can replace a retired pane', async () => {
  jest.useFakeTimers()
  const device = new Device()
  device.mode = 'chat'
  const { manager, deps } = device.openWindow()
  try {
    const threads = deps.chatThreads = new ChatThreadStore(device.storage())
    const host = 'claude'
    const record = await manager.startAgentSession({ host, name: '', cwd: '/vault', prompt: '' })
    const conversation = manager.getConversation(record.id)!
    conversation.send({ text: 'first', attachments: [] })
    await jest.advanceTimersByTimeAsync(500)
    const sessionId = record.sessionId!
    const origin = threads.find(host, sessionId)!
    const leaves: {view: object}[] = []
    Object.assign(deps.app, {workspace: {getLeavesOfType: () => leaves}})
    function register() {
      const tab = { kind: 'chat', id: record.id, runId: record.id, record, conversation, host, sessionId, origin }
      const view = {host: {app: deps.app, manager: () => manager}, chatTab: tab, paneTabs: [tab]}
      leaves.push({view})
      const surface = manager.registerDraftSurface(view, () => view.chatTab)!
      return {tab, view, surface, select: () => surface.select(tab, record)}
    }
    const first = register()
    const old = first.select()!
    expect(manager.draftGrant(first.tab, old)).toBeDefined()
    first.surface.release()
    const second = register()
    const newer = second.select()!
    expect(manager.draftGrant(second.tab, newer)).toBeDefined()
    expect(first.select()).toBeUndefined()
    second.surface.release()
    expect(first.select()).toBeUndefined()
    second.surface.dispose()
    leaves.pop()
    expect(second.select()).toBeUndefined()
    expect(manager.draftGrant(first.tab, old)).toBeUndefined()
    expect(manager.draftGrant(second.tab, newer)).toBeUndefined()
    first.view.paneTabs = []
    expect(first.select()).toBeUndefined()
    first.view.paneTabs = [first.tab]
    const fresh = first.select()!
    expect(manager.draftGrant(first.tab, fresh)).toBeDefined()
    expect(manager.draftGrant(first.tab, old)).toBeUndefined()
    expect(manager.draftGrant(second.tab, newer)).toBeUndefined()
  } finally {
    manager.dispose()
    jest.clearAllTimers()
    jest.useRealTimers()
  }
})
