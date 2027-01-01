import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SessionUpdate } from '@agentclientprotocol/sdk'
import { productsByTurn } from '@/features/ai-task/chat/chatProducts'
import { ChatTranscript, pastItems } from '@/features/ai-task/chat/ChatTranscript'
import { AgentSessionHistory } from '@/features/ai-task/sessions/AgentSessionHistory'
import type { AgentSessionSource } from '@/features/ai-task/sessions/AgentSessionTypes'
import { claudeSessions } from '@/features/ai-task/sessions/claudeSessions'
import { createCodexSessions } from '@/features/ai-task/sessions/codexSessions'
import { GAP } from '@/features/ai-task/sessions/conversationRecords'
import { cursorSessions } from '@/features/ai-task/sessions/cursorSessions'
import { SessionArchiveStore } from '@/features/ai-task/sessions/SessionArchiveStore'
import type { AiTaskHost } from '@/features/ai-task/types'
import { jsonl, memorySessionFs } from './memorySessionFs'

/**
 * The samples are invented conversations. What is expected of them is what
 * the agents' own adapters replayed (claude-agent-acp 0.119.0, codex-acp with
 * Codex 0.178.0), put through ChatTranscript.
 */
const SAMPLES = join(__dirname, '../fixtures/past-conversations')
const CWD = '/work/vault'
const ID = '11111111-1111-4111-8111-111111111111'
const PATHS = {
  claude: `/home/u/.claude/projects/-work-vault/${ID}.jsonl`,
  codex: `/home/u/.codex/sessions/2026/01/02/rollout-2026-01-02T03-04-05-${ID}.jsonl`,
  cursor: `/home/u/.cursor/chats/abc/${ID}/meta.json`,
}
type Recorded = keyof typeof PATHS

const sample = (name: string) => readFileSync(join(SAMPLES, name), 'utf8')

function open(host: Recorded, content: string, more: Record<string, { content: string }> = {}) {
  const memory = memorySessionFs('/home/u', { [PATHS[host]]: { content, mtimeMs: 5 }, ...more })
  const sources = new Map<AiTaskHost, AgentSessionSource>([
    ['claude', claudeSessions],
    ['codex', createCodexSessions()],
    ['cursor', cursorSessions],
  ])
  const history = new AgentSessionHistory(memory.fs, sources, new SessionArchiveStore({}))
  const session = { host, id: ID, path: PATHS[host], cwd: CWD }
  return { ...memory, session, history, record: () => history.recordOf(session) }
}

type Items = Array<{ title?: string; content?: unknown[]; input?: unknown }>

const without = (value: unknown, key: string) =>
  JSON.parse(JSON.stringify(value, (name, each: unknown) => (name === key ? undefined : each))) as Items

function itemsOf(updates: readonly SessionUpdate[] | null | undefined): Items {
  const transcript = new ChatTranscript()
  for (const update of updates ?? []) transcript.apply(update)
  transcript.failOpenTools()
  return without(transcript.items, 'id')
}

/**
 * Without what no screen shows: the kind of change beside a diff, and the input of a tool that has content.
 * The samples were recorded before the name of a tool was kept: it is looked at by itself below.
 */
function asShown(items: Items): Items {
  return without(items, '_meta').map((each) => ({ ...each, name: undefined, ...(each.content?.length ? { input: undefined } : {}) }))
}

const user = (uuid: string, parentUuid: string | null, content: unknown) => ({
  type: 'user', uuid, parentUuid, message: { role: 'user', content },
})
const reply = (uuid: string, parentUuid: string, ...content: unknown[]) => ({
  type: 'assistant', uuid, parentUuid, message: { id: `m-${uuid}`, role: 'assistant', content },
})
const question = user('a', null, '品書きを直して')
const talk = [question, reply('b', 'a', { type: 'text', text: '直しました。' })]
const item = (payload: Record<string, unknown>) => ({
  type: 'event_msg', payload: { type: 'item_completed', item: { id: 'i1', ...payload } },
})
const command = (words: string[], parsed_cmd: unknown[], id = 'i1') =>
  item({ type: 'CommandExecution', id, status: 'completed', cwd: `file://${CWD}`, command: words, parsed_cmd })
const meta = (more = {}) => ({ type: 'session_meta', payload: { id: ID, cwd: CWD, history_mode: 'paginated', ...more } })

