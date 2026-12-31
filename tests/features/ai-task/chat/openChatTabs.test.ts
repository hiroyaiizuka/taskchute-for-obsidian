import { NEW_CHAT, OpenChatTabs } from '@/features/ai-task/chat/openChatTabs'

function storage() {
  const saved = new Map<string, unknown>()
  return {
    loadLocalStorage: (key: string): unknown => saved.get(key) ?? null,
    saveLocalStorage: (key: string, value: unknown): void => void saved.set(key, value),
  }
}

describe('the open chats of a Bot', () => {
  it('starts with a new one, whose place the first chat takes', () => {
    const tabs = new OpenChatTabs(storage(), 'bot-1')
    expect(tabs.isUntouched).toBe(true)
    expect(tabs.ids).toEqual([NEW_CHAT])
    tabs.show('a')
    expect(tabs.ids).toEqual(['a'])
    expect(tabs.active).toBe('a')
  })

  it('goes to the one beside the closed one, and keeps the others where they are', () => {
    const tabs = new OpenChatTabs(storage(), 'bot-1')
    for (const id of ['a', 'b', 'c']) tabs.show(id)
    tabs.show('b')
    tabs.close('b')
    expect([tabs.ids, tabs.active]).toEqual([['a', 'c'], 'c'])
    tabs.close('a')
    expect(tabs.active).toBe('c')
    tabs.close('c')
    expect([tabs.ids, tabs.active]).toEqual([[NEW_CHAT], NEW_CHAT])
  })

  it('is there again later, for each Bot by itself', () => {
    const app = storage()
    const tabs = new OpenChatTabs(app, 'bot-1')
    tabs.show('a')
    tabs.show('b')
    new OpenChatTabs(app, 'bot-2').show('x')
    const again = new OpenChatTabs(app, 'bot-1')
    expect([again.ids, again.active]).toEqual([['a', 'b'], 'b'])
  })
})

it('remembers the sidebar order and last conversation separately from every Bot', () => {
  const app = storage()
  new OpenChatTabs(app, 'right').show('bot')
  new OpenChatTabs(app).remember(['A', 'B'], 'B')
  const right = new OpenChatTabs(app)
  expect([right.ids, right.active]).toEqual([['A', 'B'], 'B'])
  expect(new OpenChatTabs(app, 'right').active).toBe('bot')
  expect(app.loadLocalStorage('taskchute-plus.bot-chat-tabs.v1')).toEqual({ right: { ids: ['bot'], active: 'bot' } })
})

it('only restores a true independent flag on new sidebar inputs', () => {
  const app = storage()
  const ids = ['new:claude:1', 'new:codex:2', 'new:claude:3', 'claude:session']
  const tabs = {
    ids, active: ids[1],
    blanks: {
      [ids[0]]: { project: 'A.md' },
      [ids[1]]: { independent: true },
      [ids[2]]: { independent: 'true' },
      [ids[3]]: { independent: true },
    },
  }
  app.saveLocalStorage('taskchute-plus.right-chat-tabs.v1', tabs)
  app.saveLocalStorage('taskchute-plus.bot-chat-tabs.v1', { bot: tabs })
  const right = new OpenChatTabs(app)
  expect(right.blank(ids[0])).toEqual({ project: 'A.md' })
  expect(ids.map((id) => right.blank(id)?.independent)).toEqual([undefined, true, undefined, undefined])
  expect(new OpenChatTabs(app, 'bot').blank(ids[1])?.independent).toBeUndefined()
})
