import { AgentSessionHistory, isInsideFolder } from '@/features/ai-task/sessions/AgentSessionHistory'
import { antigravitySessions } from '@/features/ai-task/sessions/antigravitySessions'
import { claudeSessions } from '@/features/ai-task/sessions/claudeSessions'
import { createCodexSessions } from '@/features/ai-task/sessions/codexSessions'
import { cursorSessions } from '@/features/ai-task/sessions/cursorSessions'
import { AI_SESSION_ARCHIVE_STORAGE_KEY, SessionArchiveStore } from '@/features/ai-task/sessions/SessionArchiveStore'
import { TAIL_BYTES } from '@/features/ai-task/sessions/jsonLines'
import { MemorySessionTextStore } from '@/features/ai-task/sessions/SessionTextStore'
import { jsonl, memorySessionFs } from './memorySessionFs'

const HOME = '/home/me'
const VAULT = '/home/me/Vault'
const projects = `${HOME}/.claude/projects/p`

/** The CLIs name sessions by UUID: one made from a short fixture name. */
function sessionId(name: string): string {
  const hex = Array.from(name, (char) => char.charCodeAt(0).toString(16).padStart(2, '0')).join('').padEnd(32, '0')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

function claudeFile(name: string, cwd: string, title: string, mtimeMs: number, extra = '') {
  return {
    [`${projects}/${sessionId(name)}.jsonl`]: {
      mtimeMs,
      content: jsonl(
        { type: 'user', cwd, message: { content: `ask about ${title} ${extra}`.trim() } },
        { type: 'ai-title', aiTitle: title },
      ),
    },
  }
}

function setup(
  files: Record<string, { content: string; mtimeMs?: number }>,
  folders: string[] = [VAULT, `${VAULT}/sub`],
  textStore = new MemorySessionTextStore(),
) {
  const memory = memorySessionFs(HOME, files, folders)
  let stored: unknown = null
  const storage = { loadLocalStorage: jest.fn(() => stored), saveLocalStorage: jest.fn((_key: string, value: unknown) => { stored = value }) }
  const history = new AgentSessionHistory(
    memory.fs,
    new Map([
      ['claude', claudeSessions],
      ['codex', createCodexSessions()],
      ['cursor', cursorSessions],
      ['antigravity', antigravitySessions],
    ] as const),
    new SessionArchiveStore(storage),
    textStore,
  )
  return { ...memory, history, storage, textStore, stored: () => stored }
}

const titles = (page: { items: Array<{ title: string }> }) => page.items.map((item) => item.title)

describe('AgentSessionHistory', () => {
  test("lists only the vault folder's sessions (and its subfolders), newest first", async () => {
    const { history } = setup({
      ...claudeFile('a', VAULT, 'Older', 1),
      ...claudeFile('b', `${VAULT}/sub`, 'In a subfolder', 3),
      ...claudeFile('c', '/home/me/OtherProject', 'Elsewhere', 4),
      ...claudeFile('d', `${VAULT}-copy`, 'Look-alike folder', 5),
      ...claudeFile('e', VAULT, 'Newest', 6),
    })
    await history.refresh()
    expect(titles(await history.page({ folder: VAULT }))).toEqual(['Newest', 'In a subfolder', 'Older'])
  })

  test('a session whose folder is gone is not listed', async () => {
    const { history } = setup({ ...claudeFile('a', `${VAULT}/deleted`, 'Gone folder', 2), ...claudeFile('b', VAULT, 'Here', 1) })
    await history.refresh()
    expect(titles(await history.page({ folder: VAULT }))).toEqual(['Here'])
  })

  test('Windows folders compare without case and with either slash', () => {
    expect(isInsideFolder('c:\\Users\\Me\\Vault\\notes', 'C:/Users/me/vault')).toBe(true)
    expect(isInsideFolder('C:\\Users\\Me\\VaultCopy', 'C:\\Users\\Me\\Vault')).toBe(false)
    expect(isInsideFolder('/home/Me/vault', '/home/me/vault')).toBe(false)
  })

  test('search matches every word in the title or the first and last messages', async () => {
    const { history } = setup({
      ...claudeFile('a', VAULT, 'ログインの修正', 2, 'タイムアウトが起きる'),
      ...claudeFile('b', VAULT, 'デプロイ', 1),
    })
    await history.refresh()
    expect(titles(await history.page({ folder: VAULT, query: 'タイムアウト ログイン' }))).toEqual(['ログインの修正'])
    expect(titles(await history.page({ folder: VAULT, query: 'nothing like it' }))).toEqual([])
  })

  test('sessions asked for by name are found by it, and listed wherever they ran', async () => {
    const elsewhere = '/home/me/OtherProject'
    const { history } = setup({ ...claudeFile('a', elsewhere, 'Draft', 2), ...claudeFile('b', elsewhere, 'Unknown', 1) }, [VAULT, elsewhere])
    await history.refresh()
    const key = `claude:${sessionId('a')}`
    const request = { folder: VAULT, also: new Set([key]), names: new Map([[key, 'Write the outline']]) }
    expect(titles(await history.page(request))).toEqual(['Draft'])
    expect(titles(await history.page({ ...request, query: 'outline' }))).toEqual(['Draft'])
    expect(titles(await history.page({ ...request, query: 'nothing' }))).toEqual([])
  })

  test('pages continue from where the last stopped', async () => {
    const files = Object.assign({}, ...Array.from({ length: 5 }, (_, i) => claudeFile(`s${i}`, VAULT, `Session ${i}`, i)))
    const { history } = setup(files)
    await history.refresh()
    const first = await history.page({ folder: VAULT, limit: 2 })
    expect(titles(first)).toEqual(['Session 4', 'Session 3'])
    const second = await history.page({ folder: VAULT, limit: 2, cursor: first.nextCursor ?? undefined })
    expect(titles(second)).toEqual(['Session 2', 'Session 1'])
    const third = await history.page({ folder: VAULT, limit: 2, cursor: second.nextCursor ?? undefined })
    expect(titles(third)).toEqual(['Session 0'])
    expect(third.nextCursor).toBeNull()
  })

  test('archiving hides a session; the archived view shows it and it can be restored', async () => {
    const { history, stored } = setup({ ...claudeFile('a', VAULT, 'Keep', 2), ...claudeFile('b', VAULT, 'Hide', 1) })
    await history.refresh()
    history.archiveSession('claude', sessionId('b'))

    expect(titles(await history.page({ folder: VAULT }))).toEqual(['Keep'])
    expect(await history.page({ folder: VAULT, archived: true })).toEqual({
      items: [expect.objectContaining({ title: 'Hide', archived: true })],
      nextCursor: null,
    })
    expect(stored()).toEqual({ version: 1, items: { [`claude:${sessionId('b')}`]: expect.any(Number) } })

    history.restoreSession('claude', sessionId('b'))
    expect(titles(await history.page({ folder: VAULT }))).toEqual(['Keep', 'Hide'])
  })

  test("the archive forgets sessions whose files are gone, so it never outgrows what exists", async () => {
    const { history, remove, stored } = setup({ ...claudeFile('a', VAULT, 'A', 2), ...claudeFile('b', VAULT, 'B', 1) })
    await history.refresh()
    history.archiveSession('claude', sessionId('a'))
    history.archiveSession('claude', sessionId('b'))
    remove(`${projects}/${sessionId('a')}.jsonl`)
    await history.refresh()
    expect(stored()).toEqual({ version: 1, items: { [`claude:${sessionId('b')}`]: expect.any(Number) } })
  })

  test('an unchanged file is not read again', async () => {
    const { history, readRange } = setup(claudeFile('a', VAULT, 'Once', 1))
    await history.refresh()
    await history.page({ folder: VAULT })
    const reads = readRange.mock.calls.length
    await history.refresh()
    await history.page({ folder: VAULT })
    expect(readRange).toHaveBeenCalledTimes(reads)
    expect(await history.canResume({ path: `${projects}/${sessionId('a')}.jsonl`, cwd: VAULT })).toBe(true)
    expect(await history.canResume({ path: `${projects}/missing.jsonl`, cwd: VAULT })).toBe(false)
    expect(await history.canResume({ path: `${projects}/${sessionId('a')}.jsonl`, cwd: `${VAULT}/gone` })).toBe(false)
  })

  test('the archive record survives a reload of the store', () => {
    const storage = {
      loadLocalStorage: (key: string) => (key === AI_SESSION_ARCHIVE_STORAGE_KEY ? { version: 1, items: { 'codex:x': 5, bad: 'no' } } : null),
      saveLocalStorage: jest.fn(),
    }
    const store = new SessionArchiveStore(storage)
    expect(store.has('codex:x')).toBe(true)
    expect(store.has('bad')).toBe(false)
  })
})

// LEV-592: a session file also changes when nobody talks in it, so the list
// is ordered by, and shows, the time of the last message.
describe('AgentSessionHistory order: the session talked in last comes first', () => {
  const NOW = Date.UTC(2026, 11, 18, 12, 0, 0)
  const MINUTE = 60_000
  const DAY = 24 * 60 * MINUTE
  const iso = (ms: number) => new Date(ms).toISOString()
  const claudePath = (name: string) => `${projects}/${sessionId(name)}.jsonl`
  const said = (type: 'user' | 'assistant', text: string, time: number) =>
    type === 'user'
      ? { type, cwd: VAULT, message: { role: 'user', content: text }, timestamp: iso(time) }
      : { type, cwd: VAULT, message: { role: 'assistant', content: [{ type: 'text', text }] }, timestamp: iso(time) }

  /** A Claude Code session last talked in at `talkedAt`, whose file was last written at `mtimeMs`. */
  function talked(name: string, title: string, talkedAt: number, mtimeMs: number, ...after: unknown[]) {
    return {
      [claudePath(name)]: {
        mtimeMs,
        content: jsonl(
          { type: 'ai-title', aiTitle: title },
          said('user', `about ${title}`, talkedAt - MINUTE),
          said('assistant', `answer on ${title}`, talkedAt),
          ...after,
        ),
      },
    }
  }

  const listed = (page: { items: Array<{ title: string; updatedAt: number }> }) =>
    page.items.map((item) => [item.title, item.updatedAt])

  test('a file written to without a new message keeps its place and its time', async () => {
    const { history, touch, append } = setup({
      ...talked('r', 'Daily report', NOW - 3 * DAY, NOW - 33 * MINUTE, { type: 'last-prompt', lastPrompt: 'x' }),
      ...talked('t', 'Today', NOW - 2 * 60 * MINUTE, NOW - 2 * 60 * MINUTE),
    })
    await history.refresh()
    const expected = [['Today', NOW - 2 * 60 * MINUTE], ['Daily report', NOW - 3 * DAY]]
    expect(listed(await history.page({ folder: VAULT }))).toEqual(expected)

    touch(claudePath('r'), NOW)
    append(claudePath('r'), jsonl({ type: 'system', subtype: 'turn_duration', timestamp: iso(NOW) }), NOW)
    await history.refresh()
    expect(listed(await history.page({ folder: VAULT }))).toEqual(expected)
  })

  test('talking in an old session again brings it to the top', async () => {
    const { history, append } = setup({
      ...talked('o', 'Old', NOW - 10 * DAY, NOW - 10 * DAY),
      ...talked('m', 'Middle', NOW - DAY, NOW - DAY),
      // Written a minute ago, last talked in two days ago.
      ...talked('w', 'Written to', NOW - 2 * DAY, NOW - MINUTE),
    })
    await history.refresh()
    expect(titles(await history.page({ folder: VAULT }))).toEqual(['Middle', 'Written to', 'Old'])

    append(claudePath('o'), jsonl(said('user', 'one more thing', NOW - 6 * MINUTE), said('assistant', 'sure', NOW - 5 * MINUTE)), NOW - 5 * MINUTE)
    await history.refresh()
    expect(listed(await history.page({ folder: VAULT }))[0]).toEqual(['Old', NOW - 5 * MINUTE])
    expect(titles(await history.page({ folder: VAULT }))).toEqual(['Old', 'Middle', 'Written to'])
  })

  test('search results and the archived list are in the same order', async () => {
    const { history } = setup({
      // The newer the file, the older the last message.
      ...talked('a', 'deploy one', NOW - 3 * DAY, NOW - MINUTE),
      ...talked('b', 'deploy two', NOW - 2 * DAY, NOW - 2 * MINUTE),
      ...talked('c', 'deploy three', NOW - DAY, NOW - 3 * MINUTE),
      ...talked('d', 'other', NOW - 4 * DAY, NOW),
    })
    await history.refresh()
    expect(titles(await history.page({ folder: VAULT, query: 'deploy' }))).toEqual(['deploy three', 'deploy two', 'deploy one'])

    for (const name of ['a', 'b', 'c']) history.archiveSession('claude', sessionId(name))
    expect(titles(await history.page({ folder: VAULT, archived: true }))).toEqual(['deploy three', 'deploy two', 'deploy one'])
    expect(titles(await history.page({ folder: VAULT, archived: true, query: 'deploy' }))).toEqual(['deploy three', 'deploy two', 'deploy one'])
  })

  test('a session whose messages carry no time is placed by its file time, and still listed', async () => {
    const { history } = setup({
      ...talked('a', 'Talked long ago', NOW - 100 * MINUTE, NOW - 5 * MINUTE),
      [claudePath('b')]: {
        mtimeMs: NOW - 50 * MINUTE,
        content: jsonl({ type: 'ai-title', aiTitle: 'No times' }, { type: 'user', cwd: VAULT, message: { content: 'hi' } }),
      },
      ...talked('c', 'Talked recently', NOW - 10 * MINUTE, NOW - 10 * MINUTE),
    })
    await history.refresh()
    expect(listed(await history.page({ folder: VAULT }))).toEqual([
      ['Talked recently', NOW - 10 * MINUTE],
      ['No times', NOW - 50 * MINUTE],
      ['Talked long ago', NOW - 100 * MINUTE],
    ])
  })

  test('the last message is found even behind more than the 256 KB end the summary reads', async () => {
    // Lines written after the last message that only mention messages.
    const progress = (index: number) => ({
      type: 'progress',
      data: { message: { type: 'assistant', message: { content: [{ type: 'text', text: `step ${index} ${'x'.repeat(4000)}` }] } } },
      timestamp: iso(NOW - MINUTE),
    })
    const after = Array.from({ length: Math.ceil((TAIL_BYTES * 1.5) / 4000) }, (_, index) => progress(index))
    const { history } = setup({
      ...talked('b', 'Buried', NOW - 3 * DAY, NOW - MINUTE, ...after),
      ...talked('n', 'Newer', NOW - DAY, NOW - DAY),
    })
    await history.refresh()
    expect(listed(await history.page({ folder: VAULT }))).toEqual([['Newer', NOW - DAY], ['Buried', NOW - 3 * DAY]])
  })

  test('Claude Code, Codex and Cursor sessions are ordered together by their last message', async () => {
    const codexId = '22222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    const cursorId = 'c4a71e00-0000-4000-8000-000000000001'
    const codexMessage = (role: string, text: string, time: number) => ({
      timestamp: iso(time),
      type: 'response_item',
      payload: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] },
    })
    const { history } = setup({
      ...talked('c', 'Claude', NOW - 2 * DAY, NOW - 2 * MINUTE),
      [`${HOME}/.codex/sessions/2026/12/01/rollout-2026-12-01T00-00-00-${codexId}.jsonl`]: {
        mtimeMs: NOW - 3 * MINUTE,
        content: jsonl(
          { timestamp: iso(NOW - 4 * DAY), type: 'session_meta', payload: { id: codexId, cwd: VAULT } },
          codexMessage('user', 'Codex', NOW - DAY - MINUTE),
          codexMessage('assistant', 'done', NOW - DAY),
          { timestamp: iso(NOW - 3 * MINUTE), type: 'event_msg', payload: { type: 'token_count' } },
        ),
      },
      [`${HOME}/.cursor/chats/w/${cursorId}/meta.json`]: {
        mtimeMs: NOW - MINUTE,
        content: JSON.stringify({ schemaVersion: 1, hasConversation: true, cwd: VAULT, updatedAtMs: NOW - 3 * DAY }),
      },
    })
    await history.refresh()
    expect(listed(await history.page({ folder: VAULT }))).toEqual([
      ['Codex', NOW - DAY],
      ['Claude', NOW - 2 * DAY],
      ['Vault', NOW - 3 * DAY],
    ])
  })

  /** Lets every read through once `release` is called. */
  function gate() {
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    return { held, release }
  }

  test('a refresh that started earlier but finishes later does not put the older list back', async () => {
    const { history, append, readRange } = setup({
      ...talked('a', 'A', NOW - 3 * DAY, NOW - 3 * DAY),
      ...talked('b', 'B', NOW - 2 * DAY, NOW - 2 * DAY),
    })
    const read = readRange.getMockImplementation()!
    const { held, release } = gate()
    readRange.mockImplementationOnce(async (...args) => {
      await held
      return read(...args)
    })
    const older = history.refresh()
    while (readRange.mock.calls.length === 0) await new Promise((resolve) => window.setTimeout(resolve, 0))

    append(claudePath('a'), jsonl(said('user', 'again', NOW - 2 * MINUTE), said('assistant', 'ok', NOW - MINUTE)), NOW - MINUTE)
    await history.refresh()
    release()
    await older
    expect(listed(await history.page({ folder: VAULT }))).toEqual([['A', NOW - MINUTE], ['B', NOW - 2 * DAY]])
  })

  test('a refresh stops the search preparation over the previous list as soon as it starts', async () => {
    const textStore = new MemorySessionTextStore()
    const { history, fs } = setup(
      {
        ...talked('a', 'A', NOW - 3 * DAY, NOW - 3 * DAY),
        ...talked('b', 'B', NOW - 2 * DAY, NOW - 2 * DAY),
        ...talked('c', 'C', NOW - DAY, NOW - DAY),
      },
      undefined,
      textStore,
    )
    await history.refresh()
    const listEntries = fs.listEntries
    const { held, release } = gate()
    fs.listEntries = async (path) => {
      await held
      return listEntries(path)
    }
    const preparing = history.prepareSearch(VAULT)
    const refreshing = history.refresh()
    await preparing
    expect(await textStore.loadAll()).toHaveLength(1)
    release()
    await refreshing
  })

  test('a search preparation started while a newer refresh runs stops once that refresh shows its list', async () => {
    const textStore = new MemorySessionTextStore()
    const { history, fs, readRange } = setup(
      {
        ...talked('a', 'A', NOW - 4 * DAY, NOW - 4 * DAY),
        ...talked('b', 'B', NOW - 3 * DAY, NOW - 3 * DAY),
        ...talked('c', 'C', NOW - 2 * DAY, NOW - 2 * DAY),
        ...talked('d', 'D', NOW - DAY, NOW - DAY),
      },
      undefined,
      textStore,
    )
    const read = readRange.getMockImplementation()!
    const firstReads = gate()
    readRange.mockImplementationOnce(async (...args) => {
      await firstReads.held
      return read(...args)
    })
    const first = history.refresh()
    while (readRange.mock.calls.length === 0) await new Promise((resolve) => window.setTimeout(resolve, 0))

    const listEntries = fs.listEntries
    const secondListing = gate()
    fs.listEntries = async (path) => {
      await secondListing.held
      return listEntries(path)
    }
    const second = history.refresh()
    firstReads.release()
    await first

    const put = textStore.put.bind(textStore)
    const saving = gate()
    textStore.put = async (entry) => {
      await saving.held
      return put(entry)
    }
    const preparing = history.prepareSearch(VAULT)
    secondListing.release()
    await second
    saving.release()
    await preparing
    expect(await textStore.loadAll()).toHaveLength(1)
  })

  test('a file that cannot be read leaves the other sessions listed, in order', async () => {
    const { history, readRange } = setup({
      ...talked('a', 'A', NOW - 3 * DAY, NOW - MINUTE),
      ...talked('b', 'Unreadable', NOW - 2 * DAY, NOW - 2 * MINUTE),
      ...talked('c', 'C', NOW - DAY, NOW - 3 * MINUTE),
    })
    const read = readRange.getMockImplementation()!
    readRange.mockImplementation(async (path, position, length) => {
      if (path === claudePath('b')) throw new Error('EACCES')
      return read(path, position, length)
    })
    await history.refresh()
    expect(listed(await history.page({ folder: VAULT }))).toEqual([['C', NOW - DAY], ['A', NOW - 3 * DAY]])
  })

  test('a read that fails once is tried again on the next refresh, not kept as no time', async () => {
    const { history, readRange } = setup({
      ...talked('a', 'A', NOW - DAY, NOW - 3 * MINUTE),
      ...talked('b', 'Locked once', NOW - 2 * DAY, NOW - 2 * MINUTE),
    })
    const read = readRange.getMockImplementation()!
    let locked = true
    readRange.mockImplementation(async (path, position, length) => {
      if (locked && path === claudePath('b')) throw new Error('EBUSY')
      return read(path, position, length)
    })
    await history.refresh()
    locked = false
    await history.refresh()
    expect(listed(await history.page({ folder: VAULT }))).toEqual([['A', NOW - DAY], ['Locked once', NOW - 2 * DAY]])
  })

  test('a file that goes and comes back with the same size and time is read again', async () => {
    const { history, remove, append } = setup(talked('a', 'A', NOW - 3 * DAY, NOW - MINUTE))
    await history.refresh()
    remove(claudePath('a'))
    await history.refresh()
    const back = talked('a', 'A', NOW - 2 * DAY, NOW - MINUTE)[claudePath('a')]
    append(claudePath('a'), back.content, back.mtimeMs)
    await history.refresh()
    expect(listed(await history.page({ folder: VAULT }))).toEqual([['A', NOW - 2 * DAY]])
  })

  describe('Antigravity, whose time is in its summary database', () => {
    const agyId = '77777777-7777-4777-8777-777777777777'
    const database = `${HOME}/.gemini/antigravity-cli/conversation_summaries.db`
    const transcript = `${HOME}/.gemini/antigravity-cli/brain/${agyId}/.system_generated/logs/transcript.jsonl`

    test('the conversations database alone or a transcript without a workspace is not listed', async () => {
      for (const path of [`${HOME}/.gemini/antigravity-cli/conversations/${agyId}.db`, transcript]) {
        const { history } = setup({ [path]: { content: '{}' } })
        await history.refresh()
        expect((await history.page({ folder: VAULT })).items).toEqual([])
        expect(await history.unlisted('antigravity', agyId)).toBeUndefined()
      }
    })

    function withAntigravity(columns: Record<string, string>, more: Record<string, { content: string; mtimeMs?: number }> = {}) {
      const memory = setup({
        [database]: { content: 'sqlite', mtimeMs: NOW - DAY },
        [transcript]: { content: jsonl({ type: 'USER_INPUT', content: '<USER_REQUEST>Summarize</USER_REQUEST>' }), mtimeMs: NOW - 5 * MINUTE },
        ...more,
      })
      memory.fs.readSqliteTable = async (_path, table) =>
        new Map(columns[table.value] === undefined ? [] : [[agyId, columns[table.value]]])
      return memory
    }

    test('a change to the database alone is read again', async () => {
      const columns: Record<string, string> = {
        workspace_uris: JSON.stringify([`file://${VAULT}`]),
        title: 'Agy',
        last_modified_time: iso(NOW - DAY),
      }
      const { history, touch } = withAntigravity(columns)
      await history.refresh()
      expect(listed(await history.page({ folder: VAULT }))).toEqual([['Agy', NOW - DAY]])

      columns['last_modified_time'] = iso(NOW - MINUTE)
      touch(database, NOW)
      await history.refresh()
      expect(listed(await history.page({ folder: VAULT }))).toEqual([['Agy', NOW - MINUTE]])
    })

    test('a session the database gives no time is placed by its transcript\'s time', async () => {
      const { history } = withAntigravity(
        { workspace_uris: JSON.stringify([`file://${VAULT}`]), title: 'Agy', last_modified_time: 'not a time' },
        talked('c', 'Claude', NOW - 10 * MINUTE, NOW - 10 * MINUTE),
      )
      await history.refresh()
      expect(listed(await history.page({ folder: VAULT }))).toEqual([['Agy', NOW - 5 * MINUTE], ['Claude', NOW - 10 * MINUTE]])
    })
  })
})

