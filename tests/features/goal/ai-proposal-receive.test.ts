import { TFile, type App } from 'obsidian'
import { newProposalPath, watchProposal, PROPOSAL_INBOX_FOLDER } from '@/features/goal/proposal/ProposalInbox'
import { receiveProposal } from '@/features/goal/proposal/receiveProposal'
import type { AiProposal } from '@/features/goal/proposal/AiProposal'
import { confirmAiProposal } from '@/features/goal/proposal/AiProposalModal'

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
    watchProposal({ adapter, path: 'p.json', isAlive: () => alive, onProposal: (text) => seen.push(text), intervalMs: 100 })

    jest.advanceTimersByTime(100)
    await flush()
    expect(seen).toEqual([])

    adapter.files.set('p.json', 'first')
    jest.advanceTimersByTime(100)
    await flush()
    expect(seen).toEqual(['first'])
    expect(adapter.files.has('p.json')).toBe(false)

    // A revised proposal written just before the session ends is still seen.
    adapter.files.set('p.json', 'second')
    alive = false
    jest.advanceTimersByTime(100)
    await flush()
    expect(seen).toEqual(['first', 'second'])

    adapter.files.set('p.json', 'late')
    jest.advanceTimersByTime(500)
    await flush()
    expect(seen).toEqual(['first', 'second'])
  })
})

describe('receiveProposal', () => {
  const project = Object.assign(new TFile(), { path: 'Projects/告知と集客.md', basename: '告知と集客' })
  const proposal = (overrides: Partial<AiProposal> = {}) =>
    JSON.stringify({ version: 1, target: { kind: 'project', name: '告知と集客' }, tasks: [{ name: 'LP を作る', date: '2026-12-05' }], ...overrides })

  function deps(confirm: (p: AiProposal) => Promise<AiProposal | null>) {
    const created = Object.assign(new TFile(), { path: 'Tasks/LP を作る.md', basename: 'LP を作る' })
    return {
      app: {
        fileManager: { processFrontMatter: jest.fn(async () => undefined) },
        vault: { process: jest.fn(async () => '') },
        metadataCache: {},
      } as unknown as App,
      createTask: jest.fn(async () => created),
      goalFolder: 'Goals',
      headings: { purpose: '目的', successLine: '達成ライン', notes: 'メモ' },
      confirm: jest.fn(confirm),
      notify: jest.fn(),
    }
  }

  test('makes the notes the person kept', async () => {
    const d = deps(async (p) => p)
    const result = await receiveProposal(d, proposal(), project, 'project')
    expect(d.createTask).toHaveBeenCalledWith('LP を作る', '2026-12-05')
    expect(result?.created).toHaveLength(1)
    expect(d.notify).toHaveBeenCalledWith(expect.stringMatching(/1/))
  })

  test('makes nothing when the person cancels', async () => {
    const d = deps(async () => null)
    expect(await receiveProposal(d, proposal(), project, 'project')).toBeNull()
    expect(d.createTask).not.toHaveBeenCalled()
  })

  test('refuses a broken proposal without asking', async () => {
    const d = deps(async (p) => p)
    expect(await receiveProposal(d, '{"version":1', project, 'project')).toBeNull()
    expect(d.confirm).not.toHaveBeenCalled()
    expect(d.notify).toHaveBeenCalledTimes(1)
  })

  test('refuses a proposal for another project', async () => {
    const d = deps(async (p) => p)
    expect(await receiveProposal(d, proposal({ target: { kind: 'project', name: '別の案件' } }), project, 'project')).toBeNull()
    expect(d.confirm).not.toHaveBeenCalled()
  })
})

describe('confirmAiProposal', () => {
  const proposal: AiProposal = {
    version: 1,
    target: { kind: 'project', name: '告知と集客' },
    tasks: [
      { name: 'LP を作る', date: '2026-12-05', memo: null },
      { name: '告知文を書く', date: null, memo: null },
    ],
    goals: [],
    log: [],
  }
  const modalRoot = () => document.querySelector('.taskchute-ai-proposal-modal') as HTMLElement

  afterEach(() => {
    document.body.innerHTML = ''
  })

  test('returns only the items left checked, with the dates as changed', async () => {
    const pending = confirmAiProposal({} as App, proposal)
    const root = modalRoot()
    const boxes = root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
    const dates = root.querySelectorAll<HTMLInputElement>('input[type="date"]')
    expect(boxes).toHaveLength(2)
    boxes[1].checked = false
    boxes[1].dispatchEvent(new Event('change'))
    dates[0].value = '2026-12-06'
    dates[0].dispatchEvent(new Event('change'))
    root.querySelector<HTMLButtonElement>('button.create')!.click()

    await expect(pending).resolves.toMatchObject({ tasks: [{ name: 'LP を作る', date: '2026-12-06' }] })
  })

  test('cancel makes nothing', async () => {
    const pending = confirmAiProposal({} as App, proposal)
    modalRoot().querySelector<HTMLButtonElement>('button.cancel')!.click()
    await expect(pending).resolves.toBeNull()
  })
})
