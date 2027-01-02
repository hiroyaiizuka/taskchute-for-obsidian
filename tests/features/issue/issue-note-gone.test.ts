import { Notice } from 'obsidian'
import { showUndoNotice } from '@/ui/components/undoNotice'
import { setObsidianLanguage } from '@tests/utils/locale'
import { IssueScreen } from './issueScreen'
import { seedPath, seedVault } from './issueSeed'
import type { IssueVault } from './issueVault'

// To Obsidian, a note that another app or device renames is one file that goes and another that comes.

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
const HYPOTHESIS = seedPath('n15')
const RENAMED = 'Issues/Issue - 外で変えた名前.md'
const TYPED = '打った文'

let screen: IssueScreen

async function open(vault: IssueVault = seedVault()): Promise<IssueVault> {
  screen = new IssueScreen(vault)
  await screen.open()
  return vault
}

/** Another app gives the note another name, and may write in it too. */
function renameOutside(vault: IssueVault, from: string, to: string, change = (text: string) => text): void {
  const text = vault.text(from)
  vault.remove(from)
  vault.add(to, change(text))
}

const notices = () => jest.mocked(Notice).mock.calls.map(([text]) => text)
const card = () => document.querySelector<HTMLElement>('.issue-card:not(.issue-gone)')
const inCard = (field: string) => card()?.querySelector<HTMLTextAreaElement>(`[data-field="${field}"]`)?.value ?? null
const gone = () => document.querySelector<HTMLElement>('.issue-gone')
const inGone = () => Array.from(gone()?.querySelectorAll<HTMLTextAreaElement>('[data-field]') ?? []).map(({ value }) => value)
const isIn = (vault: IssueVault, text: string) => Object.values(vault.snapshot()).some((note) => note.includes(text))
const isShowingCard = () => document.querySelector('.issues-view__body')?.classList.contains('is-showing-card')

beforeEach(() => {
  setObsidianLanguage('ja')
  jest.useFakeTimers()
  jest.clearAllMocks()
})

afterEach(async () => {
  await screen?.close()
  jest.useRealTimers()
  document.body.empty()
})

