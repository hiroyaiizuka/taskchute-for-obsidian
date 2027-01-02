import { Notice } from 'obsidian'
import { setObsidianLanguage } from '@tests/utils/locale'
import { IssueScreen } from './issueScreen'
import { seedPath, seedVault } from './issueSeed'
import type { IssueVault } from './issueVault'

// Where a text that was typed into a card is, whatever becomes of its note and wherever the person goes:
// in the note, or in sight.

jest.mock('obsidian', () => ({
  ...jest.requireActual<Record<string, unknown>>('obsidian'),
  Menu: jest.requireActual<{ FakeMenu: unknown }>('@tests/support/obsidianMenu').FakeMenu,
  stringifyYaml: (value: unknown) => jest.requireActual<{ stringify: (value: unknown) => string }>('yaml').stringify(value),
}))

jest.mock('@/ui/components/undoNotice', () => ({ showUndoNotice: jest.fn() }))
jest.mock('@/ui/modals/ConfirmModal', () => ({ showConfirmModal: jest.fn(async () => true) }))

const REVIEW = '朝のレビューは、なぜ続かないのか'
const OTHER = '受講した人は、なぜ途中で来なくなるのか'
const QUESTION = seedPath('n14')
const OTHER_PATH = seedPath('n11')
const RENAMED = 'Issues/Issue - 外で変えた名前.md'
const OTHER_RENAMED = 'Issues/Issue - 外で変えた2つ目.md'
const COPY = 'Issues/Issue - 写し.md'
const TYPED = '打った文'
const TYPED_TOO = '2つ目に打った文'

let screen: IssueScreen
let second: IssueScreen | null = null
let vault: IssueVault

async function typeIn(title = REVIEW, text = TYPED): Promise<void> {
  await screen.pick(title)
  const field = card()?.querySelector<HTMLTextAreaElement>('[data-field="background"]')
  if (!field) throw new Error('No card')
  screen.type(field, text)
}

const notices = () => jest.mocked(Notice).mock.calls.map(([text]) => text)
const card = () => document.querySelector<HTMLElement>('.issue-card:not(.issue-gone)')
const inCard = (field: string) => card()?.querySelector<HTMLTextAreaElement>(`[data-field="${field}"]`)?.value ?? null
const inGone = () => Array.from(document.querySelectorAll<HTMLTextAreaElement>('.issue-gone [data-field]')).map(({ value }) => value)
const lines = () => Array.from(document.querySelectorAll<HTMLElement>('.issues-view__unsaved'))
const latestButtons = () => document.querySelectorAll('.taskchute-show-latest').length
const leaveField = () => (document.activeElement as HTMLElement | null)?.blur()

/** The text is in a field of the side that shows, if only after the line in the list that tells of it is pressed. */
async function isInSight(text = TYPED): Promise<boolean> {
  const isShown = () =>
    document.querySelector('.issues-view__body')?.classList.contains('is-showing-card') === true &&
    Array.from(document.querySelectorAll<HTMLTextAreaElement>('.issue-card [data-field]')).some(({ value }) => value === text)
  if (isShown()) return true
  lines()[0]?.querySelector('button')?.click()
  await screen.settle()
  return isShown()
}

/** `saved`: in that note and no other. `shown`: in no note, and in sight. */
async function whereIs(before: Record<string, string>, path: string): Promise<string> {
  const now = vault.snapshot()
  const note = now[path]
  expect({ ...now, [path]: '' }).toEqual({ ...before, [path]: '' })
  if (note?.includes(TYPED)) return 'saved'
  return (await isInSight()) ? 'shown' : 'lost'
}

beforeEach(async () => {
  setObsidianLanguage('ja')
  jest.useFakeTimers()
  jest.clearAllMocks()
  // A vault that could not be written is told of in the console too.
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  vault = seedVault()
  screen = new IssueScreen(vault)
  await screen.open()
})

afterEach(async () => {
  await screen.close()
  await second?.close()
  second = null
  jest.restoreAllMocks()
  jest.useRealTimers()
  document.body.empty()
})

const PLACES = {
  'in the field': async () => undefined,
  'out of the field': async () => leaveField(),
  'another card': async () => screen.row(OTHER).click(),
  'the list': async () => screen.button('一覧').click(),
  'the screen closed': async () => screen.close(),
  'issues turned off': async () => {
    screen.settings.issueFeatureEnabled = false
    await screen.settle()
  },
}
type Place = keyof typeof PLACES

