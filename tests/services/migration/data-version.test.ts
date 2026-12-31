import { dataVersionOf } from '@/services/migration/dataVersion'

describe('dataVersionOf', () => {
  it.each([
    [undefined, 0],
    [null, 0],
    [0, 0],
    [2, 2],
    ['1.0', 1],
    ['2', 2],
    [' 12.3.4 ', 12],
    ['', null],
    ['abc', null],
    ['1.x', null],
    [1.5, null],
    [-1, null],
    [true, null],
    [{}, null],
  ])('reads %p as %p', (value, expected) => {
    expect(dataVersionOf(value)).toBe(expected)
  })
})
