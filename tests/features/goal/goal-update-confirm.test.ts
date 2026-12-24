import { header, path, poll, press, proposalDisk, choices, save } from './proposalDisk'

const review = () => document.querySelector<HTMLElement>('.taskchute-proposal-confirm')
const sections = (purpose: string, successLine: string) =>
  header + '## Purpose\n\n' + purpose + '\n\n## Success line\n\n' + successLine + '\n\n## Notes\n\nMine\n'
const both = { purpose: 'New purpose', successLine: 'New result' }

beforeEach(() => { jest.useFakeTimers() })
afterEach(() => { document.body.replaceChildren(); jest.restoreAllMocks(); jest.useRealTimers() })

function open(note: string) {
  const s = proposalDisk('goal')
  s.edit(note)
  return { ...s, session: s.open() }
}

test.each([
  ['a template with no text yet', header + '## Purpose\n\n## Success line\n'],
  ['a note without the sections', header],
  ['the same text as proposed', sections('New purpose', 'New result')],
])('%s is written without a review', async (_, note) => {
  const s = open(note)
  s.send({ update: both })
  await poll()
  expect(review()).toBeNull()
  expect(s.note()).toContain('New purpose')
  expect(s.note()).toContain('New result')
  expect(s.files.has(path)).toBe(false)
})

test('tasks, child goals, log lines and a blank section are saved before the review of the written one', async () => {
  const s = open(sections('', 'Old result'))
  s.send({
    tasks: [{ name: 'Once' }], goals: [{ name: 'Child', successLine: 'Done' }],
    log: [{ date: '2026-12-24', text: 'Started' }], update: both,
  })
  await poll()
  expect(choices('live')).toEqual(['successLine'])
  expect(review()!.querySelector('del')?.textContent).toBe('Old result')
  expect(review()!.querySelector('ins')?.textContent).toBe('New result')
  expect(s.made('Tasks')).toEqual(['Tasks/Once.md'])
  expect(s.made('Goals')).toEqual(['Goals/Child.md'])
  expect(s.note()).toContain('New purpose')
  expect(s.note()).toContain('Old result')
  expect(s.note()).toContain('- 2026-12-24 Started')
  await save('live', 'successLine')
  expect(s.note()).toContain('New result')
  expect(s.note()).not.toContain('Old result')
  expect(s.note()).toContain('- 2026-12-24 Started')
  expect(s.files.has(path)).toBe(false)
})

test('only the selected section is replaced, and the other can still be reviewed', async () => {
  const s = open(sections('Old purpose', 'Old result'))
  s.send({ update: both })
  await poll()
  expect(choices('live')).toEqual(['purpose', 'successLine'])
  await save('live', 'purpose')
  expect(s.note()).toBe(sections('New purpose', 'Old result'))
  s.send({ update: { ...both, successLine: 'Other result' } })
  await poll()
  expect(choices('live')).toEqual(['successLine'])
})

test('cancelling keeps the written section, and the filled one is not undone', async () => {
  const s = open(sections('', 'Old result'))
  s.send({ update: both })
  await poll()
  await press('.taskchute-proposal-confirm button:not(.mod-cta)')
  expect(s.note()).toContain('New purpose')
  expect(s.note()).toContain('Old result')
  expect(s.files.has(path)).toBe(false)
})

test.each(['.modal-close-button', 'CLI exit'])('a review closed without a decision (%s) leaves the goal and the proposal', async route => {
  const note = sections('Old purpose', 'Old result')
  const s = open(note)
  s.send({ update: both })
  await poll()
  if (route === 'CLI exit') await s.session.end()
  else await press(route)
  expect(review()).toBeNull()
  expect(s.note()).toBe(note)
  expect(s.files.has(path)).toBe(true)
  expect(s.told).toEqual([expect.stringContaining('The goal changes were not saved')])
})

test('a note edited during the review is not replaced', async () => {
  const s = open(sections('Old purpose', 'Old result'))
  s.send({ update: both })
  await poll()
  s.edit(sections('Edited by hand', 'Old result'))
  await save('live', 'purpose')
  expect(s.note()).toBe(sections('Edited by hand', 'Old result'))
  expect(s.told).toEqual([expect.stringContaining('Check the goal')])
})

test('text typed into a blank section just before the write is not replaced', async () => {
  const s = open(sections('', 'Old result'))
  const typed = sections('Typed just now', 'Old result')
  let reads = 0
  const get = s.files.get.bind(s.files)
  // The first read of the note sees it blank, the write that follows does not.
  jest.spyOn(s.files, 'get').mockImplementation(key => {
    if (key === 'Goals/Site.md' && reads++ === 0) {
      const before = get(key)
      s.files.set(key, typed)
      return before
    }
    return get(key)
  })
  s.send({ update: { purpose: 'New purpose' } })
  await poll()
  expect(s.note()).toBe(typed)
  expect(s.files.has(path)).toBe(true)
})