describe('a text typed into a card is saved, or in sight', () => {
  const remove = () => vault.remove(QUESTION)
  const rename = () => {
    const text = vault.text(QUESTION)
    remove()
    vault.add(RENAMED, text)
  }
  /** As long as it lasts, nothing of the note can be read or written. */
  const lock = () => {
    for (let call = 0; call < 50; call += 1) {
      vault.failOnce('read', QUESTION)
      vault.failOnce('process', QUESTION)
    }
  }
  const copyThenRemove = async () => {
    vault.add(COPY, vault.text(QUESTION))
    await screen.settle()
    remove()
  }

  /** What becomes of the note: first this, then the person goes to the place, and then the rest. */
  interface Course {
    first: () => unknown
    /** The screen hears of it before the person goes on. */
    isHeard: boolean
    then?: (text: string) => void
  }
  const arrive = (text: string) => void vault.add(RENAMED, text)
  const arriveUnread = (text: string) => {
    vault.indexing = false
    vault.add(RENAMED, text)
  }
  const COURSES: Record<string, Course & { expected: Record<Place, string>; path?: string }> = {
    'its note is there': { first: () => undefined, isHeard: false, expected: all('saved', { 'in the field': 'shown' }) },
    'its note went': { first: remove, isHeard: true, expected: all('shown') },
    'its note goes just before': { first: remove, isHeard: false, expected: all('shown') },
    'its note got a new name': { first: rename, isHeard: true, path: RENAMED, expected: all('saved', { 'in the field': 'shown' }) },
    'its note gets a new name just before': {
      first: rename,
      isHeard: false,
      path: RENAMED,
      // Nothing is written while issues are off.
      expected: all('saved', { 'in the field': 'shown', 'issues turned off': 'shown' }),
    },
    'its note went, and comes later under a new name': {
      first: remove,
      isHeard: true,
      then: arrive,
      path: RENAMED,
      expected: all('saved', { 'in the field': 'shown', 'issues turned off': 'shown' }),
    },
    'its note goes just before, and comes later under a new name': {
      first: remove,
      isHeard: false,
      then: arrive,
      path: RENAMED,
      expected: all('saved', { 'in the field': 'shown', 'issues turned off': 'shown' }),
    },
    'its note got a new name, which Obsidian has not read yet': {
      first: remove,
      isHeard: false,
      then: arriveUnread,
      path: RENAMED,
      expected: all('shown'),
    },
    'its note cannot be read': { first: lock, isHeard: true, expected: all('shown') },
    'its note cannot be read since just before': { first: lock, isHeard: false, expected: all('shown') },
    'its note went, and a copy of it is there': { first: copyThenRemove, isHeard: true, expected: all('shown') },
  }

  function all(result: string, but: Partial<Record<Place, string>> = {}): Record<Place, string> {
    const places = Object.keys(PLACES) as Place[]
    return Object.fromEntries(places.map((place) => [place, but[place] ?? result])) as Record<Place, string>
  }

  test.each(Object.entries(COURSES).flatMap(([name, course]) => (Object.keys(PLACES) as Place[]).map((place) => [name, place, course] as const)))(
    '%s: %s',
    async (_name, place, { first, isHeard, then, path = QUESTION, expected }) => {
      await typeIn()
      const text = vault.text(QUESTION)
      await first()
      if (isHeard) await screen.settle()
      await PLACES[place]()
      await screen.settle()
      then?.(text)
      await screen.settle()
      const before = { ...vault.snapshot(), [path]: text }
      if (path !== QUESTION) delete before[QUESTION]
      if (place === 'the screen closed' && expected[place] === 'shown') await screen.open()
      await expect(whereIs(before, path)).resolves.toBe(expected[place])
    },
  )
})

