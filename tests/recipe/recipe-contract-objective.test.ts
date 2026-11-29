import {
  buildRecipeDelegationPrompt,
  type RecipeContextSnapshot,
} from '@/features/recipe/services/RecipeDelegationContextBuilder'
import { buildGoalPathBlock } from '@/features/ai-task/services/AiTaskInitialPrompt'

const snapshot: RecipeContextSnapshot = {
  recipePath: 'TaskChute/Recipes/Publish.md',
  recipeVersion: 2,
  recipeContentHash: '0123456789abcdef',
  payload: {
    schemaVersion: 2,
    title: 'Publish',
    goal: 'A public URL exists',
    procedureChecklist: [{ id: 'step-1', text: 'Publish' }],
    qualityChecklist: [{ id: 'quality-1', text: 'Open the URL' }],
    constraints: ['Do not expose secrets'],
  },
}

const objective = {
  name: 'Get students',
  purpose: 'Fill the seats',
  successLine: '50 sign-ups',
  note: '/vault/Goals/Get students.md',
}

describe('LEV-430: the goal in the execution contract', () => {
  test('without a goal, the contract is exactly as before', () => {
    const prompt = buildRecipeDelegationPrompt('Do X.', snapshot)
    expect(prompt).not.toContain('objective')
    expect(prompt).not.toContain('6. ')
    expect(prompt).toBe(buildRecipeDelegationPrompt('Do X.', snapshot, null))
  })

  test('with a goal, the contract carries the objective and asks for progress toward its success line', () => {
    const prompt = buildRecipeDelegationPrompt('Do X.', snapshot, objective)
    expect(prompt).toContain(
      "6. The objective is the goal this task serves (not the recipe's definition of done). End your final report with how far this work moved toward the objective's success line.",
    )
    const json = JSON.parse(/```json\n([\s\S]*)\n```/.exec(prompt)![1]) as Record<string, unknown>
    expect(json.objective).toEqual(objective)
    // The recipe's own definition of done stays under `goal`.
    expect(json.goal).toBe('A public URL exists')
  })

  test('the recipe snapshot and its hash are untouched', () => {
    const before = JSON.stringify(snapshot)
    buildRecipeDelegationPrompt('Do X.', snapshot, objective)
    expect(JSON.stringify(snapshot)).toBe(before)
  })

  test('a task with a goal but no recipe is asked for the same report in the goal path', () => {
    const entries = [{ name: 'Get students', purpose: 'Fill the seats', successLine: '50 sign-ups' }]
    expect(buildGoalPathBlock(entries, { askForProgress: true })!.text).toContain(
      'When you finish, end your final report with how far this work moved toward the success line of "Get students".',
    )
    expect(buildGoalPathBlock(entries)!.text).not.toContain('When you finish')
  })
})
