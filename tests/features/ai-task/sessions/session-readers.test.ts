import { claudeSessions } from '@/features/ai-task/sessions/claudeSessions'
import { createCodexSessions } from '@/features/ai-task/sessions/codexSessions'
import { cursorSessions } from '@/features/ai-task/sessions/cursorSessions'
import { HEAD_BYTES, TAIL_BYTES } from '@/features/ai-task/sessions/jsonLines'
import { searchWords, matchesAllWords } from '@/features/ai-task/sessions/sessionSearch'
import { lastJsonLine } from '@/features/ai-task/sessions/sessionText'
import { jsonl, memorySessionFs } from './memorySessionFs'

const HOME = '/home/me'
const VAULT = '/home/me/Vault'

async function readOne(source: typeof claudeSessions, fs: ReturnType<typeof memorySessionFs>['fs']) {
  const [file] = await source.listFiles(fs)
  return file ? source.summarize(fs, file) : null
}

describe('Claude Code sessions', () => {
  const path = `${HOME}/.claude/projects/-home-me-Vault/11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jsonl`

  test('title, folder, first and last message; commands, tool results and unknown lines are skipped', async () => {
    const { fs } = memorySessionFs(HOME, {
      [path]: {
        mtimeMs: 5,
        content: jsonl(
          { type: 'permission-mode', permissionMode: 'auto' },
          { type: 'user', cwd: VAULT, message: { role: 'user', content: '<command-name>/clear</command-name>' } },
          { type: 'user', cwd: VAULT, isMeta: true, message: { role: 'user', content: 'meta note' } },
          { type: 'user', cwd: VAULT, message: { role: 'user', content: 'Plan the move' } },
          { type: 'user', cwd: VAULT, message: { role: 'user', content: [{ type: 'tool_result', content: 'ok' }] } },
          { type: 'ai-title', aiTitle: 'Moving plan' },
          { type: 'something-new', anything: true },
          { type: 'assistant', cwd: VAULT, message: { role: 'assistant', content: [{ type: 'text', text: 'Here is the plan.' }] } },
        ),
      },
    })

    expect(await readOne(claudeSessions, fs)).toEqual({
      host: 'claude',
      id: '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      path,
      cwd: VAULT,
      title: 'Moving plan',
      firstText: 'Plan the move',
      lastText: 'Here is the plan.',
    })
    expect(claudeSessions.resumeArgs('11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa')).toEqual(['--resume', '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa'])
  })

  test('a name the user gave wins over the generated title; the first prompt is the last resort', async () => {
    const named = memorySessionFs(HOME, {
      [path]: { content: jsonl({ type: 'user', cwd: VAULT, message: { content: 'hi' } }, { type: 'ai-title', aiTitle: 'Greeting' }, { type: 'custom-title', customTitle: 'My session' }) },
    })
    expect((await readOne(claudeSessions, named.fs))?.title).toBe('My session')
    const plain = memorySessionFs(HOME, { [path]: { content: jsonl({ type: 'user', cwd: VAULT, message: { content: 'just this' } }) } })
    expect((await readOne(claudeSessions, plain.fs))?.title).toBe('just this')
  })

  test('a large file is read only at its two ends', async () => {
    const filler = { type: 'assistant', cwd: VAULT, message: { content: [{ type: 'text', text: 'x'.repeat(1000) }] } }
    const middle = Array.from({ length: 500 }, () => filler)
    const content = jsonl(
      { type: 'user', cwd: VAULT, message: { content: 'first question' } },
      ...middle,
      { type: 'custom-title', customTitle: 'Late name' },
      { type: 'assistant', cwd: VAULT, message: { content: [{ type: 'text', text: 'final answer' }] } },
    )
    expect(content.length).toBeGreaterThan(HEAD_BYTES + TAIL_BYTES)
    const { fs, readRange } = memorySessionFs(HOME, { [path]: { content } })

    const summary = await readOne(claudeSessions, fs)

    expect(summary).toEqual(expect.objectContaining({ title: 'Late name', firstText: 'first question', lastText: 'final answer' }))
    const readBytes = readRange.mock.calls.reduce((sum, call) => sum + call[2], 0)
    expect(readBytes).toBe(HEAD_BYTES + TAIL_BYTES)
  })

  test('a file without a working folder is not a session the list can show', async () => {
    const { fs } = memorySessionFs(HOME, { [path]: { content: jsonl({ type: 'summary', summary: 'x' }) } })
    expect(await readOne(claudeSessions, fs)).toBeNull()
  })
})

