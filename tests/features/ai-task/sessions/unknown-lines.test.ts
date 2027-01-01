/** What an agent adds to its files from one version to the next hides no conversation. */
import { PastChats } from '@/features/ai-task/chat/PastChats'
import type { ChatItem } from '@/features/ai-task/chat/ChatTranscript'
import { AgentSessionHistory } from '@/features/ai-task/sessions/AgentSessionHistory'
import type { AgentSessionSource } from '@/features/ai-task/sessions/AgentSessionTypes'
import { claudeSessions } from '@/features/ai-task/sessions/claudeSessions'
import { createCodexSessions } from '@/features/ai-task/sessions/codexSessions'
import { SessionArchiveStore } from '@/features/ai-task/sessions/SessionArchiveStore'
import type { AiTaskHost } from '@/features/ai-task/types'
import { jsonl, memorySessionFs } from './memorySessionFs'

const ID = '11111111-1111-4111-8111-111111111111'
const PATHS = {
  claude: `/home/u/.claude/projects/-work-vault/${ID}.jsonl`,
  codex: `/home/u/.codex/sessions/2026/01/02/rollout-2026-01-02T03-04-05-${ID}.jsonl`,
}
const GAP = 'notice: Part of this conversation could not be shown. Nothing was deleted from it.'

async function itemsOf(host: keyof typeof PATHS, content: string): Promise<readonly ChatItem[] | null> {
  const { fs } = memorySessionFs('/home/u', { [PATHS[host]]: { content, mtimeMs: 1 } })
  const sources = new Map<AiTaskHost, AgentSessionSource>([['claude', claudeSessions], ['codex', createCodexSessions()]])
  const history = new AgentSessionHistory(fs, sources, new SessionArchiveStore({}))
  const record = await new PastChats(() => history).read({ host, id: ID, path: PATHS[host], cwd: '/work/vault' })
  return record?.items ?? null
}

/** What is on screen of a file, one line for each item; null when it cannot be read at all. */
async function shown(host: keyof typeof PATHS, content: string): Promise<string[] | null> {
  const items = await itemsOf(host, content)
  return items?.map((item) => `${item.kind}: ${'text' in item ? item.text : 'title' in item ? item.title : ''}`) ?? null
}

type Line = Record<string, unknown>
const user = (uuid: string, parentUuid: string | null, content: unknown): Line => ({ type: 'user', uuid, parentUuid, message: { role: 'user', content } })
const reply = (uuid: string, parentUuid: string, content: unknown): Line => ({
  type: 'assistant', uuid, parentUuid,
  message: { id: `m-${uuid}`, role: 'assistant', content: typeof content === 'string' ? [{ type: 'text', text: content }] : content },
})
const attached = (uuid: string, parentUuid: string, attachment: Line): Line => ({ type: 'attachment', uuid, parentUuid, attachment })
const queued = (uuid: string, parentUuid: string, prompt: unknown, more: Line = {}): Line =>
  attached(uuid, parentUuid, { type: 'queued_command', commandMode: 'prompt', prompt, origin: { kind: 'human' }, source_uuid: `of-${uuid}`, delivery_id: `to-${uuid}`, ...more })
const tool = (id: string, name = 'Bash', input: Line = { command: 'ls' }): Line => ({ type: 'tool_use', id, name, input })
const result = (id: string, content: unknown = 'done'): Line => ({ type: 'tool_result', tool_use_id: id, content })
const asked = user('a', null, 'asked')
const talk = [asked, reply('b', 'a', 'answered')]
const claude = (...lines: Line[]) => shown('claude', jsonl(...lines))

describe('Claude Code: lines beside the conversation', () => {
  test.each([
    'instructions', 'language', 'sandbox_instructions', 'credential_org', 'auto_mode_rules', 'total_tokens_reminder',
    'silent_turn_reminder', 'batching_reminder_sent', 'thinking_drop', 'thinking_stripped', 'skill_mention', 'hook_cancelled',
    'read_truncation_notice', 'task_status', 'pdf_reference',
  ])('the attachment %s takes nothing away', async (type) => {
    expect(await claude(asked, attached('x', 'a', { type, content: 'for the model' }), reply('b', 'x', 'answered'))).toEqual(['user: asked', 'reply: answered'])
  })

  test.each([
    'derived-from', 'frame-link', 'data-flow-incomplete', 'data-flow-records', 'artifact-autoreact-ledger', 'artifact-comment-monitor', 'denial-counts',
  ])('the line %s takes nothing away', async (type) => {
    const line = { type, sessionId: ID, content: 'for the books' }
    expect(await claude(line, asked, line, talk[1], line)).toEqual(['user: asked', 'reply: answered'])
  })

  test('a name that is not known takes nothing away when it holds no words', async () => {
    const lines = [asked, attached('x', 'a', { type: 'later', count: 1 }), { type: 'system', subtype: 'later', uuid: 'y', parentUuid: 'x' }, { type: 'later', sessionId: ID }]
    expect(await claude(...lines, reply('b', 'y', 'answered'))).toEqual(['user: asked', 'reply: answered'])
  })

  test('the start of a scheduled task says nothing beside the message it sends, and is missed without that', async () => {
    const fire = { type: 'system', subtype: 'scheduled_task_fire', uuid: 'x', parentUuid: 'b', prompt: 'again', content: 'Running: again' }
    expect(await claude(...talk, fire, user('c', 'x', 'again'))).toEqual(['user: asked', 'reply: answered', 'user: again'])
    expect(await claude(...talk, fire, reply('c', 'x', 'done'))).toEqual(['user: asked', 'reply: answered', GAP, 'reply: done'])
  })
})

