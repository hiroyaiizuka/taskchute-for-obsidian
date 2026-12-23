import { createHash } from 'node:crypto'
import { TFile } from 'obsidian'
import { TaskCreationService } from '@/features/core/services/TaskCreationService'
import { watchSessionProposals } from '@/features/goal/goalSession'

const path = '.taskchute/inbox/proposal-tc-task-1-123-abcde.json'
const record = path.replace('.json', '.written.json')
const rules = 'AI/Site/AGENTS.md'
const header = '---\nstatus: todo\nai_instructions: "[[AI/Site/AGENTS]]"\n---\n\n'
const tick = () => jest.advanceTimersByTimeAsync(0)
const poll = () => jest.advanceTimersByTimeAsync(1600)
const confirmation = () => document.querySelector<HTMLElement>('.taskchute-proposal-confirm')!

function setup(project = true) {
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
  })
  const files = new Map([[path, text], [note, header + (project ? 'Body\n' : '## Purpose\n\nOld purpose\n\n## Success line\n\nOld result\n')], [rules, '---\ntype: guide\n---\n\nRules\n']])
  let mtime = 1
  const rewrite = (data: string) => { files.set(path, data); mtime++ }
  const adapter = {
    stat: async () => ({ mtime }),
    exists: jest.fn(async (p: string) => files.has(p) || p === '.taskchute/inbox'),
    read: jest.fn(async (p: string) => files.get(p)!),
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
  const callbacks: (() => void)[] = []
  let cliEndedAt: number | undefined
  const manager = { getRun: () => ({ status: 'running', cliEndedAt }) }
  const plugin = { ...host, aiTaskManager: manager, register: (fn: () => void) => callbacks.push(fn) }
  const startSession = (previous?: string, restart = false) => {
    cliEndedAt = undefined
    const owner = restart ? { ...plugin, app: { ...plugin.app } } : plugin
    watchSessionProposals(owner as never, manager, 'run', path, target, project ? 'project' : 'goal', 'tree', previous, previous ? mtime : undefined)
  }
  const end = async () => { cliEndedAt = Date.now(); await poll() }
  return { files, text, note, create, vault, adapter, rewrite, startSession, end, unload: () => callbacks.forEach(fn => fn()) }
}

function approve(...fields: string[]) {
  for (const field of fields) confirmation().querySelector<HTMLInputElement>('input[data-field="' + field + '"]')!.click()
  confirmation().querySelector<HTMLButtonElement>('button.mod-cta')!.click()
  return tick()
}

beforeEach(() => { jest.useFakeTimers() })
afterEach(() => { document.body.replaceChildren(); jest.restoreAllMocks(); jest.useRealTimers() })

test('stopping during a pending removal never discards an unapproved file', async () => {
  const s = setup()
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  s.adapter.remove.mockImplementationOnce(async p => {
    await gate
    s.files.delete(p)
  })
  s.startSession()
  await poll()
  s.unload()
  release()
  await tick()
  expect(s.files.get(path)).toBe(s.text)
  expect(s.create).toHaveBeenCalledTimes(2)
  expect(s.files.get(s.note)).toBe(header + 'Body\n')
  expect(s.files.get(rules)).not.toContain('New rules')
  expect(confirmation()).toBeNull()
})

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
  expect(s.files.get(record)).toContain('task:first')
})

test.each(['.modal-close-button', '.modal-bg'])('dismissing review via %s leaves the proposal pending', async selector => {
  const s = setup()
  s.startSession()
  await poll()
  confirmation().querySelector<HTMLInputElement>('[data-field="content"]')!.click()
  document.querySelector<HTMLElement>(selector)!.click()
  await tick()
  expect(confirmation()).toBeNull()
  expect(s.files.get(s.note)).toBe(header + 'Body\n')
  expect(JSON.parse(s.files.get(record)!)).toEqual(['task:first', 'task:next'])
  expect(s.files.get(path)).toBe(s.text)
})