describe('Codex sessions', () => {
  const id = '01a11df0-5a7f-7a90-a802-5ac63ec161ae'
  const path = `${HOME}/.codex/sessions/2026/10/09/rollout-2026-10-09T08-54-13-${id}.jsonl`

  test('folder from the session meta, the latest thread name as title, context lines skipped', async () => {
    const { fs } = memorySessionFs(HOME, {
      [`${HOME}/.codex/session_index.jsonl`]: {
        content: jsonl({ id, thread_name: 'first name' }, { id, thread_name: 'Summarize README' }),
      },
      [path]: {
        mtimeMs: 9,
        content: jsonl(
          { type: 'session_meta', payload: { id, cwd: VAULT, cli_version: '0.150.1' } },
          { type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'rules' }] } },
          { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>…' }] } },
          { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Read README.md' }] } },
          { type: 'event_msg', payload: { type: 'token_count' } },
          { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done.' }] } },
        ),
      },
    })
    const codex = createCodexSessions()

    expect(await readOne(codex, fs)).toEqual({
      host: 'codex', id, path, cwd: VAULT, title: 'Summarize README', firstText: 'Read README.md', lastText: 'Done.',
    })
    expect(codex.resumeArgs(id)).toEqual(['resume', id])
  })
})

describe('Cursor sessions', () => {
  const path = `${HOME}/.cursor/chats/abc/c4a71e00-0000-4000-8000-000000000001/meta.json`
  const store = `${HOME}/.cursor/chats/abc/c4a71e00-0000-4000-8000-000000000001/store.db`
  const metaJson = JSON.stringify({ schemaVersion: 1, hasConversation: true, cwd: VAULT, updatedAtMs: 42 })
  const encoder = new TextEncoder()
  const hex = (text: string) => Array.from(encoder.encode(text), (byte) => byte.toString(16).padStart(2, '0')).join('')
  const idOf = (n: number) => n.toString(16).padStart(2, '0').repeat(32)
  const idBytes = (n: number) => new Uint8Array(32).fill(n)
  /** The root blob as Cursor writes it: field 1 repeats the message ids; other fields follow. */
  const rootOf = (count: number) => {
    const bytes: number[] = []
    for (let n = 1; n <= count; n += 1) bytes.push(0x0a, 32, ...idBytes(n))
    bytes.push(0x4a, 3, 0x61, 0x62, 0x63, 0x50, 1)
    return new Uint8Array(bytes)
  }
  const message = (role: string, content: unknown) => encoder.encode(JSON.stringify({ role, content }))
  const query = (text: string) => [{ type: 'text', text: `<timestamp>now</timestamp>\n<user_query>\n${text}\n</user_query>` }]
  const storeOf = (name: string, messages: Uint8Array[]) => ({
    meta: { '0': hex(JSON.stringify({ name, latestRootBlobId: 'root' })) },
    blobs: Object.fromEntries([['root', rootOf(messages.length)], ...messages.map((data, index) => [idOf(index + 1), data] as const)]),
  })
  const conversation = [
    message('system', 'You are an AI coding assistant.'),
    message('user', '<user_info>\nOS Version: linux\n</user_info>'),
    message('user', query('README を英語に訳して')),
    message('assistant', [{ type: 'reasoning', text: '' }, { type: 'text', text: '確認します。' }, { type: 'tool-call' }]),
    message('tool', [{ type: 'tool-result', result: '# メモ' }]),
    message('assistant', [{ type: 'reasoning', text: '' }, { type: 'text', text: '英語に訳しました。' }]),
  ]

  test('the chat name, the first prompt and the last reply come from store.db', async () => {
    const { fs } = memorySessionFs(HOME, { [path]: { content: metaJson } }, [], { [store]: storeOf('README の英訳', conversation) })
    expect(await readOne(cursorSessions, fs)).toEqual({
      host: 'cursor',
      id: 'c4a71e00-0000-4000-8000-000000000001',
      path,
      cwd: VAULT,
      title: 'README の英訳',
      firstText: 'README を英語に訳して',
      lastText: '英語に訳しました。',
    })
    expect(cursorSessions.resumeArgs('c4a71e00-0000-4000-8000-000000000001')).toEqual(['--resume', 'c4a71e00-0000-4000-8000-000000000001'])
  })

  test('a chat Cursor has not named yet is titled by its first prompt', async () => {
    const { fs } = memorySessionFs(HOME, { [path]: { content: metaJson } }, [], { [store]: storeOf('New Agent', conversation) })
    expect(await readOne(cursorSessions, fs)).toEqual(expect.objectContaining({ title: 'README を英語に訳して', lastText: '英語に訳しました。' }))
  })

  test('a long conversation is read from both ends only', async () => {
    const middle = Array.from({ length: 60 }, (_, index) => message('assistant', [{ type: 'text', text: `step ${index}` }]))
    const long = [...conversation.slice(0, 3), ...middle, message('user', query('ありがとう')), message('assistant', [{ type: 'text', text: 'どういたしまして。' }])]
    const sqlite = { [store]: storeOf('New Agent', long) }
    const { fs } = memorySessionFs(HOME, { [path]: { content: metaJson } }, [], sqlite)
    const read = jest.spyOn(fs, 'readSqliteTable')
    expect(await readOne(cursorSessions, fs)).toEqual(expect.objectContaining({ firstText: 'README を英語に訳して', lastText: 'どういたしまして。' }))
    const requested = read.mock.calls.map(([, , keys]) => keys?.length ?? 0)
    expect(Math.max(...requested)).toBeLessThanOrEqual(24)
  })

  test('without a readable store the session is named after its folder, with no messages', async () => {
    const meta = { [path]: { content: metaJson } }
    const expected = { host: 'cursor', id: 'c4a71e00-0000-4000-8000-000000000001', path, cwd: VAULT, title: 'Vault' }
    // No store.db, a store in a format this plugin does not know, and a runtime with no SQLite reader.
    expect(await readOne(cursorSessions, memorySessionFs(HOME, meta).fs)).toEqual(expected)
    expect(await readOne(cursorSessions, memorySessionFs(HOME, meta, [], { [store]: { meta: { '0': 'not hex' }, blobs: {} } }).fs)).toEqual(expected)
    const { fs } = memorySessionFs(HOME, meta, [], { [store]: storeOf('README の英訳', conversation) })
    delete fs.readSqliteTable
    expect(await readOne(cursorSessions, fs)).toEqual(expected)
  })

  test('an unknown schema or an empty chat is skipped', async () => {
    for (const meta of [{ schemaVersion: 2, cwd: VAULT }, { schemaVersion: 1, hasConversation: false, cwd: VAULT }, 'not json']) {
      const { fs } = memorySessionFs(HOME, { [path]: { content: typeof meta === 'string' ? meta : JSON.stringify(meta) } })
      expect(await readOne(cursorSessions, fs)).toBeNull()
    }
  })
})

