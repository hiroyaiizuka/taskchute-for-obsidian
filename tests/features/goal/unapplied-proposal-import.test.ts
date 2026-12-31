import { TFile, TFolder } from 'obsidian'
import { PathService } from '@/services/PathService'
import { setObsidianLanguage } from '@tests/utils/locale'
import { ProjectUpdateConfirmModal } from '@/features/goal/proposal/ProjectUpdateConfirmModal'
import { path, record, rules, header, tick, modal, save, check, submit, fixture } from './proposalFixture'

beforeEach(() => { jest.useFakeTimers() })
afterEach(() => { document.body.replaceChildren(); jest.restoreAllMocks(); jest.useRealTimers() })

test.each(['Tasks', 'cancel'])('Review asks which task folder to use before showing a pending task (%s)', async choice => {
  const s = fixture()
  const lookup = s.vault.getAbstractFileByPath
  s.vault.getAbstractFileByPath = p => {
    if (p !== 'TaskChute/Task' && p !== 'TaskChute/Tasks') return lookup(p)
    const note = Object.assign(new TFile(), { path: p + '/Other.md', basename: 'Other', extension: 'md' })
    return Object.assign(Object.create(TFolder.prototype) as TFolder, { path: p, children: [note] })
  }
  const paths = new PathService(s.host as unknown as ConstructorParameters<typeof PathService>[0])
  Object.assign(s.host, { pathManager: paths })
  const before = [...s.files]
  await tick()
  expect(document.querySelector('[data-folder-choice]')).toBeNull()
  const notice = s.notify.mock.calls[0][0] as DocumentFragment
  notice.querySelector('button')!.click()
  await tick()
  expect(document.body.textContent).toContain('TaskChute/Tasks')
  expect(modal()).toBeNull()
  if (choice === 'cancel') {
    document.querySelector<HTMLElement>('.modal-bg')!.click()
    await tick()
    expect(modal()).toBeNull()
    expect(paths.peekGroupFolderPath('task')).toBeNull()
  } else {
    document.querySelector<HTMLButtonElement>('[data-folder-choice="Tasks"]')!.click()
    await tick()
    expect(paths.getTaskFolderPath()).toBe('TaskChute/Tasks')
    expect(check('task-0').disabled).toBe(false)
    expect(save().disabled).toBe(true)
  }
  expect([...s.files]).toEqual(before)
  expect(s.create).not.toHaveBeenCalled()
  s.stop()
})

test('Review shows a read error when the task folders cannot be listed', async () => {
  const s = fixture()
  const lookup = s.vault.getAbstractFileByPath
  const folder = Object.assign(Object.create(TFolder.prototype) as TFolder, { path: 'TaskChute/Task', children: [] })
  s.vault.getAbstractFileByPath = p => p === folder.path ? folder : lookup(p)
  Object.assign(s.host, { pathManager: new PathService(s.host as unknown as ConstructorParameters<typeof PathService>[0]) })
  await tick()
  s.adapter.list.mockRejectedValue(Object.assign(new Error('Permission denied'), { code: 'EPERM' }))
  const notice = s.notify.mock.calls[0][0] as DocumentFragment
  notice.querySelector('button')!.click()
  await tick()
  expect(document.body.textContent).toContain('Could not read the proposal, application record, or destination.')
  expect(s.files.get(path)).toBe(s.text)
  expect(s.create).not.toHaveBeenCalled()
  s.stop()
})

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
    expect(notice.querySelector('.taskchute-proposal-notice')?.textContent).toBe(locale === 'ja' ? ja : en)
    expect(notice.textContent).not.toContain('.taskchute')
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
  const section = check('instructions').closest('section')!
  expect(section.textContent).toContain('✓ Already applied')
  expect({
    path: section.querySelector('.taskchute-proposal-confirm__path')?.textContent,
    diff: section.querySelector('.taskchute-proposal-diff')?.textContent,
  }).toEqual({ path: rules, diff: 'No changes' })
  expect(check('content').disabled).toBe(false)
  check('content').click()
  await submit()
  expect(s.files.get(s.note)).toBe(header + 'New body\n')
  expect(s.files.get(rules)).toBe('---\ntype: guide\n---\n\nNew rules\n')
  expect(s.vault.process.mock.calls.filter(([file]) => file.path === rules)).toHaveLength(1)
  expect(s.files.has(path)).toBe(false)
  expect(JSON.parse(s.files.get(record)!)).toHaveLength(2)
})

test.each(['edited', 'unreadable'])('already saved instructions are for display only when %s', async state => {
  const s = fixture(true)
  await s.review()
  check('instructions').click()
  await submit()
  if (state === 'edited') {
    s.files.set(rules, 'Edited rules\n')
  } else {
    s.vault.read.mockImplementation(async file => {
      if (file.path === rules) throw new Error('denied')
      return s.files.get(file.path)!
    })
  }
  await s.review()
  const section = check('instructions').closest('section')!
  expect(check('instructions').disabled).toBe(true)
  if (state === 'edited') {
    expect(section.querySelector('del')?.textContent).toBe('Edited rules')
    expect(section.querySelector('ins')?.textContent).toBe('New rules')
  } else {
    expect(section.querySelector('.taskchute-proposal-diff')).toBeNull()
  }
  s.files.set(rules, 'Latest rules\n')
  check('content').click()
  await submit()
  expect(s.files.get(s.note)).toBe(header + 'New body\n')
  expect(s.files.get(rules)).toBe('Latest rules\n')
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
