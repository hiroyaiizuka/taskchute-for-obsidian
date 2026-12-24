import { Notice, TFile } from 'obsidian'
import { TaskCreationService } from '@/features/core/services/TaskCreationService'
import { watchSessionProposals } from '@/features/goal/goalSession'

const path = '.taskchute/inbox/proposal-tc-task-1-123-abcde.json'
const record = path.replace('.json', '.written.json')
const rules = 'AI/Site/AGENTS.md'
const header = '---\nai_instructions: "[[AI/Site/AGENTS]]"\n---\n\n'
const poll = () => jest.advanceTimersByTimeAsync(1600)
const review = () => document.querySelector<HTMLElement>('.taskchute-proposal-confirm')
const notices = () => (Notice as unknown as jest.Mock).mock.calls.map(([message]) => String(message))
const logged = (text: string) => /^- 2026/m.test(text)

/** Only `files` survives a restart. Each open() is a new app and plugin over the same disk. */
function setup(kind: 'project' | 'goal') {
  const note = (kind === 'project' ? 'Projects' : 'Goals') + '/Site.md'
  const files = new Map([
    [note, header + (kind === 'project' ? 'Body\n' : '## Purpose\n\nOld purpose\n\n## Success line\n\nOld result\n')],
    [rules, 'Rules\n'],
  ])
  const notes = new Map<string, TFile>()
  const fileAt = (p: string) => {
    if (!files.has(p)) return null
    if (!notes.has(p)) notes.set(p, Object.assign(new TFile(), { path: p, basename: p.replace(/^.*\/|\.md$/g, ''), extension: 'md' }))
    return notes.get(p)!
  }
  let mtime = 1
  let failing: (string | null)[] = []
  let missesAfterMaking = 0
  const fail = (step: string) => { if (failing.includes(step)) throw new Error('offline') }
  jest.spyOn(TaskCreationService.prototype, 'createTaskFile').mockImplementation(async name => {
    fail(name)
    let p = 'Tasks/' + name + '.md'
    for (let n = 2; files.has(p); n++) p = 'Tasks/' + name + ' ' + n + '.md'
    files.set(p, name)
    return fileAt(p)!
  })
  const send = (parts: object) => {
    files.set(path, JSON.stringify({ version: 1, target: { kind, name: 'Site' }, tasks: [], ...parts }))
    mtime++
  }
  const open = (resumed = false) => {
    const run: { status: string; cliEndedAt?: number } = { status: 'running' }
    const manager = { getRun: () => run }
    const unload: (() => void)[] = []
    const app = {
      vault: {
        adapter: {
          exists: async (p: string) => files.has(p),
          stat: async () => ({ mtime }),
          read: async (p: string) => {
            if (p === record) {
              if (failing.includes('CLI exit')) run.cliEndedAt = 1
              fail('read record')
              if (files.has('Tasks/Once.md') && missesAfterMaking > 0) {
                missesAfterMaking--
                throw new Error('offline')
              }
            }
            return files.get(p)
          },
          write: async (p: string, data: string) => {
            if (p === record) fail('record')
            if (p === path + '.retry') fail('retry')
            files.set(p, data)
          },
          remove: async (p: string) => void files.delete(p),
        },
        getAbstractFileByPath: (p: string) => p === 'Goals' ? { children: [] } : fileAt(p),
        create: async (p: string, data: string) => {
          // Whichever write carries the child goal's text is the one that fails.
          if (data.includes('Done')) fail('child')
          files.set(p, data)
          return fileAt(p)!
        },
        read: async (f: TFile) => files.get(f.path),
        process: async (f: TFile, change: (raw: string) => string) => {
          const before = files.get(f.path)!
          const next = change(before)
          fail(f.path !== note ? 'child' : logged(next) && !logged(before) ? 'log' : 'update')
          files.set(f.path, next)
        },
      },
      metadataCache: {
        getFileCache: () => null, fileToLinktext: () => 'Site',
        getFirstLinkpathDest: (link: string) => fileAt(link + '.md'),
      },
      fileManager: { processFrontMatter: async () => undefined },
      workspace: { getLeavesOfType: () => [], getLeaf: () => ({ openFile: async () => undefined }) },
    }
    const plugin = {
      app, aiTaskManager: manager, settings: { goalsFolder: 'Goals' },
      pathManager: { getProjectFolderPath: () => 'Projects', getTaskFolderPath: () => 'Tasks' },
      register: (fn: () => void) => unload.push(fn),
    }
    watchSessionProposals(plugin as never, manager, 'run', path, fileAt(note)!, kind, 'tree',
      resumed ? files.get(path) : undefined, resumed ? mtime : undefined)
    return {
      end: async () => { run.cliEndedAt = 1; await poll() },
      quit: () => unload.forEach(fn => fn()),
    }
  }
  return {
    files, send, open, note: () => files.get(note)!, rules: () => files.get(rules)!,
    set: (text: string) => files.set(note, text),
    fail: (...steps: (string | null)[]) => { failing = steps },
    /** The next `count` reads of the record fail, once the task Once is there. */
    missAfterMaking: (count: number) => { missesAfterMaking = count },
    made: (folder: string) => [...files.keys()].filter(p => p.startsWith(folder + '/') && p !== note),
    /** The disk as a crash leaves it. Closing the old window afterwards must not touch it. */
    crash: async (session: { quit: () => void }) => {
      const disk = [...files]
      session.quit()
      await jest.advanceTimersByTimeAsync(0)
      files.clear()
      for (const [key, value] of disk) files.set(key, value)
    },
  }
}