describe('when a session was last talked in', () => {
  const iso = (ms: number) => new Date(ms).toISOString()

  test('Claude Code: the newest line with the user\'s or the agent\'s words; tool output, commands and notes do not count', async () => {
    const path = `${HOME}/.claude/projects/p/11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jsonl`
    const { fs } = memorySessionFs(HOME, {
      [path]: {
        content: jsonl(
          { type: 'user', cwd: VAULT, message: { content: 'Plan the move' }, timestamp: iso(1000) },
          { type: 'assistant', cwd: VAULT, message: { content: [{ type: 'text', text: 'Here is the plan.' }] }, timestamp: iso(2000) },
          { type: 'assistant', cwd: VAULT, message: { content: [{ type: 'tool_use', name: 'Bash' }] }, timestamp: iso(3000) },
          { type: 'user', cwd: VAULT, message: { content: [{ type: 'tool_result', content: 'ok' }] }, timestamp: iso(4000) },
          { type: 'user', cwd: VAULT, message: { content: '<command-name>/model</command-name>' }, timestamp: iso(5000) },
          { type: 'user', cwd: VAULT, isMeta: true, message: { content: 'Caveat' }, timestamp: iso(6000) },
          { type: 'progress', data: { message: { type: 'assistant', message: { content: [{ type: 'text', text: 'sub' }] } } }, timestamp: iso(7000) },
          { type: 'system', subtype: 'turn_duration', timestamp: iso(8000) },
        ),
      },
    })
    const [file] = await claudeSessions.listFiles(fs)
    expect(await claudeSessions.lastMessageAt(fs, file)).toBe(2000)
  })

  test('Codex: the newest message line; context the CLI wraps in <tags> does not count', async () => {
    const id = '22222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    const path = `${HOME}/.codex/sessions/2026/12/01/rollout-2026-12-01T00-00-00-${id}.jsonl`
    const message = (role: string, text: string, time: number) => ({
      timestamp: iso(time),
      type: 'response_item',
      payload: { type: 'message', role, content: [{ type: 'input_text', text }] },
    })
    const { fs } = memorySessionFs(HOME, {
      [path]: {
        content: jsonl(
          { timestamp: iso(500), type: 'session_meta', payload: { id, cwd: VAULT } },
          message('user', 'Read README.md', 1000),
          message('assistant', 'Done.', 2000),
          message('user', '<environment_context>…', 3000),
          message('developer', 'rules', 4000),
          { timestamp: iso(5000), type: 'event_msg', payload: { type: 'token_count' } },
        ),
      },
    })
    const codex = createCodexSessions()
    const [file] = await codex.listFiles(fs)
    expect(await codex.lastMessageAt(fs, file)).toBe(2000)
  })

  test('Cursor: the chat\'s own time in meta.json; none when it has none', async () => {
    const path = `${HOME}/.cursor/chats/abc/c4a71e00-0000-4000-8000-000000000001/meta.json`
    const read = async (meta: unknown) => {
      const { fs } = memorySessionFs(HOME, { [path]: { mtimeMs: 99, content: JSON.stringify(meta) } })
      const [file] = await cursorSessions.listFiles(fs)
      return cursorSessions.lastMessageAt(fs, file)
    }
    expect(await read({ schemaVersion: 1, cwd: VAULT, updatedAtMs: 42 })).toBe(42)
    expect(await read({ schemaVersion: 1, cwd: VAULT })).toBeNull()
    expect(await read({ schemaVersion: 2, cwd: VAULT, updatedAtMs: 42 })).toBeNull()
  })

  test('a file with no message time says none', async () => {
    const path = `${HOME}/.claude/projects/p/11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jsonl`
    const { fs } = memorySessionFs(HOME, {
      [path]: { content: jsonl({ type: 'user', cwd: VAULT, message: { content: 'no time' } }, { type: 'user', cwd: VAULT, message: { content: 'bad' }, timestamp: 'soon' }) },
    })
    const [file] = await claudeSessions.listFiles(fs)
    expect(await claudeSessions.lastMessageAt(fs, file)).toBeNull()
  })
})