describe('a note renamed elsewhere while its card is written in', () => {
  test.each([
    [QUESTION, 'aim', TYPED],
    [QUESTION, 'due', '2027-02-01'],
    [QUESTION, 'background', TYPED],
    [QUESTION, 'answer', TYPED],
    [HYPOTHESIS, 'reason', TYPED],
    [HYPOTHESIS, 'plan', TYPED],
    [HYPOTHESIS, 'due', '2027-02-01'],
    [HYPOTHESIS, 'result', TYPED],
    [HYPOTHESIS, 'learning', TYPED],
  ])('%s: what is typed as %s stays under the cursor, and goes into the note under its new name only', async (path, field, text) => {
    const vault = await open()
    await screen.show(path)
    const input = screen.field(field)
    screen.type(input, text)
    renameOutside(vault, path, RENAMED)
    const before = vault.snapshot()
    await screen.settle()
    expect([document.activeElement === input, input.isConnected, input.value]).toEqual([true, true, text])

    input.blur()
    await screen.settle()
    expect([inCard(field), inCard('title'), gone()]).toEqual([text, '外で変えた名前', null])
    const { [RENAMED]: written, ...others } = vault.snapshot()
    expect(written).toContain(text)
    expect(others).toEqual(Object.fromEntries(Object.entries(before).filter(([each]) => each !== RENAMED)))
    expect(notices()).toEqual([])
  })

  test('a title typed here and another one given elsewhere: nothing is renamed, and the typed one stays', async () => {
    const vault = await open()
    await screen.pick(REVIEW)
    screen.type(screen.field('title'), TYPED)
    renameOutside(vault, QUESTION, RENAMED)
    const before = vault.snapshot()
    await screen.settle()
    screen.field('title').blur()
    await screen.settle()
    expect(inCard('title')).toBe(TYPED)
    expect(vault.snapshot()).toEqual(before)
    expect(notices()).toEqual([expect.stringContaining('書いた内容はこの画面に残っています')])
    await screen.click('最新の内容を表示')
    expect(inCard('title')).toBe('外で変えた名前')
  })

  test('with the field left before the screen knows, the text is saved once it does', async () => {
    const vault = await open()
    await screen.pick(REVIEW)
    screen.type(screen.field('background'), TYPED)
    renameOutside(vault, QUESTION, RENAMED)
    screen.field('background').blur()
    await screen.settle()
    expect(vault.text(RENAMED)).toContain(TYPED)
    expect([inCard('background'), notices()]).toEqual([TYPED, []])
  })

  test('with the screen closed before it knows, the text is saved too', async () => {
    const vault = await open()
    await screen.pick(REVIEW)
    screen.type(screen.field('background'), TYPED)
    renameOutside(vault, QUESTION, RENAMED)
    await screen.close()
    expect(vault.text(RENAMED)).toContain(TYPED)
  })

  test('the new file can come well after the old one went', async () => {
    const vault = await open()
    await screen.pick(REVIEW)
    screen.type(screen.field('background'), TYPED)
    const text = vault.text(QUESTION)
    vault.remove(QUESTION)
    await screen.settle()
    expect(card()?.textContent).toContain('ノートがありません')
    screen.field('background').blur()
    await screen.settle()
    expect([inGone(), isShowingCard()]).toEqual([[TYPED], true])

    vault.add(RENAMED, text)
    await screen.settle()
    expect([gone(), inCard('background')]).toEqual([null, TYPED])
    expect(vault.text(RENAMED)).toContain(TYPED)
  })

  test('a text that was refused before goes along, and is still not written', async () => {
    const vault = await open()
    await screen.pick(REVIEW)
    screen.type(screen.field('background'), TYPED)
    vault.write(QUESTION, `${vault.text(QUESTION)}## 背景\n\n外の文\n`)
    screen.field('background').blur()
    await screen.settle()
    // Also while another card is open.
    await screen.pick(OTHER)
    renameOutside(vault, QUESTION, RENAMED)
    const before = vault.snapshot()
    await screen.settle()
    expect(gone()).toBeNull()
    await screen.pick('外で変えた名前')
    expect(inCard('background')).toBe(TYPED)
    expect(vault.snapshot()).toEqual(before)
  })

  test('the note that is only open stays open', async () => {
    const vault = await open()
    await screen.pick(REVIEW)
    renameOutside(vault, QUESTION, RENAMED)
    await screen.settle()
    expect(inCard('title')).toBe('外で変えた名前')
  })
})

describe('a note made again under the same name', () => {
  test('takes the text when the field is as it was', async () => {
    const vault = await open()
    await screen.pick(REVIEW)
    screen.type(screen.field('background'), TYPED)
    renameOutside(vault, QUESTION, QUESTION)
    await screen.settle()
    screen.field('background').blur()
    await screen.settle()
    expect(vault.text(QUESTION)).toContain(TYPED)
  })

  test.each([true, false])('with other words in the field, both stay, as the notice says (left after the screen knows: %s)', async (isLate) => {
    const vault = await open()
    await screen.pick(REVIEW)
    screen.type(screen.field('background'), TYPED)
    renameOutside(vault, QUESTION, QUESTION, (text) => `${text}## 背景\n\n外の文\n`)
    const before = vault.snapshot()
    if (isLate) await screen.settle()
    screen.field('background').blur()
    await screen.settle()
    expect(notices()).toEqual([expect.stringContaining('書いた内容はこの画面に残っています')])
    expect([inCard('background'), vault.snapshot()]).toEqual([TYPED, before])
  })
})

