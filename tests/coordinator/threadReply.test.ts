import type { WorkspaceLeaf } from 'obsidian'
import { ChatView } from '@/features/ai-task/ui/chat/ChatView'
import { World } from '@tests/features/ai-task/chatTabs/chatTabsWorld'

jest.mock('obsidian', () =>
  jest.requireActual<typeof import('@tests/features/ai-task/chatTabs/fakeObsidian')>('@tests/features/ai-task/chatTabs/fakeObsidian')
    .fakeObsidian(jest.requireActual('obsidian')),
)

let w: World
let views: ChatView[]
beforeEach(() => {
  jest.useFakeTimers()
  w = new World()
  views = []
  w.canRead = true
})

afterEach(async () => {
  for (const view of views) await view.onClose()
  while (w.panes.length) w.closePane()
  w.turnOff()
  document.body.empty()
  jest.useRealTimers()
})

async function openThread() {
  const host = w['host']()
  const leaf = { app: host.app } as unknown as WorkspaceLeaf
  const view = new ChatView(leaf, host, undefined, {
    id: 'old-run', project: w.manager!.getChatThreads()!.find('claude', 'past-b')!.project!, permission: jest.fn(),
  })
  views.push(view)
  document.body.append(view.containerEl)
  await view.onOpen()
  await w.pass(300)
  return view
}

function type(view: ChatView, text: string) {
  const box = view.contentEl.querySelector('textarea')!
  box.value = text
  box.dispatchEvent(new Event('input'))
  return box
}

test('opening one project thread keeps its own draft without starting AI or taking the sidebar draft', async () => {
  w.openPane()
  await w.pass(300)
  await w.pane!.view.openShared('old-run')
  await w.pass(300)
  const side = type(w.pane!.view, 'sidebar')
  const first = await openThread()
  expect(first.contentEl.querySelector('.ai-chat__list, .ai-chat__tabs, .ai-chat__terminals')).toBeNull()
  expect(first.contentEl.textContent).toContain('Question of past-b')
  expect(first.contentEl.querySelector('textarea')?.value).toBe('')
  expect(type(first, 'thread').placeholder).toBe('Reply in thread')
  await views.pop()!.onClose()
  const again = await openThread()
  expect(again.contentEl.querySelector('textarea')?.value).toBe('thread')
  expect(side.value).toBe('sidebar')
  expect(w.processes).toHaveLength(0)
})
