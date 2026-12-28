import { receiveProposal } from '@/features/goal/proposal/receiveProposal'
import { proposalRetry } from '@/features/goal/proposal/proposalRetry'
import type { AiProposal } from '@/features/goal/proposal/AiProposal'
import { TFile, type App } from 'obsidian'
import { setObsidianLanguage } from '@tests/utils/locale'
import { ProjectUpdateConfirmModal } from '@/features/goal/proposal/ProjectUpdateConfirmModal'
import { path, record, rules, header, tick, modal, save, check, submit, fixture } from './proposalFixture'

beforeEach(() => { jest.useFakeTimers() })
afterEach(() => { document.body.replaceChildren(); jest.restoreAllMocks(); jest.useRealTimers() })

test.each(['cancel', 'close', 'backdrop', 'unload'])('opening and %s write nothing', async action => {
  const s = fixture()
  const before = [...s.files]
  await s.review()
  expect(save().disabled).toBe(true)
  expect(modal().querySelectorAll('input:checked')).toHaveLength(0)
  save().dispatchEvent(new MouseEvent('click'))
  check('purpose').click()
  if (action === 'unload') s.stop()
  else document.querySelector<HTMLElement>(action === 'close' ? '.modal-close-button' :
    action === 'backdrop' ? '.modal-bg' : '.taskchute-proposal-confirm__footer button')!.click()
  await tick()
  expect(modal()).toBeNull()
  expect([...s.files]).toEqual(before)
  expect(s.create).not.toHaveBeenCalled()
})

const update = { purpose: 'Preview', successLine: 'Two' }

async function receiveGoal(before: string, fields: Partial<typeof update> = update) {
  const s = fixture(false, false)
  s.files.set(s.note, before)
  const proposal: AiProposal = { version: 1, target: { kind: 'goal', name: 'Site' }, update: fields, tasks: [], goals: [], log: [] }
  const text = JSON.stringify(proposal)
  s.files.set(path, text)
  const app = s.host.app as unknown as App
  const atReview: string[] = []
  const result = await receiveProposal({
    app, createTask: jest.fn(), goalFolder: 'Goals', headings: { purpose: '目的', successLine: '達成ライン', notes: 'メモ' },
    notify: s.notify,
    confirmProjectUpdate: async request => {
      atReview.push(s.files.get(s.note)!)
      return { purpose: !!request.purpose, successLine: !!request.successLine }
    },
  }, text, s.target, 'goal')
  const retry = proposalRetry(app.vault.adapter, path, text)
  await retry.save(proposal, result)
  return { ...s, result, atReview, pending: (await retry.read())(proposal)?.proposal.update }
}

test.each(['目的', '達成ライン'])('checks the result of adding a blank field under # %s before saving either field', async heading => {
  const before = '# ' + heading + '\n\nBuild'
  const s = await receiveGoal(before)
  expect(s.files.get(s.note)).toBe(before)
  expect(s.atReview).toEqual([])
  expect(s.notify).toHaveBeenCalledTimes(1)
  expect(s.result?.updatedFields).toEqual([])
  expect(s.pending).toEqual(update)
})

test.each(['目的', '達成ライン'])('checks %s before filling its missing sibling from a conversation', async heading => {
  const before = '# ' + heading + '\n\nBuild\n\n## メモ\n\nFriday'
  const s = await receiveGoal(before)
  expect(s.atReview).toEqual([])
  expect(s.notify).toHaveBeenCalledTimes(1)
  expect(s.files.get(s.note)).toBe(before)
  expect(s.result?.updatedFields).toEqual([])
  expect(s.result?.failed).toMatchObject([{ kind: 'target' }])
  expect(s.pending).toEqual(update)
})

test.each([
  ['目的', { purpose: 'Preview' }],
  ['達成ライン', { successLine: 'Two' }],
] as const)('reviews a single unsafe %s and keeps it pending', async (heading, fields) => {
  const before = '# ' + heading + '\n\nBuild\n\n## メモ\n\nFriday'
  const s = await receiveGoal(before, fields)
  expect(s.atReview).toEqual([before])
  expect(s.files.get(s.note)).toBe(before)
  expect(s.notify).toHaveBeenCalledTimes(1)
  expect(s.pending).toEqual(fields)
})

