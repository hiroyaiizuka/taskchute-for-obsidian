const { TFile } = require('obsidian')
const { watchProposal } = require('@/features/goal/proposal/ProposalInbox')
const { receiveProposal } = require('@/features/goal/proposal/receiveProposal')
const { proposalRevisions } = require('@/features/goal/proposal/openWrittenNotes')

const target = Object.assign(new TFile(), { path: 'Projects/Site.md', basename: 'Site' })
const proposal = JSON.stringify({ version: 1, target: { kind: 'project', name: 'Site' }, tasks: [], update: { content: 'Draft' } })

afterEach(() => jest.useRealTimers())

test('Retry: three serial receipts retry failed creation and stop after success', async () => {
  const text = JSON.stringify({ ...JSON.parse(proposal), tasks: [{ name: 'Once' }], update: undefined })
  for (let mask = 0; mask < 8; mask++) {
    const revisions = proposalRevisions()
    let attempts = 0
    let created = 0
    for (let index = 0; index < 3; index++) {
      let kept
      const result = await receiveProposal({
        app: { fileManager: { processFrontMatter: async () => {} } }, notify: () => {},
        keep: value => (kept = revisions.keepNew(value)),
        createTask: async () => {
          attempts++
          if (!(mask & (1 << index))) throw Error('simulated failure before creation')
          created++
          return new TFile()
        },
      }, text, target, 'project')
      if (result && kept) revisions.remember(kept, result)
    }
    expect(created).toBe(mask ? 1 : 0)
    expect(attempts).toBe(mask & 1 ? 1 : mask & 2 ? 2 : 3)
  }
})

test('Transfer: a stopped poll leaves the proposal on disk or delivers it', async () => {
  jest.useFakeTimers()
  const lost = []
  for (const stopAt of ['before', 'exists', 'read', 'remove', 'pending', 'never']) {
    let file = proposal
    const delivered = []
    const boundary = async (operation, value) => {
      if (operation === stopAt) stop()
      return value
    }
    const stop = watchProposal({
      path: 'proposal.json', isAlive: () => true, intervalMs: 1,
      adapter: {
        exists: () => boundary('exists', !!file),
        read: () => boundary('read', file),
        remove: async () => {
          await boundary('remove')
          file = null
        },
      },
      onProposal: (text, consume) => {
        delivered.push(text)
        if (consume && stopAt !== 'pending') void consume()
      },
    })
    if (stopAt === 'before') stop()
    await jest.advanceTimersByTimeAsync(1)
    stop()
    if (!file && !delivered.length) lost.push(stopAt)
    if (stopAt === 'pending') {
      expect(delivered).toEqual([proposal])
      if (file !== proposal) lost.push(stopAt)
    }
    if (['before', 'exists', 'read'].includes(stopAt)) {
      expect(file).toBe(proposal)
      expect(delivered).toEqual([])
    }
    if (stopAt === 'never') {
      expect(delivered).toEqual([proposal])
      expect(file).toBeNull()
    }
  }
  if (lost.length) throw Error('COUNTEREXAMPLE Transfer ' + lost.join(','))
})

function session({ approve = true, edit = '', end = '' } = {}) {
  const revisions = proposalRevisions()
  let active = true
  let asked = false
  let note = 'Original'
  let reads = 0
  const writes = []
  const boundary = point => {
    if (edit === point) note = 'Manual'
    if (end === point) active = false
  }
  const vault = {
    getAbstractFileByPath: () => target,
    read: async () => {
      if (++reads === 2) boundary('verify')
      return note
    },
    process: async (_, change) => {
      boundary('process')
      note = change(note)
      writes.push(note)
      return note
    },
  }
  return {
    writes,
    asked: () => asked,
    note: () => note,
    edit: () => { note = 'Manual' },
    async receive() {
      let kept
      const result = await receiveProposal({
        app: { vault }, isActive: () => active, notify: () => {},
        keep: value => (kept = revisions.keepNew(value)),
        confirmProjectUpdate: async () => {
          asked = true
          boundary('decision')
          return { content: approve, instructions: false }
        },
      }, proposal, target, 'project')
      if (result && kept) revisions.remember(kept, result)
    },
  }
}

test('Approval: only a live, approved, unchanged project can be replaced', async () => {
  const points = ['', 'decision', 'verify', 'process']
  const violations = []
  for (const approve of [true, false]) {
    for (const edit of points) {
      for (const end of points) {
        const run = session({ approve, edit, end })
        await run.receive()
        if (approve && !edit && !end) {
          expect(run.writes).toHaveLength(1)
          expect(run.note().trim()).toBe('Draft')
          if (!run.asked()) throw Error('COUNTEREXAMPLE Approval no project review')
        } else if (run.writes.length) violations.push({ approve, edit, end })
      }
    }
  }
  if (violations.length) throw Error('COUNTEREXAMPLE Approval ' + JSON.stringify(violations))
})

test('Replay: resending a successful field preserves the manual edit', async () => {
  const run = session()
  await run.receive()
  expect(run.note().trim()).toBe('Draft')
  run.edit()
  await run.receive()
  if (run.writes.length !== 1 || run.note() !== 'Manual') {
    throw Error('COUNTEREXAMPLE Replay ' + run.writes.length + ' ' + run.note().trim())
  }
})
