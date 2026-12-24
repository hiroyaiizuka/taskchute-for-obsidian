import { TFile } from 'obsidian'
import { GoalRepository } from '@/features/goal/GoalRepository'
import { watchSessionProposals } from '@/features/goal/goalSession'
import { isProposalWatched } from '@/features/goal/proposal/ProposalInbox'
import { ProjectUpdateConfirmModal } from '@/features/goal/proposal/ProjectUpdateConfirmModal'
import { UnappliedProposalImporter } from '@/features/goal/proposal/UnappliedProposalImporter'
import { path, record, rules, header, tick, modal, check, submit, fixture } from './proposalFixture'

const poll = () => jest.advanceTimersByTimeAsync(1600)
const confirmation = () => document.querySelector<HTMLElement>('.taskchute-proposal-confirm')!
const tasks = (...names: string[]) => JSON.stringify({
  version: 1, target: { kind: 'project', name: 'Site' }, tasks: names.map(name => ({ name })),
})

function setup(project = true) {
  const s = fixture(project, false)
  const callbacks: (() => void)[] = []
  let status = 'running'
  const manager = { getRun: () => ({ status }) }
  const host = { ...s.host, aiTaskManager: manager, register: (fn: () => void) => callbacks.push(fn) }
  const start = (previous?: string, restart = false, previousMtime?: number) => {
    status = 'running'
    const plugin = restart ? { ...host, app: { ...host.app } } : host
    watchSessionProposals(plugin as never, manager, 'run', path, s.target, project ? 'project' : 'goal', 'tree',
      previous, previousMtime)
  }
  const end = async () => { status = 'succeeded'; await poll() }
  return { ...s, startSession: start, end, unload: () => callbacks.forEach(fn => fn()) }
}

beforeEach(() => { jest.useFakeTimers() })
afterEach(() => { document.body.replaceChildren(); jest.restoreAllMocks(); jest.useRealTimers() })

test.each(['last poll', 'open review', 'cancel'])('project replacement at CLI exit: %s', async when => {
  const s = setup()
  const before = s.files.get(rules)
  s.startSession()
  if (when !== 'last poll') {
    await poll()
    expect(confirmation()).toBeTruthy()
    if (when === 'cancel') confirmation().querySelector<HTMLButtonElement>('button:not(.mod-cta)')!.click()
    await tick()
  }
  await s.end()
  expect(confirmation()).toBeNull()
  expect(s.files.get(s.note)).toBe(header + 'Body\n')
  expect(s.files.get(rules)).toBe(before)
  expect(s.create).toHaveBeenCalledTimes(2)
  if (when === 'cancel') {
    expect(s.files.has(path)).toBe(false)
    return
  }
  expect(s.files.get(path)).toBe(s.text)
  s.start()
  await s.review()
  expect(check('task-0').disabled).toBe(true)
  expect(check('task-1').disabled).toBe(true)
  check('instructions').click()
  await submit()
  expect(s.files.get(s.note)).toBe(header + 'Body\n')
  expect(s.files.get(rules)).toContain('New rules')
  expect(s.create).toHaveBeenCalledTimes(2)
})

test.each(['instructions', 'content'])('only the live %s approval counts toward import completion', async field => {
  const s = setup()
  s.startSession()
  await poll()
  confirmation().querySelector<HTMLInputElement>('input[data-field="' + field + '"]')!.click()
  confirmation().querySelector<HTMLButtonElement>('button.mod-cta')!.click()
  await s.end()
  expect(s.files.get(path)).toBe(s.text)
  s.startSession(s.files.get(path), true)
  await poll()
  expect(confirmation()).toBeNull()
  await s.end()
  expect(s.files.get(path)).toBe(s.text)
  s.start()
  await s.review()
  expect(check(field).disabled).toBe(true)
  const other = field === 'instructions' ? 'content' : 'instructions'
  expect(check(other).disabled).toBe(false)
  check(other).click()
  await submit()
  expect(s.files.has(path)).toBe(false)
  expect(s.create).toHaveBeenCalledTimes(2)
})