test.each(['目的', '達成ライン'])('a fenced example under %s keeps both updates pending on receipt and retry', async heading => {
  const before = '## ' + heading + '\n\nBuild\n\n```md\n## メモ\nExample\n```\n'
  const s = await receiveGoal(before)
  expect(s.files.get(s.note)).toBe(before)
  expect(s.result?.updatedFields).toEqual([])
  expect(s.result?.failed).toMatchObject([{ kind: 'target' }])
  expect(s.pending).toEqual(update)
  const proposal = s.files.get(path)
  const stop = s.start()
  try {
    await s.review()
    check('purpose').click()
    check('successLine').click()
    expect(save().disabled).toBe(false)
    await submit()
    expect(modal()).toBeNull()
    expect(s.files.get(s.note)).toBe(before)
    expect(s.files.get(path)).toBe(proposal)
    await s.review()
    expect(check('purpose').disabled).toBe(false)
    expect(check('successLine').disabled).toBe(false)
  } finally {
    stop()
  }
})

test('a safe blank field is filled before reviewing the replacement', async () => {
  const s = await receiveGoal('## 目的\n\nBuild\n')
  expect(s.atReview).toEqual(['## 目的\n\nBuild\n\n## 達成ライン\n\nTwo\n'])
  expect(s.files.get(s.note)).toBe('## 目的\n\nPreview\n\n## 達成ライン\n\nTwo\n')
  expect(s.result?.updatedFields).toEqual(['successLine', 'purpose'])
})

test('both refused fields can be imported once after repairing the note', async () => {
  const s = await receiveGoal('# 目的\n\nBuild\n\n## メモ\n\nFriday')
  expect(s.pending).toEqual(update)
  s.files.set(s.note, '## 目的\n\nBuild\n\n## メモ\n\nFriday\n')
  setObsidianLanguage('ja')
  const stop = s.start()
  try {
    await s.review()
    check('purpose').click()
    check('successLine').click()
    await submit()
    expect(s.files.get(s.note)).toBe('## 目的\n\nPreview\n\n## メモ\n\nFriday\n\n## 達成ライン\n\nTwo\n')
    expect(s.files.has(path)).toBe(false)
  } finally {
    stop()
    setObsidianLanguage('en')
  }
})

test('goal sections, log and tasks can be selected independently across retries', async () => {
  const s = fixture()
  await s.review()
  expect(modal().textContent).toContain('Old purpose')
  expect(modal().textContent).toContain('New purpose')
  expect(check('goal-0')).toBeTruthy()
  check('purpose').click()
  check('task-0').click()
  check('log-0').click()
  await submit()
  expect(s.files.get(s.note)).toContain('New purpose')
  expect(s.files.get(s.note)).toContain('Old result')
  expect(s.files.get(path)).toBe(s.text)
  await s.review()
  for (const field of ['purpose', 'task-0', 'log-0']) expect(check(field).disabled).toBe(true)
  check('successLine').click()
  await submit()
  expect(s.create).toHaveBeenCalledTimes(1)
  expect(s.files.get(s.note)?.split('Started')).toHaveLength(2)
  expect(s.files.get(s.note)).toContain('New result')
})

test('one project approval, preserved properties, only selected fields and retry after partial failure', async () => {
  const s = fixture(true)
  const second = jest.spyOn(ProjectUpdateConfirmModal.prototype, 'open')
  s.create.mockRejectedValueOnce(new Error('failed'))
  await s.review()
  expect(modal().textContent).toContain(rules)
  for (const field of ['task-0', 'task-1', 'content', 'instructions']) check(field).click()
  await submit()
  expect(second).not.toHaveBeenCalled()
  expect(s.files.get(s.note)).toBe(header + 'New body\n')
  expect(s.files.get(rules)).toBe('---\ntype: guide\n---\n\nNew rules\n')
  expect(s.files.get(path)).toBe(s.text)
  await s.review()
  for (const field of ['content', 'instructions', 'task-1']) expect(check(field).disabled).toBe(true)
  check('task-0').click()
  await submit()
  expect(s.create.mock.calls.map(([name]) => name)).toEqual(['First', 'Next', 'First'])
  expect(s.files.has(path)).toBe(false)
  expect(s.files.get(record)).toContain('task:first')
})

test.each(['note', 'rules', 'proposal', 'record', 'missing', 'watch', 'duplicate'])('rejects stale approval after %s changes', async change => {
  const s = fixture(true)
  await s.review()
  for (const field of ['task-0', 'content', 'instructions']) check(field).click()
  if (change === 'watch') s.live()
  else if (change === 'duplicate') s.children.push(s.target)
  else if (change === 'missing') s.files.delete(path)
  else {
    const p = change === 'note' ? s.note : change === 'rules' ? rules : change === 'proposal' ? path : record
    s.files.set(p, (s.files.get(p) ?? '[]') + ' ')
  }
  const before = [...s.files]
  await submit()
  expect([...s.files]).toEqual(before)
  expect(s.create).not.toHaveBeenCalled()
  expect(s.vault.process).not.toHaveBeenCalled()
})

