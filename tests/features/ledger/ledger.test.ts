import { runAi } from '@/features/ledger/ConversationLedger'
import { validateReflection } from '@/features/ledger/registerLedger'
import { runLabel } from '@/features/command-center/navModel'

describe('conversation ledger (LEV-423)', () => {
  test('the AI of a run: its host, or the agent in a session terminal', () => {
    expect(runAi({ host: 'claude' })).toBe('claude')
    expect(runAi({ host: 'shell', agentHost: 'codex' })).toBe('codex')
    expect(runAi({ host: 'shell' })).toBeNull()
  })

  test('an agent session keeps the name it was started with', () => {
    expect(runLabel({ host: 'shell', agentHost: 'claude', terminalLabel: 'junk', taskName: 'Site' })).toBe('Site')
    expect(runLabel({ host: 'shell', terminalLabel: 'vim', taskName: 'Terminal' })).toBe('vim')
  })

  test('a reflection is one summary line and up to 3 memory lines', () => {
    expect(validateReflection({ summary: ' Did  X ', lines: ['a'] })).toEqual({ summary: 'Did X', lines: ['a'] })
    expect(() => validateReflection({ lines: [] })).toThrow()
    expect(() => validateReflection({ summary: 's', lines: ['1', '2', '3', '4'] })).toThrow()
    expect(() => validateReflection({ summary: 's', lines: ['# x'] })).toThrow()
  })
})
