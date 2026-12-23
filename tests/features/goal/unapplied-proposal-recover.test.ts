import {
  advance, choices, header, path, poll, press, proposalDisk, record, rules, save, scan, type DiskStep,
} from './proposalDisk'

beforeEach(() => { jest.useFakeTimers() })
afterEach(() => { document.body.replaceChildren(); jest.restoreAllMocks(); jest.useRealTimers() })

const offers = (s: ReturnType<typeof proposalDisk>) => s.told.filter(text => text.startsWith('[Review]'))
const two = { tasks: [{ name: 'Once' }, { name: 'Later' }] }
const mixed = { ...two, update: { content: 'Draft', instructions: 'New rules' } }

/** Holds the first matching step until release() lets it finish. */
function hold(s: ReturnType<typeof proposalDisk>, matches: (step: DiskStep) => boolean) {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  let held = false
  s.hook.on = step => {
    if (held || !matches(step)) return
    held = true
    return gate
  }
  return async () => { release(); await advance() }
}

test.each([
  ['the same file', undefined, false], ['another format', 2, false], ['a deleted and rewritten file', undefined, true],
])('a proposal nobody has handled is applied when a resumed conversation sends it again: %s', async (_, space, removed) => {
  const s = proposalDisk('goal')
  s.send(two)
  s.open(true)
  await poll()
  expect(s.made('Tasks')).toEqual([])
  if (removed) {
    s.files.delete(path)
    await poll()
  }
  s.send(two, space)
  await poll()
  expect(s.made('Tasks')).toEqual(['Tasks/Once.md', 'Tasks/Later.md'])
  expect(s.files.has(path)).toBe(false)
})

test.each([
  ['saved', undefined, 0], ['the mark failed afterwards', '.handled', Infinity],
  ['the leftovers failed once', '.retry', 1], ['the leftovers failed for good', '.retry', Infinity],
])('what was left unselected is never made by a resend, and stays selectable: %s', async (_, file, times) => {
  const s = proposalDisk('goal')
  const parts = { ...two, goals: [{ name: 'Child', successLine: 'Done' }], update: { purpose: 'Draft' } }
  s.send(parts)
  await s.watch()
  let left = times
  s.hook.on = step => {
    const after = s.made('Tasks').length > 0
    if (file && after && step.op === 'write' && step.path.endsWith(file) && left-- > 0) throw new Error('offline')
    // Something to note as left over.
    if (file === '.retry' && step.path === 'Tasks/Later.md') throw new Error('offline')
  }
  await s.review()
  await save('import', 'task-0', ...(file === '.retry' ? ['task-1'] : []))
  s.hook.on = undefined
  const made = s.made('Tasks')
  await s.restart()
  for (const space of [undefined, 2]) {
    const session = s.open(true)
    s.send(parts, space)
    await poll()
    expect(s.made('Goals')).toEqual([])
    expect(s.note()).toContain('Old purpose')
    expect(s.made('Tasks').filter(name => !made.includes(name))).toEqual([])
    await session.end()
  }
  await s.watch()
  await s.review()
  expect(choices('import')).toEqual(expect.arrayContaining(['purpose', 'goal-0']))
})

test('nothing is imported while the selection cannot be marked, and it can be selected again', async () => {
  const s = proposalDisk('goal')
  s.send(two)
  await s.watch()
  await s.review()
  s.hook.on = ({ op, path: p }) => { if (op === 'write' && p.endsWith('.handled')) throw new Error('offline') }
  await save('import', 'task-0')
  expect(s.made('Tasks')).toEqual([])
  expect(s.told.at(-1)).toMatch(/^\[Review\] Could not finish/)
  s.hook.on = undefined
  await s.review()
  await save('import', 'task-0')
  expect(s.made('Tasks')).toEqual(['Tasks/Once.md'])
})

test.each(['content', 'instructions', 'purpose', 'successLine'])('%s can go from A to B and back to A when each is selected', async field => {
  const s = proposalDisk(field === 'content' || field === 'instructions' ? 'project' : 'goal')
  const text = () => field === 'instructions' ? s.rules() : s.note()
  await s.watch()
  for (const [index, value] of ['Version A', 'Version B', 'Version A', 'Version B'].entries()) {
    if (index === 3) {
      await s.restart()
      await s.watch()
    }
    s.send({ update: { [field]: value } })
    await scan()
    expect(await s.review()).toBe(true)
    expect(choices('import')).toEqual([field])
    await save('import', field)
    expect(text()).toContain(value)
  }
})

test('a text replaced since is offered again even when the record of its replacement could not be saved', async () => {
  const s = proposalDisk('goal')
  await s.watch()
  for (const value of ['Version A', 'Version B', 'Version A']) {
    s.hook.on = ({ op, path: p }) => { if (value === 'Version B' && op === 'write' && p === record) throw new Error('offline') }
    s.send({ update: { purpose: value } })
    await scan()
    await s.review()
    expect(choices('import')).toEqual(['purpose'])
    await save('import', 'purpose')
    expect(s.note()).toContain(value)
  }
})