const fields = () => Array.from(review()?.querySelectorAll<HTMLElement>('input') ?? [], input => input.dataset.field)
const press = async (selector: string) => {
  document.querySelector<HTMLElement>(selector)!.click()
  await jest.advanceTimersByTimeAsync(0)
}
const save = async (...keys: string[]) => {
  for (const key of keys) review()!.querySelector<HTMLInputElement>('[data-field="' + key + '"]')!.click()
  await press('.taskchute-proposal-confirm button.mod-cta')
}

beforeEach(() => {
  jest.useFakeTimers()
  ;(Notice as unknown as jest.Mock).mockClear()
})
afterEach(() => {
  document.body.replaceChildren()
  jest.restoreAllMocks()
  jest.useRealTimers()
})

const mixed = { tasks: [{ name: 'Once' }], update: { content: 'Draft', instructions: 'New rules' } }

test.each(['closed', 'CLI exit', 'last poll'])('an undecided review comes back when the same proposal is sent again: %s', async how => {
  const s = setup('project')
  const session = s.open()
  s.send(mixed)
  if (how !== 'last poll') await poll()
  if (how === 'closed') await press('.modal-close-button')
  else {
    await session.end()
    s.open(true)
  }
  expect(review()).toBeNull()
  const told = notices()
  await poll()
  expect(review()).toBeNull()
  s.send(mixed)
  await poll()
  expect(fields()).toEqual(['content', 'instructions'])
  await save('content', 'instructions')
  expect(s.note()).toBe(header + 'Draft\n')
  expect(s.rules()).toBe('New rules\n')
  expect(s.made('Tasks')).toEqual(['Tasks/Once.md'])
  expect(s.files.has(path)).toBe(false)
  expect(told).toContainEqual(expect.stringContaining('not saved'))
})

test('cancelling is a decision: nothing is left pending or announced as unsaved', async () => {
  const s = setup('project')
  const session = s.open()
  s.send(mixed)
  await poll()
  await press('.taskchute-proposal-confirm button:not(.mod-cta)')
  expect(s.files.has(path)).toBe(false)
  expect(s.files.has(path + '.retry')).toBe(false)
  expect(notices()).not.toContainEqual(expect.stringContaining('not saved'))
  await session.end()
  s.open(true)
  await poll()
  expect(review()).toBeNull()
  expect(s.note()).toBe(header + 'Body\n')
})

