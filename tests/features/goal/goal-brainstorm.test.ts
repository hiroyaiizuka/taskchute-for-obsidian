import { BRAINSTORM_ARGS, advancePrompt, brainstormPrompt } from '@/features/goal/goalBrainstorm'
import { buildGoalPathBlock } from '@/features/ai-task/services/AiTaskInitialPrompt'

// LEV-433, plan C: the goal row's "AI ▾ → Advance / Brainstorm".
describe('goal sessions (LEV-433, plan C)', () => {
  const input = {
    goalName: '講座を出す',
    goalNotePath: '/v/Goals/講座を出す.md',
    goalsFolderPath: '/v/Goals',
    taskFolderPath: '/v/TaskChute/Tasks',
    headings: { purpose: 'Purpose', successLine: 'Success line' },
  }

  test('runs in manual mode, so every write waits for an OK', () => {
    expect(BRAINSTORM_ARGS).toEqual(['--permission-mode', 'manual'])
  })

  test('"advance" decides the next step, splits it, puts down tasks, logs with the date and asks before done', () => {
    const prompt = advancePrompt(input)
    expect(prompt).toContain('Move the TaskChute goal "講座を出す" forward.')
    expect(prompt).toContain('Note: /v/Goals/講座を出す.md')
    expect(prompt).toContain('decide what to do next')
    expect(prompt).toContain('split it into child goals')
    expect(prompt).toContain('TaskChute tasks linked to this goal. Ask me when to do them.')
    expect(prompt).toContain('with the date')
    expect(prompt).toContain('ask me whether to mark the goal done')
  })

  test('"brainstorm" asks one at a time, proposes child goals, then one thing to do first today', () => {
    const prompt = brainstormPrompt(input)
    expect(prompt).toContain('Brainstorm the TaskChute goal "講座を出す" with me.')
    expect(prompt).toContain('one at a time')
    expect(prompt).toContain('with a success line and a due date')
    expect(prompt).toContain('add only what is missing')
    expect(prompt).toContain('the one thing to do first today')
  })

  test('both keep other goals and files safe, ask in the terminal, and say how to write goals and tasks', () => {
    for (const build of [advancePrompt, brainstormPrompt]) {
      const prompt = build(input)
      expect(prompt).toContain('Do not rewrite the notes of other goals. Do not delete notes or files.')
      expect(prompt).toContain('here in this terminal')
      expect(prompt).toContain('one note in /v/Goals')
      expect(prompt).toContain('`parent_goal: "[[講座を出す]]"`')
      expect(prompt).toContain('"## Purpose" and "## Success line"')
      expect(prompt).toContain('one note in /v/TaskChute/Tasks')
      expect(prompt).toContain('`goal: "[[講座を出す]]"`')
      expect(prompt).toContain('target_date')
    }
  })

  test('the goal path comes first when given, and is left out when not', () => {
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
      expect(prompt.startsWith(goalPath ?? '')).toBe(true)
      expect(prompt).toContain('## 1. 事業を育てる')
      expect(prompt).toContain('Success line: 12 月に公開')
      expect(build(input)).not.toContain('# Goal path')
    }
  })
})