describe('the newest matching line of a file, read backwards', () => {
  const path = '/f.jsonl'
  const lines = [
    { n: 1, keep: true, text: '最初の行です' },
    { n: 2, keep: true, text: `長い行 ${'あ'.repeat(300)}` },
    { n: 3, keep: false, text: '日本語の行' },
    { n: 4, keep: false, text: 'x' },
  ]
  const content = jsonl(...lines)
  const newestKept = (fs: ReturnType<typeof memorySessionFs>['fs'], chunkBytes: number) =>
    lastJsonLine(fs, path, new TextEncoder().encode(content).length, () => true, (line) => (line['keep'] === true ? line['n'] : undefined), chunkBytes)

  test.each([1, 7, 64, 100, 4096])('finds it whatever the chunk size (%p bytes): lines and characters cut by a read are read whole', async (chunkBytes) => {
    const { fs } = memorySessionFs(HOME, { [path]: { content } })
    expect(await newestKept(fs, chunkBytes)).toBe(2)
  })

  test.each([16, 32, 64, 80, 100, 4096])('a byte that is not UTF-8 after the newest match does not hide it (%p-byte reads)', async (chunkBytes) => {
    const encoder = new TextEncoder()
    const head = encoder.encode(jsonl({ n: 0, keep: true }, { n: 1, keep: true }))
    const broken = Uint8Array.from([...encoder.encode('{"n":2,"keep":false,"text":"'), 0xff, ...encoder.encode('"}\n')])
    const tail = encoder.encode(jsonl({ n: 3, keep: false }))
    const bytes = Uint8Array.from([...head, ...broken, ...tail])
    const { fs } = memorySessionFs(HOME, { [path]: { content: bytes } })
    expect(await lastJsonLine(fs, path, bytes.length, () => true, (line) => (line['keep'] === true ? line['n'] : undefined), chunkBytes)).toBe(1)
  })

  test('agrees with reading the file from the start, for files with multibyte text and stray bytes', async () => {
    let state = 592
    const next = (below: number) => {
      state = (Math.imul(state, 1103515245) + 12345) >>> 0
      return (state >>> 8) % below
    }
    const encoder = new TextEncoder()
    const pieces = ['a', 'あ', '😀', 'é', ' ', '"', '\\']
    const picked = (line: Record<string, unknown>) => (line['keep'] === true ? line['n'] : undefined)
    const misses: string[] = []
    for (let file = 0; file < 300; file += 1) {
      const parts: number[] = []
      for (let n = 0, lines = 1 + next(12); n < lines; n += 1) {
        const text = Array.from({ length: next(40) }, () => pieces[next(pieces.length)]).join('')
        const bytes = Array.from(encoder.encode(JSON.stringify({ n, keep: next(3) === 0, text })))
        // A byte that is not UTF-8: inside the line's text, or anywhere in it.
        if (next(4) === 0) bytes.splice(next(4) === 0 ? next(bytes.length) : bytes.length - 2, 0, 0x80 + next(0x80))
        parts.push(...bytes, 0x0a)
      }
      if (next(5) === 0) parts.pop()
      const bytes = Uint8Array.from(parts)
      const expected = new TextDecoder()
        .decode(bytes)
        .split('\n')
        .map((line) => {
          try {
            return picked(JSON.parse(line) as Record<string, unknown>)
          } catch {
            return undefined
          }
        })
        .filter((value) => value !== undefined)
        .at(-1)
      const { fs } = memorySessionFs(HOME, { [path]: { content: bytes } })
      for (const chunkBytes of [1, 7, 16, 61, 100, 257]) {
        const found = await lastJsonLine(fs, path, bytes.length, () => true, picked, chunkBytes)
        if (found !== expected) misses.push(`file ${file}, ${chunkBytes}-byte reads: ${String(found)} instead of ${String(expected)}`)
      }
    }
    expect(misses).toEqual([])
  })

  test('steps past a last line longer than the cap instead of reading it whole', async () => {
    const huge = jsonl({ n: 1, keep: true }, { n: 2, keep: true, text: 'z'.repeat(9 * 1024 * 1024) })
    const size = new TextEncoder().encode(huge).length
    const { fs, readRange } = memorySessionFs(HOME, { [path]: { content: huge } })
    expect(await lastJsonLine(fs, path, size, () => true, (line) => line['n'])).toBe(1)
    const lengths = readRange.mock.calls.map((call) => Number(call[2]))
    expect(Math.max(...lengths)).toBeLessThanOrEqual(4 * 1024 * 1024)
  })

  test('stops at the newest match without reading the rest of the file', async () => {
    const big = jsonl(...Array.from({ length: 1000 }, (_, n) => ({ n, keep: true, text: 'y'.repeat(100) })))
    const { fs, readRange } = memorySessionFs(HOME, { [path]: { content: big } })
    expect(await lastJsonLine(fs, path, big.length, () => true, (line) => line['n'], 1024)).toBe(999)
    expect(readRange).toHaveBeenCalledTimes(1)
  })

  test('none when no line matches, after reading back to the start', async () => {
    const { fs, readRange } = memorySessionFs(HOME, { [path]: { content } })
    expect(await lastJsonLine(fs, path, new TextEncoder().encode(content).length, () => true, () => undefined, 16)).toBeUndefined()
    expect(readRange.mock.calls.at(-1)?.[1]).toBe(0)
  })
})