test('an older approval cannot apply or remove a revised proposal', async () => {
  const s = setup()
  s.startSession()
  await poll()
  const revised = s.text.replace('New body', 'Revision')
  s.files.set(path, revised)
  await approve('content')
  expect(s.files.get(s.note)).toBe(header + 'Body\n')
  expect(s.files.get(path)).toBe(revised)
  await poll()
  expect(confirmation().textContent).toContain('Revision')
})

test('a changed note invalidates approval and resuming alone cannot accept the original file', async () => {
  const s = setup()
  s.startSession()
  await poll()
  s.files.set(s.note, header + 'Manual\n')
  await approve('content', 'instructions')
  await s.end()
  expect(s.files.get(path)).toBe(s.text)
  s.startSession(s.text)
  await poll()
  expect(confirmation()).toBeNull()
  expect(s.files.get(s.note)).toBe(header + 'Manual\n')
  expect(s.files.get(rules)).not.toContain('New rules')
  expect(s.create).toHaveBeenCalledTimes(2)
  expect(s.files.get(path)).toBe(s.text)
})

test.each(['instructions', 'content'])('only the approved %s is replaced and recorded', async field => {
  const s = setup()
  s.startSession()
  await poll()
  await approve(field)
  await s.end()
  expect(s.files.get(s.note)).toBe(header + (field === 'content' ? 'New body\n' : 'Body\n'))
  expect(s.files.get(rules)).toBe('---\ntype: guide\n---\n\n' + (field === 'instructions' ? 'New rules\n' : 'Rules\n'))
  expect(JSON.parse(s.files.get(record)!)).toEqual(['task:first', 'task:next', expect.stringMatching('^update:' + field + ':')])
  expect(s.files.get(path)).toBe(s.text)
})

test.each(['identical', 'formatted'])('only the failed task is retried after an explicit %s rewrite', async mode => {
  const s = setup()
  const text = JSON.stringify({
    version: 1, target: { kind: 'project', name: 'Site' }, tasks: [{ name: 'First' }, { name: 'Next' }],
  })
  s.files.set(path, text)
  s.create.mockImplementationOnce(s.create.getMockImplementation()!).mockRejectedValueOnce(new Error('offline'))
  s.startSession()
  await poll()
  await poll()
  expect(s.files.get(path)).toBe(text)
  expect(JSON.parse(s.files.get(record)!)).toEqual(['task:first'])
  expect(s.create.mock.calls.map(([name]) => name)).toEqual(['First', 'Next'])

  s.rewrite(mode === 'identical' ? text : JSON.stringify(JSON.parse(text), null, 2))
  await poll()
  expect(s.create.mock.calls.map(([name]) => name)).toEqual(['First', 'Next', 'Next'])
  expect(JSON.parse(s.files.get(record)!)).toEqual(['task:first', 'task:next'])
  expect(s.files.has(path)).toBe(false)
})

test.each(['content', 'instructions'])('rewriting the same proposal offers a failed %s again for approval', async field => {
  const s = setup()
  const other = field === 'content' ? 'instructions' : 'content'
  s.vault.process.mockRejectedValueOnce(new Error('offline'))
  s.startSession()
  await poll()
  await approve(field)
  await poll()
  expect(confirmation()).toBeNull()
  expect(s.files.get(path)).toBe(s.text)
  expect(s.files.get(path + '.retry')).toMatch(/^[0-9a-f]{64}$/)
  s.rewrite(s.text)
  await poll()
  expect(confirmation()).toBeTruthy()
  expect(confirmation().querySelector('[data-field="' + other + '"]')).toBeNull()
  expect(s.vault.process).toHaveBeenCalledTimes(1)
  await approve(field)
  expect(s.files.get(record)).toContain('update:' + field + ':')
  expect(s.files.get(record)).not.toContain('update:' + other + ':')
  expect(s.files.get(path)).toBe(s.text)
  expect(s.files.has(path + '.retry')).toBe(false)
  s.rewrite(s.text)
  await poll()
  expect(confirmation()).toBeNull()
  expect(s.create).toHaveBeenCalledTimes(2)
})

