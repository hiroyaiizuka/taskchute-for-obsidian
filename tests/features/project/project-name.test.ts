import { projectName } from '@/features/project/projectName'

// The goal tree showed "📁 Project - 講座" where the project board shows "講座" (12/5).
describe('projectName', () => {
  test('leaves the title prefix off the note name', () => {
    expect(projectName('Project - 講座', undefined, 'Project - ')).toBe('講座')
  })

  test('uses the title when there is one, also without the prefix', () => {
    expect(projectName('Project - a', { title: 'Project - 講座の準備' }, 'Project - ')).toBe('講座の準備')
    expect(projectName('a', { title: '  講座  ' }, 'Project - ')).toBe('講座')
  })

  test('keeps a name without the prefix, and every name when no prefix is set', () => {
    expect(projectName('講座', undefined, 'Project - ')).toBe('講座')
    expect(projectName('Project - 講座', undefined, '')).toBe('Project - 講座')
  })
})