// LEV-388: the id comes from a file or folder name and is handed to the CLI
// as `--resume <id>`, so a crafted name must never become a flag or a path.
describe('session ids that become CLI arguments', () => {
  const CLAUDE_ID = '0b6ab215-cae6-47cf-b0ed-4e39d1342669'
  const CURSOR_ID = 'a5b966cc-9156-44ce-ba77-4bf5de46da4c'
  const CRAFTED = ['--settings', '../x', '-h', '', `${CLAUDE_ID} --settings`]
  const claudeLine = jsonl({ type: 'user', cwd: VAULT, message: { content: 'hi' } })
  const cursorMeta = JSON.stringify({ schemaVersion: 1, cwd: VAULT })

  test('a Claude Code file or a Cursor folder not named by a session id is not listed', async () => {
    const { fs } = memorySessionFs(HOME, {
      [`${HOME}/.claude/projects/p/--settings.jsonl`]: { content: claudeLine },
      [`${HOME}/.claude/projects/p/${CLAUDE_ID}.jsonl`]: { content: claudeLine },
      [`${HOME}/.cursor/chats/abc/--settings/meta.json`]: { content: cursorMeta },
      [`${HOME}/.cursor/chats/abc/${CURSOR_ID}/meta.json`]: { content: cursorMeta },
    })

    expect((await claudeSessions.listFiles(fs)).map((file) => file.id)).toEqual([CLAUDE_ID])
    expect((await cursorSessions.listFiles(fs)).map((file) => file.id)).toEqual([CURSOR_ID])
  })

  test.each(CRAFTED)('no resume arguments are built for %p', (id) => {
    expect(() => claudeSessions.resumeArgs(id)).toThrow('session id')
    expect(() => cursorSessions.resumeArgs(id)).toThrow('session id')
    expect(() => createCodexSessions().resumeArgs(id)).toThrow('session id')
  })
})

describe('search words', () => {
  test('a Japanese query is split into words; particles are not required', () => {
    // How finely a word is split is up to the browser (タイムアウト may come out
    // as タイム + アウト); what matters is which texts match.
    const words = searchWords('ログインのタイムアウト')
    expect(words).toContain('ログイン')
    expect(words).not.toContain('の')
    expect(matchesAllWords('タイムアウトしたログインを直す', words)).toBe(true)
    expect(matchesAllWords('ログインを直す', words)).toBe(false)
  })

  test('words in any order, case-blind; an empty query matches everything', () => {
    const words = searchWords('Deploy staging')
    expect(matchesAllWords('Staging DEPLOY failed', words)).toBe(true)
    expect(matchesAllWords('anything', searchWords('  '))).toBe(true)
  })
})
