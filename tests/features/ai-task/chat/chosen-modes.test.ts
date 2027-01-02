import { CHOSEN_MODES_STORAGE_KEY as KEY, ChosenModes } from '@/features/ai-task/chat/ChosenModes'

const NOW = 1_000_000

function device(stored?: unknown) {
  const kept = new Map<string, unknown>(stored === undefined ? [] : [[KEY, stored]])
  const openWindow = () => new ChosenModes({
    loadLocalStorage: (key: string) => (kept.has(key) ? JSON.parse(JSON.stringify(kept.get(key))) as unknown : null),
    saveLocalStorage: (key: string, value: unknown) => void kept.set(key, JSON.parse(JSON.stringify(value))),
  })
  const chats = () => (kept.get(KEY) as { chats: Record<string, { mode: string; at: number }> } | undefined)?.chats ?? {}
  return { openWindow, chats, kept }
}

beforeEach(() => {
  jest.useFakeTimers()
  jest.setSystemTime(NOW)
})

describe('which of the last message and the last choice a chat goes on in', () => {
  test.each<[string, string, { mode?: string; at?: number } | undefined, string]>([
    ['chosen after the message', 'default', { mode: 'auto', at: NOW - 60_000 }, 'default'],
    ['a wider one chosen after the message', 'auto', { mode: 'default', at: NOW - 60_000 }, 'auto'],
    ['sent after the choice', 'default', { mode: 'auto', at: NOW + 60_000 }, 'auto'],
    ['a narrower message after the choice', 'bypassPermissions', { mode: 'default', at: NOW + 60_000 }, 'default'],
    ['sent and chosen at once: the narrower choice', 'default', { mode: 'auto', at: NOW + 300 }, 'default'],
    ['sent and chosen at once: the narrower message', 'auto', { mode: 'default', at: NOW - 300 }, 'default'],
    ['chosen and sent at once', 'auto', { mode: 'auto', at: NOW + 300 }, 'auto'],
    ['a message without a time', 'auto', { mode: 'default' }, 'default'],
    ['nothing was said', 'auto', undefined, 'auto'],
    ['the record cannot be read', 'auto', {}, 'default'],
    ['the last message does not say, long before the choice', 'auto', { at: NOW - 60_000 }, 'auto'],
  ])('%s', (_name, chosen, last, expected) => {
    const modes = device().openWindow()
    modes.choose('claude', 'a', chosen)
    jest.setSystemTime(NOW + 120_000)
    expect(modes.modeAfter('claude', 'a', last, 'default')).toBe(expected)
  })

  test('the clock was put back since the choice: the narrower one', () => {
    const modes = device().openWindow()
    modes.choose('claude', 'a', 'auto')
    jest.setSystemTime(NOW - 120_000)
    expect(modes.modeAfter('claude', 'a', { mode: 'default', at: NOW - 130_000 }, 'default')).toBe('default')
  })

  test('without a choice, and for another chat, it is the one of the record', () => {
    const modes = device().openWindow()
    modes.choose('claude', 'a', 'default')
    expect(modes.modeAfter('claude', 'b', { mode: 'auto', at: 1 }, 'default')).toBe('auto')
    expect(modes.modeAfter('codex', 'a', undefined, 'workspace-write')).toBeUndefined()
  })
})

describe('what cannot be read', () => {
  test.each<[string, unknown]>([
    ['all of it', 'broken'], ['without chats', { version: 2 }], ['one chat', { chats: { 'claude:a': 'auto' } }],
    ['a permission that is not known', { chats: { 'claude:a': { mode: 'everything', at: 1 } } }], ['no time', { chats: { 'claude:a': { mode: 'auto' } } }],
  ])('makes no chat wider: %s', (_name, stored) => {
    const modes = device(stored).openWindow()
    expect(modes.modeAfter('claude', 'a', { mode: 'auto', at: 1 }, 'default')).toBe('default')
    expect(modes.modeAfter('claude', 'a', { mode: 'default', at: 1 }, 'auto')).toBe('default')
  })

  test('is left as it is', () => {
    const { openWindow, kept } = device('broken')
    openWindow().choose('claude', 'a', 'default')
    expect(kept.get(KEY)).toBe('broken')
  })

  test('a storage that fails is no reason to fail', () => {
    const fail = () => { throw new Error('Full') }
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    new ChosenModes({ loadLocalStorage: () => null, saveLocalStorage: fail }).choose('claude', 'a', 'auto')
    expect(new ChosenModes({ loadLocalStorage: fail }).modeAfter('claude', 'a', { mode: 'auto', at: 1 }, 'default')).toBe('default')
    warn.mockRestore()
  })
})

describe('what is kept', () => {
  test('every window has the same one, and hears of a choice made since in another', async () => {
    const { openWindow, chats } = device()
    const [one, other] = [openWindow(), openWindow()]
    one.choose('claude', 'a', 'auto')
    const recheck = one.recheckOf('claude', 'a')
    expect(await recheck()).toBeUndefined()
    jest.setSystemTime(NOW + 1)
    other.choose('claude', 'a', 'default')
    expect(await recheck()).toMatchObject({ value: 'default' })
    expect(one.modeAfter('claude', 'a', undefined, 'auto')).toBe('default')
    expect(chats()).toEqual({ 'claude:a': { mode: 'default', at: NOW + 1 } })
  })

  test.each(['', 'unknown'])('nothing without a name, nor what was chosen before it: %p', (mode) => {
    const { openWindow, chats } = device()
    openWindow().choose('claude', 'a', 'auto')
    openWindow().choose('claude', 'a', mode)
    openWindow().choose('cursor', 'a', mode)
    expect(chats()).toEqual({})
  })

  test('not once a message was sent since, nor of a chat that is gone', () => {
    const { openWindow, chats } = device()
    const modes = openWindow()
    for (const id of ['a', 'b', 'c']) modes.choose('claude', id, 'auto')
    modes.modeAfter('claude', 'a', { mode: 'auto', at: NOW + 60_000 }, 'default')
    modes.forget('claude', 'b')
    expect(Object.keys(chats())).toEqual(['claude:c'])
  })

  test('only of the chats last chosen in', () => {
    const { openWindow, chats } = device({ chats: Object.fromEntries(Array.from({ length: 1000 }, (_, id) => [`claude:${id}x`, { mode: 'auto', at: 1 }])) })
    openWindow().choose('claude', '0x', 'default')
    openWindow().choose('claude', 'new', 'default')
    expect(Object.keys(chats())).toHaveLength(1000)
    expect(chats()).not.toHaveProperty('claude:1x')
    expect(chats()).toHaveProperty('claude:0x')
  })
})
