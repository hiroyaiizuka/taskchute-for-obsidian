const { watchUnappliedProposals } = require('@/features/goal/proposal/UnappliedProposalWatcher')
const { fixture, inbox, header, rules, project, poll, tick, approve } = require('./proposal.vault.cjs')

const once = { tasks: ['Once.md'], keys: ['task:once'] }
const both = { tasks: ['Later.md', 'Once.md'], keys: ['task:later', 'task:once'] }

async function scan(s) {
  s.host._notify.mockClear()
  const stop = watchUnappliedProposals(s.host)
  await tick()
  return stop
}

async function open(s) {
  const notices = s.host._notify.mock.calls.filter(([fragment]) => fragment instanceof DocumentFragment)
  expect(notices).toHaveLength(1)
  notices[0][0].querySelector('button').click()
  await tick()
  expect(document.querySelector('.taskchute-proposal-import')).toBeTruthy()
}

test.each(['selection', 'live', 'selection record'])('Reload during %s creation cannot duplicate the pending write', async origin => {
  const text = project(['Once', 'Later'])
  const s = fixture(text)
  let release
  const pause = () => new Promise(resolve => { release = resolve })
  if (origin === 'selection record') {
    const adapter = s.host.app.vault.adapter
    const write = adapter.write
    adapter.write = async (p, value) => {
      if (!release && p.endsWith('.written.json')) await pause()
      await write(p, value)
    }
  } else s.host.pathManager.ensureFolderExists = jest.fn().mockImplementationOnce(pause)
  let unload
  if (origin === 'live') {
    jest.isolateModules(() => {
      const { watchSessionProposals } = require('@/features/goal/goalSession')
      unload = s.live(undefined, watchSessionProposals)
    })
    await poll()
  } else {
    unload = await scan(s)
    await open(s)
    await approve('task-0')
  }
  expect(release).toBeDefined()
  unload()
  s.reload()
  const stop = await scan(s)
  if (s.host._notify.mock.calls.length) {
    await open(s)
    await approve('task-0')
  }
  release()
  await tick()
  const owner = origin === 'live' ? 'live' : 'selection'
  expect(s.snapshot('stored', owner)).toMatchObject({ ...once, source: text, retry: origin === 'live' ? ['task:Later'] : null })
  expect(s.attempts).toEqual(['Tasks/Once.md'])
  await jest.advanceTimersByTimeAsync(30000)
  await open(s)
  expect(document.querySelector('[data-field="task-0"]').disabled).toBe(true)
  await approve('task-1')
  expect(s.snapshot('complete', owner)).toMatchObject({ ...both, source: null, retry: null })
  stop()
})

test('Reload before the selection is marked saves nothing and leaves both tasks selectable', async () => {
  const text = project(['Once', 'Later'])
  const s = fixture(text)
  const adapter = s.host.app.vault.adapter
  const write = adapter.write
  let release
  adapter.write = async (p, value) => {
    if (!release && p.endsWith('.handled')) await new Promise(resolve => { release = resolve })
    await write(p, value)
  }
  const stop = await scan(s)
  await open(s)
  await approve('task-0')
  expect(release).toBeDefined()
  expect(s.attempts).toEqual([])
  stop()
  s.reload()
  release()
  await tick()
  expect(s.snapshot()).toMatchObject({ tasks: [], keys: [], source: text, retry: ['task:Once'] })
  const finish = await scan(s)
  await open(s)
  await approve('task-0', 'task-1')
  expect(s.snapshot()).toMatchObject({ ...both, source: null, retry: null })
  finish()
})

test('A proposal rewritten during its last selected save stays, and the saved task is not offered again', async () => {
  const s = fixture(project(['Once']))
  const rewritten = project(['Once', 'Later'])
  s.host.pathManager.ensureFolderExists = jest.fn().mockImplementationOnce(async () => s.write(inbox, rewritten))
  const stop = await scan(s)
  await open(s)
  await approve('task-0')
  stop()
  expect(s.snapshot()).toMatchObject({ ...once, source: rewritten, retry: null })
  s.reload()
  const finish = await scan(s)
  await open(s)
  expect(document.querySelector('[data-field="task-0"]').disabled).toBe(true)
  await approve('task-1')
  expect(s.snapshot()).toMatchObject({ ...both, source: null, retry: null })
  finish()
})

