import type { TFile } from 'obsidian'
import { ProjectMemory } from '@/features/project/learned/ProjectMemory'
import { addLines, linesToTidy, readNewLines, replaceLines } from '@/features/project/learned/memoryNote'
import { BotVault } from '@tests/features/bot/botVault'

const ROOM = 'TaskChute/AI/Projects/Course'
const NOTE = `${ROOM}/MEMORY.md`
const LINES = `${ROOM}/memory.json`
const PROJECT = 'Projects/Course.md'

async function setUp(memory: string | null = '', written?: string[]) {
  const vault = new BotVault()
  await vault.paths.ensureFolderExists(ROOM)
  await vault.paths.ensureFolderExists('Projects')
  vault.add(PROJECT, '')
  if (memory !== null) vault.add(NOTE, memory)
  if (written) vault.add(LINES, JSON.stringify({ version: 1, lines: written }))
  const noteNow = () => vault.app.vault.getAbstractFileByPath(NOTE) as TFile | null
  const onAdded = jest.fn()
  const store = {
    canHaveMemory: jest.fn(() => true),
    findMemoryNote: noteNow,
    ensureRoom: jest.fn(async () => {
      if (!noteNow()) vault.add(NOTE, '')
      return { instructions: null, memory: NOTE, sources: null, made: null, failed: false, changed: false }
    }),
  }
  const service = new ProjectMemory({ app: vault.app, store: () => store, nameOf: () => 'Course', onAdded })
  const learn = (...answers: string[]) => {
    const ask = jest.fn<Promise<string>, [string]>(async () => answers.shift() ?? '')
    return service.learn(PROJECT, 'User: Draft it\n\nAI: Done', ask).then(() => ask)
  }
  return { vault, store, service, learn, onAdded }
}

const answer = (...lines: string[]): string => `Here you are.\n\`\`\`json\n${JSON.stringify({ lines })}\n\`\`\``

describe('what is added to the memory of a project', () => {
  test('the lines go under a heading of their own, after what the user wrote', async () => {
    const { vault, learn, onAdded } = await setUp('# Course\n\nPrices are without tax.\n')

    const ask = await learn(answer('The page is made with Astro.', '- Headings have no full stop.'))

    expect(vault.text(NOTE)).toBe('# Course\n\nPrices are without tax.\n\n## Added by AI\n\n- The page is made with Astro.\n- Headings have no full stop.\n')
    expect(ask.mock.calls[0][0]).toContain('Prices are without tax.')
    expect(ask.mock.calls[0][0]).toContain('User: Draft it')
    expect(onAdded).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ path: NOTE }), 2)
    expect(JSON.parse(vault.text(LINES))).toEqual({ version: 1, lines: ['The page is made with Astro.', 'Headings have no full stop.'] })
  })

  test('in a note with its newest entries first, the lines go before them', async () => {
    const { vault, learn } = await setUp('# Course\r\n\r\n### 2026-12-24\r\nNew.\r\n\r\n### 2026-12-2\r\nOld.\r\n')
    await learn(answer('One.'))
    await learn(answer('Two.'))
    expect(vault.text(NOTE)).toBe(
      '# Course\r\n\r\n### Added by AI\r\n\r\n- One.\r\n- Two.\r\n\r\n### 2026-12-24\r\nNew.\r\n\r\n### 2026-12-2\r\nOld.\r\n',
    )
  })

  test('a list with its newest entries first gets more of them, and one with its newest last is added to at the end', async () => {
    const newestFirst = await setUp('- 2026/12/24: New\n- 2026/12/02: Old\n')
    await newestFirst.learn(answer('One.'))
    expect(newestFirst.vault.text(NOTE)).toBe('- One.\n- 2026/12/24: New\n- 2026/12/02: Old\n')

    const newestLast = await setUp('- 2026/12/02: Old\n- 2026/12/24: New\n')
    await newestLast.learn(answer('One.'))
    expect(newestLast.vault.text(NOTE)).toBe('- 2026/12/02: Old\n- 2026/12/24: New\n\n## Added by AI\n\n- One.\n')
  })

  test('what is learned next follows, and what is known is not added again', async () => {
    const { vault, learn, onAdded } = await setUp()
    await learn(answer('One.'))

    await learn(answer('one', 'Two.'))

    expect(vault.text(NOTE)).toBe('## Added by AI\n\n- One.\n- Two.\n')
    expect(onAdded).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), 1)
  })

  test.each([['no lines', answer()], ['no JSON', 'Nothing to add.'], ['only what is known', answer('Known.')]])('an answer with %s leaves everything as it is', async (_name, text) => {
    const { vault, store, learn, onAdded } = await setUp('Known\n')

    await learn(text)

    expect(vault.text(NOTE)).toBe('Known\n')
    expect(vault.texts.has(LINES)).toBe(false)
    expect(store.ensureRoom).not.toHaveBeenCalled()
    expect(onAdded).not.toHaveBeenCalled()
  })

  test('a project without a memory gets one only when there is something to put in it', async () => {
    const { vault, learn } = await setUp(null)
    await learn(answer())
    expect(vault.texts.has(NOTE)).toBe(false)

    await learn(answer('One.'))
    expect(vault.text(NOTE)).toBe('## Added by AI\n\n- One.\n')
  })

  test('a list of its lines that cannot be read is left alone, and then every line is the user\'s', async () => {
    const { vault, learn } = await setUp(`${'x'.repeat(5000)}\n`)
    vault.add(LINES, '{"version":2}')

    const ask = await learn(answer('One.'))

    expect(vault.text(NOTE)).toContain('- One.')
    expect(vault.text(LINES)).toBe('{"version":2}')
    expect(ask).toHaveBeenCalledTimes(1)
  })

  test('nothing is asked for a project that has no place for a memory', async () => {
    const { store, learn } = await setUp(null)
    store.canHaveMemory.mockReturnValue(false)
    expect(await learn(answer('One.'))).not.toHaveBeenCalled()
  })

  test('two chats that end together are taken one after the other', async () => {
    const { vault, service } = await setUp()
    const seen: string[] = []
    const ask = (line: string) => async (message: string) => {
      seen.push(message)
      return answer(line)
    }

    await Promise.all([service.learn(PROJECT, 'a', ask('One.')), service.learn(PROJECT, 'b', ask('Two.'))])

    expect(seen[1]).toContain('- One.')
    expect(vault.text(NOTE)).toBe('## Added by AI\n\n- One.\n- Two.\n')
  })
})