describe.each(['ja', 'en'] as const)('before saving (%s)', locale => {
  beforeEach(() => setObsidianLanguage(locale))
  afterEach(() => setObsidianLanguage('en'))

  test.each([
    ['busy', '通常のセッションがこの案を処理しています。', 'An active session is handling this proposal.'],
    ['missing', '設定したフォルダに宛先のノートが見つかりません。', 'No matching note was found in the configured folder.'],
    ['duplicate', '同名のノートが複数あり、宛先を特定できません。', 'More than one note matches the destination.'],
    ['noFolder', '宛先のフォルダを設定してください。', 'Set the destination folder before importing.'],
    ['badRecord', '反映記録を読み取れません。変更はありません。', 'Could not read the application record. No changes were made.'],
  ])('explains %s without writing or removing the proposal', async (reason, ja, en) => {
    const s = fixture()
    await s.review()
    check('task-0').click()
    check('purpose').click()
    if (reason === 'busy') s.live()
    if (reason === 'missing') {
      s.children.length = 0
      s.files.delete(s.note)
    }
    if (reason === 'duplicate') s.children.push(Object.assign(new TFile(), s.target, { path: 'Goals/Other/Site.md' }))
    if (reason === 'noFolder') s.host.settings.goalsFolder = ''
    if (reason === 'badRecord') s.files.set(record, '{')
    const before = [...s.files]
    s.notify.mockClear()
    await submit()
    expect([...s.files]).toEqual(before)
    expect(s.files.get(path)).toBe(s.text)
    expect(s.create).not.toHaveBeenCalled()
    expect(s.vault.process).not.toHaveBeenCalled()
    expect(s.adapter.write).not.toHaveBeenCalled()
    expect(s.adapter.remove).not.toHaveBeenCalled()
    expect(s.notify).toHaveBeenCalledTimes(1)
    const notice = s.notify.mock.calls[0][0] as DocumentFragment
    expect(notice.querySelector('.taskchute-proposal-notice')?.textContent).toBe((locale === 'ja' ? ja : en) + '\n' + path)
    expect(notice.querySelector('button')).toBeTruthy()
  })
})

test.each(['missing', 'duplicate', 'unset', 'invalid', 'bad record', 'read error'])('cannot import with %s', async reason => {
  const s = fixture()
  await tick()
  if (reason === 'missing') s.children.length = 0
  if (reason === 'duplicate') s.children.push(s.target)
  if (reason === 'unset') s.host.settings.goalsFolder = ''
  if (reason === 'invalid') s.files.set(path, '{')
  if (reason === 'bad record') s.files.set(record, '{}')
  if (reason === 'read error') s.vault.read.mockRejectedValueOnce(new Error('offline'))
  await s.review()
  expect(save().disabled).toBe(true)
  expect(modal().querySelector('[role="alert"]')).toBeTruthy()
  expect(s.adapter.write).not.toHaveBeenCalled()
})

test('unload during revalidation prevents all writes', async () => {
  const s = fixture()
  await s.review()
  check('purpose').click()
  s.vault.read.mockImplementationOnce(async () => { s.stop(); return s.files.get(s.note)! })
  s.notify.mockClear()
  await submit()
  expect(s.notify).not.toHaveBeenCalled()
  expect(s.files.get(path)).toBe(s.text)
  expect(s.vault.process).not.toHaveBeenCalled()
  expect(s.adapter.write).not.toHaveBeenCalled()
})

test('saving instructions first keeps only the project body available until it is saved', async () => {
  const s = fixture(true)
  const proposal = JSON.stringify({
    version: 1, target: { kind: 'project', name: 'Site' }, tasks: [],
    update: { content: 'New body', instructions: 'New rules' },
  })
  s.files.set(path, proposal)
  await s.review()
  check('instructions').click()
  await submit()
  expect(s.files.get(s.note)).toBe(header + 'Body\n')
  expect(s.files.get(rules)).toBe('---\ntype: guide\n---\n\nNew rules\n')
  expect(s.files.get(path)).toBe(proposal)
  expect(JSON.parse(s.files.get(record)!)).toEqual([expect.stringMatching(/^update:instructions:/)])
  await s.review()
  expect(check('instructions').disabled).toBe(true)
  expect(check('content').disabled).toBe(false)
  check('content').click()
  await submit()
  expect(s.files.get(s.note)).toBe(header + 'New body\n')
  expect(s.files.get(rules)).toBe('---\ntype: guide\n---\n\nNew rules\n')
  expect(s.files.has(path)).toBe(false)
  expect(JSON.parse(s.files.get(record)!)).toHaveLength(2)
})