describe('whether an agent keeps a session of a number', () => {
  const id = sessionId('a')
  const at: Record<'claude' | 'codex' | 'cursor' | 'antigravity', { folders: string[]; file: string }> = {
    claude: { folders: ['.claude/projects', '.claude/projects/p'], file: `${id}.jsonl` },
    codex: { folders: ['.codex/sessions', '.codex/sessions/2026', '.codex/sessions/2026/12', '.codex/sessions/2026/12/01'], file: `rollout-2026-12-01T00-00-00-${id}.jsonl` },
    cursor: { folders: ['.cursor/chats', '.cursor/chats/w'], file: `${id}/meta.json` },
    antigravity: { folders: ['.gemini/antigravity-cli/brain'], file: `${id}/.system_generated/logs/transcript.jsonl` },
  }
  const HOSTS = Object.keys(at) as (keyof typeof at)[]
  const fileOf = (host: keyof typeof at, name = at[host].file) => `${HOME}/${at[host].folders[at[host].folders.length - 1]}/${name}`

  test.each(HOSTS)('%s: none when nothing has it, also before the agent was ever used', async (host) => {
    expect(await setup({}).history.isMissing(host, id)).toBe(true)
    expect(await setup({ [fileOf(host, at[host].file.replace(id, sessionId('b')))]: { content: '{}' } }).history.isMissing(host, id)).toBe(true)
  })

  test.each(HOSTS)('%s: it is there, though nothing in it can be read and its folder is gone', async (host) => {
    const { history, fs } = setup({ [fileOf(host)]: { content: 'cut off' } })
    await history.refresh()
    expect((await history.page({ folder: VAULT })).items).toEqual([])
    expect(await history.isMissing(host, id)).toBe(false)
    fs.stat = () => Promise.resolve(null)
    expect(await history.isMissing(host, id)).toBe(false)
  })

  test.each(HOSTS.flatMap((host) => at[host].folders.map((folder) => [host, folder] as const)))('%s: nobody can tell while ~/%s cannot be read', async (host, folder) => {
    const { history, fs } = setup({ [fileOf(host, at[host].file.replace(id, sessionId('b')))]: { content: '{}' } })
    const { listEntries } = fs
    fs.listEntries = (path) => (path === `${HOME}/${folder}` ? Promise.reject(new Error('EACCES')) : listEntries(path))
    expect(await history.isMissing(host, id)).toBe(false)
  })

  test('nobody can tell without a home folder, or of an agent whose sessions are not known', async () => {
    const { history, fs } = setup({})
    fs.homeDirectory = () => undefined
    expect(await history.isMissing('claude', id)).toBe(false)
    expect(await new AgentSessionHistory(memorySessionFs(HOME, {}).fs, new Map(), new SessionArchiveStore({})).isMissing('claude', id)).toBe(false)
  })

  test('a folder that cannot be read leaves the other sessions in the list', async () => {
    const { history, fs } = setup({ ...claudeFile('a', VAULT, 'Here', 1), [`${HOME}/.claude/projects/locked/${sessionId('b')}.jsonl`]: { content: '{}' } })
    const { listEntries } = fs
    fs.listEntries = (path) => (path.endsWith('/locked') ? Promise.reject(new Error('EACCES')) : listEntries(path))
    await history.refresh()
    expect(titles(await history.page({ folder: VAULT }))).toEqual(['Here'])
  })

  describe('its folder may be another one', () => {
    const NAMES = [
      ['claude', 'CLAUDE_CONFIG_DIR'], ['codex', 'CODEX_HOME'], ['cursor', 'CURSOR_CONFIG_DIR'], ['cursor', 'XDG_CONFIG_HOME'],
      ['antigravity', 'ANTIGRAVITY_GEMINI_DIR'], ['antigravity', 'ANTIGRAVITY_APP_DATA_DIR'], ['antigravity', 'GEMINI_HOME'],
    ] as const
    const before = { ...process.env }
    beforeEach(() => NAMES.forEach(([, name]) => delete process.env[name]))
    afterEach(() => NAMES.forEach(([, name]) => { if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name] }))

    test.each(NAMES)('%s: nobody can tell while %s is set, and the others are not touched by it', async (host, name) => {
      const { history } = setup({})
      process.env[name] = '/elsewhere'
      for (const each of HOSTS) expect(await history.isMissing(each, id)).toBe(each !== host)
      delete process.env[name]
      expect(await history.isMissing(host, id)).toBe(true)
    })
  })

  test.each([['cursor', `.cursor/acp-sessions/${id}/meta.json`], ['antigravity', `.gemini/antigravity-cli/conversations/${id}.db`]] as const)('%s: a chat that the list does not show is there', async (host, path) => {
    expect(await setup({ [`${HOME}/${path}`]: { content: '{}' } }).history.isMissing(host, id)).toBe(false)
  })

  test('Cursor: a chat of the pane is found by its number, and stays out of the list', async () => {
    const path = `${HOME}/.cursor/acp-sessions/${id}/meta.json`
    const { history } = setup({ [path]: { content: JSON.stringify({ schemaVersion: 1, cwd: VAULT, title: 'Prices' }), mtimeMs: 5 } })
    await history.refresh()
    expect((await history.page({ folder: VAULT })).items).toEqual([])
    const found = await history.unlisted('cursor', id)
    expect(found).toMatchObject({ host: 'cursor', id, path, cwd: VAULT, archived: false })
    expect(await history.canResume(found!)).toBe(true)
    expect(await history.unlisted('cursor', sessionId('b'))).toBeUndefined()
    expect(await history.unlisted('cursor', '../chats')).toBeUndefined()
    expect(await history.unlisted('claude', id)).toBeUndefined()
  })
})