describe('a memory that became too long', () => {
  const mine = Array.from({ length: 25 }, (_, index) => `${index} ${'a'.repeat(170)}`)
  const long = `Mine.\n\n## Added by AI\n\n${mine.slice(0, 10).map((line) => `- ${line}`).join('\n')}\n- Written by hand\n- ${mine[10]} changed by hand\n${mine.slice(11).map((line) => `- ${line}`).join('\n')}\n`

  const shorter = Array.from({ length: 10 }, (_, index) => `${index} ${'b'.repeat(180)}`)

  test('only the AI\'s own lines are made fewer', async () => {
    const { vault, learn } = await setUp(long, mine)

    const ask = await learn(answer('New.'), answer(...shorter, 'Written by hand'))

    expect(ask).toHaveBeenCalledTimes(2)
    expect(vault.text(NOTE)).toBe(`Mine.\n\n## Added by AI\n\n${shorter.map((line) => `- ${line}`).join('\n')}\n- Written by hand\n- ${mine[10]} changed by hand\n`)
    expect(JSON.parse(vault.text(LINES))).toEqual({ version: 1, lines: shorter })
  })

  test.each([['nothing', answer()], ['no JSON', 'Done.'], ['more than before', answer(...Array.from({ length: 40 }, (_, index) => `${index} ${'b'.repeat(180)}`))],
    ['hardly anything', answer('Short.')],
    ['a line that is too long', answer(...shorter, 'c'.repeat(201))],
  ])(
    'an answer with %s changes nothing',
    async (_name, text) => {
      const { vault, learn } = await setUp(long, mine)
      await learn(answer('New.'), text)
      expect(vault.text(NOTE)).toBe(`${long}- New.\n`)
    },
  )

  test('a long text of the user\'s alone is not sent to be shortened', async () => {
    const { learn } = await setUp(`${'x'.repeat(5000)}\n`)
    expect(await learn(answer('One.'))).toHaveBeenCalledTimes(1)
  })
})

test('what is written under a line stays under it', () => {
  const note = '- Prices are without tax.\n  - except for the EU page\n\n    and Norway\n'
  expect(addLines(note, ['Two'], ['Prices are without tax.'], 'en')).toBe(`${note}- Two\n`)
  expect(linesToTidy(`${note}- Two\n`, ['Prices are without tax.', 'Two'])).toEqual(['Two'])
})

test('a number that was corrected is new', () => {
  expect(readNewLines(answer('The margin is 1.5 cm'), '- The margin is 15 cm')).toEqual(['The margin is 1.5 cm'])
  expect(readNewLines(answer('It costs 1,500 yen'), '- It costs 1500 yen')).toEqual([])
})

test('a line over the limit is left out, and no more than three are taken', () => {
  expect(readNewLines(answer('x'.repeat(201), 'a', 'b', 'c', 'd'), '')).toEqual(['a', 'b', 'c'])
  expect(readNewLines('{"lines":"a"}', '')).toBeNull()
})

test('line ends of Windows stay, and what follows the AI\'s lines too', () => {
  const note = 'Mine.\r\n\r\n## AI が書き足したこと\r\n\r\n- One\r\n\r\n## Later\r\nMore\r\n'
  expect(addLines(note, ['Two'], ['One'], 'en')).toBe('Mine.\r\n\r\n## AI が書き足したこと\r\n\r\n- One\r\n- Two\r\n\r\n## Later\r\nMore\r\n')
  expect(replaceLines(note, ['One'], ['A', 'B'])).toBe('Mine.\r\n\r\n## AI が書き足したこと\r\n\r\n- A\r\n- B\r\n\r\n## Later\r\nMore\r\n')
  expect(replaceLines(note, ['One', 'Gone'], ['A'])).toBeNull()
})

test('a note without a line end at its end gets one', () => {
  expect(addLines('## Added by AI\n\n- One', ['Two'], ['One'], 'en')).toBe('## Added by AI\n\n- One\n- Two\n')
  expect(addLines('## Added by AI', ['Two'], [], 'en')).toBe('## Added by AI\n\n- Two\n')
})
