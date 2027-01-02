import type { ChatDraft } from '@/features/ai-task/chat/ChatConversation'
import { isBotWord, placeOf, type BotWord, type BotWordState } from '@/features/bot/botWord'
import { BOT_WORDS_LIMIT, BotWords } from '@/features/bot/BotWords'
import { Device } from './botWords/device'

const CHAT = { id: 'chat-1', host: 'claude' } as const
const OTHER = { id: 'chat-2', host: 'codex' } as const
const BOT = { id: 'bot-1', createdAt: '2026-01-05' }
const PICTURE = { kind: 'image', name: 'a.png', mimeType: 'image/png', data: 'PICTURE' } as const
const NOTE = { kind: 'note', path: 'Notes/A.md', name: 'A' } as const
const text = (value: string, ...attachments: ChatDraft['attachments'][number][]): ChatDraft => ({ text: value, attachments })

const wordsOn = (device: Device): BotWords => new BotWords(device)
const stored = (state: BotWordState, more: Partial<BotWord> = {}): BotWord =>
  ({ id: 'w1', rev: 1, writer: 'x', order: 1, chat: CHAT, bot: BOT, text: 'Text', attempt: 0, state, ...more })

const failOnce = (save: Device['saveLocalStorage']): Device['saveLocalStorage'] => {
  let isFirst = true
  return (key, value) => {
    if (isFirst) { isFirst = false; throw new Error('No room') }
    save(key, value)
  }
}

let device: Device
let words: BotWords
beforeEach(() => {
  device = new Device()
  words = wordsOn(device)
})
const states = (of = words) => of.all().map(({ text: value, state }) => [value, state.kind, 'by' in state && state.by !== undefined])

describe('who had it is gone', () => {
  test.each<[BotWordState, BotWordState]>([
    [{ kind: 'draft', by: 'x/1' }, { kind: 'draft' }],
    [{ kind: 'waiting', by: 'x/1' }, { kind: 'waiting' }],
    [{ kind: 'preparing', by: 'x/1', back: { kind: 'draft', by: 'x/2' } }, { kind: 'waiting' }],
    [{ kind: 'handed', by: 'x/1' }, { kind: 'unconfirmed' }],
    [{ kind: 'unconfirmed' }, { kind: 'unconfirmed' }],
    [{ kind: 'done' }, { kind: 'done' }],
  ])('after another start %j is %j', (before, after) => {
    device.put(stored(before))
    expect(words.find('w1')?.state).toEqual(after)
  })

  test('in the same start as well, and not before it leaves', () => {
    const [input, run] = [words.enter(), words.enter()]
    words.send(words.write(input, CHAT, text('First'), BOT)!, run)
    words.write(input, CHAT, text('Second'), BOT)
    expect(states()).toEqual([['First', 'waiting', true], ['Second', 'draft', true]])
    words.leave(run)
    words.leave(input)
    expect(states()).toEqual([['First', 'waiting', false], ['Second', 'draft', false]])
  })
})

test('its AI was at work on it when Obsidian was gone: it is not offered, and this device lets go of it', () => {
  words = wordsOn(device)
  const run = words.enter()
  const id = words.write(words.enter(), CHAT, text('Sent'), BOT)!
  expect(words.send(id, run) && words.prepare(id, run) && words.hand(id, run)).toBe(true)
  words.answered(id, true)
  expect(words.find(id)?.state).toEqual({ kind: 'handed', by: run, isAnswered: true })
  const next = wordsOn(device)
  expect(next.all()).toEqual([])
  next.tidy()
  expect(device.words).toEqual([])
})

describe('where it is shown', () => {
  test.each<[BotWordState, string, string]>([
    [{ kind: 'draft', by: 'x/1' }, 'input', 'input'],
    [{ kind: 'draft' }, 'queue', 'unsent'],
    [{ kind: 'waiting', by: 'x/1' }, 'queue', 'unsent'],
    [{ kind: 'waiting' }, 'queue', 'unsent'],
    [{ kind: 'preparing', by: 'x/1', back: { kind: 'waiting' } }, 'queue', 'unsent'],
    [{ kind: 'handed', by: 'x/1' }, 'chat', 'chat'],
    [{ kind: 'unconfirmed' }, 'queue', 'unsent'],
    [{ kind: 'done' }, 'nowhere', 'nowhere'],
  ])('%j: %s, and %s while its chat has no tab', (state, open, closed) => {
    expect([placeOf(stored(state), (id) => id === CHAT.id).at, placeOf(stored(state), () => false).at]).toEqual([open, closed])
  })
})

