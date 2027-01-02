import type { TaskChutePluginLike } from '@/types'
import type { ChatItem } from '@/features/ai-task/chat/ChatTranscript'
import { mountProjectThreadPanel } from '@/features/coordinator/projectThreadPanel'
import { applyThreadAction, readThreadItems, sameThreadAction, watchProjectThreads } from '@/features/coordinator/threadFeed'
import { showConfirmModal } from '@/ui/modals/ConfirmModal'
import type { ThreadList, ThreadRow } from '@/features/coordinator/threadList'

jest.mock('obsidian', () => ({
  ...jest.requireActual('obsidian'),
  MarkdownRenderer: { render: async (_app: unknown, text: string, el: HTMLElement) => { el.textContent = text } },
}))

jest.mock('@/features/coordinator/threadFeed', () => ({
  readThreadItems: jest.fn(), watchProjectThreads: jest.fn(), applyThreadAction: jest.fn(), sameThreadAction: jest.fn(),
}))
jest.mock('@/ui/modals/ConfirmModal', () => ({ showConfirmModal: jest.fn() }))

const apply = jest.mocked(applyThreadAction)
const same = jest.mocked(sameThreadAction)
const confirm = jest.mocked(showConfirmModal)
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
  const menu = document.querySelector<HTMLDetailsElement>('.tc-threads__menu')
  if (menu && !menu.open && ['Pin', 'Unpin', 'Resolve'].includes(name)) menu.querySelector('summary')!.click()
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
    return pending.then(() => Promise.resolve())
  }
}

