import { TFile, type App } from 'obsidian'
import { newProposalPath, watchProposal, PROPOSAL_INBOX_FOLDER } from '@/features/goal/proposal/ProposalInbox'
import { receiveProposal } from '@/features/goal/proposal/receiveProposal'
import type { AiProposal } from '@/features/goal/proposal/AiProposal'

function fakeAdapter() {
  const files = new Map<string, string>()
  return {
    files,
    exists: jest.fn(async (path: string) => files.has(path)),
    read: jest.fn(async (path: string) => files.get(path) ?? ''),
    remove: jest.fn(async (path: string) => void files.delete(path)),
    mkdir: jest.fn(async () => undefined),
  }
}

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve()
}

describe('newProposalPath', () => {
  test('is a JSON file in the inbox, different each time', () => {
    const a = newProposalPath(1, () => 0.1)
    const b = newProposalPath(1, () => 0.2)
    expect(a.startsWith(`${PROPOSAL_INBOX_FOLDER}/proposal-1-`)).toBe(true)
    expect(a.endsWith('.json')).toBe(true)
    expect(a).not.toBe(b)
  })
})

describe('watchProposal', () => {
  beforeEach(() => jest.useFakeTimers())
  afterEach(() => jest.useRealTimers())

  test('hands over each proposal the AI writes, removes it, and stops after the session ends', async () => {
    const adapter = fakeAdapter()
    let alive = true
    const seen: string[] = []
    watchProposal({ adapter, path: 'p.json', isAlive: () => alive, onProposal: (text, consume) => { seen.push(text); void consume() }, intervalMs: 100 })

    jest.advanceTimersByTime(100)
    await flush()
    expect(seen).toEqual([])

    adapter.files.set('p.json', '{"n":1}')
    jest.advanceTimersByTime(100)
    await flush()
    expect(seen).toEqual(['{"n":1}'])
    expect(adapter.files.has('p.json')).toBe(false)

    // A revised proposal written just before the session ends is still seen.
    adapter.files.set('p.json', '{"n":2}')
    alive = false
    jest.advanceTimersByTime(100)
    await flush()
    expect(seen).toEqual(['{"n":1}', '{"n":2}'])

    adapter.files.set('p.json', '{"n":3}')
    jest.advanceTimersByTime(500)
    await flush()
    expect(seen).toEqual(['{"n":1}', '{"n":2}'])
  })

  test('leaves a half-written file for the next look while the session runs', async () => {
    const adapter = fakeAdapter()
    let alive = true
    const seen: string[] = []
    watchProposal({ adapter, path: 'p.json', isAlive: () => alive, onProposal: (text, consume) => { seen.push(text); void consume() }, intervalMs: 100 })

    adapter.files.set('p.json', '{"version": 1, "tas')
    jest.advanceTimersByTime(100)
    await flush()
    expect(seen).toEqual([])
    expect(adapter.files.has('p.json')).toBe(true)

    adapter.files.set('p.json', '{"version": 1}')
    jest.advanceTimersByTime(100)
    await flush()
    expect(seen).toEqual(['{"version": 1}'])
    expect(adapter.files.has('p.json')).toBe(false)

    // Once the session has ended, a broken file is handed over (and reported) rather than left.
    adapter.files.set('p.json', '{"broken')
    alive = false
    jest.advanceTimersByTime(100)
    await flush()
    expect(seen).toEqual(['{"version": 1}', '{"broken'])
  })

  test('stops looking once the returned stop is called', async () => {
    const adapter = fakeAdapter()
    const seen: string[] = []
    const stop = watchProposal({ adapter, path: 'p.json', isAlive: () => true, onProposal: (text, consume) => { seen.push(text); void consume() }, intervalMs: 100 })
    stop()
    adapter.files.set('p.json', '{}')
    jest.advanceTimersByTime(500)
    await flush()
    expect(seen).toEqual([])
  })

  test('keeps the file when the watch stops while reading it', async () => {
    const adapter = fakeAdapter()
    adapter.files.set('p.json', '{"n":1}')
    let finishRead: (text: string) => void = () => undefined
    adapter.read.mockImplementationOnce(() => new Promise<string>((resolve) => (finishRead = resolve)))
    const seen: string[] = []
    const stop = watchProposal({ adapter, path: 'p.json', isAlive: () => true, onProposal: (text, consume) => { seen.push(text); void consume() }, intervalMs: 100 })

    jest.advanceTimersByTime(100)
    await flush()
    expect(adapter.read).toHaveBeenCalledTimes(1)
    stop()
    finishRead('{"n":1}')
    await flush()

    expect(adapter.remove).not.toHaveBeenCalled()
    expect(adapter.files.has('p.json')).toBe(true)
    expect(seen).toEqual([])
  })
})

describe('receiveProposal', () => {
  const project = Object.assign(new TFile(), { path: 'Projects/告知と集客.md', basename: '告知と集客' })
  const proposal = (overrides: Partial<AiProposal> = {}) =>
    JSON.stringify({ version: 1, target: { kind: 'project', name: '告知と集客' }, tasks: [{ name: 'LP を作る', date: '2026-12-05' }], ...overrides })

  function deps(keep: (p: AiProposal) => AiProposal = (p) => p) {
    const created = Object.assign(new TFile(), { path: 'Tasks/LP を作る.md', basename: 'LP を作る' })
    return {
      app: {
        fileManager: { processFrontMatter: jest.fn(async () => undefined) },
        vault: { process: jest.fn(async () => ''), read: async () => '', getAbstractFileByPath: () => project },
        metadataCache: {},
      } as unknown as App,
      createTask: jest.fn(async () => created),
      goalFolder: 'Goals',
      headings: { purpose: '目的', successLine: '達成ライン', notes: 'メモ' },
      keep: jest.fn(keep),
      confirmProjectUpdate: jest.fn(async () => ({ content: true, instructions: false })),
      notify: jest.fn(),
    }
  }

  test('creates tasks immediately without reviewing project text', async () => {
    const d = deps()
    const result = await receiveProposal(d, proposal(), project, 'project')
    expect(d.createTask).toHaveBeenCalledWith('LP を作る', '2026-12-05', { link: { key: 'project', basename: '告知と集客' } })
    expect(d.confirmProjectUpdate).not.toHaveBeenCalled()
    expect(result?.created).toHaveLength(1)
    expect(d.notify).toHaveBeenCalledWith(expect.stringMatching(/1/))
  })

  test('makes nothing when nothing is left to make (a revision with nothing new)', async () => {
    const d = deps((p) => ({ ...p, tasks: [] }))
    expect(await receiveProposal(d, proposal(), project, 'project')).toBeNull()
    expect(d.createTask).not.toHaveBeenCalled()
  })

  test('says which notes had their text written, so they open in tabs', async () => {
    const d = deps()
    const result = await receiveProposal(d, proposal({ update: { content: '本文' } }), project, 'project')
    expect(result?.written).toEqual([project])
    const tasksOnly = await receiveProposal(deps(), proposal(), project, 'project')
    expect(tasksOnly?.written).toEqual([])
  })

  test('refuses a broken proposal without asking', async () => {
    const d = deps()
    expect(await receiveProposal(d, '{"version":1', project, 'project')).toBeNull()
    expect(d.keep).not.toHaveBeenCalled()
    expect(d.notify).toHaveBeenCalledTimes(1)
  })

  test('refuses a proposal for another project', async () => {
    const d = deps()
    expect(await receiveProposal(d, proposal({ target: { kind: 'project', name: '別の案件' } }), project, 'project')).toBeNull()
    expect(d.keep).not.toHaveBeenCalled()
  })
})
