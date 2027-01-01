import { groupOf, projectThreads, THREAD_GROUPS, type ThreadFacts } from '@/features/coordinator/projectThreads'

const project = 'Projects/Course.md'
const task = 'Tasks/Lesson.md'

function thread(id: string, chat: Partial<ThreadFacts['chat']> = {}): ThreadFacts {
  return { chat: { id, project, name: id, host: 'claude', startedAt: 100, updatedAt: 120, outputs: [], ...chat }, questions: 0 }
}

describe('projectThreads', () => {
  it('keeps ordinary and asked chats at the exact project path, excluding Bots and coordinators even without local activity', () => {
    const ordinary = thread('ordinary')
    const asked = thread('asked', { role: 'asked', task })
    const result = projectThreads(project, [
      ordinary,
      thread('elsewhere', { project: 'Other/Course.md' }),
      thread('similar', { project: project + '.md' }),
      thread('none', { project: undefined }),
      { ...thread('bot', { bot: 'Bots/Writer' }), questions: 1 },
      { ...thread('center', { role: 'coordinator' }), questions: 1 },
      asked,
    ])
    expect(THREAD_GROUPS.flatMap((group) => result.groups[group])).toEqual([ordinary, asked])
    expect(result.waiting).toBe(0)
  })

  it('omits stale waiting rows when the latest chat is a coordinator, a Bot or in another project', () => {
    const latest = [
      thread('center', { role: 'coordinator' }),
      thread('bot', { bot: 'Bots/Writer' }),
      thread('moved', { project: 'Other/Course.md' }),
    ]
    const stale = latest.map(({ chat }) => ({ ...thread(chat.id, { updatedAt: 110 }), questions: 1 }))
    const { groups, waiting } = projectThreads(project, [...latest, ...stale])
    const ids = THREAD_GROUPS.flatMap((group) => groups[group].map(({ chat }) => chat.id))
    expect({ ids, waiting }).toEqual({ ids: [], waiting: 0 })
  })

  it('places each chat once and counts waiting rows, even with several questions and a pin', () => {
    const question = { ...thread('question'), questions: 3, pinnedAt: 0, closedAt: 10 }
    const permission = { ...thread('permission'), activity: 'waiting' as const, pinnedAt: 10 }
    const pinned = { ...thread('pinned'), activity: 'working' as const, pinnedAt: 0 }
    const working = { ...thread('working'), activity: 'working' as const }
    const resting = thread('resting')
    const closed = { ...thread('closed'), pinnedAt: 5, closedAt: 120 }
    const result = projectThreads(project, [closed, working, resting, question, pinned, permission, thread('question')])
    expect(THREAD_GROUPS).toEqual(['waiting', 'pinned', 'working', 'resting', 'closed'])
    expect(result.groups).toEqual({ waiting: [question, permission], pinned: [pinned], working: [working], resting: [resting], closed: [closed] })
    expect(result.waiting).toBe(2)

    const answered = projectThreads(project, [{ ...question, questions: 0 }, { ...permission, activity: 'idle' }])
    expect(answered.waiting).toBe(0)
    expect(answered.groups.closed[0].chat.id).toBe('question')
    expect(answered.groups.pinned[0].chat.id).toBe('permission')
  })
})