describe('a note that comes back under a new name while its card is not open', () => {
  /** The note goes, the person goes elsewhere, and then the note is there again. */
  async function comeBack(place: Place, change = (text: string) => text): Promise<void> {
    await typeIn()
    const text = vault.text(QUESTION)
    vault.remove(QUESTION)
    await screen.settle()
    await PLACES[place]()
    await screen.settle()
    vault.add(RENAMED, change(text))
  }

  test.each<Place>(['another card', 'the list'])('%s: the text is told of no more once it is saved', async (place) => {
    await comeBack(place)
    await screen.settle()
    expect(vault.text(RENAMED)).toContain(TYPED)
    expect([inGone(), lines(), notices()]).toEqual([[], [], []])
    await screen.pick('外で変えた名前')
    expect([inCard('background'), latestButtons()]).toEqual([TYPED, 0])
  })

  test.each<Place>(['another card', 'the list', 'the screen closed'])(
    '%s, and the same field was written in elsewhere: the note stays as it is, and the list leads to the text',
    async (place) => {
      await comeBack(place, (text) => `${text}## 背景\n\n外の文\n`)
      const before = vault.snapshot()
      await screen.settle()
      expect(notices()).toEqual([expect.stringContaining('保存していません')])
      if (place === 'the screen closed') await screen.open()
      expect(lines().map(({ textContent }) => textContent)).toEqual([expect.stringContaining('外で変えた名前')])
      await expect(isInSight()).resolves.toBe(true)
      expect([inCard('title'), inCard('background'), vault.snapshot()]).toEqual(['外で変えた名前', TYPED, before])
      expect(lines()).toEqual([])
    },
  )

  test.each<Place>(['another card', 'the list', 'the screen closed'])(
    '%s, and the write fails: the list leads to the text, and leaving its card saves it',
    async (place) => {
      await comeBack(place)
      vault.failOnce('process', RENAMED)
      await screen.settle()
      expect([notices(), vault.text(RENAMED).includes(TYPED)]).toEqual([['保存できませんでした。'], false])
      if (place === 'the screen closed') await screen.open()
      await expect(isInSight()).resolves.toBe(true)
      await screen.pick(OTHER)
      expect([vault.text(RENAMED).includes(TYPED), lines()]).toEqual([true, []])
    },
  )

  test('two notes at once: each text goes into its own', async () => {
    await typeIn(REVIEW, TYPED)
    const texts = [vault.text(QUESTION), vault.text(OTHER_PATH)]
    vault.remove(QUESTION)
    await screen.settle()
    await typeIn(OTHER, TYPED_TOO)
    vault.remove(OTHER_PATH)
    await screen.settle()
    await screen.click('一覧')
    expect(lines()).toHaveLength(2)
    vault.add(RENAMED, texts[0])
    vault.add(OTHER_RENAMED, texts[1])
    await screen.settle()
    expect([RENAMED, OTHER_RENAMED].map((path) => [TYPED, TYPED_TOO].map((text) => vault.text(path).includes(`\n${text}\n`)))).toEqual([
      [true, false],
      [false, true],
    ])
    expect(lines()).toEqual([])
  })

  test('two fields of one note: both go in', async () => {
    await typeIn()
    screen.type(screen.field('answer'), TYPED_TOO)
    const text = vault.text(QUESTION).replace(TYPED, '')
    vault.remove(QUESTION)
    await screen.settle()
    await screen.click('一覧')
    vault.add(RENAMED, text)
    await screen.settle()
    expect(vault.text(RENAMED)).toContain(TYPED_TOO)
  })

  test('with issues off nothing is written, and once they are on again the text is saved', async () => {
    await comeBack('issues turned off')
    const before = vault.snapshot()
    await screen.settle()
    leaveField()
    await screen.settle()
    expect([vault.snapshot(), await isInSight()]).toEqual([before, true])
    screen.settings.issueFeatureEnabled = true
    await screen.settle()
    expect(vault.text(RENAMED)).toContain(TYPED)
  })

  test('with the cursor in the text that is shown to copy, it is saved too', async () => {
    await typeIn()
    const text = vault.text(QUESTION)
    vault.remove(QUESTION)
    await screen.settle()
    leaveField()
    await screen.settle()
    document.querySelector<HTMLElement>('.issue-gone [data-field]')?.focus()
    vault.add(RENAMED, text)
    await screen.settle()
    expect(vault.text(RENAMED)).toContain(TYPED)
    leaveField()
    await screen.settle()
    expect([inGone(), inCard('background')]).toEqual([[], TYPED])
  })

  test('with another app in front the cursor does not hold the text back', async () => {
    await typeIn()
    const text = vault.text(QUESTION)
    vault.remove(QUESTION)
    await screen.settle()
    jest.spyOn(document, 'hasFocus').mockReturnValue(false)
    vault.add(RENAMED, text)
    await screen.settle()
    expect([vault.text(RENAMED).includes(TYPED), inCard('background'), notices()]).toEqual([true, TYPED, []])
  })

  test('a second screen does not save what is still being typed in the first', async () => {
    second = new IssueScreen(vault)
    await second.open()
    await typeIn()
    const text = vault.text(QUESTION)
    vault.remove(QUESTION)
    vault.add(RENAMED, text)
    await second.settle()
    await screen.settle()
    expect([vault.text(RENAMED), document.activeElement === card()?.querySelector('[data-field="background"]')]).toEqual([text, true])
    screen.type(document.activeElement as HTMLTextAreaElement, `${TYPED}。その続き`)
    leaveField()
    await screen.settle()
    await second.settle()
    expect([vault.text(RENAMED).includes(`${TYPED}。その続き`), notices()]).toEqual([true, []])
  })
})

