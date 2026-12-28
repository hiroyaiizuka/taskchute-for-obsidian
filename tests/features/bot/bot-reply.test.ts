import type { DigestTarget } from '@/features/bot/botDigest'
import { readLookAround, readMemory, readTakenAnswers } from '@/features/bot/botReply'
import type { BotItem, BotSuggestion } from '@/features/bot/botTypes'

const NOW = new Date('2026-12-22T12:00:00Z')
const TASK = 'task-faq'
const targets = new Map<string, DigestTarget>([
  ['P1', { kind: 'project', key: 'Projects/Course.md', project: 'Projects/Course.md' }],
  ['T1', { kind: 'task', key: TASK, project: 'Projects/Course.md' }],
])
const card = { target: 'T1', question: 'Add the FAQ this week?', reason: 'Untouched.', options: ['This week', 'Next week'] }

const item = (over: Partial<BotItem>): BotItem => ({
  itemId: 'c-1',
  status: 'done',
  createdAt: '',
  bot: 'bot-1',
  dedupeKey: `note:${TASK}`,
  question: 'q',
  options: [],
  answer: 'This week',
  answeredAt: '2026-12-20T00:00:00Z',
  answeredVia: 'ui',
  exchanges: [],
  reason: '',
  changedAt: Date.parse('2026-12-20T00:00:00Z'),
  ...over,
})

const read = (answer: unknown, items: BotItem[] = [], suggestions: Partial<BotSuggestion>[] = []) =>
  readLookAround(typeof answer === 'string' ? answer : JSON.stringify(answer), {
    job: 'patrol',
    targets,
    items,
    suggestions: suggestions as BotSuggestion[],
    now: NOW,
  })

describe('what a Bot found', () => {
  test('is read with words and a fence around it, and kept by what it is about', () => {
    const answer = `I looked at {everything}.\n\`\`\`json\n${JSON.stringify({ cards: [card], suggestions: [{ title: 'Collect voices', project: 'T1' }] })}\n\`\`\`\nDone.`

    expect(read(answer)).toEqual({
      cards: [{ dedupeKey: `patrol:${TASK}`, question: card.question, reason: card.reason, options: card.options }],
      suggestions: [{ title: 'Collect voices', project: 'Projects/Course.md', reason: '' }],
      report: '',
    })
  })

  test.each([['words only'], ['{"cards": 3}'], ['[]'], ['{"cards":[']])('is nothing when the answer is %s', (answer) => {
    expect(read(answer)).toBeNull()
  })

  test('what the Bot says to an answer is cut when it is long, and the day stays', () => {
    const taken = readTakenAnswers(JSON.stringify({ answers: [{ item: 'A1', reply: 'x'.repeat(220), date: '2026-12-28' }] }), 1, '2026-12-22')
    expect(taken).toEqual([{ index: 0, reply: `${'x'.repeat(199)}…`, date: '2026-12-28' }])
  })

  test('an answer too long for its button is cut, not lost', () => {
    const options = ['Split it into smaller tasks first', 'Do it this week']
    expect(read({ cards: [{ ...card, options }] })?.cards[0].options).toEqual(['Split it into smaller tasks f…', 'Do it this week'])
  })

  test('one that is wrong does not take the others along', () => {
    const wrong = [
      { ...card, target: 'T9' },
      { ...card, options: ['Yes', 'Yes'] },
      { ...card, question: 'long '.repeat(80) },
      null,
    ]
    expect(read({ cards: [...wrong, { ...card, target: 'P1' }] })?.cards.map(({ dedupeKey }) => dedupeKey)).toEqual(['patrol:Projects/Course.md'])
  })

  test('a question about no note is known by its words, and a text can come alone', () => {
    const free = { ...card, target: null, question: 'Is Friday free?' }
    expect(read({ cards: [free, { ...free, question: 'Is Friday free ?' }] })?.cards.map(({ dedupeKey }) => dedupeKey)).toEqual(['patrol:isfridayfree'])
    expect(read({ report: '# This week\n\nTwo things.' })).toEqual({ cards: [], suggestions: [], report: '# This week\n\nTwo things.' })
  })

  test('there is one question about a thing at a time', () => {
    expect(read({ cards: [card, { ...card, question: 'Another way to ask?' }] })?.cards).toHaveLength(1)
    expect(read({ cards: [card] }, [item({ status: 'needs_you', answeredAt: null, changedAt: 0 })])?.cards).toEqual([])
  })

  test('after an answer or a dismissal the same waits for a week', () => {
    const weekAgo = Date.parse('2026-12-15T11:00:00Z')
    expect(read({ cards: [card] }, [item({})])?.cards).toEqual([])
    expect(read({ cards: [card] }, [item({ status: 'canceled', answeredAt: null })])?.cards).toEqual([])
    expect(read({ cards: [card] }, [item({ status: 'canceled', answeredAt: null, changedAt: weekAgo })])?.cards).toHaveLength(1)
  })

  test('a suggestion is made once, however it is written', () => {
    const suggestions = [{ title: '受講生の声を3件集める' }, { title: '台本を書く' }]
    expect(read({ suggestions }, [], [{ title: '「受講生の声」を３件集める。', status: 'dismissed' }])?.suggestions.map(({ title }) => title)).toEqual(['台本を書く'])
  })
})

test('the memory is taken only when there is one', () => {
  expect(readMemory('{"memory":"  - Mondays are for writing\\n"}')).toBe('- Mondays are for writing\n')
  expect(readMemory('{"memory":""}')).toBeNull()
  expect(readMemory('Nothing to change.')).toBeNull()
})

test('what a Bot takes from the answers is read one by one, with a day only from today on', () => {
  const answers = [
    { item: 'A2', reply: 'Next week.', date: '2026-12-28' },
    { item: 'A1', reply: 'This week.', date: '2026-12-01' },
    { item: 'A3', reply: 'On a day there is not.', date: '2027-02-30' },
    { item: 'A1', reply: 'Twice.', date: null },
    { item: 'A9', reply: 'Of no question.', date: null },
  ]
  expect(readTakenAnswers(JSON.stringify({ answers }), 3, '2026-12-22')).toEqual([
    { index: 1, reply: 'Next week.', date: '2026-12-28' },
    { index: 0, reply: 'This week.', date: null },
    { index: 2, reply: 'On a day there is not.', date: null },
  ])
  expect(readTakenAnswers('{"answers":[]}', 3, '2026-12-22')).toBeNull()
})