test.each(['live', 'retry', 'import'])('an item not reached before a reload comes back when the same proposal is sent again: %s', async how => {
  const s = proposalDisk('project')
  if (how === 'retry') {
    s.hook.on = ({ path: p }) => { if (p.startsWith('Tasks/')) throw new Error('offline') }
    const session = s.open()
    s.send(mixed)
    await poll()
    await press('.modal-close-button')
    await session.end()
    s.hook.on = undefined
    s.open(true)
  } else if (how === 'live') s.open()
  const release = hold(s, step => step.path === 'Tasks/Once.md')
  s.send(mixed)
  if (how === 'import') {
    await s.watch()
    await s.review()
    await save('import', 'task-0', 'task-1')
  } else await poll()
  await s.reload()
  await release()
  expect(s.made('Tasks')).toEqual(['Tasks/Once.md'])
  await s.restart()
  s.open(true)
  await poll()
  expect(s.made('Tasks')).toEqual(['Tasks/Once.md'])
  s.send(mixed)
  await poll()
  expect(s.made('Tasks')).toEqual(['Tasks/Once.md', 'Tasks/Later.md'])
  expect(choices('live')).toEqual(how === 'import' ? null : ['content', 'instructions'])
})

test.each([
  ['the same tasks', two], ['another task', { tasks: [{ name: 'Once' }, { name: 'New' }] }],
])('a task made while the CLI rewrote the proposal is not offered again after a restart: %s', async (_, revised) => {
  const s = proposalDisk('goal')
  s.send(two)
  await s.watch()
  await s.review()
  const release = hold(s, step => step.path === 'Tasks/Once.md')
  await save('import', 'task-0')
  s.send({ ...revised, log: [{ date: '2026-12-22', text: 'Started' }] })
  await release()
  expect(s.recorded()).toEqual(['task:once'])
  expect(s.told.at(-1)).toMatch(/^\[Review\].*changed while saving/)
  await s.restart()
  await s.watch()
  await s.review()
  expect(choices('import')).toEqual(['task-1', 'log-0'])
  await save('import', 'task-1')
  expect(s.made('Tasks')).toHaveLength(2)
})

test('a child goal not reached before a reload comes back when the same proposal is sent again', async () => {
  const s = proposalDisk('goal')
  const parts = { goals: [{ name: 'Child', successLine: 'Done' }, { name: 'Other', successLine: 'Done' }], update: { purpose: 'Draft' } }
  s.send(parts)
  await s.watch()
  await s.review()
  const release = hold(s, step => step.path === 'Goals/Child.md')
  await save('import', 'goal-0', 'goal-1')
  await s.reload()
  await release()
  await s.restart()
  s.open(true)
  s.send(parts)
  await poll()
  expect(s.made('Goals')).toEqual(['Goals/Child.md', 'Goals/Other.md'])
  expect(s.note()).toContain('Old purpose')
})

test('a purpose that failed in the conversation still comes back once after another item was imported', async () => {
  const s = proposalDisk('goal')
  s.edit(header + '## Purpose\n')
  const parts = { ...two, update: { purpose: 'Draft' } }
  s.hook.on = ({ path: p, text }) => { if (p === 'Tasks/Later.md' || text?.includes('Draft')) throw new Error('offline') }
  const session = s.open()
  s.send(parts)
  await poll()
  await session.end()
  s.hook.on = undefined
  await s.watch()
  await s.review()
  await save('import', 'task-1')
  expect(s.note()).not.toContain('Draft')
  s.open(true)
  s.send(parts)
  await poll()
  expect(s.note()).toContain('Draft')
  s.edit(s.note().replace('Draft', 'Edited by hand'))
  s.send(parts)
  await poll()
  expect(s.note()).toContain('Edited by hand')
  expect(s.made('Tasks')).toEqual(['Tasks/Once.md', 'Tasks/Later.md'])
})

test('a new proposal that arrives while the last item is saved is not removed with the old one', async () => {
  const s = proposalDisk('goal')
  s.send({ tasks: [{ name: 'Once' }] })
  await s.watch()
  await s.review()
  const release = hold(s, step => step.path === 'Tasks/Once.md')
  await save('import', 'task-0')
  s.send({ tasks: [{ name: 'New' }] })
  await release()
  await s.review()
  await save('import', 'task-0')
  expect(s.made('Tasks')).toEqual(['Tasks/Once.md', 'Tasks/New.md'])
  expect(s.files.has(path)).toBe(false)
})

