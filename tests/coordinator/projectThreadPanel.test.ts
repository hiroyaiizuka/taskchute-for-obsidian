import type { TaskChutePluginLike } from '@/types'
import type { ChatItem } from '@/features/ai-task/chat/ChatTranscript'
import { mountProjectThreadPanel } from '@/features/coordinator/projectThreadPanel'
import { readThreadItems, watchProjectThreads } from '@/features/coordinator/threadFeed'
import type { ThreadList, ThreadRow } from '@/features/coordinator/threadList'

jest.mock('@/features/coordinator/threadFeed', () => ({
  readThreadItems: jest.fn(), watchProjectThreads: jest.fn(),
}))

const watch = jest.mocked(watchProjectThreads)
type Read = (...args: Parameters<typeof readThreadItems>) => Promise<readonly ChatItem[] | undefined | null>
const read = jest.mocked<Read>(readThreadItems)
const project = 'Projects/News.md'
const plugin = {
  settings: { aiTaskEnabled: true }, licenseManager: { isActive: () => true }, aiTaskManager: {},
  pathManager: { getAiLogsPath: () => '', getAiLogsMonthPath: () => '' },
} as unknown as TaskChutePluginLike

function row(id: string, name = 'Release'): ThreadRow {
  return {
    chat: { id, name, project, host: 'cursor', startedAt: 1, updatedAt: Date.now(), outputs: [] },
    questions: 0, pendingQuestions: [],
  }
}

function list(groups: Partial<ThreadList['groups']>): ThreadList {
  return { waiting: groups.waiting?.length ?? 0, groups: {
    waiting: [], pinned: [], working: [], resting: [], closed: [], ...groups,
  } }
}

function mount(path = project) {
  const stop = jest.fn()
  watch.mockReturnValueOnce(stop)
  const dispose = mountProjectThreadPanel(document.body, plugin, path)
  const [, , update, fail] = watch.mock.calls[watch.mock.calls.length - 1]
  return { update, fail, dispose, stop }
}

function button(name: string): HTMLButtonElement {
  const found = Array.from(document.querySelectorAll('button')).find(el =>
    !el.closest('[hidden]') && el.textContent?.startsWith(name))
  if (!found) throw new Error(`Missing ${name}`)
  return found
}

function delayedRead() {
  let finish!: (items: ChatItem[]) => void
  const pending = new Promise<ChatItem[]>(resolve => { finish = resolve })
  read.mockReturnValueOnce(pending)
  return (text: string) => {
    finish([{ kind: 'reply', id: 1, text }])
    return pending
  }
}

beforeEach(() => {
  watch.mockReset()
  read.mockReset().mockResolvedValue(undefined)
})
afterEach(() => document.body.replaceChildren())

test('skips the feed when unavailable and distinguishes loading, failure and an empty project', () => {
  const release = mountProjectThreadPanel(document.body, { ...plugin, aiTaskManager: undefined }, project)
  expect(watch).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain('AI is off')
  release()
  const { update, fail } = mount()
  expect(document.body.textContent).toContain('Loading')
  fail()
  expect(document.body.textContent).toContain('Could not refresh')
  expect(document.body.textContent).not.toContain('no threads')
  update(list({}))
  expect(document.body.textContent).toContain('no threads')
  expect(document.body.textContent).not.toContain('Could not refresh')
  expect(read).not.toHaveBeenCalled()
})

test('opens only the selected row read-only, updates the same detail and returns to its new group', async () => {
  const draft = document.body.createEl('textarea', { value: 'Central draft' })
  const { update } = mount()
  const chosen = { ...row('one'), activity: 'working' as const, pinnedAt: 1, summary: 'First reply' }
  const other = row('two')
  update(list({ pinned: [chosen], resting: [other] }))
  expect(button('Release').textContent).toMatch(/Working.*First reply/)
  expect(read).not.toHaveBeenCalled()
  const old = delayedRead()
  button('Release').click()
  expect(read.mock.calls[0]).toEqual([plugin, project, chosen])
  expect(read.mock.calls[0][2]).toBe(chosen)
  const back = button('Back')
  expect(document.activeElement).toBe(back)
  const newer = { ...chosen, chat: { ...chosen.chat, name: 'Renamed' } }
  const fresh = delayedRead()
  update(list({ resting: [other], closed: [newer] }))
  await fresh('New answer')
  await old('Stale answer')
  const detail = document.querySelector('.tc-threads__detail')!
  expect(detail.textContent).toMatch(/Renamed.*Resolved.*New answer/)
  expect(detail.textContent).not.toContain('Stale answer')
  expect(detail.querySelectorAll('button, input, textarea')).toHaveLength(1)
  expect(document.activeElement).toBe(back)
  back.click()
  expect(document.activeElement).toBe(button('Renamed'))
  expect(button('Renamed').closest('details')?.open).toBe(true)
  update(list({ working: [newer] }))
  expect(document.activeElement).toBe(button('Renamed'))
  draft.focus()
  update(list({ resting: [newer] }))
  expect(document.activeElement).toBe(draft)
  expect(draft.value).toBe('Central draft')
})

