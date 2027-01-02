import { IssueRepository } from '@/features/issue/IssueRepository'
import { IssueCardEditor } from '@/features/issue/ui/IssueCardEditor'
import { ChangedElsewhereError } from '@/utils/changedElsewhere'
import { setObsidianLanguage } from '@tests/utils/locale'
import { IssueVault } from './issueVault'

const ISSUE = 'Issues/Issue - 続かないのはなぜ.md'
const note = (id: string, body = '') => `---\nissue_type: question\nstatus: open\nnote_id: ${id}\n---\n## 背景\n\n${body}\n\n## 答え\n`

async function openCard(text = note('q1', '朝は静か')) {
  const vault = new IssueVault({ [ISSUE]: text })
  const repository = new IssueRepository(vault.app, 'Issues')
  const onFailed = jest.fn()
  const onStale = jest.fn()
  const open = async () => new IssueCardEditor(await repository.readCard(vault.file(ISSUE)), { repository, onFailed, onStale })
  return { vault, repository, onFailed, onStale, open, editor: await open() }
}

beforeEach(() => setObsidianLanguage('ja'))

describe('what is typed into a card', () => {
  test.each([
    ['title', '別の題'],
    ['aim', '12月に30人'],
    ['due', '2027-02-01'],
    ['background', '書いた背景'],
  ] as const)('%s does not get into another issue that took the place of the note', async (field, text) => {
    const { vault, editor, onFailed } = await openCard()
    editor.type(field, text)
    vault.write(ISSUE, note('q2', 'ほかの問いの背景'))
    const before = vault.snapshot()

    await expect(editor.save(field)).resolves.toBe(false)
    expect(vault.snapshot()).toEqual(before)
    expect(onFailed).toHaveBeenCalledWith(expect.any(ChangedElsewhereError))
    expect(editor.textOf(field)).toBe(text)
  })

  test('a text the note changed under is not saved, stays for a card drawn later, and is given up when asked', async () => {
    const { vault, editor, open, onStale } = await openCard()
    editor.type('background', '画面で書いた')
    vault.write(ISSUE, note('q1', 'ノートで書いた'))
    await expect(editor.save('background')).resolves.toBe(false)
    expect(vault.text(ISSUE)).toBe(note('q1', 'ノートで書いた'))

    const later = await open()
    expect([later.textOf('background'), later.isUnsaved('background')]).toEqual(['画面で書いた', true])
    // Seen in the newer card, it is still not what the person wrote over.
    await expect(later.save('background')).resolves.toBe(false)
    later.type('background', '画面で書いた。その続き')
    await expect(later.save('background')).resolves.toBe(false)
    expect(vault.text(ISSUE)).toContain('ノートで書いた')

    later.showLatest('background')
    expect(onStale).toHaveBeenCalled()
    expect([later.textOf('background'), later.isUnsaved('background')]).toEqual(['ノートで書いた', false])
  })

  test('a write that fails is tried again with the next save', async () => {
    const { vault, editor } = await openCard()
    editor.type('background', '書いた')
    vault.failOnce('process', ISSUE)
    await expect(editor.save('background')).resolves.toBe(false)
    expect(editor.textOf('background')).toBe('書いた')
    await expect(editor.save('background')).resolves.toBe(true)
    expect(vault.text(ISSUE)).toContain('書いた')
  })

  test('what is typed while a save is under way is kept, and saved with the next', async () => {
    const { vault, editor } = await openCard()
    editor.type('background', '1つ目')
    const first = editor.save('background')
    vault.beforeOnce('process', ISSUE, () => editor.type('background', '1つ目と2つ目'))
    await first
    expect([editor.textOf('background'), editor.isUnsaved('background')]).toEqual(['1つ目と2つ目', true])
    await expect(editor.save('background')).resolves.toBe(true)
    expect(vault.text(ISSUE)).toContain('1つ目と2つ目')
  })

  test('going back to the text from before while it is being saved over is a change too', async () => {
    const { vault, editor } = await openCard()
    editor.type('background', '書き直した')
    const first = editor.save('background')
    vault.beforeOnce('process', ISSUE, () => editor.type('background', '朝は静か'))
    await first
    await editor.save('background')
    expect(vault.text(ISSUE)).toBe(note('q1', '朝は静か'))
  })

  test('saves one after another while the cache of Obsidian is behind', async () => {
    const { vault, editor } = await openCard()
    vault.indexing = false
    for (const text of ['10人', '20人', '30人']) {
      editor.type('aim', text)
      await expect(editor.save('aim')).resolves.toBe(true)
    }
    editor.setStatus('answered')
    await editor.settled()
    editor.setStatus('open')
    await editor.settled()
    expect(vault.fields(ISSUE)).toMatchObject({ aim: '30人', status: 'open' })
  })

  test('a number is written as one, and only where it reads the same', async () => {
    const { vault, editor } = await openCard()
    for (const [text, value] of [['30', 30], ['007', '007'], ['45%', '45%'], ['', undefined]] as const) {
      editor.type('aim', text)
      await editor.save('aim')
      expect(vault.fields(ISSUE)?.aim).toBe(value)
    }
  })

  test('an emptied title becomes the one it was, and is no error', async () => {
    const { vault, editor, onFailed } = await openCard()
    editor.type('title', '  ')
    await expect(editor.save('title')).resolves.toBe(true)
    expect(editor.textOf('title')).toBe('続かないのはなぜ')
    expect([vault.has(ISSUE), onFailed.mock.calls]).toEqual([true, []])
  })

  test('a screen that closes saves what was typed, but not what was refused before', async () => {
    const { vault, editor, onFailed } = await openCard()
    editor.type('background', '画面で書いた')
    vault.write(ISSUE, note('q1', 'ノートで書いた'))
    await editor.save('background')
    editor.type('aim', '30人')
    await editor.saveAll()
    expect(vault.fields(ISSUE)?.aim).toBe('30人')
    expect(vault.text(ISSUE)).toContain('ノートで書いた')
    expect(onFailed).toHaveBeenCalledTimes(1)
  })
})

describe('IssueRepository.clearParent', () => {
  const lost = (link: string) => `---\nissue_type: question\nstatus: open\nnote_id: q1\nparent_issue: "[[${link}]]"\nparent_issue_id: gone\norder: 3\n---\n本文\n`

  test('takes both lines of the parent that is not found, and nothing else', async () => {
    const { vault, repository } = await openCard(lost('Issue - 消えた'))
    await repository.clearParent(repository.list()[0])
    expect(vault.text(ISSUE)).toBe('---\nissue_type: question\nstatus: open\nnote_id: q1\norder: 3\n---\n本文\n')
  })

  test.each([
    ['another issue is there', lost('Issue - 消えた').replace('note_id: q1', 'note_id: q2')],
    ['it names another parent by now', lost('Issue - 別の問い')],
    ['it is a hypothesis by now', lost('Issue - 消えた').replace('question', 'hypothesis')],
  ])('writes nothing when %s', async (_name, now) => {
    const { vault, repository } = await openCard(lost('Issue - 消えた'))
    const [shown] = repository.list()
    vault.write(ISSUE, now)
    await expect(repository.clearParent(shown)).rejects.toThrow()
    expect(vault.text(ISSUE)).toBe(now)
  })
})