test('the record is read again before giving up on saving what was imported', async () => {
  const s = proposalDisk('goal')
  s.files.set(record, '["task:other"]')
  s.send(two)
  await s.watch()
  await s.review()
  let failures = 1
  s.hook.on = ({ op, path: p }) => {
    if (op === 'read' && p === record && s.made('Tasks').length && failures-- > 0) throw new Error('offline')
  }
  await save('import', 'task-0')
  expect(s.recorded()).toEqual(['task:other', 'task:once'])
})

test('a log line is still added when the purpose could not be saved', async () => {
  const s = proposalDisk('goal')
  const parts = { update: { purpose: 'Draft' }, log: [{ date: '2026-12-22', text: 'Started' }] }
  s.send(parts)
  await s.watch()
  await s.review()
  s.hook.on = ({ text }) => { if (text?.includes('Draft')) throw new Error('offline') }
  await save('import', 'purpose', 'log-0')
  s.hook.on = undefined
  expect(s.note()).toContain('Old purpose')
  expect(s.note()).toContain('- 2026-12-22 Started')
  await s.review()
  expect(choices('import')).toEqual(['purpose'])
  await save('import', 'purpose')
  expect(s.note()).toContain('Draft')
  expect(s.note().match(/Started/g)).toHaveLength(1)
  expect(s.files.has(path)).toBe(false)
})

test.each([
  ['project', { ...two, update: { content: 'Draft' } }, 'content'],
  ['goal', { ...two, log: [{ date: '2026-12-22', text: 'Started' }] }, 'log-0'],
] as const)('an edit made while a task was being created is kept, and the notice says why the rest stopped: %s', async (kind, parts, field) => {
  const s = proposalDisk(kind)
  s.send(parts)
  await s.watch()
  await s.review()
  const release = hold(s, step => step.path === 'Tasks/Once.md')
  await save('import', 'task-0', field)
  const edited = s.note() + 'Edited by hand\n'
  s.edit(edited)
  await release()
  expect(s.note()).toBe(edited)
  expect(s.made('Tasks')).toEqual(['Tasks/Once.md'])
  expect(s.told.at(-1)).toMatch(/^\[Review\].*changed while saving/)
  await s.review()
  expect(choices('import')).toContain(field)
})

test.each(['missed', 'cancelled'])('a proposal still waiting is offered again after its conversation is resumed or ends: %s', async how => {
  const s = proposalDisk('goal')
  s.send(two)
  await s.watch()
  if (how === 'cancelled') {
    await s.review()
    await press('.taskchute-proposal-import button:not(.mod-cta)')
  }
  await scan()
  expect(offers(s)).toHaveLength(1)
  for (const count of [2, 3]) {
    const session = s.open(true)
    await poll()
    await scan()
    expect(offers(s)).toHaveLength(count - 1)
    await session.end()
    await scan()
    await scan()
    expect(offers(s)).toHaveLength(count)
  }
  await s.review()
  expect(choices('import')).toEqual(['task-0', 'task-1'])
})

test('a proposal the shell was taking when its conversation was resumed is offered once that ended', async () => {
  // Wherever the shell's watch had got to, the proposal is either written or offered.
  for (let steps = 0; steps < 12; steps++) {
    const s = proposalDisk('goal')
    s.files.set(record, '[]')
    await s.open().end()
    s.send(two)
    let resumed: ReturnType<typeof s.open> | undefined
    let reads = 0
    s.hook.on = ({ op, path: p }) => {
      if (op !== 'read' || p !== record || reads++) return
      void (async () => {
        for (let i = 0; i < steps; i++) await Promise.resolve()
        resumed = s.open(true)
      })()
    }
    await poll()
    await resumed!.end()
    await s.watch()
    expect([steps, offers(s).length]).toEqual([steps, s.files.has(path) ? 1 : 0])
    expect(s.made('Tasks')).toHaveLength(s.files.has(path) ? 0 : 2)
    await s.reload()
  }
})

test('instructions kept outside AGENTS.md are named when they stop the import', async () => {
  const s = proposalDisk('project')
  s.files.set('Notes/My rules.md', 'Mine\n')
  s.edit('---\nai_instructions: "[[Notes/My rules]]"\n---\n\nBody\n')
  s.send(mixed)
  await s.watch()
  await s.review()
  expect(document.querySelector('.taskchute-proposal-import [role="alert"]')?.textContent).toMatch(/Notes\/My rules\.md.*AGENTS\.md/)
  expect(s.made('Tasks')).toEqual([])
})

test('a save from the review screen never tells the person to ask the AI again', async () => {
  const s = proposalDisk('project')
  s.send(mixed)
  await s.watch()
  await s.review()
  s.hook.on = ({ op, path: p }) => { if (op === 'process' && p === rules) throw new Error('offline') }
  await save('import', 'content', 'instructions')
  expect(s.note()).toBe(header + 'Draft\n')
  expect(s.told).toHaveLength(2)
  expect(s.told[1]).toMatch(/^\[Review\] Some items remain/)
  await s.review()
  expect(choices('import')).toEqual(['instructions', 'task-0', 'task-1'])
})