test.each([{ project: 'Another/News.md' }, { bot: 'Bot' }, { role: 'coordinator' as const }])(
  'rejects a snapshot containing a thread outside the panel (%o)', extra => {
    const { update } = mount()
    const outside = row('other')
    update(list({ resting: [{ ...outside, chat: { ...outside.chat, ...extra } }] }))
    expect(document.body.textContent).not.toContain('Release')
    expect(document.body.textContent).toContain('Could not refresh')
    expect(read).not.toHaveBeenCalled()
  },
)

test('keeps questions, permission requests, attachments and replies as text only', async () => {
  const { update } = mount()
  const thread = { ...row('one'), questions: 1, pendingQuestions: [
    { runId: 'a', taskId: 'task', itemId: 'q', question: 'Publish?', options: ['Yes'] },
  ] }
  update(list({ waiting: [thread] }))
  expect(document.body.textContent).toMatch(/Waiting for you · 1.*Publish\?/)
  read.mockResolvedValueOnce([
    { kind: 'user', id: 1, text: 'Review', attachments: [{ kind: 'note', path: 'A.md', name: 'A.md' }] },
    { kind: 'reply', id: 2, text: '<button>reply</button>' },
    { kind: 'permission', id: 3, title: 'Allow access?', content: [], options: [] },
    { kind: 'permission', id: 4, title: 'Old permission', answer: null, content: [], options: [] },
  ])
  button('Release').click()
  await read.mock.results[0].value
  const detail = document.querySelector('.tc-threads__detail')!
  expect(detail.textContent).toMatch(/You.*Review.*A.md.*Cursor.*<button>reply<\/button>.*Allow access\?.*Publish\?/)
  expect(detail.textContent).not.toContain('Old permission')
  expect(detail.querySelectorAll('button')).toHaveLength(1)
})

test('a superseded read keeps the current history, but never carries it to another row', async () => {
  const { update } = mount()
  const snapshot = list({ resting: [row('one'), row('two', 'Other')] })
  update(snapshot)
  const first = delayedRead()
  button('Release').click()
  await first('Still here')
  read.mockResolvedValueOnce(null)
  update(snapshot)
  await read.mock.results[1].value
  expect(document.querySelector('.tc-threads__detail')?.textContent).toContain('Still here')
  button('Back').click()
  read.mockResolvedValueOnce(null)
  button('Other').click()
  await read.mock.results[2].value
  const detail = document.querySelector('.tc-threads__detail')!
  expect(detail.textContent).toContain('Loading')
  expect(detail.textContent).not.toContain('Still here')
  const next = delayedRead()
  update(snapshot)
  await next('Other reply')
  expect(detail.textContent).toContain('Other reply')
  update(snapshot)
  await read.mock.results[4].value
  expect(detail.textContent).not.toContain('Other reply')
  expect(detail.textContent).toContain('Could not read saved messages.')
})

test('keeps selected text on an identical redraw and shows changes to the reply', async () => {
  const { update } = mount()
  update(list({ resting: [row('one')] }))
  const first = delayedRead()
  button('Release').click()
  await first('Copy this')
  const selection = document.getSelection()!
  selection.selectAllChildren(document.querySelector('.tc-threads__entry > div')!)
  expect(selection.toString()).toBe('Copy this')
  const same = delayedRead()
  update(list({ resting: [row('one')] }))
  await same('Copy this')
  expect(selection.toString()).toBe('Copy this')
  const next = delayedRead()
  update(list({ resting: [row('one')] }))
  await next('Updated')
  expect(document.querySelector('.tc-threads__entry')?.textContent).toContain('Updated')
})

test('reports unavailable history, blocks stale rows on refresh failure and recovers', async () => {
  const { update, fail } = mount()
  update(list({ resting: [row('one')] }))
  fail()
  button('Release').click()
  expect(read).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain('Could not refresh')
  update(list({ resting: [row('one')] }))
  read.mockRejectedValueOnce(new Error('read failed'))
  button('Release').click()
  await expect(read.mock.results[0].value).rejects.toThrow('read failed')
  expect(document.body.textContent).toContain('Could not read saved messages.')
  button('Back').click()
  expect(read).toHaveBeenCalledTimes(1)
})

test('drops late history after back, replacement and disposal, even for a same-name project', async () => {
  const first = mount()
  const a = row('one')
  first.update(list({ resting: [a, row('two', 'Other')] }))
  const old = delayedRead()
  button('Release').click()
  button('Back').click()
  const second = delayedRead()
  button('Other').click()
  await old('Wrong thread')
  expect(document.body.textContent).not.toContain('Wrong thread')
  const replacement = row('two', 'Other')
  replacement.chat.startedAt = 2
  first.update(list({ resting: [replacement] }))
  await second('Wrong run')
  expect(document.querySelector('.tc-threads__detail')).toBeNull()
  expect(read).toHaveBeenCalledTimes(2)
  const late = delayedRead()
  button('Other').click()
  first.dispose()
  first.dispose()
  expect(first.stop).toHaveBeenCalledTimes(1)
  const next = mount('Another/News.md')
  next.update(list({}))
  first.update(list({ resting: [a] }))
  first.fail()
  await late('Wrong project')
  expect(document.body.textContent).toContain('no threads')
  expect(document.body.textContent).not.toMatch(/Wrong|Release|Could not refresh/)
  next.dispose()
  expect(document.body.childElementCount).toBe(0)
})