describe('a note that is not found again', () => {
  /** Types into the card, has `change` happen elsewhere, and leaves the field. */
  async function typeAndLose(vault: IssueVault, change: () => void): Promise<void> {
    await open(vault)
    await screen.pick(REVIEW)
    screen.type(screen.field('background'), TYPED)
    change()
    await screen.settle()
    document.querySelector<HTMLElement>('.issue-card [data-field="background"]')?.blur()
    await screen.settle()
  }
  const copyOf = (vault: IssueVault, path: string) => vault.add(path, vault.text(QUESTION))
  const withoutMark = (vault: IssueVault) => vault.write(QUESTION, vault.text(QUESTION).replace('note_id: n14\n', ''))

  test.each<[string, (vault: IssueVault) => void, (vault: IssueVault) => void]>([
    ['it was deleted', () => undefined, (vault) => vault.remove(QUESTION)],
    [
      'two notes have its mark',
      () => undefined,
      (vault) => {
        copyOf(vault, 'Issues/Issue - 写し.md')
        renameOutside(vault, QUESTION, RENAMED)
      },
    ],
    ['only a copy from before is left', (vault) => copyOf(vault, 'Issues/Issue - 写し.md'), (vault) => vault.remove(QUESTION)],
    ['it has no mark', withoutMark, (vault) => renameOutside(vault, QUESTION, RENAMED)],
    ['it has no mark, and one of its name is there', withoutMark, (vault) => renameOutside(vault, QUESTION, QUESTION)],
    [
      'another one got its name',
      () => undefined,
      (vault) => renameOutside(vault, QUESTION, QUESTION, (text) => text.replace('note_id: n14', 'note_id: other')),
    ],
    [
      'Obsidian has not read every note yet',
      () => undefined,
      (vault) => {
        renameOutside(vault, QUESTION, RENAMED)
        vault.indexing = false
        vault.add('Issues/Issue - 写し.md', vault.text(RENAMED))
      },
    ],
  ])('%s: nothing is written, and the card says so with the text to copy', async (_name, prepare, change) => {
    const vault = seedVault()
    prepare(vault)
    let after: Record<string, string> = {}
    await typeAndLose(vault, () => {
      change(vault)
      after = vault.snapshot()
    })
    expect(vault.snapshot()).toEqual(after)
    expect(gone()?.textContent).toContain('ノートがありません')
    expect(gone()?.textContent).toContain(REVIEW)
    expect([inGone(), isShowingCard()]).toEqual([[TYPED], true])

    const writeText = jest.fn(async () => undefined)
    Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { writeText } })
    gone()?.querySelector<HTMLElement>('.issue-gone__copy')?.click()
    expect(writeText).toHaveBeenCalledWith(TYPED)

    await screen.close()
    expect(vault.snapshot()).toEqual(after)
  })

  test('its text is there beside every other card, and after the screen was closed, until it is thrown away', async () => {
    const vault = seedVault()
    await typeAndLose(vault, () => vault.remove(QUESTION))
    const before = vault.snapshot()
    await screen.pick(OTHER)
    expect([inCard('title'), inCard('background'), inGone()]).toEqual([OTHER, '', [TYPED]])
    await screen.close()
    await screen.open()
    await screen.pick(OTHER)
    expect(inGone()).toEqual([TYPED])
    await screen.click('この文を消す')
    expect([gone(), inCard('title')]).toEqual([null, OTHER])
    expect([isIn(vault, TYPED), vault.snapshot()]).toEqual([false, before])
  })

  test('on a narrow screen it goes back to the list', async () => {
    const vault = seedVault()
    await typeAndLose(vault, () => vault.remove(QUESTION))
    await screen.click('一覧')
    expect(isShowingCard()).toBe(false)
  })

  test('deleted here with a text that was refused, and taken back: the text is in its field again', async () => {
    const vault = await open()
    await screen.pick(REVIEW)
    screen.type(screen.field('background'), TYPED)
    vault.write(QUESTION, `${vault.text(QUESTION)}## 背景\n\n外の文\n`)
    screen.field('background').blur()
    await screen.settle()
    await screen.choose(REVIEW, '削除')
    expect([vault.has(QUESTION), inGone()]).toEqual([false, [TYPED]])
    jest.mocked(showUndoNotice).mock.calls[0][1]()
    await screen.settle()
    expect([gone(), inCard('background')]).toEqual([null, TYPED])
    expect(vault.text(QUESTION)).toContain('外の文')
  })

  test('with nothing typed the card closes', async () => {
    const vault = await open()
    await screen.pick(REVIEW)
    vault.remove(QUESTION)
    await screen.settle()
    expect([card(), gone(), isShowingCard()]).toEqual([null, null, false])
  })
})

