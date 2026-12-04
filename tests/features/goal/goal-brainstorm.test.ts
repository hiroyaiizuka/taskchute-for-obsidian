import { BRAINSTORM_ARGS, advancePrompt, brainstormPrompt } from '@/features/goal/goalBrainstorm'
import { buildGoalPathBlock } from '@/features/ai-task/services/AiTaskInitialPrompt'

// LEV-433, plan C (prompts shaped like Addness's): the goal row's "AI ▾ → Advance / Brainstorm".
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

  test('"advance" decides the next step from the gap, splits it, writes as it goes, marks done and puts down tasks', () => {
    const prompt = advancePrompt(input)
    expect(prompt).toContain('Move the TaskChute goal "講座を出す" forward.')
    expect(prompt).toContain('Note: /v/Goals/講座を出す.md')
    expect(prompt).toContain('decide what to do next from the gap between the success line')
    expect(prompt).toContain('If the success line is vague, agree on it with me.')
    expect(prompt).toContain('split it into child goals and move those forward')
    expect(prompt).toContain('write it into the body of the goal note')
    expect(prompt).toContain('mark the goal done (`status: done`)')
    expect(prompt).toContain('TaskChute tasks linked to this goal. Ask me when to do them.')
  })

  test('"brainstorm" shows the gap, draws me out, lists missing child goals and writes them on my OK', () => {
    const prompt = brainstormPrompt(input)
    expect(prompt).toContain('Brainstorm the TaskChute goal "講座を出す" with me.')
    expect(prompt).toContain('show the gap between the success line and where things are now')
    expect(prompt).toContain('Put the open questions and options to me')
    expect(prompt).toContain('small enough to finish one at a time and each with a success line')
    expect(prompt).toContain('add only what is missing')
    expect(prompt).toContain('When I say OK, create the child goals')
    expect(prompt).not.toContain('first today')
  })

  test('both keep files safe, ask in the terminal, and say how to write goals and tasks', () => {
    for (const build of [advancePrompt, brainstormPrompt]) {
      const prompt = build(input)
      expect(prompt).toContain('Do not delete notes or files.')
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
