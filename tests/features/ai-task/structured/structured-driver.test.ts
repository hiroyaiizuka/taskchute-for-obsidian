import {
  ClaudeStructuredSession,
  STRUCTURED_COMMANDS,
  extractJsonReply,
  parseClaudeStructuredLine,
  type StructuredGateway,
} from '@/features/ai-task/structured/StructuredDriver'

function fakeGateway() {
  const written: string[] = []
  let stdout: (text: string) => void = () => {}
  let exit: (code: number | null, signal: string | null) => void = () => {}
  let killed = false
  const spawned: { args: string[] }[] = []
  const gateway: StructuredGateway = {
    getBaseEnv: () => ({ PATH: '/bin' }),
    spawnProcess: (request) => {
      spawned.push({ args: request.args })
      return {
        onStdout: (cb) => (stdout = cb),
        onStderr: () => {},
        onExit: (cb) => (exit = cb),
        kill: () => {
          killed = true
        },
        writeStdin: (data) => written.push(data),
      }
    },
  }
  return { gateway, written, spawned, out: (s: string) => stdout(s), exit: (c: number) => exit(c, null), killed: () => killed }
}

describe('structured driver (LEV-508 Step A)', () => {
  test('Claude Code in stream-json both ways; reply-only has no tools and no MCP', () => {
    const args = STRUCTURED_COMMANDS.claude.args({ readOnly: true, resumeSessionId: 'abc' })
    expect(args).toEqual([
      '-p', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json',
      '--tools', '', '--strict-mcp-config', '--resume', 'abc',
    ])
    expect(STRUCTURED_COMMANDS.codex.args({})).toEqual(['app-server'])
    expect(STRUCTURED_COMMANDS.antigravity.args({})).toEqual(['acp'])
    expect(STRUCTURED_COMMANDS.cursor.args({})).toEqual(['--disable-auto-update', 'acp'])
  })

  test('reads the session, text, tools and result', () => {
    expect(parseClaudeStructuredLine('{"type":"system","subtype":"init","session_id":"s1"}')).toEqual([{ kind: 'session', sessionId: 's1' }])
    expect(
      parseClaudeStructuredLine('{"type":"assistant","message":{"content":[{"type":"text","text":"hi"},{"type":"tool_use","name":"Write"}]}}'),
    ).toEqual([{ kind: 'text', text: 'hi' }, { kind: 'tool', name: 'Write' }])
    expect(parseClaudeStructuredLine('{"type":"result","subtype":"success","result":"ok","session_id":"s1"}')).toEqual([
      { kind: 'result', text: 'ok', isError: false, sessionId: 's1', structured: undefined },
    ])
    expect(parseClaudeStructuredLine('not json')).toEqual([])
  })

  test('a session sends a message and settles with its turn, then can be resumed', async () => {
    const fake = fakeGateway()
    const session = new ClaudeStructuredSession(fake.gateway, { binaryPath: 'claude' }, '/vault', {})
    const turn = session.send('hello')
    expect(JSON.parse(fake.written[0] ?? '')).toEqual({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'hello' }] } })
    fake.out('{"type":"system","subtype":"init","session_id":"s9"}\n{"type":"assistant","message":{"content":[{"type":"text","text":"Hi"}]}}\n')
    fake.out('{"type":"result","subtype":"success","result":"Hi","session_id":"s9"}\n')
    await expect(turn).resolves.toMatchObject({ text: 'Hi', isError: false, sessionId: 's9', tools: [] })
    session.close()
    expect(fake.killed()).toBe(true)
  })

  test('an exit in the middle of a turn rejects it', async () => {
    const fake = fakeGateway()
    const session = new ClaudeStructuredSession(fake.gateway, { binaryPath: 'claude' }, '/vault', {})
    const turn = session.send('x')
    fake.exit(1)
    await expect(turn).rejects.toThrow('Claude Code ended')
  })

  test('JSON replies: fences and leading words are taken off', () => {
    expect(extractJsonReply({ text: '```json\n{"a":1}\n```' })).toEqual({ a: 1 })
    expect(extractJsonReply({ text: 'Here: {"a":2}' })).toEqual({ a: 2 })
    expect(extractJsonReply({ text: 'x', structured: { b: 1 } })).toEqual({ b: 1 })
    expect(() => extractJsonReply({ text: 'none' })).toThrow()
  })
})
