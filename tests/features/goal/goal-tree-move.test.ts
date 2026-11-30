import { compareGoals } from '@/features/goal/GoalConfig'
import { buildGoalTree, type TreeGoalInput } from '@/features/goal/GoalTreeModel'
import { canDropGoal, planGoalMove } from '@/features/goal/GoalTreeMove'

const goal = (name: string, parent: string | null = null, order: number | null = null): TreeGoalInput => ({
  path: `Goals/${name}.md`,
  name,
  parentPath: parent ? `Goals/${parent}.md` : null,
  status: 'todo',
  due: null,
  order,
})
const path = (name: string) => `Goals/${name}.md`

// 講座 ─ 教材 ─ 台本
//      └ 集客
// 本
const tree = buildGoalTree({
  goals: [goal('講座', null, 1), goal('教材', '講座', 1), goal('台本', '教材'), goal('集客', '講座', 2), goal('本', null, 2)],
  projects: [],
  tasks: [],
  secondsByTask: new Map(),
})

describe('planGoalMove', () => {
  test('before / after: beside the target, under its parent', () => {
    expect(planGoalMove(tree, path('本'), path('集客'), 'before')).toEqual({
      parentPath: path('講座'),
      siblingPaths: [path('教材'), path('本'), path('集客')],
    })
    expect(planGoalMove(tree, path('教材'), path('集客'), 'after')).toEqual({
      parentPath: path('講座'),
      siblingPaths: [path('集客'), path('教材')],
    })
  })

  test('inside: the last child of the target', () => {
    expect(planGoalMove(tree, path('集客'), path('教材'), 'inside')).toEqual({
      parentPath: path('教材'),
      siblingPaths: [path('台本'), path('集客')],
    })
  })

  test('beside a top-level goal: to the top level', () => {
    expect(planGoalMove(tree, path('台本'), path('講座'), 'after')).toEqual({
      parentPath: null,
      siblingPaths: [path('講座'), path('台本'), path('本')],
    })
  })

  test('not onto itself or a goal below it', () => {
    expect(canDropGoal(tree, path('講座'), path('講座'))).toBe(false)
    expect(canDropGoal(tree, path('講座'), path('台本'))).toBe(false)
    expect(planGoalMove(tree, path('講座'), path('教材'), 'inside')).toBeNull()
    expect(canDropGoal(tree, path('台本'), path('講座'))).toBe(true)
  })
})

describe('compareGoals', () => {
  test('saved order first, then the rest by name', () => {
    const names = [
      { name: 'う', order: null },
      { name: 'あ', order: 2 },
      { name: 'い', order: null },
      { name: 'え', order: 1 },
    ]
      .sort(compareGoals)
      .map((item) => item.name)
    expect(names).toEqual(['え', 'あ', 'い', 'う'])
  })

  test('the tree draws siblings in that order', () => {
    expect(tree.map((node) => node.goal.name)).toEqual(['講座', '本'])
    expect(tree[0].children.map((node) => node.goal.name)).toEqual(['教材', '集客'])
  })
})
