import { buildGoalPathBlock } from '@/features/ai-task/services/AiTaskInitialPrompt'
import { setObsidianLanguage } from '@tests/utils/locale'

// The goal path at the head of an AI prompt is in the user's language.
describe('goal path language', () => {
  const entries = [
    { name: '事業を育てる', purpose: '続ける', successLine: '月 10 件', notePath: '/v/Goals/事業を育てる.md' },
  ]

  afterEach(() => setObsidianLanguage('en'))

  test('Japanese for a Japanese Obsidian', () => {
    setObsidianLanguage('ja')
    const text = buildGoalPathBlock(entries, { askForProgress: true })?.text ?? ''
    expect(text.startsWith('# ゴールの道筋')).toBe(true)
    expect(text).toContain('目的：続ける')
    expect(text).toContain('達成ライン：月 10 件')
    expect(text).toContain('ノート：/v/Goals/事業を育てる.md')
    expect(text).toContain('「事業を育てる」の達成ラインにどこまで近づいたか')
    expect(text).not.toContain('Goal path')
  })

  test('English otherwise', () => {
    setObsidianLanguage('en')
    const text = buildGoalPathBlock(entries, { subject: 'goal' })?.text ?? ''
    expect(text.startsWith('# Goal path')).toBe(true)
    expect(text).toContain('The goal we work on is the last one below')
    expect(text).toContain('Purpose: 続ける')
    expect(text).toContain('Success line: 月 10 件')
  })
})