test.each(['all', 'failed', 'edited'])('live approval leaves only unfinished work selectable: %s', async outcome => {
  const s = setup()
  s.startSession()
  await poll()
  const processNote = s.vault.process.getMockImplementation()!
  if (outcome === 'failed') s.vault.process.mockImplementationOnce(processNote).mockRejectedValueOnce(new Error('offline'))
  if (outcome === 'edited') s.files.set(s.note, header + 'Changed while reviewing\n')
  confirmation().querySelectorAll<HTMLInputElement>('input').forEach(input => input.click())
  confirmation().querySelector<HTMLButtonElement>('button.mod-cta')!.click()
  await tick()
  await s.end()
  if (outcome === 'all') {
    expect(s.files.get(rules)).toContain('New rules')
    expect(s.files.get(s.note)).toContain('New body')
    expect(s.files.has(path)).toBe(false)
    return
  }
  expect(s.files.get(rules)).not.toContain('New rules')
  expect(s.files.get(s.note)).toContain(outcome === 'edited' ? 'Changed while reviewing' : 'New body')
  expect(s.files.get(path)).toBe(s.text)
  s.start()
  await s.review()
  expect(check('content').disabled).toBe(outcome === 'failed')
  expect(check('instructions').disabled).toBe(false)
  expect(check('task-0').disabled).toBe(true)
  if (outcome === 'edited') {
    expect(modal().textContent).toContain('Changed while reviewing')
    expect(s.files.get(s.note)).toBe(header + 'Changed while reviewing\n')
    check('content').click()
  }
  check('instructions').click()
  await submit()
  expect(s.files.get(s.note)).toBe(header + 'New body\n')
  expect(s.files.get(rules)).toContain('New rules')
  expect(s.files.has(path)).toBe(false)
  expect(s.create).toHaveBeenCalledTimes(2)
})

test.each([true, false])('a resumed submission skips imported fields after restart (project=%s)', async project => {
  const s = setup(project)
  const fields = project ? ['content', 'instructions'] : ['purpose', 'successLine']
  const data = JSON.parse(s.text) as { update: Record<string, string> }
  s.start()
  await s.review()
  for (const field of fields) check(field).click()
  await submit()
  s.files.set(s.note, header + 'Manual edit')
  s.startSession(s.text, true)
  const revised = JSON.stringify({ version: 1, target: { kind: project ? 'project' : 'goal', name: 'Site' },
    tasks: [{ name: 'Extra' }], update: data.update })
  s.files.set(path, revised)
  await poll()
  expect(s.create).toHaveBeenCalledTimes(1)
  expect(confirmation()).toBeNull()
  expect(s.files.get(s.note)).toBe(header + 'Manual edit')
  s.files.set(path, revised.replace(data.update[fields[0]], 'Different'))
  await poll()
  if (project) expect(confirmation().querySelectorAll('input')).toHaveLength(1)
  else expect(s.files.get(s.note)).toContain('Different')
})

test.each(['preview', 'displayed'])('unchanged proposal is offered after a resume during %s', async when => {
  const s = setup()
  s.start()
  await tick()
  let resumeRead!: (text: string) => void
  if (when === 'preview') {
    s.adapter.read.mockImplementationOnce(() => new Promise(resolve => { resumeRead = resolve }))
    const fragment = s.notify.mock.calls[0][0] as DocumentFragment
    fragment.querySelector('button')!.click()
    await tick()
  } else await s.review()
  s.startSession(s.text)
  if (when === 'preview') resumeRead(s.text)
  await tick()
  expect(modal()).toBeNull()
  await s.end()
  await jest.advanceTimersByTimeAsync(30_000)
  expect(s.notify).toHaveBeenCalledTimes(2)
  await s.review()
  expect(check('task-0').disabled).toBe(false)
  expect(s.create).not.toHaveBeenCalled()
})

