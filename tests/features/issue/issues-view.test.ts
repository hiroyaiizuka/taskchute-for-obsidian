import { Notice } from 'obsidian'
import { registerIssueCommands } from '@/features/issue/registerIssueCommands'
import { showUndoNotice } from '@/ui/components/undoNotice'
import { showConfirmModal } from '@/ui/modals/ConfirmModal'
import { navigationItems } from '@/ui/navigation/navigationItems'
import { setObsidianLanguage } from '@tests/utils/locale'
import { IssueScreen } from './issueScreen'
import { seedPath, seedVault } from './issueSeed'
import { IssueVault } from './issueVault'

jest.mock('obsidian', () => ({
  ...jest.requireActual<Record<string, unknown>>('obsidian'),
  Menu: jest.requireActual<{ FakeMenu: unknown }>('@tests/support/obsidianMenu').FakeMenu,
  stringifyYaml: (value: unknown) => jest.requireActual<{ stringify: (value: unknown) => string }>('yaml').stringify(value),
}))
jest.mock('@/ui/components/undoNotice', () => ({ showUndoNotice: jest.fn() }))
jest.mock('@/ui/modals/ConfirmModal', () => ({ showConfirmModal: jest.fn(async () => true) }))

const WHY_NOT_KNOWN = '講座の事を、知られていないのか'
const YOUTUBE = 'YouTube の終わりで講座を話すと、申し込みが増える'
const LOST = 'おまけを増やすと、申し込みが増える'
const WHY_NOT_WANTED = '知っていても、欲しいと思われていないのか'
const WHY_NOT_MORE = '講座に来る人は、なぜ増えないのか'
const REVIEW = '朝のレビューは、なぜ続かないのか'

let screen: IssueScreen

async function open(vault: IssueVault = seedVault(), settings = {}): Promise<IssueScreen> {
  screen = new IssueScreen(vault, settings)
  await screen.open()
  return screen
}

const notices = () => jest.mocked(Notice).mock.calls.map(([text]) => text)
const confirmed = () => jest.mocked(showConfirmModal).mock.calls.at(-1)?.[1]
const hidden = () => document.querySelector('.issue-filter__hidden')?.textContent ?? null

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

