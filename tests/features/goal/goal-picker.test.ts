import { TFile, type App } from 'obsidian'
import { setGoalTitlePrefix } from '@/features/goal/GoalConfig'
import type { GoalNote } from '@/features/goal/GoalRepository'
import { GoalPickerModal } from '@/features/goal/ui/GoalPickerModal'

function goal(basename: string, name: string): GoalNote {
  const file = Object.assign(new TFile(), { path: `Goals/${basename}.md`, basename, extension: 'md' })
  return { file, name } as unknown as GoalNote
}

describe('GoalPickerModal', () => {
  afterEach(() => setGoalTitlePrefix(''))

  test('a name typed with the prefix as it would be saved finds the goal and offers no Create', () => {
    setGoalTitlePrefix('Ｇｏａｌ - ')
    const launch = goal('Goal - Launch', 'Launch')
    const picker = new GoalPickerModal({} as App, {
      displayTitle: 'Task',
      goals: [launch],
      currentGoalPath: null,
      onSubmit: jest.fn(),
      onCreate: jest.fn(),
    })
    const choices = picker.getSuggestions('Ｇｏａｌ - Launch')
    expect(choices).toEqual([{ kind: 'goal', goal: launch, current: false }])
  })

  test('a goal whose file name predates the prefix is still found by its literal name', () => {
    setGoalTitlePrefix('Goal - ')
    const old = goal('Goal - Old', 'Old')
    const legacy = goal('Ｇｏａｌ - Legacy', 'Ｇｏａｌ - Legacy')
    const picker = new GoalPickerModal({} as App, {
      displayTitle: 'Task',
      goals: [old, legacy],
      currentGoalPath: null,
      onSubmit: jest.fn(),
      onCreate: jest.fn(),
    })
    const choices = picker.getSuggestions('Ｇｏａｌ - Legacy')
    expect(choices).toEqual([{ kind: 'goal', goal: legacy, current: false }])
  })
})