describe('on its way to the AI', () => {
  test('it is on this device before the AI is given it, and no more once the AI says it has it', () => {
    const [input, run] = [words.enter(), words.enter()]
    const id = words.write(input, CHAT, text('Hello', NOTE), BOT)!
    expect([words.send(id, run), words.prepare(id, run), words.hand(id, run)]).toEqual([true, true, true])
    expect(device.words).toEqual([expect.objectContaining({ id, text: 'Hello', notes: [NOTE], bot: BOT, attempt: 1, state: { kind: 'handed', by: run } })])
    expect(words.received(id)).toBe(true)
    expect(device.value).toBeUndefined()
  })

  test('of two that ask for one message only the first gets it', () => {
    const [run, other] = [words.enter(), words.enter()]
    const id = words.write(words.enter(), CHAT, text('Once'), BOT)!
    words.send(id)
    expect([words.prepare(id, run), words.prepare(id, other), words.hand(id, other), words.hand(id, run), words.hand(id, run), words.prepare(id, run)])
      .toEqual([true, false, false, true, false, false])
  })

  test('■ while it is prepared: it waits for the person, and is not handed over', () => {
    const run = words.enter()
    const id = words.write(words.enter(), CHAT, text('Stopped'), BOT)!
    words.prepare(id, run)
    words.notTaken(id)
    expect(words.hand(id, run)).toBe(false)
    expect(states()).toEqual([['Stopped', 'waiting', false]])
  })

  test('nobody knows whether it arrived: only after the person said so it goes again', () => {
    const run = words.enter()
    const id = words.write(words.enter(), CHAT, text('Lost?'), BOT)!
    words.prepare(id, run)
    words.hand(id, run)
    words.unsure(id)
    expect([words.prepare(id, run), words.edit(id, words.enter())]).toEqual([false, undefined])
    expect([words.prepare(id, run, true), words.hand(id, run)]).toEqual([true, true])
    expect(words.find(id)?.attempt).toBe(2)
  })

  test('asked for again, it is not said to be unsent when it does not get to the AI this time', () => {
    const [run, next] = [words.enter(), words.enter()]
    const id = words.write(words.enter(), CHAT, text('Lost?'), BOT)!
    words.prepare(id, run)
    words.hand(id, run)
    words.unsure(id)
    words.prepare(id, run, true)
    words.notTaken(id)
    expect(states()).toEqual([['Lost?', 'unconfirmed', false]])
    words.prepare(id, next, true)
    words.leave(next)
    expect(states()).toEqual([['Lost?', 'unconfirmed', false]])
    words.prepare(id, run, true)
    device.fail = 'write'
    expect(words.hand(id, run)).toBe(false)
    expect(states()).toEqual([['Lost?', 'unconfirmed', false]])
  })

  test.each(['write', 'silent', 'read back'] as const)('this device does not take that it was handed over (%s): it is not, and is where it was', (fail) => {
    const [input, run] = [words.enter(), words.enter()]
    words.send(words.write(input, CHAT, text('Behind'), BOT)!, run)
    const id = words.write(input, CHAT, text('Typed'), BOT)!
    words.prepare(id, run)
    device.fail = fail
    expect(words.hand(id, run)).toBe(false)
    expect(states()).toEqual([['Behind', 'waiting', false], ['Typed', 'draft', true]])
    expect(placeOf(words.find(id)!, () => true)).toEqual({ at: 'input', by: input })
    device.fail = 'no'
    expect([words.save(), words.isSaved]).toEqual([true, true])
    expect(states(wordsOn(device))).toEqual([['Behind', 'waiting', false], ['Typed', 'draft', false]])
  })

  test('the same, while the next one is written already: that is not written over', () => {
    const [input, run] = [words.enter(), words.enter()]
    const id = words.write(input, CHAT, text('Typed'), BOT)!
    words.prepare(id, run)
    words.write(input, CHAT, text('Next'), BOT)
    device.fail = 'write'
    words.hand(id, run)
    expect(states()).toEqual([['Typed', 'waiting', false], ['Next', 'draft', true]])
  })

  test('one that waited still waits when it cannot be handed over', () => {
    const run = words.enter()
    const id = words.write(words.enter(), CHAT, text('Waits'), BOT)!
    words.send(id, run)
    words.prepare(id, run)
    device.fail = 'write'
    expect(words.hand(id, run)).toBe(false)
    expect(states()).toEqual([['Waits', 'waiting', false]])
  })
})

