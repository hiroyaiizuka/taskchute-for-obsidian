import { TFile } from 'obsidian'
import { claimSession, registerReview } from '@/features/goal/proposal/ProposalInbox'
import { check, fixture, path, record, submit, tick } from './proposalFixture'

beforeEach(() => { jest.useFakeTimers() })
afterEach(() => { document.body.replaceChildren(); jest.restoreAllMocks(); jest.useRealTimers() })

test('a late release leaves the replacement review and unrelated proposals alone', () => {
  const adapter = {}
  const old = registerReview(adapter, path, () => true)
  const current = registerReview(adapter, path, () => false)
  old()
  expect(claimSession(adapter, path)).toBeNull()
  const otherPath = claimSession(adapter, path.replace('123', '456'))
  const otherVault = claimSession({}, path)
  expect(otherPath).not.toBeNull()
  expect(otherVault).not.toBeNull()
  otherPath?.()
  otherVault?.()
  current()
})

test.each(['after', 'during', 'during live'])('reload %s task creation offers only the remaining task', async when => {
  const s = fixture(true, when !== 'during live')
  s.create.mockRestore()
  const created = new Map<string, TFile>()
  const lookup = s.vault.getAbstractFileByPath
  Object.assign(s.vault, {
    getAbstractFileByPath: (name: string) => created.get(name) ?? lookup(name),
    create: async (name: string, text: string) => {
      const file = Object.assign(new TFile(), { path: name })
      created.set(name, file)
      s.files.set(name, text)
      return file
    },
  })
  let release!: () => void
  Object.assign(s.host.pathManager, {
    ensureFolderExists: jest.fn().mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve })),
  })
  let unload = s.stop
  if (when === 'during live') {
    await jest.isolateModulesAsync(async () => {
      const { watchSessionProposals } = await import('@/features/goal/goalSession')
      const manager = { getRun: () => ({ status: 'running' }) }
      const plugin = { ...s.host, aiTaskManager: manager, register: (stop: () => void) => { unload = stop } }
      watchSessionProposals(plugin as never, manager, 'run', path, s.target, 'project', 'tree')
      await jest.advanceTimersByTimeAsync(1600)
    })
  } else {
    await s.review()
    check('task-0').click()
    await submit()
  }
  expect(release).toBeDefined()
  unload()
  s.notify.mockClear()
  if (when === 'after') {
    release()
    await tick()
  }
  const stop = s.start()
  await tick()
  if (when !== 'after') {
    if (s.notify.mock.calls.length) {
      await s.review()
      if (!check('task-0').disabled) {
        check('task-0').click()
        await submit()
      }
    }
    release()
    await tick()
    await jest.advanceTimersByTimeAsync(30_000)
  }
  expect([...created.keys()]).toEqual(['Tasks/First.md'])
  expect(JSON.parse(s.files.get(record)!)).toEqual(['task:first'])
  expect(s.files.get(path)).toBe(s.text)
  await s.review()
  expect(check('task-0').disabled).toBe(true)
  check('task-1').click()
  await submit()
  expect([...created.keys()]).toEqual(['Tasks/First.md', 'Tasks/Next.md'])
  expect(JSON.parse(s.files.get(record)!)).toEqual(['task:first', 'task:next'])
  stop()
})

test('a resumed session cannot take over a stopped review until its record is saved', async () => {
  const s = fixture(true)
  let release!: () => void
  s.adapter.write.mockImplementationOnce(async (file, value) => {
    await new Promise<void>(resolve => { release = resolve })
    s.files.set(file, value)
  })
  await s.review()
  check('task-0').click()
  await submit()
  s.stop()
  let reloadedClaim = claimSession
  await jest.isolateModulesAsync(async () => {
    reloadedClaim = (await import('@/features/goal/proposal/ProposalInbox')).claimSession
  })
  expect(reloadedClaim).not.toBe(claimSession)
  const fromReload = reloadedClaim(s.adapter, path)
  fromReload?.()
  const early = claimSession(s.adapter, path)
  early?.()
  release()
  await tick()
  expect([early, fromReload]).toEqual([null, null])
  expect(JSON.parse(s.files.get(record)!)).toEqual(['task:first'])
  const later = claimSession(s.adapter, path)
  expect(later).not.toBeNull()
  later?.()
})
