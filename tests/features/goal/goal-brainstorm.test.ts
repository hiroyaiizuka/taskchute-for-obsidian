import { BRAINSTORM_ARGS, advancePrompt, brainstormPrompt } from '@/features/goal/goalBrainstorm'
import { buildGoalPathBlock } from '@/features/ai-task/services/AiTaskInitialPrompt'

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

  const input = {
    goalName: '講座を出す',
    goalNotePath: '/v/Goals/講座を出す.md',
    goalsFolderPath: '/v/Goals',
    headings: { purpose: 'Purpose', successLine: 'Success line' },
  }

  test('"advance" proposes one next step, does it together and writes it back into the goal note', () => {
    const prompt = advancePrompt(input)
    expect(prompt).toContain('Move the goal "講座を出す" one step forward')
    expect(prompt).toContain('Goal note: /v/Goals/講座を出す.md')
    expect(prompt).toContain('one next step')
    expect(prompt).toContain('start once I say OK')
    expect(prompt).toContain('"## Progress with AI"')
    expect(prompt).toContain('the next step')
    expect(prompt).toContain('wait for my OK')
    expect(prompt).toContain('`due`')
  })

  test('both prompts end with the goal path when it is given, and leave it out when not', () => {
    const goalPath = buildGoalPathBlock(
      [
        { name: '事業を育てる', purpose: '続ける', successLine: '月 10 件', notePath: '/v/Goals/事業を育てる.md' },
        { name: '講座を出す', purpose: '教える', successLine: '12 月に公開', notePath: '/v/Goals/講座を出す.md' },
      ],
      { subject: 'goal' },
    )?.text
    expect(goalPath).toContain('The goal we work on is the last one below')
    for (const build of [advancePrompt, brainstormPrompt]) {
      const prompt = build({ ...input, goalPath })
      expect(prompt.endsWith(goalPath ?? '')).toBe(true)
      expect(prompt).toContain('## 1. 事業を育てる')
      expect(prompt).toContain('Success line: 12 月に公開')
      expect(build(input)).not.toContain('# Goal path')
    }
  })
})