describe('adding under an issue', () => {
  const START = [WHY_NOT_KNOWN, '💡 仮説を足す', '.goal-tree__add-child'] as const

  test('Enter adds one after another, under the issue it was opened on', async () => {
    const { vault } = await open()
    await screen.choose(...START)
    for (const title of ['試す事1', '試す事2']) {
      screen.type(screen.addInput!, title)
      await screen.press(screen.addInput!, 'Enter')
      expect(vault.fields(`Issues/Hypothesis - ${title}.md`)).toMatchObject({ issue_type: 'hypothesis', status: 'idea', parent_issue_id: 'n2' })
      expect([screen.addInput?.value, document.activeElement]).toEqual(['', screen.addInput])
    }
    expect(screen.titles()).toEqual(expect.arrayContaining(['試す事1', '試す事2']))
  })

  test('the Enter that ends a conversion adds nothing', async () => {
    const { vault } = await open()
    await screen.choose(...START)
    const before = vault.snapshot()
    const input = screen.addInput!
    input.dispatchEvent(new CompositionEvent('compositionstart'))
    screen.type(input, '変換中')
    await screen.press(input, 'Enter', { isComposing: true })
    // iPhone and iPad: the conversion ends first, and its Enter comes as a plain one.
    input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await screen.settle()
    expect(vault.snapshot()).toEqual(before)
    expect(screen.addInput?.value).toBe('変換中')
  })

  test('a change elsewhere does not take the row away in the middle of a conversion', async () => {
    const { vault } = await open()
    await screen.choose(...START)
    const input = screen.addInput!
    input.dispatchEvent(new CompositionEvent('compositionstart'))
    screen.type(input, 'かんがえ')
    vault.add('Issues/Issue - 外で足した問い.md', '---\nissue_type: question\n---\n')
    await screen.settle()
    expect(input.isConnected).toBe(true)
    input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    await screen.settle()
    expect(screen.titles()).toContain('外で足した問い')
    expect(screen.addInput?.value).toBe('かんがえ')
  })

  test('a title that could not be added is back in the row', async () => {
    const { vault } = await open()
    await screen.choose(...START)
    vault.failOnce('create', 'Issues/Hypothesis - 大事な考え.md')
    screen.type(screen.addInput!, '大事な考え')
    await screen.press(screen.addInput!, 'Enter')
    expect(screen.addInput?.value).toBe('大事な考え')
    expect(notices()).toEqual(['保存できませんでした。'])
    await screen.press(screen.addInput!, 'Enter')
    expect(vault.has('Issues/Hypothesis - 大事な考え.md')).toBe(true)
  })

  test('with another issue in the place of the parent, nothing is added and the title stays', async () => {
    const { vault } = await open()
    await screen.choose(...START)
    vault.write(seedPath('n2'), vault.text(seedPath('n2')).replace('note_id: n2', 'note_id: other'))
    const before = vault.snapshot()
    screen.type(screen.addInput!, '大事な考え')
    await screen.press(screen.addInput!, 'Enter')
    expect(vault.snapshot()).toEqual(before)
    expect(screen.addInput?.value).toBe('大事な考え')
  })

  describe('with the parent renamed by another app', () => {
    const RENAMED = 'Issues/Issue - 外で変えた名前.md'
    const renameOutside = (vault: IssueVault) => {
      const text = vault.text(seedPath('n2'))
      vault.remove(seedPath('n2'))
      vault.add(RENAMED, text)
    }

    test.each([true, false])('Enter adds under it (pressed after the screen knows: %s)', async (isLate) => {
      const { vault } = await open()
      await screen.choose(...START)
      screen.type(screen.addInput!, '足す題')
      renameOutside(vault)
      if (isLate) await screen.settle()
      await screen.press(screen.addInput!, 'Enter')
      expect(vault.fields('Issues/Hypothesis - 足す題.md')).toMatchObject({
        parent_issue: '[[Issue - 外で変えた名前]]',
        parent_issue_id: 'n2',
      })
      expect([screen.addInput?.value, notices()]).toEqual(['', []])
      expect(screen.addInput?.closest('.taskchute-tree__children')?.parentElement?.dataset.treeId).toBe(RENAMED)
    })

    test('and copied, nothing is added and the title stays', async () => {
      const { vault } = await open()
      await screen.choose(...START)
      screen.type(screen.addInput!, '足す題')
      renameOutside(vault)
      vault.add('Issues/Issue - 写し.md', vault.text(RENAMED))
      const before = vault.snapshot()
      await screen.settle()
      await screen.press(screen.addInput!, 'Enter')
      expect([screen.addInput?.value, vault.snapshot()]).toEqual(['足す題', before])
    })
  })

  test('Escape closes the row, but not the one that ends a conversion', async () => {
    await open()
    await screen.choose(...START)
    const input = screen.addInput!
    screen.type(input, '長い題の前半')
    input.dispatchEvent(new CompositionEvent('compositionstart'))
    await screen.press(input, 'Escape', { isComposing: true })
    expect(screen.addInput?.value).toBe('長い題の前半')
    // iPhone and iPad: the conversion ends first, and its Escape comes as a plain one.
    input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await screen.settle()
    expect(screen.addInput?.value).toBe('長い題の前半')
    await screen.press(screen.addInput!, 'Escape')
    expect(screen.addInput).toBeNull()
  })

  test('what was made stays in sight though the filter would hide it', async () => {
    await open(seedVault(), { issueTreeFilter: { statuses: ['won'], link: 'all', hideAnswered: false, showValues: false } })
    await screen.choose(WHY_NOT_WANTED, '💡 仮説を足す', '.goal-tree__add-child')
    screen.type(screen.addInput!, '作った物')
    await screen.press(screen.addInput!, 'Enter')
    expect(screen.titles()).toContain('作った物')
  })
})