describe('groupOf', () => {
  const yesterday = thread('yesterday', { task })
  const completion = { chatId: 'yesterday', taskPath: task, endedAt: 110 }

  it('reopens only the display after a confirmed send and closes it again on the next resolution', () => {
    const done = { ...yesterday, completion: Object.freeze({ ...completion }) }
    const sent = { ...done, reopenedAt: 115 }
    expect(groupOf(done)).toBe('closed')
    expect(groupOf(sent)).toBe('resting')
    expect(groupOf({ ...sent, closedAt: 116 })).toBe('closed')
    expect(groupOf({ ...sent, closedAt: 116, reopenedAt: 117 })).toBe('resting')
    expect(done.completion).toEqual(completion)
  })

  it('requires a send strictly after both completion and any later resolution, regardless of chat updates', () => {
    const done = { ...thread('yesterday', { task, updatedAt: 999 }), completion }
    expect(groupOf(done)).toBe('closed')
    expect(groupOf({ ...done, reopenedAt: 109 })).toBe('closed')
    expect(groupOf({ ...done, reopenedAt: 110 })).toBe('closed')
    expect(groupOf({ ...done, reopenedAt: 115, closedAt: 115 })).toBe('closed')
  })

  it('preserves waiting, pin and work priority on a reopened task', () => {
    const active = { ...yesterday, completion, reopenedAt: 115, activity: 'working' as const }
    expect(groupOf({ ...active, pinnedAt: 105, questions: 1 })).toBe('waiting')
    expect(groupOf({ ...active, pinnedAt: 105 })).toBe('pinned')
    expect(groupOf(active)).toBe('working')
  })

  it('relies on clearing the mark for non-task chats and never substitutes a mark for a matching execution', () => {
    const marks = { reopenedAt: 115, closedAt: 116 }
    const chat = thread('chat')
    expect(groupOf({ ...chat, closedAt: 110, reopenedAt: 115 })).toBe('closed')
    expect(groupOf({ ...chat, reopenedAt: 115 })).toBe('resting')
    expect(groupOf({ ...yesterday, ...marks })).toBe('resting')
    expect(groupOf({ ...yesterday, completion: { ...completion, chatId: 'today' }, ...marks })).toBe('resting')
  })

  it('ignores invalid epoch milliseconds as evidence of a send, mark or completed execution', () => {
    for (const invalid of [-1, 115.5, NaN, Infinity, 8.64e15 + 1]) {
      expect(groupOf({ ...yesterday, completion, reopenedAt: invalid })).toBe('closed')
      expect(groupOf({ ...yesterday, completion, reopenedAt: 115, closedAt: invalid })).toBe('resting')
      expect(groupOf({ ...yesterday, completion: { ...completion, endedAt: invalid } })).toBe('resting')
      expect(groupOf({ ...thread('yesterday', { task, startedAt: invalid }), completion })).toBe('resting')
      expect(groupOf({ ...thread('chat'), closedAt: invalid })).toBe('resting')
    }
  })

  it('keeps the completed occurrence closed while the same routine runs again', () => {
    const today = thread('today', { task, startedAt: 86_400_100, updatedAt: 86_400_120 })
    const result = projectThreads(project, [
      { ...today, activity: 'working' },
      { ...yesterday, completion, pinnedAt: 115 },
    ])
    expect(result.groups.closed.map(({ chat }) => chat.id)).toEqual(['yesterday'])
    expect(result.groups.working.map(({ chat }) => chat.id)).toEqual(['today'])
  })

  it('does not close an earlier chat with a later execution of the same task', () => {
    expect(groupOf({ ...yesterday, completion: { ...completion, chatId: 'today', endedAt: 86_400_110 } })).toBe('resting')
  })

  it('requires the same task path and an end strictly after the chat started', () => {
    expect(groupOf({ ...yesterday, completion: { ...completion, taskPath: 'Other/Lesson.md' } })).toBe('resting')
    expect(groupOf({ ...yesterday, completion: { ...completion, endedAt: 99 } })).toBe('resting')
    expect(groupOf({ ...yesterday, completion: { ...completion, endedAt: 100 } })).toBe('resting')
  })

  it('uses marks only for chats without tasks and never infers resolution from the last reply', () => {
    expect(groupOf({ ...thread('task', { task, status: 'succeeded' }), closedAt: 110 })).toBe('resting')
    expect(groupOf({ ...thread('yesterday', { status: 'stopped' }), completion })).toBe('resting')
    expect(groupOf({ ...thread('chat', { status: 'failed' }), closedAt: 110 })).toBe('closed')
    expect(groupOf({ ...yesterday, completion, activity: 'waiting' })).toBe('waiting')
    expect(groupOf({ ...yesterday, completion, activity: 'working', pinnedAt: 105 })).toBe('working')
  })
})
