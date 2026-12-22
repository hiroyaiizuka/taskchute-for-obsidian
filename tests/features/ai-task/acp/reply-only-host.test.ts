import { replyOnlyHost } from '@/features/ai-task/acp/replyOnlyHost'

test.each([
  [{ aiTaskDefaultHost: 'codex' }, 'codex'],
  [{ aiTaskDefaultHost: 'cursor' }, 'claude'],
  [{ aiTaskDefaultHost: 'cursor', aiTaskEnabledHosts: ['cursor', 'codex'] }, 'codex'],
  [{ aiTaskEnabledHosts: ['cursor', 'antigravity'] }, null],
])('what may change nothing goes to an AI that can be held to it: %j', (settings, host) => {
  expect(replyOnlyHost(settings)).toBe(host)
})
