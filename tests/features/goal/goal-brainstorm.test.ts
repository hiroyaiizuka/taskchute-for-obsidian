import { BRAINSTORM_ARGS, brainstormPrompt } from '@/features/goal/goalBrainstorm'

describe('goal brainstorm (LEV-433)', () => {
  test('runs in manual mode, so every write waits for an OK', () => {
    expect(BRAINSTORM_ARGS).toEqual(['--permission-mode', 'manual'])
  })

  test('the prompt names the goal note as the only file it may write, and the headings to fill', () => {
    const prompt = brainstormPrompt({
      goalName: '講座を出す',
      goalNotePath: '/v/Goals/講座を出す.md',
      headings: { purpose: 'Purpose', successLine: 'Success line' },
    })
    expect(prompt).toContain('"講座を出す"')
    expect(prompt).toContain('Goal note: /v/Goals/講座を出す.md')
    expect(prompt).toContain('"## Purpose" and "## Success line"')
    expect(prompt).toContain('The only file you may write is the goal note above')
    expect(prompt).toContain('`due`')
  })
})