test.each([
  ['update', false], ['update', true], ['log', false], ['log', true], ['child', false], ['child', true],
] as const)('only the failed part of a goal proposal is tried again: %s (restarted: %s)', async (step, restart) => {
  const parts = {
    tasks: [{ name: 'Once' }], goals: [{ name: 'Child', successLine: 'Done' }],
    log: [{ date: '2026-12-22', text: 'Started' }], update: { purpose: 'Launch', successLine: 'Ready' },
  }
  const s = setup('goal')
  s.set(header + '## Purpose\n\n## Success line\n')
  const session = s.open()
  s.fail(step)
  s.send(parts)
  await poll()
  s.fail(null)
  if (restart) {
    await session.end()
    s.open(true)
    await poll()
  }
  s.set(s.note().replace('Launch', 'Edited by hand'))
  s.send(parts)
  await poll()
  expect(s.note()).toContain(step === 'update' ? 'Launch' : 'Edited by hand')
  expect(s.note()).toContain('Ready')
  expect(s.note().match(/^- 2026-12-22 Started$/gm)).toHaveLength(1)
  expect(s.made('Tasks')).toEqual(['Tasks/Once.md'])
  expect(s.made('Goals')).toEqual(['Goals/Child.md'])
  expect(s.files.get('Goals/Child.md')).toContain('Done')
  expect(s.files.has(path)).toBe(false)
})

test.each(['content', 'instructions', 'purpose', 'successLine'])('%s can go from A to B and back to A, but A is not written twice', async field => {
  const s = setup(field === 'content' || field === 'instructions' ? 'project' : 'goal')
  const text = () => field === 'instructions' ? s.rules() : s.note()
  const propose = async (value: string) => {
    s.send({ update: { [field]: value } })
    await poll()
    if (review()) await save(field)
  }
  const session = s.open()
  for (const value of ['Version A', 'Version B', 'Version A']) {
    s.fail(value === 'Version B' ? 'record' : null)
    await propose(value)
    expect(text()).toContain(value)
  }
  await session.end()
  session.quit()
  s.open()
  for (const value of ['Version B', 'Version A']) {
    await propose(value)
    expect(text()).toContain(value)
  }
  const edited = text().replace('Version A', 'By hand')
  if (field === 'instructions') s.files.set(rules, edited)
  else s.set(edited)
  await propose('Version A')
  expect(text()).toBe(edited)
})

test('a crash while the review is open leaves the made tasks on record', async () => {
  const s = setup('project')
  const session = s.open()
  s.send(mixed)
  await poll()
  expect(review()).toBeTruthy()
  await s.crash(session)
  s.open(true)
  s.send({ tasks: [{ name: 'Once' }, { name: 'Later' }], update: { content: 'Revised' } })
  await poll()
  expect(s.made('Tasks')).toEqual(['Tasks/Once.md', 'Tasks/Later.md'])
  expect(JSON.parse(s.files.get(record)!)).toEqual(['task:once', 'task:later'])
  expect(fields()).toEqual(['content'])
})

test('after a crash in review, the same proposal sent again asks again without repeating tasks', async () => {
  const s = setup('project')
  const session = s.open()
  s.send(mixed)
  await poll()
  await s.crash(session)
  s.open(true)
  await poll()
  expect(review()).toBeNull()
  s.send(mixed)
  await poll()
  expect(fields()).toEqual(['content', 'instructions'])
  expect(s.made('Tasks')).toEqual(['Tasks/Once.md'])
})

test.each(['first', 'revised', 'revised (older version)'])('a %s proposal no session had taken waits for an explicit resend', async which => {
  const s = setup('project')
  const session = s.open()
  if (which !== 'first') {
    s.send({ tasks: [{ name: 'Once' }] })
    await poll()
    expect(s.files.has(path)).toBe(false)
  }
  if (which.includes('older')) s.files.delete(path + '.handled')
  const parts = { tasks: [{ name: 'Once' }, { name: 'Later' }], update: { content: 'Draft' } }
  s.send(parts)
  session.quit()
  s.open(true)
  await poll()
  expect(review()).toBeNull()
  expect(s.made('Tasks')).toEqual(which === 'first' ? [] : ['Tasks/Once.md'])
  s.send(parts)
  await poll()
  expect(s.made('Tasks')).toEqual(['Tasks/Once.md', 'Tasks/Later.md'])
  await save('content')
  expect(s.note()).toBe(header + 'Draft\n')
  expect(s.files.has(path)).toBe(false)
})