test('A gap and formatted resend preserve the unselected task and manual goal edit', async () => {
  const proposal = {
    version: 1, target: { kind: 'goal', name: 'Site' }, tasks: [{ name: 'Once' }, { name: 'Later' }],
    update: { purpose: 'Draft' },
  }
  const text = JSON.stringify(proposal)
  const s = fixture(text)
  const stop = await scan(s)
  await open(s)
  await approve('task-0')
  stop()
  expect(s.snapshot()).toMatchObject({ ...once, source: text, retry: null })
  const manual = header + '## Purpose\n\nManual\n'
  s.write(s.note, manual)
  s.reload()
  s.live(text)
  s.remove(inbox)
  await poll()
  const resent = JSON.stringify(proposal, null, 2)
  s.write(inbox, resent)
  await poll()
  expect(s.snapshot('returned', 'selection')).toMatchObject({ ...once, note: manual, source: resent, retry: null })
  const revised = JSON.stringify({ ...proposal, tasks: [], update: { purpose: 'Revised' } })
  s.write(inbox, revised)
  await poll()
  expect(s.snapshot()).toMatchObject({ ...once, note: manual, source: revised, retry: ['purpose'] })
  await approve('purpose')
  expect(s.snapshot()).toMatchObject({ tasks: once.tasks, note: header + '## Purpose\n\nRevised\n', source: null, retry: null })
})

test.each([[1, false], [2, false], [2, true]])('Selective task retry after %i failures preserves the deferred task (edit: %s)', async (failures, edit) => {
  const text = project(['Once', 'Later', 'Deferred'], edit ? { instructions: 'New rules' } : undefined)
  const s = fixture(text)
  s.fail.push(...Array(failures).fill('Tasks/Later.md'))
  const stop = await scan(s)
  await open(s)
  await approve('task-0', 'task-1', ...(edit ? ['instructions'] : []))
  stop()
  const failed = s.snapshot('failed', 'selection')
  const keys = edit ? [expect.stringMatching(/^update:instructions:[a-f0-9]{64}$/)] : []
  expect(failed).toMatchObject({
    tasks: once.tasks, keys: [...once.keys, ...keys], source: text, retry: ['task:Later'],
  })
  if (edit) {
    expect(failed.rules).toBe('New rules\n')
    s.write(rules, 'Manual\n')
  }
  const instructions = edit ? 'Manual\n' : failed.rules
  s.reload()
  const end = s.live(text)
  await poll()
  expect(s.snapshot()).toEqual({ ...failed, rules: instructions })
  const formatted = JSON.stringify(JSON.parse(text), null, 2)
  s.write(inbox, formatted)
  await poll()
  if (failures === 2) {
    expect(s.snapshot('failedTwice', 'selection')).toMatchObject({
      tasks: once.tasks, keys: failed.keys, rules: instructions, source: formatted, retry: ['task:Later'],
    })
    s.write(inbox, text)
    await poll()
  }
  const source = failures === 2 ? text : formatted
  const saved = ['task:later', ...failed.keys]
  expect(s.snapshot('partial', 'selection')).toMatchObject({
    tasks: both.tasks, keys: saved, rules: instructions, source, retry: null,
  })
  expect(s.attempts).toEqual(['Tasks/Once.md', ...Array(failures + 1).fill('Tasks/Later.md')])
  end()
  await tick()
  s.reload()
  const finish = await scan(s)
  await open(s)
  await approve('task-2')
  expect(s.snapshot('complete', 'selection')).toMatchObject({
    tasks: ['Deferred.md', 'Later.md', 'Once.md'], keys: ['task:deferred', ...saved], rules: instructions, source: null, retry: null,
  })
  finish()
})

test('Selective instructions then body use separate approvals and preserve a later edit', async () => {
  const text = project([], { content: 'Draft', instructions: 'New rules' })
  const s = fixture(text)
  const first = await scan(s)
  await open(s)
  await approve('instructions')
  first()
  const saved = s.snapshot()
  expect(saved).toMatchObject({ rules: 'New rules\n', note: header + 'Original\n', source: text, retry: null })
  expect(saved.keys).toEqual([expect.stringMatching(/^update:instructions:/)])
  s.write(rules, 'Manual\n')
  s.reload()
  const second = await scan(s)
  await open(s)
  expect(document.querySelector('[data-field="instructions"]').disabled).toBe(true)
  await approve('content')
  expect(s.snapshot()).toMatchObject({
    rules: 'Manual\n', note: header + 'Draft\n', source: null, retry: null, keys: [expect.stringMatching(/^update:content:/), ...saved.keys],
  })
  second()
})