beforeEach(() => {
  same.mockReset().mockImplementation((_plugin, _project, before, after) => before === after)
  apply.mockReset().mockResolvedValue('saved')
  confirm.mockReset().mockResolvedValue(false)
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

test('opens only the selected row, removes actions on closure and returns to its new group', async () => {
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
  expect(detail.querySelectorAll('.tc-threads__bar button, input, textarea')).toHaveLength(1)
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

test('renders untrusted text literally and offers only the pending question options', async () => {
  const { update } = mount()
  const thread = { ...row('one'), questions: 1, pendingQuestions: [
    { runId: 'a', taskId: 'task', itemId: 'q', question: 'Publish?', options: ['Yes'] },
  ] }
  update(list({ waiting: [thread] }))
  const waiting = document.querySelector('.tc-threads__waiting')!
  expect(waiting.querySelector('summary > :first-child')?.textContent).toBe('Waiting for you')
  expect(waiting.querySelector('.tc-section-heading__badge')?.textContent).toBe('1')
  expect(waiting.querySelector('.tc-threads__question')?.textContent).toBe('Publish?')
  read.mockResolvedValueOnce([
    { kind: 'user', id: 1, text: 'Review', attachments: [{ kind: 'note', path: 'A.md', name: 'A.md' }] },
    { kind: 'reply', id: 2, text: '<button>reply</button>' },
    { kind: 'permission', id: 3, title: 'Allow access?', content: [], options: [] },
    { kind: 'permission', id: 4, title: 'Old permission', answer: null, content: [], options: [] },
  ])
  button('Release').click()
  await read.mock.results[0].value
  await Promise.resolve()
  const detail = document.querySelector('.tc-threads__detail')!
  expect(detail.textContent).toMatch(/A.md.*Review.*<button>reply<\/button>.*Allow access\?.*Publish\?/)
  expect(detail.textContent).not.toContain('Old permission')
  expect(detail.querySelectorAll('.tc-threads__choice')).toHaveLength(1)
  button('Yes').click()
  expect(apply).toHaveBeenCalledWith(plugin, project, thread,
    { kind: 'question', question: thread.pendingQuestions[0], option: 'Yes' })
})

const question = { runId: 'a', taskId: 'task', itemId: 'q', question: 'Publish?', options: ['Yes', 'No'] }
const permission: Extract<ChatItem, { kind: 'permission' }> = {
  kind: 'permission', id: 3, title: 'Write index.md',
  content: [{ type: 'diff', path: 'index.md', oldText: 'before', newText: 'after' }],
  options: [
    { kind: 'allow_once', name: 'Allow', optionId: 'yes' },
    { kind: 'allow_always', name: 'Always', optionId: 'always' },
    { kind: 'reject_once', name: 'Reject', optionId: 'no' },
  ],
}

test('locks a question through redraws, keeps its exact source and blocks actions after a failed read', async () => {
  const { update, fail } = mount()
  const thread = { ...row('one'), questions: 1, pendingQuestions: [question] }
  const snapshot = list({ waiting: [thread] })
  update(snapshot)
  let finish!: (value: 'failed') => void
  const pending = new Promise<'failed'>(resolve => { finish = resolve })
  apply.mockReturnValueOnce(pending)
  button('Yes').click()
  button('No').click()
  update(snapshot)
  expect(document.body.textContent).toContain('Applying')
  button('No').click()
  expect(apply).toHaveBeenCalledTimes(1)
  const [, , source, action] = apply.mock.calls[0]
  expect(source).toBe(thread)
  expect(action.kind === 'question' && action.question).toBe(question)
  finish('failed')
  await pending
  expect(document.body.textContent).toContain('before trying again')
  fail()
  button('No').click()
  expect(apply).toHaveBeenCalledTimes(1)
  update(snapshot)
  button('No').click()
  expect(apply).toHaveBeenCalledTimes(2)
})

test.each(['unchanged', 'replaced', 'options changed', 'left and returned', 'failed read'] as const)(
  'checks the exact operation after a redraw during confirmation: %s', async change => {
    const { update, fail } = mount()
    const thread = { ...row('one'), activity: 'waiting' as const }
    const next = { ...thread }
    const item = { ...permission, options: permission.options.map(option => ({ ...option })) }
    same.mockReturnValue(true)
    read.mockResolvedValue([item])
    update(list({ waiting: [thread] }))
    button('Release').click()
    await read.mock.results[0].value
    let accept!: (value: boolean) => void
    confirm.mockReturnValueOnce(new Promise(resolve => { accept = resolve }))
    button('Allow once').click()
    if (change === 'replaced') read.mockResolvedValueOnce([{ ...item }])
    if (change === 'options changed') item.options[0].optionId = 'different'
    if (change === 'left and returned') button('Back').click()
    if (change === 'failed read') fail()
    update(list({ waiting: [next] }))
    if (change === 'left and returned') button('Release').click()
    await read.mock.results[1].value
    button('Allow once').click()
    expect(confirm).toHaveBeenCalledTimes(1)
    accept(true)
    await confirm.mock.results[0].value
    if (change !== 'unchanged') {
      expect(apply).not.toHaveBeenCalled()
      return
    }
    expect(same).toHaveBeenCalledWith(plugin, project, thread, next)
    expect(apply).toHaveBeenCalledTimes(1)
    const [, , source, action] = apply.mock.calls[0]
    expect(source).toBe(next)
    expect(action.kind === 'permission' && action.item).toBe(item)
    expect(action).toMatchObject({ kind: 'permission', optionId: 'yes' })
  })

test('does not turn a displayed rejection into a grant when its option changes before the click', async () => {
  const { update } = mount()
  const thread = { ...row('one'), activity: 'waiting' as const }
  const option = { ...permission.options[2] }
  read.mockResolvedValueOnce([{ ...permission, options: [option] }])
  update(list({ waiting: [thread] }))
  button('Release').click()
  await read.mock.results[0].value
  option.kind = 'allow_once'
  button('Do not allow').click()
  expect(apply).not.toHaveBeenCalled()
  expect(confirm).not.toHaveBeenCalled()
})

test('checks a one-time grant again after confirmation, even when the new request looks identical', async () => {
  const { update } = mount()
  const thread = { ...row('one'), activity: 'waiting' as const }
  const next = { ...thread }
  const fresh = { ...permission, id: 4 }
  read.mockResolvedValueOnce([permission]).mockResolvedValueOnce([fresh])
  update(list({ waiting: [thread] }))
  button('Release').click()
  await read.mock.results[0].value
  expect(document.body.textContent).toContain('index.md\nbefore\n→\nafter')
  expect(document.body.textContent).not.toContain('Always')
  expect(document.querySelector('.tc-threads__detail .tc-threads__resolve')).toBeNull()
  const old = button('Allow once')
  confirm.mockResolvedValue(true)
  old.click()
  update(list({ waiting: [next] }))
  await read.mock.results[1].value
  old.click()
  expect(apply).not.toHaveBeenCalled()
  button('Allow once').click()
  await confirm.mock.results[1].value
  expect(apply).toHaveBeenCalledTimes(1)
  const [, , source, action] = apply.mock.calls[0]
  expect(source).toBe(next)
  expect(action).toEqual({ kind: 'permission', item: fresh, optionId: 'yes' })
  expect(action.kind === 'permission' && action.item).toBe(fresh)
})

test.each([
  { title: ' ' },
  { content: [] },
  { content: [{ type: 'content' as const, content: { type: 'text' as const, text: ' \t\n' } }] },
  { content: [{ type: 'diff' as const, path: 'index.md', oldText: ' ', newText: '' }] },
  { content: [{ type: 'terminal' as const, terminalId: 'unshown' }] },
  { options: [...permission.options, { ...permission.options[1], optionId: 'yes' }] },
])('only allows rejection for an unclear grant %o', async extra => {
  const { update } = mount()
  const thread = { ...row('one'), activity: 'waiting' as const }
  const item = { ...permission, ...extra }
  read.mockResolvedValueOnce([item])
  update(list({ waiting: [thread] }))
  button('Release').click()
  await read.mock.results[0].value
  expect(document.body.textContent).not.toMatch(/Allow once|Always/)
  button('Do not allow').click()
  expect(apply).toHaveBeenCalledWith(plugin, project, thread, { kind: 'permission', item, optionId: 'no' })
})

test('never grants a request after leaving the detail or changing the displayed operation', async () => {
  const { update } = mount()
  const thread = { ...row('one'), activity: 'waiting' as const }
  const item = { ...permission }
  read.mockResolvedValue([item])
  update(list({ waiting: [thread] }))
  confirm.mockResolvedValue(true)
  button('Release').click()
  await read.mock.results[0].value
  button('Allow once').click()
  button('Back').click()
  await confirm.mock.results[0].value
  button('Release').click()
  await read.mock.results[1].value
  item.title = 'Write other.md'
  button('Allow once').click()
  await Promise.resolve()
  expect(apply).not.toHaveBeenCalled()
})

test('superseded reads, failed refreshes and disposal invalidate the old controls without clearing the log', async () => {
  const { update, fail, dispose } = mount()
  const thread = { ...row('one'), activity: 'waiting' as const }
  const snapshot = list({ waiting: [thread] })
  read.mockResolvedValue([{ kind: 'reply', id: 1, text: 'Keep this' }, permission])
  update(snapshot)
  button('Release').click()
  await read.mock.results[0].value
  const old = button('Allow once')
  old.focus()
  read.mockResolvedValueOnce(null)
  update(snapshot)
  await read.mock.results[1].value
  old.click()
  expect(document.activeElement).toBe(button('Back'))
  expect(document.querySelector('.tc-threads__detail')?.textContent).toContain('Keep this')
  expect(document.querySelector('.tc-threads__choice')).toBeNull()
  update(snapshot)
  await read.mock.results[2].value
  const reject = button('Do not allow')
  fail()
  reject.click()
  button('Pin').click()
  expect(confirm).not.toHaveBeenCalled()
  update(snapshot)
  await read.mock.results[3].value
  confirm.mockResolvedValue(true)
  button('Allow once').click()
  dispose()
  await confirm.mock.results[0].value
  expect(apply).not.toHaveBeenCalled()
})

test('requires explicit confirmation to stop the selected task and handles an unverified outcome', async () => {
  const { update } = mount()
  const current = row('one')
  const thread = { ...current, chat: { ...current.chat, task: 'Tasks/Review.md' }, activity: 'working' as const }
  update(list({ working: [thread] }))
  button('Release').click()
  button('Resolve').click()
  await confirm.mock.results[0].value
  expect(confirm.mock.calls[0][1]).toMatchObject({ destructive: true, message: expect.stringMatching(/stop.*end.*task/i) })
  expect(apply).not.toHaveBeenCalled()
  confirm.mockResolvedValue(true)
  button('Resolve').click()
  update(list({ working: [{ ...thread }] }))
  await confirm.mock.results[1].value
  expect(apply).not.toHaveBeenCalled()
  apply.mockResolvedValueOnce('unverified')
  button('Resolve').click()
  await confirm.mock.results[2].value
  await apply.mock.results[0].value
  expect(apply).toHaveBeenCalledWith(plugin, project, thread, { kind: 'resolve' })
  expect(document.body.textContent).toContain('original chat')
  expect(button('Back')).toBe(document.activeElement)
})

test.each(['unchanged', 'refreshed', 'reordered'])('a list confirmation resolves only the current matching row: %s', async change => {
  const { update } = mount()
  const thread = row('one')
  const namesake = row('two')
  const latest = change === 'reordered' ? { ...thread } : thread
  update(list({ resting: [thread, namesake] }))
  same.mockImplementation((_plugin, _project, before, after) => before.chat.id === after.chat.id)
  confirm.mockResolvedValue(true)
  button('Resolve').click()
  if (change === 'refreshed') update(list({ resting: [thread, namesake] }))
  if (change === 'reordered') update(list({ resting: [namesake, latest] }))
  await confirm.mock.results[0].value
  expect(apply).toHaveBeenCalledTimes(1)
  expect(apply).toHaveBeenCalledWith(plugin, project, latest, { kind: 'resolve' })
  expect(apply.mock.calls[0][2]).toBe(latest)
})

test.each(['namesake', 'renamed', 'removed', 'failed read', 'visited detail'])('cancels a list confirmation: %s', async change => {
  const { update, fail } = mount()
  const thread = row('one')
  const snapshot = list({ resting: [thread] })
  update(snapshot)
  confirm.mockResolvedValue(true)
  button('Resolve').click()
  if (change === 'namesake') update(list({ resting: [row('two')] }))
  if (change === 'renamed') update(list({ resting: [{ ...thread, chat: { ...thread.chat, name: 'Changed' } }] }))
  if (change === 'removed') update(list({}))
  if (change === 'failed read') fail()
  if (change === 'visited detail') {
    button('Release').click()
    button('Back').click()
  }
  if (change === 'failed read' || change === 'renamed') update(snapshot)
  await confirm.mock.results[0].value
  expect(apply).not.toHaveBeenCalled()
})

test('uses the refreshed pin state and reports a changed target or an unexpected failure without retry', async () => {
  const { update } = mount()
  const thread = row('one')
  update(list({ resting: [thread] }))
  button('Release').click()
  const pin = button('Pin')
  pin.focus()
  const pinned = { ...thread, pinnedAt: 1 }
  update(list({ pinned: [pinned] }))
  pin.click()
  expect(document.activeElement).toBe(button('Unpin'))
  apply.mockResolvedValueOnce('stale')
  button('Unpin').click()
  await apply.mock.results[0].value
  expect(apply.mock.calls).toEqual([[plugin, project, pinned, { kind: 'pin', pinned: false }]])
  expect(document.body.textContent).toContain('changed')
  update(list({ resting: [thread] }))
  apply.mockRejectedValueOnce(new Error('lost'))
  button('Pin').click()
  await expect(apply.mock.results[1].value).rejects.toThrow('lost')
  expect(document.body.textContent).toContain('before trying again')
  expect(apply).toHaveBeenCalledTimes(2)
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
  selection.selectAllChildren(document.querySelector('.ai-chat__reply')!)
  expect(selection.toString()).toBe('Copy this')
  const same = delayedRead()
  update(list({ resting: [row('one')] }))
  await same('Copy this')
  expect(selection.toString()).toBe('Copy this')
  const next = delayedRead()
  update(list({ resting: [row('one')] }))
  await next('Updated')
  expect(document.querySelector('.ai-chat__reply')?.textContent).toContain('Updated')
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

test.each([1, 2])('free reply cancels only a single confirmed question (%i pending)', async count => {
  watch.mockReturnValueOnce(jest.fn())
  const create = jest.fn(() => undefined as never)
  const dispose = mountProjectThreadPanel(document.body, plugin, project, create)
  const update = watch.mock.calls.at(-1)![2]
  const pendingQuestions = [question, { ...question, itemId: 'another' }].slice(0, count)
  const thread = { ...row('one'), pendingQuestions, questions: count }
  update(list({ waiting: [thread] }))
  button('Release').click()
  const [fixed] = create.mock.calls[0] as unknown as [import('@/features/ai-task/ui/chat/ChatView').FixedThread]
  const cancel = fixed.pendingQuestion?.()
  if (count === 1) {
    await cancel!(() => true)
    expect(apply).toHaveBeenCalledWith(plugin, project, thread,
      { kind: 'cancelQuestion', question, owns: expect.any(Function) })
  } else {
    expect(cancel).toBeUndefined()
    expect(apply).not.toHaveBeenCalled()
  }
  dispose()
})