describe('Claude Code: what was sent while the AI worked', () => {
  const working = [asked, reply('b', 'a', [tool('t')]), user('c', 'b', [result('t')])]

  test.each<[string, unknown]>([
    ['a text', 'also this'],
    ['parts', [{ type: 'text', text: 'also this' }, { type: 'image', source: {} }]],
  ])('is where it was sent, as %s', async (_form, prompt) => {
    expect(await claude(...working, queued('q', 'c', prompt), reply('d', 'q', 'answered both'))).toEqual(['user: asked', 'tool: ls', 'user: also this', 'reply: answered both'])
  })

  test('is a message of its own for each that was sent, also behind the last reply', async () => {
    const lines = [...working, queued('q', 'c', 'one'), queued('r', 'q', 'two'), reply('d', 'r', 'answered'), queued('s', 'd', 'three'), queued('u', 's', 'four')]
    expect(await claude(...lines)).toEqual(['user: asked', 'tool: ls', 'user: one', 'user: two', 'reply: answered', 'user: three', 'user: four'])
  })

  test('is a message of its own beside the one that started the turn', async () => {
    expect(await claude(asked, queued('q', 'a', 'also this'), reply('b', 'q', 'answered'))).toEqual(['user: asked', 'user: also this', 'reply: answered'])
  })

  test.each<[string, Line]>([
    ['that is not said', { origin: undefined }],
    ['that is another agent', { origin: { kind: 'peer' } }],
    ['that is a channel', { origin: { kind: 'channel' } }],
    ['in a mode that is not known', { commandMode: 'later' }],
  ])('is not taken for the user’s, nor left out in silence, from a sender %s', async (_who, more) => {
    expect(await claude(...working, queued('q', 'c', 'not typed', more), reply('d', 'q', 'answered'))).toEqual(['user: asked', 'tool: ls', GAP, 'reply: answered'])
  })

  test.each<[string, Line]>([
    ['a task', { origin: { kind: 'task-notification' } }],
    ['a task, by its mode', { origin: undefined, commandMode: 'task-notification' }],
    ['Claude Code itself', { isMeta: true }],
  ])('is not shown when it is news of %s', async (_whose, more) => {
    expect(await claude(...working, queued('q', 'c', 'not typed', more), reply('d', 'q', 'answered'))).toEqual(['user: asked', 'tool: ls', 'reply: answered'])
  })

  const twice = { source_uuid: undefined, delivery_id: 'e' }
  test.each<[string, Line[]]>([
    ['its line is there too', [queued('q', 'c', 'also this', { source_uuid: 'e' }), user('e', 'q', 'also this'), reply('d', 'e', 'answered')]],
    ['it was sent again in a line of its own', [queued('q', 'c', 'also this'), user('e', 'q', 'also this'), reply('d', 'e', 'answered')]],
    ['it was attached twice', [
      queued('q', 'c', 'also this', { source_uuid: 'e' }), reply('x', 'q', [tool('u')]), user('y', 'x', [result('u')]),
      queued('r', 'y', 'also this', { source_uuid: 'e' }), reply('d', 'r', 'answered'),
    ]],
    ['it was attached twice, known by its delivery', [queued('q', 'c', 'also this', twice), queued('r', 'q', 'also this', twice), reply('d', 'r', 'answered')]],
  ])('is shown once when %s', async (_why, lines) => {
    expect((await claude(...working, ...lines))?.filter((line) => line === 'user: also this')).toHaveLength(1)
  })

  test('is not lost behind the result of one of several calls', async () => {
    const part = (uuid: string, parent: string, id: string): Line => ({ ...reply(uuid, parent, []), message: { id: 'm', role: 'assistant', content: [tool(id)] } })
    const lines = [asked, part('b', 'a', 't'), part('c', 'b', 'u'), user('r', 'b', [result('t')]), queued('q', 'r', 'also this'), user('s', 'c', [result('u')]), reply('d', 's', 'answered')]
    expect(await claude(...lines)).toEqual(['user: asked', 'tool: ls', 'tool: ls', 'user: also this', 'reply: answered'])
  })

  test('the same words sent twice are shown twice', async () => {
    const lines = [queued('q', 'c', 'go on'), reply('d', 'q', 'answered'), user('e', 'd', 'go on')]
    expect(await claude(...working, ...lines)).toEqual(['user: asked', 'tool: ls', 'user: go on', 'reply: answered', 'user: go on'])
  })
})

