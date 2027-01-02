import { decideFolderName, type FolderState } from '@/services/folderNames'

const absent: FolderState = { exists: false, filled: false }
const empty: FolderState = { exists: true, filled: false }
const filled: FolderState = { exists: true, filled: true }

function decide(states: { Task?: FolderState; Tasks?: FolderState }, remembered?: string) {
  return decideFolderName({
    singular: 'Task',
    plural: 'Tasks',
    remembered,
    stateOf: (name) => states[name as 'Task' | 'Tasks'] ?? absent,
  })
}

describe('decideFolderName: singular or plural', () => {
  test('neither exists: plural, not remembered until it is made', () => {
    expect(decide({})).toEqual({ name: 'Tasks', remember: false })
  })

  test('only plural exists: plural', () => {
    expect(decide({ Tasks: empty })).toEqual({ name: 'Tasks', remember: true })
  })

  test('only singular exists: singular, so nothing moves', () => {
    expect(decide({ Task: empty })).toEqual({ name: 'Task', remember: true })
  })

  test('both exist and neither has files: plural', () => {
    expect(decide({ Task: empty, Tasks: empty })).toEqual({ name: 'Tasks', remember: true })
  })

  test('both exist and both have files: holds without choosing either', () => {
    expect(decide({ Task: filled, Tasks: filled })).toEqual({ name: null, remember: false })
  })

  test('both exist but only singular has files: singular', () => {
    expect(decide({ Task: filled, Tasks: empty })).toEqual({ name: 'Task', remember: true })
  })

  test('a remembered name stays, even when the other spelling appears', () => {
    expect(decide({ Task: filled, Tasks: filled }, 'Task')).toEqual({ name: 'Task', remember: false })
  })

  test('a remembered name that is empty gives way to the other one with files', () => {
    expect(decide({ Task: filled, Tasks: empty }, 'Tasks')).toEqual({ name: 'Task', remember: true })
  })

  test('a remembered name that does not exist yet stays', () => {
    expect(decide({}, 'Task')).toEqual({ name: 'Task', remember: false })
  })

  test('an unknown remembered value is ignored', () => {
    expect(decide({ Task: empty }, 'Something')).toEqual({ name: 'Task', remember: true })
  })
})
