import { AgentSessionHistory } from '@/features/ai-task/sessions/AgentSessionHistory'
import type { AgentSessionSource } from '@/features/ai-task/sessions/AgentSessionTypes'
import { claudeSessions } from '@/features/ai-task/sessions/claudeSessions'
import { createCodexSessions } from '@/features/ai-task/sessions/codexSessions'
import { SessionArchiveStore } from '@/features/ai-task/sessions/SessionArchiveStore'
import { jsonl, memorySessionFs } from './memorySessionFs'

const HOME = '/home/me'
const CLAUDE = `${HOME}/.claude/projects/-home-me-Vault/11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jsonl`
const CODEX = `${HOME}/.codex/sessions/2026/12/31/rollout-2026-12-31T10-00-00-22222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb.jsonl`

async function lastMode(source: AgentSessionSource, path: string, lines: object[]): Promise<string | undefined> {
  const { fs } = memorySessionFs(HOME, { [path]: { content: jsonl(...lines) } })
  const [file] = await source.listFiles(fs)
  return (await source.lastMode?.(fs, file))?.mode
}

describe('the last permission of a Claude Code session', () => {
  const said = (permissionMode?: string, more: object = {}) => ({
    type: 'user', cwd: '/v', origin: { kind: 'human' }, message: { role: 'user', content: 'Go on' }, ...(permissionMode && { permissionMode }), ...more,
  })
  const answer = { type: 'assistant', cwd: '/v', message: { role: 'assistant', content: [{ type: 'text', text: 'Done' }] } }
  const result = { type: 'user', cwd: '/v', message: { role: 'user', content: [{ type: 'tool_result', content: 'ok' }] } }
  const leftPlan = { type: 'attachment', attachment: { type: 'plan_mode_exit' } }

  test.each<[string, string | undefined, object[]]>([
    ['the newest message of the person', 'default', [said('auto'), answer, said('default'), answer, result]],
    ['each of the five', 'bypassPermissions', [said('bypassPermissions'), answer]],
    ['not of a helper agent', 'default', [said('default'), said('bypassPermissions', { isSidechain: true })]],
    ['not of the CLI, which can disagree', 'default', [said('default'), { type: 'permission-mode', permissionMode: 'auto' }]],
    ['a plan that goes on', 'plan', [leftPlan, said('plan'), answer]],
    ['a plan that was left: the new one is not written down', undefined, [said('default'), said('plan'), answer, leftPlan, answer]],
    ['a mark of leaving after another permission', 'default', [said('default'), leftPlan]],
    ['an older message does not speak for one without it', undefined, [said('default'), said()]],
    ['nothing of it', undefined, [answer]],
    ['words that only look like it', undefined, [{ ...answer, message: { role: 'assistant', content: [{ type: 'text', text: '"permissionMode":"auto"' }] } }]],
  ])('%s', async (_name, expected, lines) => {
    expect(await lastMode(claudeSessions, CLAUDE, lines)).toBe(expected)
  })
})

test('a message with a large picture is not passed by for an older one in a wider permission', async () => {
  const said = (permissionMode: string, content: string) => ({ type: 'user', cwd: '/v', origin: { kind: 'human' }, permissionMode, message: { role: 'user', content } })
  expect(await lastMode(claudeSessions, CLAUDE, [said('auto', 'Hello'), said('default', 'A'.repeat(9 * 1024 * 1024))])).toBe('default')
})

describe('the last permission of a Codex session', () => {
  const turn = (payload: object) => ({ type: 'turn_context', payload: { cwd: '/v', ...payload } })
  const workspace = { type: 'workspace-write', network_access: false }
  const managed = (...access: string[]) => ({
    type: 'managed', network: 'restricted', file_system: { type: 'restricted', entries: access.map((each) => ({ path: { type: 'path', path: '/v' }, access: each })) },
  })
  const asks = { approval_policy: 'on-request', approvals_reviewer: 'user' }

  test.each<[string, string | undefined, object]>([
    ['asks, and writes in the folder', 'workspace-write', { ...asks, sandbox_policy: workspace }],
    ['asks, and only reads', 'read-only', { ...asks, sandbox_policy: { type: 'read-only' } }],
    ['is reviewed', 'agent', { ...asks, approvals_reviewer: 'auto_review', sandbox_policy: workspace }],
    ['full access', 'agent-full-access', { approval_policy: 'never', approvals_reviewer: 'user', sandbox_policy: { type: 'danger-full-access' } }],
    ['a profile that writes', 'workspace-write', { ...asks, permission_profile: managed('read', 'write') }],
    ['a profile that only reads', 'read-only', { ...asks, permission_profile: managed('read') }],
    ['a profile without limits', 'agent-full-access', { approval_policy: 'never', permission_profile: { type: 'disabled' } }],
    ['two that disagree', undefined, { ...asks, sandbox_policy: { type: 'read-only' }, permission_profile: managed('write') }],
    ['who reviews is not said', undefined, { approval_policy: 'on-request', sandbox_policy: workspace }],
    ['never asks, in the folder', undefined, { approval_policy: 'never', approvals_reviewer: 'user', sandbox_policy: workspace }],
    ['asks, without limits', undefined, { ...asks, sandbox_policy: { type: 'danger-full-access' } }],
    ['of another kind', undefined, { ...asks, permission_profile: { type: 'external' } }],
    ['nothing of it', undefined, {}],
  ])('%s', async (_name, expected, payload) => {
    const before = turn({ approval_policy: 'never', sandbox_policy: { type: 'danger-full-access' } })
    expect(await lastMode(createCodexSessions(), CODEX, [before, turn(payload)])).toBe(expected)
  })
})

test('it comes with the record, and alone', async () => {
  const line = { type: 'user', cwd: '/v', uuid: 'a', parentUuid: null, timestamp: '1970-01-01T00:00:05.000Z', permissionMode: 'default', message: { role: 'user', content: 'Hello' } }
  const { fs } = memorySessionFs(HOME, { [CLAUDE]: { content: jsonl(line) } })
  const store = { loadLocalStorage: () => null, saveLocalStorage: () => undefined }
  const history = new AgentSessionHistory(fs, new Map([['claude' as const, claudeSessions]]), new SessionArchiveStore(store))
  const session = { host: 'claude' as const, id: '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa', path: CLAUDE, cwd: '/v' }
  expect(await history.recordOf(session)).toMatchObject({ last: { mode: 'default', at: 5000 } })
  expect(await history.modeOf(session)).toEqual({ mode: 'default', at: 5000 })
  expect(await history.modeOf({ ...session, path: '/none.jsonl' })).toBeUndefined()
})