describe('Claude Code: what cannot be read of the conversation is said where it is missing', () => {
  const later = { type: 'later' }
  test.each<[string, Line[], string[]]>([
    ['a part of a message', [...talk, user('c', 'b', [{ type: 'text', text: 'again' }, later]), reply('d', 'c', 'done')], ['user: asked', 'reply: answered', 'user: again', GAP, 'reply: done']],
    ['a part of a reply', [asked, reply('b', 'a', [later, { type: 'text', text: 'answered' }])], ['user: asked', GAP, 'reply: answered']],
    ['a message in another form', [asked, reply('b', 'a', { new: 'form' }), reply('c', 'b', 'answered')], ['user: asked', GAP, 'reply: answered']],
    ['a line of a new kind that holds a message', [asked, { ...user('x', 'a', 'more'), type: 'later' }, reply('b', 'x', 'answered')], ['user: asked', GAP, 'reply: answered']],
    ['an attachment of a new kind by the user', [asked, attached('x', 'a', { type: 'later', words: 'more', origin: { kind: 'human' } }), reply('b', 'x', 'answered')], ['user: asked', GAP, 'reply: answered']],
    ['what was sent while it worked, in another form', [asked, queued('q', 'a', { new: 'form' }), reply('b', 'q', 'answered')], ['user: asked', GAP, 'reply: answered']],
    ['a line of a new kind with words that has no place', [asked, { type: 'later', text: 'more' }, talk[1]], ['user: asked', 'reply: answered', GAP]],
    ['a message of which only Claude Code knows whether it shows', [asked, { ...reply('b', 'a', 'hidden'), isVirtual: true }, reply('c', 'b', 'answered')], ['user: asked', GAP, 'reply: answered']],
    ['several in a row, said once', [asked, reply('b', 'a', [later, later]), reply('c', 'b', [later])], ['user: asked', GAP]],
    ['what is before the first line', [user('c', 'nowhere', 'again'), reply('d', 'c', 'done')], [GAP, 'user: again', 'reply: done']],
    ['what a tool gave', [asked, reply('b', 'a', [tool('t')]), user('c', 'b', [result('t', [later])]), reply('d', 'c', 'done')], ['user: asked', 'tool: ls', GAP, 'reply: done']],
    ['what a tool was asked', [asked, reply('b', 'a', [tool('t', 'Write', {})]), user('c', 'b', [result('t')]), reply('d', 'c', 'done')], ['user: asked', 'tool: Write', GAP, 'reply: done']],
  ])('%s', async (_what, lines, items) => {
    expect(await claude(...lines)).toEqual(items)
  })

  test('a line that is not whole, unless it is the last one, which is still being written', async () => {
    const cut = '{"type":"user","uu'
    expect(await shown('claude', [jsonl(asked).trimEnd(), cut, jsonl(talk[1])].join('\n'))).toEqual(['user: asked', 'reply: answered', GAP])
    expect(await shown('claude', `${jsonl(...talk)}${cut}`)).toEqual(['user: asked', 'reply: answered'])
  })

  const goesOn = [{ ...user('m', 'nowhere', 'Continue'), isMeta: true }, reply('n', 'm', 'done')]
  test('what was lost where Claude Code went on by itself after it was cut off', async () => {
    expect(await claude(...talk, ...goesOn)).toEqual(['user: asked', 'reply: answered', GAP, 'reply: done'])
  })

  test.each<[string, Line[]]>([
    ['a line whose parent is missing stands behind others', [...talk, user('c', 'nowhere', 'again'), reply('d', 'c', 'done')]],
    ['it went on after it was cut off, and something had been taken back before', [...talk, user('x', 'b', 'taken back'), user('y', 'b', 'instead'), reply('z', 'y', 'well'), ...goesOn]],
    ['a message has no place', [...talk, { ...user('', null, 'lost'), uuid: undefined }]],
    ['the lines go round in a circle', [user('a', 'b', 'asked'), reply('b', 'a', 'answered'), user('c', 'b', 'again')]],
    ['a message is newer than the branch the agent is on', [...talk, user('c', 'b', 'again'), { type: 'system', subtype: 'turn_duration', uuid: 'd', parentUuid: 'b' }]],
  ])('nothing is guessed when it is not certain what the conversation is: %s', async (_why, lines) => {
    expect(await claude(...lines)).toBeNull()
  })

  test('the tool whose result is in another form did not fail', async () => {
    const items = await itemsOf('claude', jsonl(asked, reply('b', 'a', [tool('t')]), user('c', 'b', [result('t', [later])])))
    expect(items?.[1]).toMatchObject({ kind: 'tool', status: 'completed' })
  })

  test('a file of which nothing can be shown is left to the agent', async () => {
    expect(await claude(user('a', null, [later]), reply('b', 'a', [later]))).toBeNull()
  })
})

