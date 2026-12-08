import {
  PROJECT_INSTRUCTIONS_LIMIT,
  composeAiTaskInitialPrompt,
} from '@/features/ai-task/services/AiTaskInitialPrompt'

describe('composeAiTaskInitialPrompt', () => {
  test('without project instructions the prompt is exactly the task prompt', () => {
    expect(composeAiTaskInitialPrompt({ projectInstructions: null, taskPrompt: 'Do X.\n\n# contract' })).toBe(
      'Do X.\n\n# contract',
    )
    expect(
      composeAiTaskInitialPrompt({
        projectInstructions: { projectName: 'Site', text: '   ' },
        taskPrompt: 'Do X.',
      }),
    ).toBe('Do X.')
  })

  test('puts the project instructions first, then the task prompt', () => {
    const prompt = composeAiTaskInitialPrompt({
      projectInstructions: { projectName: '講座サイト', text: '日本語で書く。' },
      taskPrompt: 'Do X.',
    })
    expect(prompt).toBe(
      [
        '# Project instructions',
        '',
        'Standing instructions for the project "講座サイト". Follow them throughout this task.',
        '',
        '日本語で書く。',
        '',
        '---',
        '',
        'Do X.',
      ].join('\n'),
    )
  })

  test('with no task prompt the instructions stand alone', () => {
    const prompt = composeAiTaskInitialPrompt({
      projectInstructions: { projectName: 'P', text: 'Rule.' },
      taskPrompt: '',
    })
    expect(prompt.endsWith('Rule.')).toBe(true)
  })

  test('cuts long instructions and names the note to read the rest from', () => {
    const text = 'あ'.repeat(PROJECT_INSTRUCTIONS_LIMIT + 10)
    const prompt = composeAiTaskInitialPrompt({
      projectInstructions: { projectName: 'P', text, notePath: '/vault/Projects/P の指示.md' },
      taskPrompt: 'Do X.',
    })
    expect(prompt).toContain('あ'.repeat(PROJECT_INSTRUCTIONS_LIMIT))
    expect(prompt).not.toContain('あ'.repeat(PROJECT_INSTRUCTIONS_LIMIT + 1))
    expect(prompt).toContain('Read the rest in: /vault/Projects/P の指示.md')
  })
})
