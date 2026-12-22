const { createHash } = require('node:crypto')
const { fixture, inbox, header, project, poll, tick, approve } = require('./proposal.vault.cjs')

const fieldKey = (field, value) => 'update:' + field + ':' + createHash('sha256').update(value).digest('hex')

test('Live partial save, reload and explicit retry write only the missing task', async () => {
  const text = project(['Once', 'Later'])
  const s = fixture(text)
  s.fail.push('Tasks/Later.md')
  const stop = s.live()
  await poll()
  const first = s.snapshot()
  expect(first).toMatchObject({ tasks: ['Once.md'], keys: ['task:once'], source: text, retry: ['task:Later'] })
  stop()
  await tick()
  s.reload()
  s.live(text)
  await poll()
  expect(s.snapshot()).toEqual(first)
  s.write(inbox, text)
  await poll()
  expect(s.snapshot()).toMatchObject({ tasks: ['Later.md', 'Once.md'], keys: ['task:later', 'task:once'], source: null, retry: null })
  expect(s.attempts).toEqual(['Tasks/Once.md', 'Tasks/Later.md', 'Tasks/Later.md'])
})

test('An interrupted comparison retains the task and the original for a later decision', async () => {
  const text = project(['Once'], { content: 'Draft' })
  const s = fixture(text)
  const stop = s.live()
  await poll()
  expect(document.querySelector('.taskchute-proposal-confirm')).toBeTruthy()
  stop()
  await tick()
  expect(s.snapshot()).toMatchObject({
    tasks: ['Once.md'], keys: ['task:once'], note: header + 'Original\n', source: text, retry: ['content'],
  })
})

test('Live approval, manual edit, reload, identical resend and changed approval', async () => {
  const text = project([], { content: 'Draft' })
  const s = fixture(text)
  const stop = s.live()
  await poll()
  await approve('content')
  const draft = fieldKey('content', 'Draft')
  expect(s.snapshot('saved')).toMatchObject({ note: header + 'Draft\n', keys: [draft], source: null, retry: null })
  stop()
  await tick()
  s.reload()
  s.write(s.note, header + 'Manual\n')
  s.write(inbox, text)
  s.live()
  await poll()
  expect(s.snapshot('replayed')).toMatchObject({ note: header + 'Manual\n', keys: [draft], source: null, retry: null })
  const changed = project([], { content: 'Revised' })
  s.write(inbox, changed)
  await poll()
  expect(s.snapshot('changed')).toMatchObject({ note: header + 'Manual\n', source: changed, retry: ['content'] })
  await approve('content')
  expect(s.snapshot('revised')).toMatchObject({
    note: header + 'Revised\n', keys: [fieldKey('content', 'Revised')], source: null, retry: null,
  })
})

test('Explicit rejection discards the offer without writing the project', async () => {
  const s = fixture(project([], { content: 'Draft' }))
  s.live()
  await poll()
  document.querySelector('.taskchute-proposal-confirm button:not(.mod-cta)').click()
  await tick()
  expect(s.snapshot('saved')).toMatchObject({ note: header + 'Original\n', source: null, retry: null, keys: [], tasks: [] })
})

test('An edit inside process leaves the approved revision available for a fresh review', async () => {
  const text = project([], { content: 'Draft' })
  const s = fixture(text)
  const vault = s.host.app.vault
  const processNote = vault.process
  vault.process = jest.fn(processNote).mockImplementationOnce((file, change) => {
    s.write(s.note, header + 'Manual\n')
    return processNote(file, change)
  })
  s.live()
  await poll()
  await approve('content')
  expect(s.snapshot()).toMatchObject({
    note: header + 'Manual\n', source: text, keys: [], retry: ['content'],
  })
  s.write(inbox, text)
  await poll()
  expect(s.read(s.note)).toBe(header + 'Manual\n')
  await approve('content')
  expect(s.snapshot()).toMatchObject({
    note: header + 'Draft\n', keys: [fieldKey('content', 'Draft')], source: null, retry: null,
  })
})

test('Instructions alone leave the body pending until a separate decision', async () => {
  const text = project([], { instructions: 'New rules', content: 'Draft' })
  const s = fixture(text)
  s.live()
  await poll()
  await approve('instructions')
  expect(s.snapshot()).toMatchObject({
    rules: 'New rules\n', note: header + 'Original\n', source: text, retry: null, keys: [fieldKey('instructions', 'New rules')],
  })
})
