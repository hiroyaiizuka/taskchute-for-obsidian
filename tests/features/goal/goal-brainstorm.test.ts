import { BRAINSTORM_ARGS, brainstormPrompt } from '@/features/goal/goalBrainstorm'

describe('goal brainstorm (LEV-433)', () => {
  test('runs in manual mode, so every write waits for an OK', () => {
    expect(BRAINSTORM_ARGS).toEqual(['--permission-mode', 'manual'])
  })

  test('the prompt reads the context, proposes child goals and limits what it writes', () => {
    const prompt = brainstormPrompt({
      goalName: '講座を出す',
      goalNotePath: '/v/Goals/講座を出す.md',
      goalsFolderPath: '/v/Goals',
      headings: { purpose: 'Purpose', successLine: 'Success line' },
    })
    expect(prompt).toContain('"講座を出す"')
    expect(prompt).toContain('Goal note: /v/Goals/講座を出す.md')
    expect(prompt).toContain('Goals folder: /v/Goals')
    expect(prompt).toContain('its parent goal, its child goals')
    expect(prompt).toContain('one at a time')
    expect(prompt).toContain('`parent_goal: "[[講座を出す]]"`')
    expect(prompt).toContain('"## Purpose" and "## Success line"')
    expect(prompt).toContain('You may write only this goal note and new child goal notes')
    expect(prompt).toContain('`due`')
  })
})