describe('Claude Code: forms the agent knows', () => {
  const HEADER = '[Subagent hand-back] The text below is the final report of a subagent this session delegated to. The report follows:'
  const TAIL = '\nagentId: a1 (use SendMessage)\n<usage>total: 1</usage>'
  const LABEL = '[Agent stopped at its turn limit — the output below is partial]'

  test.each<[string, string, string]>([
    ['is taken out of its frame', `${HEADER}\n  Found it.\n\n    code\n  End.${TAIL}`, 'Found it.\n\n  code\nEnd.'],
    ['says in the agent’s words that it stopped early', `NOTE: this agent stopped at its 5-turn limit before finishing. Send it a message.\n\nHalf.${TAIL}`, `${LABEL}\n\nHalf.`],
    ['says so in its frame as well', `  NOTE: this agent stopped at its 5-turn limit before finishing.\n${HEADER}\n  Half.${TAIL}`, `${LABEL}\n\nHalf.`],
  ])('the report of a subagent %s', async (_how, text, report) => {
    const items = await itemsOf('claude', jsonl(asked, reply('b', 'a', [tool('t', 'Agent', { description: 'Look', prompt: 'Look' })]), user('c', 'b', [result('t', text)])))
    expect(items).toHaveLength(2)
    expect(items?.[1]).toMatchObject({ kind: 'tool', content: [{ type: 'content', content: { type: 'text', text: report } }] })
  })

  test('the mark of another model answering says nothing', async () => {
    expect(await claude(asked, reply('b', 'a', [{ type: 'fallback', model: 'x' }, { type: 'text', text: 'answered' }]))).toEqual(['user: asked', 'reply: answered'])
  })
})

describe('Codex', () => {
  const meta = (more = {}): Line => ({ type: 'session_meta', payload: { id: ID, cwd: '/work/vault', history_mode: 'paginated', ...more } })
  const item = (payload: Line, id = 'i1'): Line => ({ type: 'event_msg', payload: { type: 'item_completed', item: { id, ...payload } } })
  const question = item({ type: 'UserMessage', content: [{ type: 'text', text: 'asked' }] }, 'q')
  const answer = item({ type: 'AgentMessage', content: [{ type: 'Text', text: 'answered' }] }, 'r')
  const codex = (...lines: Line[]) => shown('codex', jsonl(...lines))

  test.each<[string, Line]>([
    ['a new kind of line', { type: 'later', payload: {} }],
    ['a new kind of event', { type: 'event_msg', payload: { type: 'later', count: 1 } }],
  ])('%s takes nothing away', async (_what, line) => {
    expect(await codex(meta(), question, line, answer)).toEqual(['user: asked', 'reply: answered'])
  })

  test.each<[string, Line]>([
    ['a new kind of item', item({ type: 'CollabAgentToolCall' })],
    ['a message in another form', item({ type: 'AgentMessage', content: [{ type: 'Later' }] })],
    ['a new kind of event with words', { type: 'event_msg', payload: { type: 'later', message: 'more' } }],
    ['an item that comes again in another form', item({ type: 'UserMessage', content: [{ type: 'text', text: 'more' }] }, 'q')],
  ])('%s is said where it is missing', async (_what, line) => {
    expect(await codex(meta(), question, line, answer)).toEqual(['user: asked', GAP, 'reply: answered'])
  })

  test('the same item twice is shown once', async () => {
    expect(await codex(meta(), question, question, answer)).toEqual(['user: asked', 'reply: answered'])
  })

  test.each<[string, Line]>([
    ['a session that began in another', { forked_from_id: ID }],
    ['the history before the paginated one', { history_mode: undefined }],
  ])('%s is left to the agent', async (_what, more) => {
    expect(await codex(meta(more), question, answer)).toBeNull()
  })
})