describe('the other fields of a card whose note goes or gets a new name', () => {
  const rename = () => {
    const text = vault.text(QUESTION)
    vault.remove(QUESTION)
    vault.add(RENAMED, text)
  }

  test('a field that was left just before is saved while the cursor is in the next one', async () => {
    await typeIn()
    rename()
    leaveField()
    screen.type(screen.field('answer'), TYPED_TOO)
    await screen.settle()
    expect(vault.text(RENAMED)).toContain(TYPED)
    expect([document.activeElement?.getAttribute('data-field'), inCard('answer'), latestButtons()]).toEqual(['answer', TYPED_TOO, 0])
    leaveField()
    await screen.settle()
    expect([vault.text(RENAMED).includes(TYPED), vault.text(RENAMED).includes(TYPED_TOO), notices()]).toEqual([true, true, []])
  })

  test('while the note is not there no field offers what it says now', async () => {
    await typeIn()
    vault.remove(QUESTION)
    leaveField()
    screen.field('answer').focus()
    await screen.settle()
    expect([latestButtons(), inCard('background')]).toEqual([0, TYPED])
  })

  test('nor does one that was refused before, until the note is there again', async () => {
    await typeIn()
    vault.write(QUESTION, `${vault.text(QUESTION)}## 背景\n\n外の文\n`)
    leaveField()
    screen.field('answer').focus()
    await screen.settle()
    expect(latestButtons()).toBe(1)
    const text = vault.text(QUESTION)
    vault.remove(QUESTION)
    await screen.settle()
    expect([latestButtons(), inCard('background')]).toEqual([0, TYPED])
    vault.add(RENAMED, text)
    await screen.settle()
    expect([latestButtons(), inCard('background')]).toEqual([1, TYPED])
    await screen.click('最新の内容を表示')
    expect(inCard('background')).toBe('外の文')
  })

  test('a refused text of a note that was moved to another folder stays in sight', async () => {
    await typeIn()
    vault.write(QUESTION, `${vault.text(QUESTION)}## 背景\n\n外の文\n`)
    leaveField()
    await screen.settle()
    await vault.app.fileManager.renameFile(vault.file(QUESTION), 'Archive/Issue - 別の所.md')
    await screen.settle()
    await expect(isInSight()).resolves.toBe(true)
    await screen.click('一覧')
    await expect(isInSight()).resolves.toBe(true)
  })

  test('a note that cannot be read has no latest to show: the text stays', async () => {
    await typeIn()
    vault.write(QUESTION, `${vault.text(QUESTION)}## 背景\n\n外の文\n`)
    leaveField()
    await screen.settle()
    for (let call = 0; call < 5; call += 1) vault.failOnce('read', QUESTION)
    await screen.click('最新の内容を表示')
    await screen.pick(OTHER)
    await screen.pick(REVIEW)
    expect(inCard('background')).toBe(TYPED)
  })

  test('the line on the card says that the text is not saved', async () => {
    await typeIn()
    vault.remove(QUESTION)
    await screen.settle()
    expect(document.querySelector('.issue-card__gone')?.textContent).toBe('ノートがありません。書いた文は保存していません')
    leaveField()
    await screen.settle()
    expect(document.querySelector('.issue-gone')?.textContent?.match(/保存していません/g)).toHaveLength(1)
  })
})