test.each(['last poll', 'exit', 'close', 'cancel'])('failed replacement interrupted on retry: %s', async route => {
  const s = setup()
  const text = JSON.stringify({
    version: 1, target: { kind: 'project', name: 'Site' }, tasks: [{ name: 'Later' }], update: { content: 'Draft' },
  })
  s.files.set(path, text)
  s.create.mockRejectedValueOnce(new Error('offline'))
  s.vault.process.mockRejectedValueOnce(new Error('offline'))
  s.startSession()
  await poll()
  await approve('content')
  expect(s.files.get(path + '.retry')?.split('\n')).toHaveLength(2)
  s.rewrite(text)
  if (route !== 'last poll') {
    await poll()
    expect(confirmation()).toBeTruthy()
    if (route === 'close') document.querySelector<HTMLElement>('.modal-close-button')!.click()
    if (route === 'cancel') confirmation().querySelector<HTMLButtonElement>('button:not(.mod-cta)')!.click()
    await tick()
  }
  await s.end()
  expect(s.files.get(s.note)).toBe(header + 'Body\n')
  expect(JSON.parse(s.files.get(record)!)).toEqual(['task:later'])
  if (route === 'cancel') {
    expect(s.files.has(path + '.retry')).toBe(false)
    expect(s.files.has(path)).toBe(false)
    return
  }
  expect(s.files.get(path)).toBe(text)
  expect(s.files.get(path + '.retry')).toMatch(/^[0-9a-f]{64}$/)
  s.startSession(text, true)
  await poll()
  expect(confirmation()).toBeNull()
  s.rewrite(text)
  await poll()
  await approve('content')
  expect(s.files.get(s.note)).toBe(header + 'Draft\n')
  expect(s.files.has(path + '.retry')).toBe(false)
  expect(s.files.has(path)).toBe(false)
  expect(s.create).toHaveBeenCalledTimes(2)
})

test.each(['failed', 'unselected'])('after restart only retry a previously failed task on explicit resend (%s)', async reason => {
  const s = setup()
  const text = JSON.stringify({
    version: 1, target: { kind: 'project', name: 'Site' }, tasks: [{ name: 'Once' }, { name: 'Later' }],
  })
  s.files.set(path, text)
  if (reason === 'failed') {
    s.create.mockImplementationOnce(s.create.getMockImplementation()!).mockRejectedValueOnce(new Error('offline'))
    s.startSession()
    await poll()
    await s.end()
    s.create.mockClear()
  } else {
    s.files.set(record, JSON.stringify(['task:once']))
    s.files.set(path + '.handled', createHash('sha256').update(text).digest('hex'))
  }
  expect(s.files.get(path + '.handled')).toBeTruthy()
  expect(s.files.get(path)).toBe(text)
  expect(JSON.parse(s.files.get(record)!)).toEqual(['task:once'])
  s.startSession(text, true)
  await poll()
  expect(s.create).not.toHaveBeenCalled()
  s.rewrite(text)
  await poll()
  const retried = reason === 'failed'
  expect(s.create.mock.calls.map(([name]) => name)).toEqual(retried ? ['Later'] : [])
  expect(s.files.has(path)).toBe(!retried)
  expect(s.files.has(path + '.retry')).toBe(false)
  expect(JSON.parse(s.files.get(record)!)).toEqual(retried ? ['task:once', 'task:later'] : ['task:once'])
})

test('a repeated file during review cannot approve or prompt again for unselected fields', async () => {
  const s = setup()
  s.create.mockRejectedValueOnce(new Error('offline'))
  s.startSession()
  await poll()
  s.rewrite(s.text)
  await poll()
  expect(document.querySelectorAll('.taskchute-proposal-confirm')).toHaveLength(1)
  await approve('content')
  await poll()
  expect(s.create).toHaveBeenCalledTimes(2)
  s.rewrite(s.text)
  await poll()
  expect(s.create.mock.calls.map(([name]) => name)).toEqual(['First', 'Next', 'First'])
  expect(confirmation()).toBeNull()
  expect(s.files.get(s.note)).toBe(header + 'New body\n')
  expect(s.files.get(rules)).not.toContain('New rules')
  expect(s.files.get(path)).toBe(s.text)
})