describe('a conversation read from its file', () => {
  it.each(['claude-tools', 'claude-words', 'claude-branched', 'claude-compacted', 'codex-rich', 'codex-compacted', 'codex-commands'])(
    'shows what the agent replays: %s',
    async (name) => {
      const record = await open(name.split('-')[0] as Recorded, sample(`${name}.jsonl`)).record()
      expect(asShown(itemsOf(record?.updates))).toEqual(asShown(JSON.parse(sample(`${name}.items.json`)) as Items))
    },
  )

  // What codex-acp makes of the line in which Codex joined the command.
  it('Codex: a script with several commands in it is titled as the agent titles it', async () => {
    const commands = JSON.parse(sample('codex-joined-commands.json')) as Array<{ script: string; title: string }>
    const lines = commands.map(({ script }, index) => command(['/bin/bash', '-lc', script], [], `i${index}`))
    const items = itemsOf((await open('codex', jsonl(meta(), ...lines)).record())?.updates)
    expect(items.map((each) => each.title)).toEqual(commands.map(({ title }) => title))
  })

  // codex-acp takes off bash, zsh and sh, and no other shell.
  it.each([
    ["/bin/zsh -lc 'ls -la'", 'ls -la'],
    ['bash -c "echo \\"a\\" \\$HOME"', 'echo "a" $HOME'],
    ["/bin/zsh -lc 'a' 'b'", "'a' 'b'"],
    ['bash -x run.sh', 'bash -x run.sh'],
    ["powershell.exe -Command 'ls'", "powershell.exe -Command 'ls'"],
    ["cmd /c 'dir'", "cmd /c 'dir'"],
  ])('Codex: the command %s is titled %s', async (cmd, title) => {
    const { updates } = (await open('codex', jsonl(meta(), command(['x'], [{ type: 'unknown', cmd }]))).record()) ?? {}
    expect(itemsOf(updates)).toMatchObject([{ title }])
  })

  it('has another version when the file changes, and none when it is gone', async () => {
    const { append, touch, remove, record, history, session } = open('claude', jsonl(...talk))
    const first = (await record())?.version
    expect(await history.recordVersion(session)).toBe(first)
    append(session.path, jsonl(user('c', 'b', 'もう一度')), 5)
    const longer = (await record())?.version
    touch(session.path, 6)
    const later = (await record())?.version
    const rewind = session.path.replace('.jsonl', '/rewind.json')
    append(rewind, '{}', 7)
    const rewound = (await record())?.version
    expect(await history.recordVersion(session)).toBe(rewound)
    touch(rewind, 8)
    const again = await history.recordVersion(session)
    expect(new Set([first, longer, later, rewound, again]).size).toBe(5)
    remove(session.path)
    expect(await record()).toBeNull()
    expect(await history.recordVersion(session)).toBeNull()
  })

  it('has no updates for an agent whose files are not read this way', async () => {
    expect(await open('cursor', '{"schemaVersion":1}').record()).toEqual({ version: '19:5', updates: null })
  })
})

describe('what was made in a chat is known from its file as from its agent', () => {
  const PAGE = 'https://claude.ai/artifact/AAAAbbbbCCCCddddEEEEff'
  const made = (updates: readonly SessionUpdate[] | null | undefined) =>
    productsByTurn(pastItems(updates ?? []), (path) => (path.startsWith(`${CWD}/`) ? path.slice(CWD.length + 1) : null)).map(({ products }) => products)
  const tool = (name: string, input: object, content: string, at: number) => [
    reply(`t${at}`, at === 0 ? 'a' : `r${at - 1}`, { type: 'tool_use', id: `c${at}`, name, input }),
    user(`r${at}`, `t${at}`, [{ type: 'tool_result', tool_use_id: `c${at}`, content }]),
  ]

  it('Claude Code: notes, and pages it published, also through a server', async () => {
    const lines = [
      question,
      ...tool('Write', { file_path: `${CWD}/menu.md`, content: 'Soup' }, 'File created', 0),
      ...tool('Artifact', { file_path: '/tmp/menu.html', title: 'Menu' }, `Published /tmp/menu.html at ${PAGE}`, 1),
      ...tool('mcp__claude-artifacts__publish_version', { title: 'Prices' }, `{"url":"${PAGE}2"}`, 2),
    ]
    expect(made((await open('claude', jsonl(...lines)).record())?.updates)).toEqual([[
      { kind: 'file', path: 'menu.md', times: 1 },
      { kind: 'artifact', url: PAGE, title: 'Menu', times: 1 },
      { kind: 'artifact', url: `${PAGE}2`, title: 'Prices', times: 1 },
    ]])
  })

  it('Codex: notes', async () => {
    const change = item({ type: 'FileChange', status: 'completed', changes: { [`${CWD}/menu.md`]: { type: 'add', content: 'Soup\n' } } })
    expect(made((await open('codex', jsonl(meta(), change)).record())?.updates)).toEqual([[{ kind: 'file', path: 'menu.md', times: 1 }]])
  })

  // claude-agent-acp 0.119.0 names the tool in each report of a call, also as it replays them.
  it('Claude Code: every tool has the name its agent gives it', async () => {
    const lines = sample('claude-tools.jsonl')
    const names = Array.from(lines.matchAll(/"type":"tool_use","id":"([^"]+)","name":"([^"]+)"/gu), ([, id, name]) => [id, name])
    const tools = pastItems((await open('claude', lines).record())?.updates ?? []).flatMap((each) => (each.kind === 'tool' ? [each] : []))
    expect(tools.length).toBeGreaterThan(10)
    expect(tools.map(({ callId, name }) => [callId, name])).toEqual(names.filter(([id]) => tools.some(({ callId }) => callId === id)))
  })
})

