import { TFile } from 'obsidian'
import { setObsidianLanguage } from '@tests/utils/locale'
import { TaskCreationService } from '@/features/core/services/TaskCreationService'
import { ProjectUpdateConfirmModal } from '@/features/goal/proposal/ProjectUpdateConfirmModal'
import { watchProposal } from '@/features/goal/proposal/ProposalInbox'
import { watchUnappliedProposals } from '@/features/goal/proposal/UnappliedProposalWatcher'

const path = '.taskchute/inbox/proposal-123-abcde.json'
const record = path.replace('.json', '.written.json')
const rules = 'AI/Site/AGENTS.md'
const header = '---\nstatus: todo\nai_instructions: "[[AI/Site/AGENTS]]"\n---\n\n'
const tick = () => jest.advanceTimersByTimeAsync(0)
const modal = () => document.querySelector<HTMLElement>('.taskchute-proposal-import')!
const save = () => modal().querySelector<HTMLButtonElement>('button.mod-cta')!
const check = (field: string) => modal().querySelector<HTMLInputElement>(`input[data-field="${field}"]`)!
const submit = async () => { save().click(); await tick() }

function fixture(project = false) {
  const kind = project ? 'project' : 'goal'
  const folder = project ? 'Projects' : 'Goals'
  const note = folder + '/Site.md'
  const file = (p: string, basename = 'Site') => Object.assign(new TFile(), {
    path: p, basename, extension: 'md', stat: { mtime: Date.now() - 1000 },
  })
  const target = file(note)
  const agents = file(rules, 'AGENTS')
  const children = [target]
  const text = JSON.stringify({
    version: 1, target: { kind, name: 'Site' }, tasks: [{ name: 'First' }, { name: 'Next' }],
    update: project ? { content: 'New body', instructions: 'New rules' } : { purpose: 'New purpose', successLine: 'New result' },
    ...(!project && { log: [{ date: '2026-12-19', text: 'Started' }], goals: [{ name: 'Child', successLine: 'Done' }] }),
  })
  const files = new Map([[path, text], [note, header + (project ? 'Body\n' : '## Purpose\n\nOld purpose\n\n## Success line\n\nOld result\n')], [rules, '---\ntype: guide\n---\n\nRules\n']])
  const adapter = {
    exists: jest.fn(async (p: string) => files.has(p) || p === '.taskchute/inbox'),
    read: jest.fn(async (p: string) => files.get(p)!),
    stat: jest.fn(async () => ({ type: 'file', mtime: Date.now() })),
    list: jest.fn(async () => ({ files: [...files.keys()] })),
    write: jest.fn(async (p: string, data: string) => void files.set(p, data)),
    remove: jest.fn(async (p: string) => void files.delete(p)),
    mkdir: jest.fn(),
  }
  const vault = {
    adapter, getAbstractFileByPath: (p: string) => p === folder ? { children } : p === note ? target : p === rules ? agents : null,
    read: jest.fn(async (f: TFile) => files.get(f.path)!),
    process: jest.fn(async (f: TFile, change: (raw: string) => string) => {
      files.set(f.path, change(files.get(f.path)!))
    }),
  }
  const create = jest.spyOn(TaskCreationService.prototype, 'createTaskFile').mockImplementation(async name => file(name + '.md', name))
  const notify = jest.fn()
  const host = {
    app: {
      vault, metadataCache: { getFirstLinkpathDest: () => agents, fileToLinktext: () => 'Site' },
      fileManager: { processFrontMatter: jest.fn() },
      workspace: { getLeavesOfType: () => [], getLeaf: () => ({ openFile: jest.fn() }) },
    },
    pathManager: { getProjectFolderPath: () => 'Projects', getTaskFolderPath: () => 'Tasks' },
    settings: { goalsFolder: 'Goals' }, _notify: notify,
  }
  const start = () => watchUnappliedProposals(host as unknown as Parameters<typeof watchUnappliedProposals>[0])
  const stop = start()
  const review = async () => {
    await tick()
    const fragment = notify.mock.calls.filter(([value]) => value instanceof DocumentFragment).at(-1)?.[0] as DocumentFragment
    const button = fragment.querySelector('button')!
    button.click()
    button.click()
    await tick()
    expect(document.querySelectorAll('.taskchute-proposal-import')).toHaveLength(1)
  }
  const live = () => watchProposal({ adapter, path, isAlive: () => true, onProposal: jest.fn() })
  return { host, start, stop, review, files, create, text, note, children, target, vault, adapter, live, notify }
}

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
  if (failure === 'write') s.adapter.write.mockRejectedValueOnce(new Error('offline'))
  if (failure === 'readback') s.adapter.write.mockResolvedValueOnce(undefined)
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