describe('a text that was refused, and has no field any more', () => {
  const copyButtons = () => document.querySelectorAll('.issue-card .issue-gone__copy').length
  const lines = () => document.querySelectorAll('.issues-view__unsaved').length
  const inAnyCard = (text: string) => Array.from(document.querySelectorAll<HTMLTextAreaElement>('.issue-card [data-field]')).filter(({ value }) => value === text).length

  const ELSEWHERE: Record<string, (text: string) => string> = {
    result: (text) => text.replace('status: testing', 'status: testing\nresult: 外の文'),
    learning: (text) => `${text}## 学び\n\n外の文\n`,
  }

  async function refuse(field: string): Promise<IssueVault> {
    const vault = await open()
    await screen.show(HYPOTHESIS)
    screen.type(screen.field(field), TYPED)
    vault.write(HYPOTHESIS, ELSEWHERE[field](vault.text(HYPOTHESIS)))
    screen.field(field).blur()
    await screen.settle()
    expect(notices()).toHaveLength(1)
    return vault
  }
  const setStatus = async (status: string) => {
    document.querySelector<HTMLElement>(`[data-status="${status}"]`)?.click()
    await screen.settle()
  }

  test.each(Object.keys(ELSEWHERE))('%s of a hypothesis that is an idea again: it is on the card to copy, until it is thrown away', async (field) => {
    const vault = await refuse(field)
    await setStatus('idea')
    expect([inAnyCard(TYPED), copyButtons()]).toEqual([1, 1])
    await screen.pick(OTHER)
    expect([inAnyCard(TYPED), lines()]).toEqual([0, 1])
    await screen.click('開く')
    expect([inAnyCard(TYPED), copyButtons(), lines()]).toEqual([1, 1, 0])

    const before = vault.snapshot()
    await screen.click('この文を消す')
    expect([inAnyCard(TYPED), copyButtons(), card()?.dataset.issuePath]).toEqual([0, 0, HYPOTHESIS])
    await screen.pick(OTHER)
    expect([lines(), vault.snapshot()]).toEqual([0, before])
  })

  test('back in a state that has the field it is in there, and not twice', async () => {
    await refuse('learning')
    await setStatus('idea')
    await setStatus('testing')
    expect([inCard('learning'), inAnyCard(TYPED), copyButtons()]).toEqual([TYPED, 1, 0])
  })

  test('only the text without a field is thrown away', async () => {
    const vault = await refuse('learning')
    await setStatus('idea')
    vault.write(HYPOTHESIS, `${vault.text(HYPOTHESIS)}## やる事\n\n外の文\n`)
    screen.type(screen.field('plan'), '別の文')
    screen.field('plan').blur()
    await screen.settle()
    await screen.click('この文を消す')
    expect([inAnyCard(TYPED), inCard('plan')]).toEqual([0, '別の文'])
  })

  test('of a note that was moved out of the folder: it is thrown away there, and the list tells of it no more', async () => {
    const vault = await refuse('learning')
    await vault.app.fileManager.renameFile(vault.file(HYPOTHESIS), 'Archive/Hypothesis - 別の所.md')
    await screen.settle()
    await screen.click('一覧')
    await screen.click('開く')
    expect(inAnyCard(TYPED)).toBe(1)
    const before = vault.snapshot()
    await screen.click('この文を消す')
    expect([inAnyCard(TYPED), lines(), isShowingCard(), vault.snapshot()]).toEqual([0, 0, false, before])
  })
})

test('a row that is pressed stays where it is while the text that was left is refused', async () => {
  const vault = await open()
  await screen.pick(REVIEW)
  screen.type(screen.field('background'), TYPED)
  vault.write(QUESTION, `${vault.text(QUESTION)}## 背景\n\n外の文\n`)
  const row = screen.row(OTHER)
  // The press takes the cursor away, and the click comes when the button is let go.
  screen.field('background').blur()
  await jest.advanceTimersByTimeAsync(100)
  expect([notices().length, row.isConnected]).toEqual([1, true])
  row.click()
  await screen.settle()
  expect(inCard('title')).toBe(OTHER)
  expect(document.querySelectorAll('.issues-view__unsaved')).toHaveLength(1)
})