describe('a file with something the reader does not know', () => {
  it('is read without that', async () => {
    expect((await open('claude', jsonl(...talk)).record())?.updates).toHaveLength(2)
    expect((await open('codex', jsonl(meta(), item({ type: 'ContextCompaction' }))).record())?.updates).toHaveLength(1)
  })

  const said = (sessionUpdate: string, text: string) => ({ sessionUpdate, content: { type: 'text', text } })
  const asked = said('user_message_chunk', '品書きを直して')
  const answered = said('agent_message_chunk', '直しました。')

  it.each<[string, unknown[], unknown[]]>([
    ['a new kind of line', [...talk, { type: 'brand-new' }], [asked, answered]],
    ['a new kind of system line', [...talk, { type: 'system', subtype: 'brand_new', uuid: 'c', parentUuid: 'b' }], [asked, answered]],
    ['a new kind of attachment', [...talk, { type: 'attachment', attachment: { type: 'brand_new' }, uuid: 'c', parentUuid: 'b' }], [asked, answered]],
    ['a new kind of block', [...talk, user('c', 'b', [{ type: 'brand_new' }])], [asked, answered, GAP]],
    ['a new kind of block in a reply', [question, reply('b', 'a', { type: 'brand_new' })], [asked, GAP]],
    ['a task made in words it does not know', [
      question,
      reply('b', 'a', { type: 'tool_use', id: 't', name: 'TaskCreate', input: {} }),
      user('c', 'b', [{ type: 'tool_result', tool_use_id: 't', content: 'ok' }]),
    ], [asked, GAP]],
  ])('Claude Code: %s is read around', async (_name, lines, updates) => {
    expect((await open('claude', jsonl(...lines)).record())?.updates).toEqual(updates)
  })

  it('Claude Code: a last line that is not whole is read up to there', async () => {
    expect((await open('claude', `${jsonl(...talk)}{"type":"user","uu`).record())?.updates).toEqual([asked, answered])
  })

  it.each<[string, unknown[]]>([
    ['a line whose parent is missing', [...talk, user('c', 'nowhere', 'もう一度')]],
    ['a message newer than the branch that is shown', [
      ...talk, user('c', 'b', 'もう一度'), { type: 'system', subtype: 'turn_duration', uuid: 'd', parentUuid: 'b' },
    ]],
  ])('Claude Code: %s is left to the agent', async (_name, lines) => {
    expect(await open('claude', jsonl(...lines)).record()).toMatchObject({ updates: null })
  })

  it('Claude Code: a session that was rewound is left to the agent', async () => {
    const rewind = { [PATHS.claude.replace('.jsonl', '/rewind.json')]: { content: '{}' } }
    expect(await open('claude', jsonl(...talk), rewind).record()).toMatchObject({ updates: null })
  })

  it.each<[string, unknown[]]>([
    ['the history before the paginated one', [meta({ history_mode: undefined })]],
    ['a session that began in another', [meta({ forked_from_id: ID })]],
    ['a new kind of item', [meta(), item({ type: 'CollabAgentToolCall' })]],
    ['a new kind of change', [meta(), item({ type: 'FileChange', status: 'completed', changes: { '/a.md': { type: 'brand_new', content: '' } } })]],
    ['a web page that was opened', [meta(), item({ type: 'WebSearch', query: 'x', action: { type: 'open_page', url: 'https://example.com' } })]],
    ['commands given to a shell it does not know', [meta(), command(['powershell.exe', '-Command', 'ls; ls'], [])]],
    ['commands given to a shell in another form', [meta(), command(['/bin/bash', '-lc', 'ls; ls', 'more'], [])]],
  ])('Codex: %s, with nothing else to show, is left to the agent', async (_name, lines) => {
    expect(await open('codex', jsonl(...lines)).record()).toMatchObject({ updates: null })
  })

  it.each<[string, unknown]>([
    ['a new kind of line', { type: 'brand_new', payload: {} }],
    ['a new kind of event', { type: 'event_msg', payload: { type: 'brand_new' } }],
    ['the same item twice', item({ type: 'ContextCompaction' })],
  ])('Codex: %s is read around', async (_name, line) => {
    expect((await open('codex', jsonl(meta(), item({ type: 'ContextCompaction' }), line)).record())?.updates).toHaveLength(1)
  })
})