test.each([false, true])('a failed task and a closed review come back even when neither could be noted (restarted: %s)', async restart => {
  const parts = { ...mixed, tasks: [{ name: 'Once' }, { name: 'Later' }] }
  const s = setup('project')
  const session = s.open()
  s.fail('Later', 'retry')
  s.send(parts)
  await poll()
  await press('.modal-close-button')
  expect(s.files.has(path + '.retry')).toBe(false)
  expect(s.made('Tasks')).toEqual(['Tasks/Once.md'])
  s.fail()
  if (restart) {
    await s.crash(session)
    s.open(true)
    await poll()
    expect(s.made('Tasks')).toEqual(['Tasks/Once.md'])
  }
  s.send(parts)
  await poll()
  expect(s.made('Tasks')).toEqual(['Tasks/Once.md', 'Tasks/Later.md'])
  expect(fields()).toEqual(['content', 'instructions'])
  expect(s.note()).toBe(header + 'Body\n')
  expect(s.rules()).toBe('Rules\n')
  await save('content', 'instructions')
  expect(s.note()).toBe(header + 'Draft\n')
  expect(s.rules()).toBe('New rules\n')
  expect(s.files.has(path)).toBe(false)
})

test.each([
  ['a new proposal keeps the synced line', { ...mixed, update: { content: 'Draft\n\nSynced', instructions: 'New rules' } }, 'Draft\n\nSynced\n'],
  ['the same proposal can still be reviewed', mixed, 'Draft\n'],
])('a note that changed during review is announced as unsaved: %s', async (_, resent, body) => {
  const s = setup('project')
  s.open()
  s.send(mixed)
  await poll()
  s.set(header + 'Synced\n')
  await save('content', 'instructions')
  expect(s.note()).toBe(header + 'Synced\n')
  expect(notices()).toContainEqual(expect.stringMatching(/not saved.*changed.*new proposal.*latest/))
  s.send(resent)
  await poll()
  expect(fields()).toEqual(['content', 'instructions'])
  await save('content', 'instructions')
  expect(s.note()).toBe(header + body)
  expect(s.rules()).toBe('New rules\n')
  expect(s.made('Tasks')).toEqual(['Tasks/Once.md'])
  expect(s.files.has(path)).toBe(false)
})

test('when the note and a task both fail, the notice names both and how to get them back', async () => {
  const s = setup('project')
  s.open()
  s.fail('Later', 'update')
  s.send({ tasks: [{ name: 'Once' }, { name: 'Later' }], update: { content: 'Draft' } })
  await poll()
  await save('content')
  const told = notices().filter(notice => notice.includes('Later'))
  expect(told).toEqual([expect.stringMatching(/Site.*same proposal/)])
  expect(told[0]).not.toContain('Once')
})

test('a broken application record is reported once and never overwritten', async () => {
  const s = setup('project')
  s.files.set(record, '["task:')
  const session = s.open()
  s.send(mixed)
  await poll()
  await poll()
  await session.end()
  expect(notices()).toEqual([expect.stringContaining('No changes were made')])
  expect(s.files.get(record)).toBe('["task:')
  expect(s.made('Tasks')).toEqual([])
  expect(s.files.has(path)).toBe(true)
})

const unreadable = () => notices().filter(notice => notice.includes('No changes were made'))

test('a record that cannot be read just once is not announced, and the next check applies the proposal', async () => {
  const s = setup('project')
  s.files.set(record, '[]')
  s.open()
  s.fail('read record')
  s.send({ tasks: [{ name: 'Once' }] })
  await poll()
  s.fail()
  expect(s.made('Tasks')).toEqual([])
  await poll()
  expect(s.made('Tasks')).toEqual(['Tasks/Once.md'])
  expect(unreadable()).toHaveLength(0)
})

