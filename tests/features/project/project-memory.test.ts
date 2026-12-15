import { appendToAiSection, validateMemoryProposal } from '@/features/project/project-memory/ProjectMemoryStore'

describe('project memory (LEV-422)', () => {
  test('adds an AI section at the end, keeping what people wrote', () => {
    const human = '# Memory\n\n- We ship on Fridays\n'
    const out = appendToAiSection(human, ['Customers want dark mode'], 'Added by AI', '2026-12-15')
    expect(out.added).toBe(1)
    expect(out.content).toBe('# Memory\n\n- We ship on Fridays\n\n## Added by AI\n\n- Customers want dark mode (2026-12-15)\n')
  })

  test('appends under the existing AI section, before the next heading; skips lines already there', () => {
    const note = '# Memory\n\n## AI が書き足したこと\n\n- A (2026-12-01)\n\n## People\n\n- B\n'
    const out = appendToAiSection(note, ['A', 'C'], 'AI が書き足したこと', '2026-12-15')
    expect(out.added).toBe(1)
    expect(out.content).toBe('# Memory\n\n## AI が書き足したこと\n\n- A (2026-12-01)\n- C (2026-12-15)\n\n## People\n\n- B\n')
  })

  test('nothing new: the note stays as it was', () => {
    const note = '- same\n'
    expect(appendToAiSection(note, ['same'], 'Added by AI', 'x')).toEqual({ content: note, added: 0 })
  })

  test('a proposal is short single lines of text, or it is refused', () => {
    expect(validateMemoryProposal({ lines: [' a  b ', ''] })).toEqual({ lines: ['a b'] })
    expect(() => validateMemoryProposal({ lines: 'x' })).toThrow()
    expect(() => validateMemoryProposal({ lines: [1] })).toThrow()
    expect(() => validateMemoryProposal({ lines: ['x'.repeat(201)] })).toThrow()
    expect(() => validateMemoryProposal({ lines: ['# heading'] })).toThrow()
    expect(() => validateMemoryProposal({ lines: ['1', '2', '3', '4', '5', '6'] })).toThrow()
  })
})