describe('a rename on the disk, of which Obsidian tells piece by piece', () => {
  const LEAVING: Record<string, () => unknown> = {
    'the field': leaveField,
    'for another card': () => screen.row(OTHER).click(),
    'for another card by a command': () => screen.showNow(OTHER_PATH),
    'for the list': () => screen.button('一覧').click(),
    'the screen': () => screen.closeNow(),
  }
  const PIECES = {
    'new file seen': () => vault.find(RENAMED),
    'new file read': () => {
      vault.readIn(RENAMED)
      screen.tell()
    },
    'old file gone': () => {
      vault.remove(QUESTION)
      screen.tell()
    },
  }

  /** Where the text is for each way to leave its field, once `run` has made the rename known. */
  async function whereItIs(expected: 'saved' | 'shown', run: (leave: () => unknown) => Promise<void>): Promise<Record<string, string>> {
    const found: Record<string, string> = {}
    for (const [name, leave] of Object.entries(LEAVING)) {
      await screen.close()
      vault = seedVault()
      screen = new IssueScreen(vault)
      await screen.open()
      await typeIn()
      const before: Record<string, string> = { ...vault.snapshot(), [RENAMED]: '' }
      delete before[QUESTION]
      vault.renameOnDisk(QUESTION, RENAMED)
      await run(leave)
      await screen.settle()
      if (name === 'the screen' && expected === 'shown') await screen.open()
      found[name] = await whereIs(before, RENAMED)
    }
    return found
  }
  const everywhere = (result: string) => Object.fromEntries(Object.keys(LEAVING).map((name) => [name, result]))

  describe('in every order', () => {
    const STEPS = { ...PIECES, 'person leaves': null, 'screen drawn again': () => jest.advanceTimersByTimeAsync(300) }
    type Step = keyof typeof STEPS

    function orders(steps: Step[]): Step[][] {
      if (steps.length === 0) return [[]]
      return steps.flatMap((step) => orders(steps.filter((each) => each !== step)).map((rest) => [step, ...rest]))
    }
    const ORDERS = orders(Object.keys(STEPS) as Step[]).filter((order) => order.indexOf('new file seen') < order.indexOf('new file read'))

    test.each(ORDERS.map((order) => [order.join(', '), order] as const))('%s', async (_name, order) => {
      const at = (step: Step) => order.indexOf(step)
      const isCopy = at('new file read') < at('screen drawn again') && at('screen drawn again') < at('old file gone')
      const expected = isCopy ? 'shown' : 'saved'
      const found = await whereItIs(expected, async (leave) => {
        for (const step of order) await (STEPS[step] ?? leave)()
      })
      expect(found).toEqual(everywhere(expected))
    })
  })

  describe('with time between the two files', () => {
    const wait = (milliseconds: number) => jest.advanceTimersByTimeAsync(milliseconds)
    const arrive = () => {
      PIECES['new file seen']()
      PIECES['new file read']()
    }
    const go = PIECES['old file gone']
    const LEFT = ['before both', 'between them', 'after both'] as const
    // Two notes with one mark for longer are a note and its copy, as far as anyone can tell: with the one gone, nothing is written into the other.
    type First = 'new file first' | 'old file first'
    const expectedAfter = (first: First, gap: number) => (first === 'new file first' && gap >= 250 ? 'shown' : 'saved')
    const ROWS = (['new file first', 'old file first'] as const).flatMap((first) =>
      [0, 20, 200, 300, 5000].flatMap((gap) => LEFT.map((left) => [first, gap, left, expectedAfter(first, gap)] as const)),
    )

    test.each(ROWS)('%s, %i ms, left %s: %s', async (first, gap, left, expected) => {
      const pieces = first === 'new file first' ? [arrive, go] : [go, arrive]
      const found = await whereItIs(expected, async (leave) => {
        if (left === 'before both') await leave()
        pieces[0]()
        if (left === 'between them') await leave()
        await wait(gap)
        pieces[1]()
        if (left === 'after both') await leave()
      })
      expect(found).toEqual(everywhere(expected))
    })
  })

  test('with another app in front the text is saved as soon as the old file is gone', async () => {
    await typeIn()
    jest.spyOn(document, 'hasFocus').mockReturnValue(false)
    vault.renameOnDisk(QUESTION, RENAMED)
    for (const tell of Object.values(PIECES)) tell()
    await screen.settle()
    expect(vault.text(RENAMED)).toContain(TYPED)
  })

  test.each(['the screen is opened', 'a command opens the card'])('a copy from just before %s is known', async (opening) => {
    const isOpening = opening === 'the screen is opened'
    if (isOpening) await screen.close()
    vault.add(COPY, vault.text(QUESTION))
    if (isOpening) await screen.openNow()
    else screen.tell()
    screen.showNow(QUESTION)
    await jest.advanceTimersByTimeAsync(300)
    // Nothing tells of a change from here until the note goes.
    screen.type(screen.field('background'), TYPED)
    const copy = vault.text(COPY)
    vault.remove(QUESTION)
    await screen.settle()
    leaveField()
    await screen.settle()
    expect([vault.text(COPY), await isInSight()]).toEqual([copy, true])
  })
})