test('a record that stays unreadable is announced once, and once more when it breaks again after recovering', async () => {
  const s = setup('project')
  s.files.set(record, '[]')
  s.open()
  for (const [name, told] of [['Once', 1], ['Later', 2]] as const) {
    s.fail('read record')
    s.send({ tasks: [{ name }] })
    for (let n = 0; n < 4; n++) await poll()
    expect(unreadable()).toHaveLength(told)
    expect(s.made('Tasks')).not.toContain('Tasks/' + name + '.md')
    s.fail()
    await poll()
    expect(s.made('Tasks')).toContain('Tasks/' + name + '.md')
  }
  expect(unreadable()).toHaveLength(2)
})

test.each(['before', 'during'])('a record that cannot be read is announced once when the CLI ends %s the check', async when => {
  const s = setup('project')
  s.files.set(record, '[]')
  const session = s.open()
  s.send({ tasks: [{ name: 'Once' }] })
  s.fail('read record', when === 'during' ? 'CLI exit' : null)
  if (when === 'before') await session.end()
  for (let n = 0; n < 3; n++) await poll()
  expect(unreadable()).toHaveLength(1)
  expect(s.files.get(record)).toBe('[]')
  expect(s.made('Tasks')).toEqual([])
  expect(s.files.has(path)).toBe(true)
})

test.each([
  ['the same proposal', []], ['a revised proposal', ['Later']],
])('a task is not made twice when its record was missed once before a restart: %s', async (_, more) => {
  const s = setup('goal')
  s.files.set(record, '[]')
  const session = s.open()
  s.missAfterMaking(1)
  s.send({ tasks: [{ name: 'Once' }] })
  await poll()
  expect(JSON.parse(s.files.get(record)!)).toEqual(['task:once'])
  await s.crash(session)
  s.open(true)
  await poll()
  s.send({ tasks: ['Once', ...more].map(name => ({ name })) })
  await poll()
  expect(s.made('Tasks')).toEqual(['Once', ...more].map(name => 'Tasks/' + name + '.md'))
})

test('a record that stays unreadable after a task is made is left as it is, and later proposals still work', async () => {
  const s = setup('goal')
  s.files.set(record, '["task:other"]')
  s.open()
  s.missAfterMaking(Infinity)
  s.send({ tasks: [{ name: 'Once' }] })
  await poll()
  await poll()
  expect(s.made('Tasks')).toEqual(['Tasks/Once.md'])
  expect(s.files.get(record)).toBe('["task:other"]')
  expect(s.files.has(path)).toBe(true)
  s.missAfterMaking(0)
  s.send({ tasks: [{ name: 'Once' }, { name: 'Later' }] })
  await poll()
  expect(s.made('Tasks')).toEqual(['Tasks/Once.md', 'Tasks/Later.md'])
  expect(JSON.parse(s.files.get(record)!)).toEqual(['task:other', 'task:once', 'task:later'])
})

test('a record missed once before the review does not stop it, and a note synced meanwhile is still kept', async () => {
  const s = setup('project')
  s.files.set(record, '[]')
  s.open()
  s.missAfterMaking(1)
  s.send(mixed)
  await poll()
  expect(fields()).toEqual(['content', 'instructions'])
  s.set(header + 'Synced\n')
  await save('content', 'instructions')
  expect(s.note()).toBe(header + 'Synced\n')
  expect(s.rules()).toBe('Rules\n')
})

test('instructions kept in a note other than AGENTS.md are left alone, and the notice says why', async () => {
  const s = setup('project')
  const own = 'Notes/My rules.md'
  const project = '---\nai_instructions: "[[Notes/My rules]]"\n---\n\nBody\n'
  s.files.set(own, 'Mine\n')
  s.set(project)
  s.open()
  s.send(mixed)
  await poll()
  expect(review()).toBeNull()
  expect(s.files.get(own)).toBe('Mine\n')
  expect(s.note()).toBe(project)
  expect(notices()).toContainEqual(expect.stringMatching(/Notes\/My rules\.md.*AGENTS\.md/))
})