test.each([false, true])('resume after a selective save never repeats a task (record failed=%s)', async failed => {
  const s = setup()
  s.files.set(path, tasks('First', 'Next'))
  s.start()
  await s.review()
  check('task-0').click()
  if (failed) s.nextRecordWrite(() => Promise.reject(new Error('offline')))
  await submit()
  expect(s.files.has(record)).toBe(!failed)
  s.startSession(s.files.get(path))
  s.files.set(path, tasks('First', 'Next', 'Fresh'))
  await poll()
  expect(s.create.mock.calls.map(([name]) => name)).toEqual(['First', 'Next', 'Fresh'])
  expect(JSON.parse(s.files.get(record)!)).toEqual(['task:first', 'task:next', 'task:fresh'])
})

test.each(['live', 'selective'])('a failed %s record still allows remaining replacements after exit', async failed => {
  const s = setup()
  const write = s.adapter.write.getMockImplementation()!
  if (failed === 'selective') {
    s.files.set(path, tasks('First', 'Next'))
    s.start()
    await s.review()
    check('task-0').click()
    s.nextRecordWrite(() => Promise.reject(new Error('offline')))
    await submit()
    s.startSession(s.files.get(path))
    s.files.set(path, s.text)
  } else {
    s.adapter.write.mockImplementation(async (p, data) => {
      if (p === record) throw new Error('offline')
      await write(p, data)
    })
    s.startSession()
  }
  await poll()
  expect(confirmation()).toBeTruthy()
  await s.end()
  s.adapter.write.mockImplementation(write)
  expect(s.files.has(record)).toBe(failed === 'selective')
  expect(s.files.get(path)).toBe(s.text)
  if (failed === 'live') s.start()
  else await jest.advanceTimersByTimeAsync(30_000)
  await s.review()
  expect(check('task-0').disabled).toBe(true)
  expect(check('task-1').disabled).toBe(true)
  check('instructions').click()
  check('content').click()
  await submit()
  expect(s.files.has(path)).toBe(false)
  expect(s.files.get(s.note)).toContain('New body')
  expect(s.files.get(rules)).toContain('New rules')
  expect(s.create.mock.calls.map(([name]) => name)).toEqual(['First', 'Next'])
  expect(JSON.parse(s.files.get(record)!)).toEqual(expect.arrayContaining(['task:first', 'task:next']))
})

test.each([false, true])('live then selective then resumed (restart=%s)', async restart => {
  const s = setup()
  s.files.set(path, tasks('First'))
  s.startSession()
  await poll()
  await s.end()
  expect(isProposalWatched(s.adapter, path)).toBe(false)
  const opened = jest.spyOn(ProjectUpdateConfirmModal.prototype, 'open')
  const leftover = s.text.replace('{"name":"Next"}', '{"name":"Next"},{"name":"Later"}')
  s.files.set(path, leftover)
  s.start()
  await s.review()
  expect(check('task-0').disabled).toBe(true)
  for (const field of ['task-1', 'content', 'instructions']) check(field).click()
  await submit()
  expect(opened).not.toHaveBeenCalled()
  expect(s.files.get(s.note)).toContain('New body')
  expect(s.files.get(rules)).toContain('New rules')
  expect(s.files.get(path)).toBe(leftover)
  const imported = JSON.parse(s.files.get(record)!) as string[]
  expect(imported.filter(key => key.startsWith('update:'))).toHaveLength(2)
  await s.review()
  expect(check('task-2').disabled).toBe(false)
  s.startSession(leftover, restart)
  await poll()
  expect(s.files.get(path)).toBe(leftover)
  expect(s.create).toHaveBeenCalledTimes(2)
  s.files.set(path, tasks('First', 'Next', 'New').replace('{"version"', '{"update":{"content":"Changed"},"version"'))
  await poll()
  expect(modal()).toBeNull()
  expect(opened).toHaveBeenCalledTimes(1)
  expect(document.querySelectorAll('.taskchute-proposal-confirm')).toHaveLength(1)
  // Simulate another key landing while confirmation is open.
  s.files.set(record, JSON.stringify([...imported, 'task:late']))
  await jest.advanceTimersByTimeAsync(30_000)
  expect(isProposalWatched(s.adapter, path)).toBe(true)
  expect(modal()).toBeNull()
  await s.end()
  expect(s.create.mock.calls.map(([name]) => name)).toEqual(['First', 'Next', 'New'])
  expect(new Set(JSON.parse(s.files.get(record)!))).toEqual(new Set([...imported, 'task:late', 'task:new']))
})