test('colliding task keys leave the original untouched until the names are distinct', async () => {
  const s = setup()
  const tasks = (second: string) => JSON.stringify({
    version: 1, target: { kind: 'project', name: 'Site' }, tasks: [{ name: 'First' }, { name: second }],
  })
  const original = tasks('FIRST')
  s.files.set(path, original)
  s.startSession()
  await poll()
  expect(s.create).not.toHaveBeenCalled()
  expect(s.files.get(path)).toBe(original)
  expect(s.files.has(record)).toBe(false)
  s.rewrite(tasks('First draft'))
  await poll()
  expect(s.create.mock.calls.map(([name]) => name)).toEqual(['First', 'First draft'])
  expect(JSON.parse(s.files.get(record)!)).toEqual(['task:first', 'task:first draft'])
  expect(s.files.has(path)).toBe(false)
})

test('a failed instructions write keeps the proposal and only the missing field needs review on a revision', async () => {
  const s = setup()
  s.startSession()
  await poll()
  s.vault.process.mockImplementationOnce(s.vault.process.getMockImplementation()!).mockRejectedValueOnce(new Error('offline'))
  await approve('content', 'instructions')
  expect(s.files.get(s.note)).toBe(header + 'New body\n')
  expect(s.files.get(rules)).not.toContain('New rules')
  expect(s.files.get(record)).toContain('update:content:')
  expect(s.files.get(record)).not.toContain('update:instructions:')
  expect(s.files.get(path)).toBe(s.text)
  s.files.set(path, s.text.replace('New rules', 'Try again'))
  await poll()
  expect(confirmation().querySelector('[data-field="content"]')).toBeNull()
  await approve('instructions')
  expect(s.files.get(rules)).toContain('Try again')
  expect(s.files.has(path)).toBe(false)
  expect(s.create).toHaveBeenCalledTimes(2)
})

test.each([false, true])('resubmission preserves hand edits and tasks (record failed=%s)', async failed => {
  const s = setup()
  if (failed) s.adapter.write.mockImplementation(async (p, data) => {
    if (p === record) throw new Error('offline')
    s.files.set(p, data)
  })
  s.startSession()
  await poll()
  await approve('content', 'instructions')
  expect(s.files.has(path)).toBe(false)
  expect(s.files.has(record)).toBe(!failed)
  s.files.set(s.note, header + 'Manual\n')
  s.files.set(rules, '---\ntype: guide\n---\n\nEdited rules\n')
  s.files.set(path, s.text)
  await poll()
  expect(confirmation()).toBeNull()
  expect(s.files.get(s.note)).toBe(header + 'Manual\n')
  expect(s.files.get(rules)).toContain('Edited rules')
  expect(s.create).toHaveBeenCalledTimes(2)
  expect(s.files.has(path)).toBe(false)
})

test.each([false, true])('a log and a goal update are recorded independently (failed update=%s)', async failed => {
  const s = setup(false)
  s.files.set(s.note, header + '## Purpose\n\n## Success line\n')
  const text = JSON.stringify({
    version: 1, target: { kind: 'goal', name: 'Site' }, tasks: [],
    update: { purpose: 'Launch', successLine: 'Ready' }, log: [{ date: '2026-12-20', text: 'Started' }],
  })
  s.files.set(path, text)
  if (failed) s.vault.process.mockRejectedValueOnce(new Error('offline'))
  s.startSession()
  await poll()
  await s.end()
  expect(s.files.has(path)).toBe(failed)
  expect(s.files.get(record)).toContain('log:')
  expect(s.files.get(record)?.includes('update:purpose:')).toBe(!failed)
})

test('unreadable record cannot be replaced by a cached live revision', async () => {
  const s = setup()
  s.files.set(record, '{')
  s.startSession()
  await poll()
  expect(s.create).not.toHaveBeenCalled()
  expect(s.files.get(record)).toBe('{')
  expect(s.files.get(path)).toBe(s.text)
  s.files.set(record, '["task:other"]')
  await poll()
  await s.end()
  expect(s.create).toHaveBeenCalledTimes(2)
  expect(JSON.parse(s.files.get(record)!)).toEqual(['task:other', 'task:first', 'task:next'])
})
