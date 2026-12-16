import { createContext, runInContext } from 'vm'

import { CODEX_MODES_SOURCE } from '@/features/ai-task/services/broker-source/CodexModesSource'
import { advanceCodexModes } from '@/features/ai-task/services/CodexTerminalReplay'

// The broker runs its own copy. Both copies must fold the same output alike.
const context = createContext({})
runInContext(CODEX_MODES_SOURCE, context)
const brokerAdvance = (context as unknown as { advanceCodexModes: typeof advanceCodexModes }).advanceCodexModes

describe('broker copy of advanceCodexModes', () => {
  test.each([
    ['', ''],
    ['', '\x1b[?1049h\x1b[?1003h\x1b[?1006h'],
    ['\x1b[?1049h', '\x1b[?1003h\x1b[?1049l'],
    ['\x1b[?1049h\x1b[?1003h', 'text\x1b[?1003l'],
    ['', '\x1b[?1049;1003;2004h\x1b[?1007l'],
    ['\x1b[?1049h', 'x\x1bc\x1b[?2004h'],
    ['', '\x1b[?1049h\x1b[?10'],
    ['\x1b[?10', '03h\x1b'],
    ['', '\x1b[?25h\x1b[?1h\x1b[?1000h\x1b[?1002h\x1b[?1004h'],
  ])('prefix %j with discarded %j', (prefix, discarded) => {
    expect(brokerAdvance(prefix, discarded)).toBe(advanceCodexModes(prefix, discarded))
  })

  test('the fragment has no coverage counters or imports', () => {
    expect(CODEX_MODES_SOURCE).not.toMatch(/cov_|require\(|import /)
  })
})
