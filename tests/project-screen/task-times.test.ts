import { checkTaskTimes } from '@/features/project/ui/TaskTimesModal'

test.each([
  ['09:00', '09:30', null],
  ['', '09:30', 'missing'],
  ['09:00', '', 'missing'],
  ['09:30', '09:30', 'order'],
  ['10:00', '09:30', 'order'],
  ['09:00', '15:01', 'future'],
])('from %s to %s at 15:00', (start, stop, error) => {
  expect(checkTaskTimes({ start, stop }, '15:00')).toBe(error)
})