describe('the card', () => {
  test('a state that is not an idea shows what came of it, and each is written to the note', async () => {
    const { vault } = await open()
    await screen.pick('受講した人に話してもらうと、申し込みが増える')
    expect(document.querySelector('[data-field="learning"]')).toBeNull()
    await screen.click('実行中')
    await screen.write('result', '12')
    await screen.write('learning', '話す人で変わる')
    const text = vault.text(seedPath('n4'))
    expect(vault.fields(seedPath('n4'))).toMatchObject({ status: 'testing', result: 12 })
    expect(text).toContain('## 学び\n\n話す人で変わる')
  })

  test('a note edited elsewhere shows on the screen, and what is being typed stays', async () => {
    const { vault } = await open()
    await screen.pick(YOUTUBE)
    screen.type(screen.field('reason'), '書きかけ')
    vault.write(seedPath('n3'), vault.text(seedPath('n3')).replace('status: testing', 'status: won\naim: 30'))
    await screen.settle()
    expect(screen.field('reason').value).toBe('書きかけ')
    expect(screen.row(YOUTUBE).textContent).toContain('勝ち')
    screen.field('reason').blur()
    await screen.settle()
    expect([screen.field('reason').value, screen.field('aim').value]).toEqual(['書きかけ', '30'])
    expect(vault.text(seedPath('n3'))).toContain('書きかけ')
  })

  test('a refused text is there again after the screen was closed and opened', async () => {
    const { vault } = await open()
    await screen.pick(REVIEW)
    screen.type(screen.field('background'), '画面の文')
    vault.write(seedPath('n14'), `${vault.text(seedPath('n14'))}## 背景\n\nノートの文\n`)
    screen.field('background').blur()
    await screen.settle()
    await screen.close()
    await screen.open()
    await screen.pick(REVIEW)
    expect(screen.field('background').value).toBe('画面の文')
    expect(vault.text(seedPath('n14'))).toContain('ノートの文')
    await screen.click('最新の内容を表示')
    expect(screen.field('background').value).toBe('ノートの文')
  })

  test('closing the screen, or opening another card, with the cursor in a field saves it', async () => {
    const { vault } = await open()
    await screen.pick(REVIEW)
    screen.type(screen.field('background'), '途中の文')
    await screen.show(seedPath('n11'))
    expect(vault.text(seedPath('n14'))).toContain('途中の文')
    screen.type(screen.field('background'), '閉じる前の文')
    await screen.close()
    expect(vault.text(seedPath('n11'))).toContain('閉じる前の文')
  })

  test('a new title goes to the row, and the card stays open on the same note', async () => {
    const { vault } = await open()
    await screen.pick(REVIEW)
    await screen.write('title', '朝のレビューは、なぜ3日で止まるのか')
    expect(vault.has('Issues/Issue - 朝のレビューは、なぜ3日で止まるのか.md')).toBe(true)
    expect(screen.titles()).toContain('朝のレビューは、なぜ3日で止まるのか')
    expect(screen.field('title').value).toBe('朝のレビューは、なぜ3日で止まるのか')
  })
})

describe('a note that cannot be read', () => {
  const body = () => document.querySelector('.issues-view__body')
  const OTHER = '受講した人は、なぜ途中で来なくなるのか'

  test('its card says so, in place of the one before, and goes back to the list', async () => {
    const { vault } = await open()
    await screen.pick(REVIEW)
    vault.failOnce('read', seedPath('n11'))
    screen.row(OTHER).click()
    await jest.advanceTimersByTimeAsync(50)
    expect(document.querySelector('.issue-row.is-selected')?.textContent).toContain(OTHER)
    expect(document.querySelector('.issues-view__card')?.textContent).toContain('ノートを読めませんでした')
    expect([document.querySelector('[data-field]'), body()?.classList.contains('is-showing-card')]).toEqual([null, true])
    screen.button('一覧').click()
    await jest.advanceTimersByTimeAsync(50)
    expect(body()?.classList.contains('is-showing-card')).toBe(false)
    await screen.pick(OTHER)
    expect(screen.field('title').value).toBe(OTHER)
  })

  test('what was typed into the card before is in its own note', async () => {
    const { vault } = await open()
    await screen.pick(REVIEW)
    screen.type(screen.field('background'), '途中の文')
    vault.failOnce('read', seedPath('n11'))
    screen.row(OTHER).click()
    await jest.advanceTimersByTimeAsync(50)
    expect(vault.text(seedPath('n14'))).toContain('途中の文')
    expect(vault.text(seedPath('n11'))).not.toContain('途中の文')
  })

  test('a card that is open already stays', async () => {
    const { vault } = await open()
    await screen.pick(REVIEW)
    vault.failOnce('read', seedPath('n14'))
    await jest.advanceTimersByTimeAsync(0)
    await screen.settle()
    expect(screen.field('title').value).toBe(REVIEW)
  })
})

describe('the filter', () => {
  test('hides, says how many, and is there when the screen is opened again', async () => {
    await open()
    expect(hidden()).toBeNull()
    document.querySelector<HTMLElement>('.goal-tree-filter__button')?.click()
    await screen.click('勝ち')
    expect(screen.titles()).toEqual([WHY_NOT_MORE, WHY_NOT_WANTED, '「朝の迷いが無くなる」と先に書くと、申し込みが増える'])
    expect(hidden()).toBe('12 件を隠しています')
    expect(screen.settings.issueTreeFilter?.statuses).toEqual(['won'])
    expect(screen.saveSettings).toHaveBeenCalled()
    await screen.close()
    await screen.open()
    expect(hidden()).toBe('12 件を隠しています')
  })
})