test('selectively imported child and log survive a cached session revision', async () => {
  const s = setup(false)
  const create = jest.spyOn(GoalRepository.prototype, 'create').mockImplementation(async () => {
    s.files.set('Goals/Child.md', '')
    return Object.assign(new TFile(), { path: 'Goals/Child.md' })
  })
  s.files.set(path, tasks('First').replace('project', 'goal'))
  s.startSession()
  await poll()
  await s.end()
  s.files.set(path, s.text)
  s.start()
  await s.review()
  check('goal-0').click()
  check('log-0').click()
  await submit()
  expect(s.files.get(record)).toContain('goal:child')
  s.startSession()
  await poll()
  expect(create).toHaveBeenCalledTimes(1)
  expect(s.files.get(s.note)?.split('Started')).toHaveLength(2)
  expect(s.files.get(record)).toContain('task:next')
})

test.each(['partial', 'failed', 'unrecorded'])('selective save after live receipt: %s', async expected => {
  const s = setup()
  s.files.set(path, tasks('First'))
  s.startSession()
  await poll()
  await s.end()
  s.files.set(path, tasks('First', 'Next', 'Later'))
  const importer = new UnappliedProposalImporter(s.host as never, path, () => true)
  const preview = await importer.preview()
  const keys = new Set(preview.items.map(item => item.key))
  if (expected === 'unrecorded') s.nextRecordWrite(() => Promise.reject(new Error('offline')))
  else {
    s.create.mockRejectedValueOnce(new Error('offline'))
    if (expected === 'failed') s.create.mockRejectedValueOnce(new Error('offline'))
  }
  expect(await importer.apply(preview, keys, () => true)).toBe(expected)
  expect(s.files.get(path)).toBe(preview.proposalText)
  if (expected === 'unrecorded') {
    expect(s.files.get(record)).toBe(preview.recordText)
    expect(s.create).toHaveBeenCalledTimes(3)
    return
  }
  expect(await importer.apply(await importer.preview(), keys, () => true)).toBe('done')
  expect(s.create.mock.calls.map(([name]) => name).filter(name => name === 'First')).toHaveLength(1)
  expect(JSON.parse(s.files.get(record)!)).toHaveLength(3)
})

test.each(['failed', 'unselected'])('after selective import a resend only retries a failed task (%s)', async reason => {
  const s = setup()
  if (reason === 'failed') {
    s.create.mockImplementationOnce(s.create.getMockImplementation()!).mockRejectedValueOnce(new Error('offline'))
    s.startSession()
    await poll()
    await s.end()
  }
  s.start()
  await s.review()
  if (reason === 'unselected') check('task-0').click()
  check('instructions').click()
  await submit()
  expect(s.files.get(path)).toBe(s.text)
  const saved = JSON.parse(s.files.get(record)!) as string[]
  expect(saved).toEqual(expect.arrayContaining(['task:first', expect.stringMatching(/^update:instructions:/)]))
  s.files.set(rules, 'Manual edit\n')
  s.create.mockClear()
  const stamp = await s.adapter.stat()
  s.adapter.stat.mockResolvedValue(stamp)
  s.startSession(s.text, true, stamp.mtime)
  await poll()
  expect(s.create).not.toHaveBeenCalled()
  s.adapter.stat.mockResolvedValue({ ...stamp, mtime: stamp.mtime + 1 })
  s.files.set(path, s.text)
  await poll()
  expect(s.create.mock.calls.map(([name]) => name)).toEqual(reason === 'failed' ? ['Next'] : [])
  expect(JSON.parse(s.files.get(record)!)).toEqual(reason === 'failed' ? [...saved, 'task:next'] : saved)
  expect(s.files.get(path)).toBe(s.text)
  expect(s.files.get(s.note)).toBe(header + 'Body\n')
  expect(s.files.get(rules)).toBe('Manual edit\n')
  // The CLI ended before the project note was decided, so that review comes back too.
  const waiting = Array.from(document.querySelectorAll<HTMLElement>('.taskchute-proposal-confirm input'), input => input.dataset.field)
  expect(waiting).toEqual(reason === 'failed' ? ['content'] : [])
})

