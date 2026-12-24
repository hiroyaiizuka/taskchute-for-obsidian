import { proposalRetry } from '@/features/goal/proposal/proposalRetry'
import { proposalRevisions } from '@/features/goal/proposal/openWrittenNotes'
import { readWrittenRecord } from '@/features/goal/proposal/ProposalInbox'
import { parseAiProposal } from '@/features/goal/proposal/AiProposal'
import type { DataAdapter } from 'obsidian'
import { path, record, tick, modal, save, check, submit, fixture } from './proposalFixture'

beforeEach(() => { jest.useFakeTimers() })
afterEach(() => { document.body.replaceChildren(); jest.restoreAllMocks(); jest.useRealTimers() })

const discard = () => modal().querySelector<HTMLButtonElement>('.taskchute-proposal-import__discard')!
const nextScan = () => jest.advanceTimersByTimeAsync(30_000)
type Fixture = ReturnType<typeof fixture>
const offers = (s: Fixture) => s.notify.mock.calls.filter(([value]) => value instanceof DocumentFragment)
const lastText = (s: Fixture) => {
  const value = s.notify.mock.calls.at(-1)?.[0] as DocumentFragment | string
  return typeof value === 'string' ? value : value.textContent
}

test('a discarded proposal changes no note and is not offered again, even after a restart', async () => {
  const s = fixture()
  const before = s.files.get(s.note)
  await s.review()
  check('purpose').click()
  discard().click()
  await tick()
  expect(modal()).toBeNull()
  expect(s.files.has(path)).toBe(false)
  expect(s.files.get(s.note)).toBe(before)
  expect(s.create).not.toHaveBeenCalled()
  expect(lastText(s)).toBe('Discarded the proposal.')
  s.notify.mockClear()
  await nextScan()
  s.stop()
  s.start()
  await tick()
  expect(s.notify).not.toHaveBeenCalled()
})

test('the rest can be discarded after a partial import, and asking again shows only what is unwritten', async () => {
  const s = fixture()
  await s.review()
  check('task-0').click()
  await submit()
  const written = s.files.get(record)
  await s.review()
  discard().click()
  await tick()
  expect([...s.files.keys()].filter(file => file.startsWith(path.replace('.json', '')))).toEqual([record])
  expect(s.files.get(record)).toBe(written)

  const adapter = s.adapter as unknown as DataAdapter
  const parsed = parseAiProposal(s.text)
  if (!parsed.ok) throw new Error('fixture')
  const kept = proposalRevisions(await readWrittenRecord(adapter, path)).keepNew(parsed.proposal)
  const resent = (await proposalRetry(adapter, path, s.text).read())(kept)
  expect(resent?.proposal.tasks.map(task => task.name)).toEqual(['Next'])
  expect(resent?.proposal.update).toEqual(parsed.proposal.update)
})

test('the same proposal arriving again after a discard is offered again', async () => {
  const s = fixture()
  await s.review()
  discard().click()
  await tick()
  s.files.set(path, s.text)
  const before = offers(s).length
  await nextScan()
  expect(offers(s)).toHaveLength(before + 1)
})

test.each(['missing', 'duplicate', 'unset', 'bad record'])('a proposal that cannot be imported can be discarded (%s)', async reason => {
  const s = fixture()
  await tick()
  if (reason === 'missing') s.children.length = 0
  if (reason === 'duplicate') s.children.push(s.target)
  if (reason === 'unset') s.host.settings.goalsFolder = ''
  if (reason === 'bad record') s.files.set(record, '{}')
  await s.review()
  expect(save().disabled).toBe(true)
  discard().click()
  await tick()
  expect(s.files.has(path)).toBe(false)
  if (reason === 'bad record') expect(s.files.get(record)).toBe('{}')
})

test('a proposal still being written cannot be discarded', async () => {
  const s = fixture()
  await tick()
  s.files.set(path, '{')
  await s.review()
  expect(discard().disabled).toBe(true)
  discard().click()
  await tick()
  expect(s.files.get(path)).toBe('{')
})

test('a proposal rewritten since it was shown is kept and offered', async () => {
  const s = fixture()
  await s.review()
  const newer = s.text.replace('New purpose', 'Newer purpose')
  s.files.set(path, newer)
  discard().click()
  await tick()
  expect(s.files.get(path)).toBe(newer)
  expect(s.adapter.remove).not.toHaveBeenCalled()
  await s.review()
  expect(modal().textContent).toContain('Newer purpose')
})

test.each(['before the click', 'while reading'])('a proposal a conversation takes %s is kept', async when => {
  const s = fixture()
  await s.review()
  if (when === 'before the click') s.live()
  else s.adapter.read.mockImplementationOnce(async file => { s.live(); return s.files.get(file)! })
  discard().click()
  await tick()
  expect(s.files.get(path)).toBe(s.text)
  expect(s.adapter.remove).not.toHaveBeenCalled()
})

test('the button is disabled once a conversation handles the proposal', async () => {
  const s = fixture()
  await s.review()
  expect(discard().disabled).toBe(false)
  s.live()
  await jest.advanceTimersByTimeAsync(1000)
  expect(discard().disabled).toBe(true)
})

test('unloading before the removal keeps the proposal', async () => {
  const s = fixture()
  await s.review()
  s.adapter.read.mockImplementationOnce(async file => { s.stop(); return s.files.get(file)! })
  discard().click()
  await tick()
  expect(s.files.get(path)).toBe(s.text)
})

test('a failed removal says so and offers the proposal again', async () => {
  const s = fixture()
  await s.review()
  s.adapter.remove.mockRejectedValueOnce(new Error('locked'))
  discard().click()
  await tick()
  expect(s.files.get(path)).toBe(s.text)
  expect(lastText(s)).toContain('Could not discard the proposal.')
  await s.review()
  discard().click()
  await tick()
  expect(s.files.has(path)).toBe(false)
})

test('nothing else can start while the proposal is being removed', async () => {
  const s = fixture()
  await s.review()
  check('task-0').click()
  let release: () => void = () => undefined
  s.adapter.remove.mockImplementationOnce(async file => {
    await new Promise<void>(resolve => { release = resolve })
    s.files.delete(file)
  })
  discard().click()
  await tick()
  for (const button of Array.from(modal().querySelectorAll<HTMLButtonElement>('.taskchute-proposal-confirm__footer button'))) {
    expect(button.disabled).toBe(true)
  }
  release()
  await tick()
  expect(s.create).not.toHaveBeenCalled()
  expect(modal()).toBeNull()
})