describe('moving', () => {
  test('offers only what is possible', async () => {
    await open()
    expect(screen.menuOf(YOUTUBE)).not.toContain('いちばん上にする')
    expect(screen.menuOf(YOUTUBE)).toEqual(expect.arrayContaining(['1つ下へ', '別の問いの下へ…']))
    expect(screen.menuOf(YOUTUBE)).not.toContain('1つ上へ')
    expect(screen.menuOf(WHY_NOT_KNOWN)).toContain('いちばん上にする')
    expect(screen.menuOf(WHY_NOT_MORE)).not.toContain('いちばん上にする')
  })

  test('an issue goes to the top, and takes what is under it along', async () => {
    const { vault } = await open()
    await screen.choose(WHY_NOT_KNOWN, 'いちばん上にする')
    const fields = vault.fields(seedPath('n2'))
    expect([fields?.parent_issue, fields?.parent_issue_id]).toEqual([undefined, undefined])
    expect(vault.fields(seedPath('n3'))?.parent_issue_id).toBe('n2')
    expect(screen.titles().indexOf(WHY_NOT_KNOWN)).toBeGreaterThan(screen.titles().indexOf(REVIEW))
    expect(screen.titles().indexOf(YOUTUBE)).toBe(screen.titles().indexOf(WHY_NOT_KNOWN) + 1)
  })

  test('an issue whose parent is gone says so, and stays at the top once told to', async () => {
    const vault = new IssueVault({
      'Issues/Issue - 迷子.md': '---\nissue_type: question\nparent_issue: "[[Issue - 消えた]]"\nparent_issue_id: gone\n---\n',
    })
    await open(vault)
    expect(screen.row('迷子').textContent).toContain('上の問いが見つかりません')
    await screen.choose('迷子', 'いちばん上にする')
    expect(vault.fields('Issues/Issue - 迷子.md')).toEqual({ issue_type: 'question' })
    expect(screen.row('迷子').textContent).not.toContain('見つかりません')
  })
})

describe('deleting', () => {
  test('says how many go along, and brings every one back', async () => {
    const { vault } = await open()
    const before = vault.snapshot()
    await screen.choose(WHY_NOT_WANTED, '削除')
    expect(confirmed()?.description).toContain('下にある 3 件も一緒に消えます')
    expect(['n5', 'n6', 'n7', 'n8'].map((id) => vault.has(seedPath(id)))).toEqual([false, false, false, false])
    const [message, undo] = jest.mocked(showUndoNotice).mock.calls[0]
    expect(message).toBe('4 件を削除しました')
    undo()
    await screen.settle()
    expect(vault.snapshot()).toEqual(before)
    expect(screen.titles()).toContain(LOST)
  })

  test('nothing goes when the answer is no', async () => {
    const { vault } = await open()
    const before = vault.snapshot()
    jest.mocked(showConfirmModal).mockResolvedValueOnce(false)
    await screen.choose(LOST, '削除')
    expect(vault.snapshot()).toEqual(before)
  })

  test('every lost hypothesis at once, also a hidden one, with their number said first', async () => {
    const { vault } = await open(seedVault(), { issueTreeFilter: { statuses: ['won'], link: 'all', hideAnswered: false, showValues: false } })
    document.querySelector<HTMLElement>('.goal-tree-filter__button')?.click()
    await screen.click('負けた仮説をまとめて消す（1 件）')
    expect(confirmed()?.title).toBe('負けた仮説 1 件を削除しますか？')
    expect([vault.has(seedPath('n8')), vault.has(seedPath('n7'))]).toEqual([false, true])
  })

  describe('every lost hypothesis, with one that is not lost any more', () => {
    const LOST_TOO = 'Issues/Hypothesis - これも負け.md'
    const withTwo = () => {
      const vault = seedVault()
      vault.add(LOST_TOO, vault.text(seedPath('n8')).replace('note_id: n8', 'note_id: n8b'))
      return vault
    }
    const won = (vault: IssueVault) => vault.write(seedPath('n8'), vault.text(seedPath('n8')).replace('status: lost', 'status: won'))
    const pressTrashLost = async (count: number) => {
      document.querySelector<HTMLElement>('.goal-tree-filter__button')?.click()
      await screen.click(`負けた仮説をまとめて消す（${count} 件）`)
    }

    test('since the question was asked: it stays, and the others go', async () => {
      const { vault } = await open(withTwo())
      jest.mocked(showConfirmModal).mockImplementationOnce(async () => {
        won(vault)
        return true
      })
      await pressTrashLost(2)
      expect([vault.has(seedPath('n8')), vault.has(LOST_TOO)]).toEqual([true, false])
      expect(jest.mocked(showUndoNotice).mock.calls.map(([message]) => message)).toEqual(['1 件を削除しました'])
    })

    test('and that Obsidian has not read yet: it stays too', async () => {
      const { vault } = await open(withTwo())
      vault.indexing = false
      won(vault)
      await pressTrashLost(2)
      expect([vault.has(seedPath('n8')), vault.has(LOST_TOO)]).toEqual([true, false])
    })

    test('and no other: nothing goes, and it says so', async () => {
      const { vault } = await open()
      await screen.pick(LOST)
      screen.button('勝ち').click()
      await pressTrashLost(1)
      expect(vault.fields(seedPath('n8'))?.status).toBe('won')
      expect(showUndoNotice).not.toHaveBeenCalled()
      expect(notices()).toEqual([expect.stringContaining('削除できませんでした')])
    })
  })

  test('after one that could not be deleted, what was deleted can still be brought back', async () => {
    const { vault } = await open()
    const before = vault.snapshot()
    vault.failOnce('trash', seedPath('n7'))
    await screen.choose(WHY_NOT_WANTED, '削除')
    expect(vault.snapshot()).not.toEqual(before)
    jest.mocked(showUndoNotice).mock.calls[0][1]()
    await screen.settle()
    expect(vault.snapshot()).toEqual(before)
  })
})