test('a failed second task can be selected from the original after a live session', async () => {
  const s = setup()
  s.create.mockImplementationOnce(s.create.getMockImplementation()!).mockRejectedValueOnce(new Error('offline'))
  s.startSession()
  await poll()
  await s.end()
  expect(s.files.get(path)).toBe(s.text)
  expect(JSON.parse(s.files.get(record)!)).toEqual(['task:first'])
  s.start()
  await s.review()
  expect(check('task-0').disabled).toBe(true)
  expect(check('task-1').disabled).toBe(false)
  check('task-1').click()
  await submit()
  expect(s.create.mock.calls.map(([name]) => name)).toEqual(['First', 'Next', 'Next'])
  expect(JSON.parse(s.files.get(record)!)).toEqual(['task:first', 'task:next'])
  expect(s.files.get(path)).toBe(s.text)
  expect(s.files.get(s.note)).toBe(header + 'Body\n')
  expect(s.files.get(rules)).not.toContain('New rules')
})

test.each(['gap', 'formatted', 'both'])('a resumed partial selection survives a %s resend', async mode => {
  const s = setup(false)
  const proposal = {
    version: 1, target: { kind: 'goal', name: 'Site' }, tasks: [{ name: 'First' }, { name: 'Next' }],
    update: { purpose: 'Draft' },
  }
  const original = JSON.stringify(proposal)
  s.files.set(path, original)
  s.start()
  await s.review()
  check('task-0').click()
  await submit()
  const manual = header + '## Purpose\n\nManual\n'
  s.files.set(s.note, manual)
  s.startSession(original, true)
  if (mode !== 'formatted') {
    s.files.delete(path)
    await poll()
  }
  const resent = mode === 'gap' ? original : JSON.stringify(proposal, null, 2)
  s.files.set(path, resent)
  await poll()
  expect(s.files.get(s.note)).toBe(manual)
  expect(s.files.get(path)).toBe(resent)
  expect(JSON.parse(s.files.get(record)!)).toEqual(['task:first'])
  expect(s.create).toHaveBeenCalledTimes(1)
  s.files.set(path, JSON.stringify({ ...proposal, tasks: [], update: { purpose: 'Revised' } }))
  await poll()
  const review = document.querySelector('.taskchute-proposal-confirm')!
  review.querySelector<HTMLInputElement>('[data-field="purpose"]')!.click()
  review.querySelector<HTMLButtonElement>('button.mod-cta')!.click()
  await tick()
  expect(s.files.get(s.note)).toContain('Revised')
  expect(s.files.has(path)).toBe(false)
})

test.each(['only failure', 'partial', 'formatted'])('a selected task failure survives restart and resend (%s)', async mode => {
  const s = setup()
  const original = tasks('First', 'Next', 'Deferred')
  s.files.set(path, original)
  s.start()
  await s.review()
  if (mode !== 'only failure') {
    s.create.mockImplementationOnce(s.create.getMockImplementation()!)
    check('task-0').click()
  }
  s.create.mockRejectedValueOnce(new Error('offline'))
  check('task-1').click()
  await submit()
  expect(s.files.get(path)).toBe(original)
  const stamp = await s.adapter.stat()
  s.adapter.stat.mockResolvedValue(stamp)
  s.startSession(original, true, stamp.mtime)
  s.create.mockClear()
  await poll()
  expect(s.create).not.toHaveBeenCalled()
  const resent = mode === 'formatted' ? JSON.stringify(JSON.parse(original), null, 2) : original
  s.files.set(path, resent)
  s.adapter.stat.mockResolvedValue({ ...stamp, mtime: stamp.mtime + 1 })
  await poll()
  expect(s.create.mock.calls.map(([name]) => name)).toEqual(['Next'])
  expect(JSON.parse(s.files.get(record)!)).toEqual(mode === 'only failure' ? ['task:next'] : ['task:first', 'task:next'])
  expect(s.files.get(path)).toBe(resent)
  expect(s.files.has(path + '.retry')).toBe(false)
})