test('the input is one of another chat when the message it was sending cannot be handed over: it does not come back to it', () => {
  const [input, run] = [words.enter(), words.enter()]
  const id = words.write(input, CHAT, text('For the first chat'), BOT)!
  words.prepare(id, run)
  words.moveInput(input, OTHER)
  device.fail = 'write'
  expect(words.hand(id, run)).toBe(false)
  expect([words.find(id)?.chat, words.find(id)?.state]).toEqual([CHAT, { kind: 'waiting' }])
})

describe('its pictures', () => {
  const sent = (of: BotWords, id: string) => {
    const run = of.enter()
    return of.prepare(id, run) && of.hand(id, run)
  }

  test('are there again with the word as long as Obsidian is open', () => {
    const input = words.enter()
    const id = words.write(input, CHAT, text('Look', PICTURE), BOT)!
    words.leave(input)
    expect(words.draftOf(words.find(words.adopt(CHAT.id, words.enter())!)!)).toEqual(text('Look', PICTURE))
    expect(device.value).not.toContain('PICTURE')
    expect(sent(words, id)).toBe(true)
  })

  test.each<[string, number | 'unknown']>([['two', 2], ['some', 'unknown']])('%s are gone: it goes only as the person chose', (_what, images) => {
    for (const choose of ['nothing', 'go without', 'attach', 'write'] as const) {
      device.put(stored({ kind: 'waiting' }, { images }))
      const after = wordsOn(device)
      expect([after.lacksPictures(after.find('w1')!), after.draftOf(after.find('w1')!).hadImages]).toEqual([true, true])
      expect([sent(after, 'w1'), after.find('w1')?.state]).toEqual([false, { kind: 'waiting' }])
      const input = after.enter()
      if (choose === 'go without') after.goWithoutPictures('w1')
      if (choose === 'attach' || choose === 'write') after.edit('w1', input)
      if (choose === 'attach') after.write(input, CHAT, text('Text', PICTURE, PICTURE), BOT)
      if (choose === 'write') after.write(input, CHAT, text('Text, changed'), BOT)
      expect([choose, sent(after, 'w1')]).toEqual([choose, choose === 'go without' || choose === 'attach'])
    }
  })

  test('the choice is for the text it was made for', () => {
    device.put(stored({ kind: 'waiting' }, { images: 1 }))
    words.goWithoutPictures('w1')
    words.edit('w1', words.enter())
    expect(sent(words, 'w1')).toBe(false)
  })

  test('one that was lost is still missed when it is joined with one that is there', () => {
    device.put(stored({ kind: 'draft' }, { images: 1 }))
    const input = words.enter()
    words.write(input, CHAT, text('Here', PICTURE), BOT)
    const id = words.adopt(CHAT.id, input)!
    expect([words.find(id)?.text, words.find(id)?.images, words.lacksPictures(words.find(id)!)]).toEqual(['Here\nText', 2, true])
    expect([words.send(id), sent(words, id)]).toEqual([false, false])
  })
})

test.each(['write', 'read back'] as const)('two are one now, and this device takes only what comes after that (%s): no text is there twice or gone', (fail) => {
  const [input, other] = [words.enter(), words.enter()]
  words.send(words.write(input, CHAT, text('Waits'), BOT)!)
  words.write(input, CHAT, text('Written'), BOT)
  device.fail = fail
  const id = words.edit(words.all()[0].id, input)!
  device.fail = 'no'
  device.saveLocalStorage = failOnce(device.saveLocalStorage)
  words.write(other, OTHER, text('Later'), BOT)
  expect(wordsOn(device).all().flatMap((word) => word.text.split('\n')).sort()).toEqual(['Later', 'Waits', 'Written'])
  expect([words.save(), words.find(id)?.text, device.words.map((word) => word.text)]).toEqual([true, 'Waits\nWritten', ['Waits\nWritten', 'Later']])
})

