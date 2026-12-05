import { isMissingPathError } from '@/utils/missingPath'

describe('isMissingPathError', () => {
  test.each([
    [Object.assign(new Error('boom'), { code: 'ENOENT' }), true],
    [new Error("ENOENT: no such file or directory, scandir '/vault/TaskChute/Logs/inbox'"), true],
    [new Error('EACCES: permission denied'), false],
    ['ENOENT', false],
    [null, false],
  ])('%p → %p', (error, expected) => {
    expect(isMissingPathError(error)).toBe(expected)
  })
})