test('selective failure keeps earlier failed tasks and requires fresh project approval', async () => {
  const s = setup()
  s.create.mockRejectedValueOnce(new Error('offline'))
  s.startSession()
  await poll()
  await s.end()
  expect(s.files.get(path + '.retry')?.split('\n')).toHaveLength(3)
  s.start()
  await s.review()
  s.vault.process.mockRejectedValueOnce(new Error('offline'))
  check('content').click()
  await submit()
  expect(s.files.get(path + '.retry')?.split('\n')).toHaveLength(3)
  const manual = header + 'Manual\n'
  s.files.set(s.note, manual)
  const stamp = await s.adapter.stat()
  s.startSession(s.text, true, stamp.mtime)
  s.adapter.stat.mockResolvedValue({ ...stamp, mtime: stamp.mtime + 1 })
  await poll()
  expect(s.create.mock.calls.map(([name]) => name)).toEqual(['First', 'Next', 'First'])
  expect(s.files.get(s.note)).toBe(manual)
  expect(confirmation().textContent).toContain('Manual')
  expect(confirmation().querySelector<HTMLInputElement>('[data-field="instructions"]')?.checked).toBe(false)
  confirmation().querySelector<HTMLInputElement>('[data-field="content"]')!.click()
  confirmation().querySelector<HTMLButtonElement>('.mod-cta')!.click()
  await tick()
  expect(s.files.get(s.note)).toBe(header + 'New body\n')
  expect(s.files.get(path)).toBe(s.text)
  expect(s.files.has(path + '.retry')).toBe(false)
  expect(s.files.get(rules)).not.toContain('New rules')
})

test.each(['selective', 'legacy'])('an interrupted %s task retry survives alternating JSON formats', async origin => {
  const s = setup()
  const original = tasks('First', 'Next', 'Deferred')
  const formatted = JSON.stringify(JSON.parse(original), null, 2)
  s.files.set(path, original)
  if (origin === 'selective') {
    s.start()
    await s.review()
    s.create.mockImplementationOnce(s.create.getMockImplementation()!).mockRejectedValueOnce(new Error('offline'))
    check('task-0').click()
    check('task-1').click()
    await submit()
  } else {
    // #423 bound the failure to the exact bytes originally submitted.
    const { sha256 } = await import('@noble/hashes/sha2')
    const { bytesToHex } = await import('@noble/hashes/utils')
    const hash = (text: string) => bytesToHex(sha256(text))
    s.files.set(record, JSON.stringify(['task:first']))
    s.files.set(path + '.retry', hash(JSON.stringify([hash(original), 'task:Next'])))
  }
  s.create.mockClear()
  s.create.mockRejectedValueOnce(new Error('offline'))
  s.startSession(original, true)
  s.files.set(path, formatted)
  await poll()
  expect(s.create.mock.calls.map(([name]) => name)).toEqual(['Next'])
  expect(s.files.has(path + '.retry')).toBe(true)
  s.files.set(path, original)
  await poll()
  expect(s.create.mock.calls.map(([name]) => name)).toEqual(['Next', 'Next'])
  expect(s.files.get(path)).toBe(original)
  expect(JSON.parse(s.files.get(record)!)).toEqual(['task:first', 'task:next'])
  expect(s.files.has(path + '.retry')).toBe(false)
})