test('selecting only the project body leaves the instructions and tasks untouched', async () => {
  const s = fixture(true)
  const before = s.files.get(rules)
  await s.review()
  check('content').click()
  await submit()
  expect(s.files.get(s.note)).toBe(header + 'New body\n')
  expect(s.files.get(rules)).toBe(before)
  expect(s.create).not.toHaveBeenCalled()
  expect(s.files.get(path)).toBe(s.text)
  await s.review()
  expect(check('content').disabled).toBe(true)
  expect(check('instructions').disabled).toBe(false)
})

test('late goal edits are checked inside the atomic section write', async () => {
  const s = fixture()
  await s.review()
  s.vault.process.mockImplementationOnce(async (f, change) => {
    s.files.set(f.path, 'External edit')
    s.files.set(f.path, change('External edit'))
  })
  check('purpose').click()
  await submit()
  expect(s.notify.mock.calls.at(-1)?.[0].textContent).toContain('Could not finish applying the selection.')
  expect(s.files.get(s.note)).toBe('External edit')
  expect(s.files.has(record)).toBe(false)
  expect(s.files.get(path)).toBe(s.text)
})

test('a failed instructions save records only the successful body', async () => {
  const s = fixture(true)
  s.vault.process.mockImplementation(async (f, change) => {
    if (f.path === rules) throw new Error('denied')
    s.files.set(f.path, change(s.files.get(f.path)!))
  })
  await s.review()
  check('content').click()
  check('instructions').click()
  await submit()
  expect(s.notify.mock.calls.at(-1)?.[0].textContent).toContain('Some items remain.')
  await s.review()
  expect(check('content').disabled).toBe(true)
  expect(check('instructions').disabled).toBe(false)
  expect(s.files.get(path)).toBe(s.text)
})

test.each(['write', 'readback', 'delete'])('a failed record or cleanup (%s) leaves the original intact', async failure => {
  const s = fixture(true)
  if (failure === 'write') s.nextRecordWrite(() => Promise.reject(new Error('offline')))
  if (failure === 'readback') s.nextRecordWrite(() => Promise.resolve())
  if (failure === 'delete') s.adapter.remove.mockRejectedValueOnce(new Error('offline'))
  await s.review()
  for (const field of ['content', 'instructions', 'task-0', 'task-1']) check(field).click()
  await submit()
  expect(s.files.get(path)).toBe(s.text)
  if (failure === 'delete') {
    expect(s.adapter.remove).toHaveBeenCalledTimes(1)
    s.stop()
    s.notify.mockClear()
    s.start()
    await tick()
    expect(s.notify).not.toHaveBeenCalled()
    s.files.set(path, s.text.replace('New rules', 'Revised rules'))
    await jest.advanceTimersByTimeAsync(30_000)
    await s.review()
    expect(check('content').disabled).toBe(true)
    expect(check('instructions').disabled).toBe(false)
  } else {
    expect(s.adapter.remove).not.toHaveBeenCalled()
    expect(s.notify).toHaveBeenCalledWith(expect.stringContaining('could not be recorded'), 15_000)
  }
})

test('a live watch acquired after notification prevents opening an actionable review', async () => {
  const s = fixture()
  await tick()
  s.live()
  await s.review()
  expect(save().disabled).toBe(true)
  expect(modal().textContent).toContain('active session')
  expect(s.adapter.write).not.toHaveBeenCalled()
})

test('an old notification cannot open after unload during preview', async () => {
  const s = fixture()
  await tick()
  s.vault.read.mockImplementationOnce(async () => { s.stop(); return 'Old note' })
  s.notify.mock.calls[0][0].querySelector('button').click()
  await tick()
  expect(modal()).toBeNull()
  expect(s.adapter.write).not.toHaveBeenCalled()
})

test.each([true, false])('selected tasks pass the link and memo at creation (project=%s)', async project => {
  const s = fixture(project)
  const text = s.text.replace('"name":"First"', '"name":"First","memo":"Bring notes"')
  s.files.set(path, text)
  await s.review()
  check('task-0').click()
  await submit()
  const link = project ? { key: 'project', basename: 'Site' } : { key: 'goal', note: s.target }
  expect(s.create).toHaveBeenCalledWith('First', expect.any(String), undefined, { link, memo: 'Bring notes' })
  expect(JSON.parse(s.files.get(record)!)).toEqual(['task:first'])
  expect(s.files.get(path)).toBe(text)
})