describe('what this device has', () => {
  test('an entry of another shape stays as it is, and the others can be used', () => {
    const strange = [{ id: 'w0', state: { kind: 'later' } }, 'text', null, { ...stored({ kind: 'waiting' }), rev: 0 }]
    device.put(strange[0], stored({ kind: 'waiting' }), ...strange.slice(1))
    words.edit('w1', words.enter())
    words.write(words.enter(), OTHER, text('New'), BOT)
    expect(words.all().map((word) => word.text)).toEqual(['Text', 'New'])
    words.remove(words.all()[1].id)
    expect(device.words.filter((word) => !isBotWord(word))).toEqual(strange)
  })

  test('what a later release added to a word stays with it', () => {
    device.put({ ...stored({ kind: 'waiting' }), later: 1 })
    words.edit('w1', words.enter())
    expect(device.words).toEqual([expect.objectContaining({ later: 1, rev: 2 })])
  })

  test.each([['of a later release', { version: 2, words: [] }], ['not what it should be', 'broken']])('all of it is %s: nothing is written over it', (_what, value) => {
    device.value = JSON.stringify(value)
    const id = words.write(words.enter(), CHAT, text('Kept in memory'), BOT)!
    expect([words.isSaved, words.prepare(id, words.enter()), words.find(id)?.text]).toEqual([false, false, 'Kept in memory'])
    expect(JSON.parse(device.value)).toEqual(value)
    device.value = undefined
    expect(words.save()).toBe(true)
    expect(device.words.map((word) => word.text)).toEqual(['Kept in memory'])
  })

  test('there is no room: nothing is let go of, and the others are still saved and sent', () => {
    const run = words.enter()
    const first = words.write(words.enter(), CHAT, text('First'), BOT)!
    const input = words.enter()
    const long = words.write(input, CHAT, text('x'.repeat(BOT_WORDS_LIMIT)), BOT)!
    expect([words.isSaved, device.words.map((word) => word.text), words.find(long)?.text.length]).toEqual([false, ['First'], BOT_WORDS_LIMIT])
    expect([words.prepare(first, run), words.hand(first, run), words.received(first)]).toEqual([true, true, true])
    expect([words.send(long), words.find(long)?.state]).toEqual([false, { kind: 'draft', by: input }])
    words.write(input, CHAT, text('Short'), BOT)
    expect([words.isSaved, device.words.map((word) => word.text)]).toEqual([true, ['Short']])
  })

  test('one that is removed while this device is full comes back in its place when Obsidian ends before there is room', () => {
    for (const each of ['One', 'Two']) words.write(words.enter(), CHAT, text(each), BOT)
    words.remove(words.all()[0].id)
    device.fail = 'write'
    words.remove(words.all()[0].id)
    device.fail = 'no'
    device.saveLocalStorage = failOnce(device.saveLocalStorage)
    words.write(words.enter(), CHAT, text('Three'), BOT)
    expect(states(wordsOn(device))).toEqual([['Two', 'draft', false], ['Three', 'draft', false]])
  })

  test('another plugin that is still going changed it: what is being written is beside that, and it is not handed over twice', () => {
    device.put(stored({ kind: 'waiting' }), stored({ kind: 'waiting' }, { id: 'w2', text: 'Two', order: 2 }))
    const input = words.enter()
    words.edit('w1', input)
    device.fail = 'write'
    words.write(input, CHAT, text('Written here'), BOT)
    words.remove('w2')
    device.fail = 'no'
    device.put(stored({ kind: 'handed', by: 'y/1' }, { rev: 5 }), stored({ kind: 'handed', by: 'y/1' }, { id: 'w2', text: 'Two', order: 2, rev: 5 }))
    expect(words.save()).toBe(true)
    expect(states()).toEqual([['Text', 'unconfirmed', false], ['Written here', 'draft', true], ['Two', 'unconfirmed', false]])
  })

  test('one from the place of an earlier release is kept, out of sight, until that place does not have it', () => {
    device.put(stored({ kind: 'unconfirmed' }, { from: { kind: 'waiting', runId: 'r1', rowId: 'w1' } }))
    words.received('w1')
    expect([words.find('w1')?.state, placeOf(words.find('w1')!, () => true).at]).toEqual([{ kind: 'done' }, 'nowhere'])
    expect([words.prepare('w1', words.enter()), words.prepare('w1', words.enter(), true), words.edit('w1', words.enter())]).toEqual([false, false, undefined])
    expect([words.finish('w1'), device.value]).toEqual([true, undefined])
  })
})

test('the chat gets its number: all that is in it goes along, and only what is written goes to the one with another AI', () => {
  const [input, run] = [words.enter(), words.enter()]
  words.send(words.write(input, CHAT, text('Waits'), BOT)!, run)
  words.write(input, CHAT, text('Written'), BOT)
  const numbered = { ...CHAT, id: 'run-1', sessionId: 's1' }
  words.move(CHAT.id, numbered)
  words.moveInput(input, OTHER)
  expect(device.words.map((word) => [word.text, word.chat, word.state])).toEqual([
    ['Waits', numbered, { kind: 'waiting', by: run }],
    ['Written', OTHER, { kind: 'draft', by: input }],
  ])
})