describe('notes whose parent was written by hand', () => {
  const BY_HAND = 'Issues/Hypothesis - 手で書いた.md'
  const byHand = () => {
    const vault = seedVault()
    vault.add(BY_HAND, '---\nissue_type: hypothesis\nparent_issue: "[[Issue - 朝のレビューは、なぜ続かないのか]]"\n---\n')
    return vault
  }

  test('are listed first, and written only once that is agreed to', async () => {
    const vault = byHand()
    await open(vault)
    const before = vault.snapshot()
    expect(screen.row('手で書いた').textContent).toContain('上の問いに、まだつないでいません')
    await screen.click('まとめて置く')
    expect(document.querySelector('.issue-place')?.textContent).toBe(`手で書いた→ ${REVIEW}`)
    expect(vault.snapshot()).toEqual(before)
    Array.from(document.querySelectorAll<HTMLElement>('.modal-button-container button')).at(-1)?.click()
    await screen.settle()
    expect(vault.fields(BY_HAND)?.parent_issue_id).toBe('n14')
    expect(document.querySelector('.issues-view__place')).toBeNull()
  })

  test('one that could not be written is told with the reason', async () => {
    const vault = byHand()
    await open(vault)
    await screen.click('まとめて置く')
    vault.write(BY_HAND, '---\nissue_type: hypothesis\n---\n')
    Array.from(document.querySelectorAll<HTMLElement>('.modal-button-container button')).at(-1)?.click()
    await screen.settle()
    expect(document.querySelector('.issue-place')?.textContent).toContain('その間に変わりました')
  })

  test('there is no button when there is none', async () => {
    await open()
    expect(document.querySelector('.issues-view__place')).toBeNull()
  })
})

describe('with issues turned off', () => {
  const entries = (issueFeatureEnabled?: boolean) => navigationItems({ issueFeatureEnabled }, (_key, fallback) => fallback).map(({ key }) => key)

  test('there is no place for them, no command, and no note is read or written', async () => {
    expect(entries()).not.toContain('issues')
    expect(entries(true)).toContain('issues')
    const { vault } = await open(seedVault(), { issueFeatureEnabled: false })
    const before = vault.snapshot()
    const addCommand = jest.fn()
    registerIssueCommands({ app: vault.app, settings: screen.settings, addCommand })
    const shown = () => addCommand.mock.calls.map(([command]) => (command as { checkCallback: (checking: boolean) => boolean }).checkCallback(true))
    expect(shown()).toEqual([false, false])
    expect(screen.titles()).toEqual([])
    expect(vault.snapshot()).toEqual(before)
    screen.settings.issueFeatureEnabled = true
    expect(shown()).toEqual([true, true])
  })
})

test('a closed screen listens to nothing and draws nothing', async () => {
  await open()
  expect(screen.listening).toBeGreaterThan(0)
  await screen.close()
  expect(screen.listening).toBe(0)
  expect(jest.getTimerCount()).toBe(0)
})
