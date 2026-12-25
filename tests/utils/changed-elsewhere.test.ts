import { ChangedElsewhereError, guardFrontmatter, mergeEdit, settleEdit } from '@/utils/changedElsewhere'
import { editedRoutineSettings, type RoutineDialogValues } from '@/features/routine/utils/RoutineFrontmatterUtils'

describe('settleEdit', () => {
  test.each([
    ['edited here only', { shown: 'a', entered: 'b', now: 'a' }, 'b'],
    ['changed elsewhere only', { shown: 'a', entered: 'a', now: 'c' }, 'c'],
    ['the same change in both', { shown: 'a', entered: 'b', now: 'b' }, 'b'],
    ['removed elsewhere, not edited here', { shown: 'a', entered: 'a', now: undefined }, undefined],
    ['worded in another way by the screen, and not edited', { shown: 'a', entered: 'A', now: 'c', edited: false }, 'c'],
  ])('%s', (_name, value, expected) => {
    expect(settleEdit<string | undefined>(value)).toBe(expected)
  })

  test('changed in both: throws', () => {
    expect(() => settleEdit({ shown: ['a'], entered: ['b'], now: ['c'] })).toThrow(ChangedElsewhereError)
  })

  test('mergeEdit takes each field from the side that changed it', () => {
    expect(mergeEdit({ name: 'a', goal: 'a' }, { name: 'b', goal: 'a' }, { name: 'a', goal: 'c' })).toEqual({ name: 'b', goal: 'c' })
  })
})

describe('guardFrontmatter with the settings of a routine dialog', () => {
  const opened: RoutineDialogValues = { recurrence: ['daily', []], interval: '1', time: '09:00', start: '', end: '', enabled: true }
  const shown = { routine_type: 'daily', scheduled_time: '09:00', routine_enabled: true }

  test('keeps what changed elsewhere, also when the dialog wrote over it', () => {
    const now: Record<string, unknown> = { ...shown, routine_type: 'weekly', weekdays: [1], routine_end: '2026-12-31', target_date: '2026-12-26' }
    const keepOthers = guardFrontmatter(shown, now, editedRoutineSettings(opened, { ...opened, time: '10:00' }))
    // As the dialog writes all of its settings.
    Object.assign(now, { routine_type: 'daily', scheduled_time: '10:00' })
    delete now.weekdays
    delete now.routine_end
    delete now.target_date
    keepOthers()
    expect(now).toEqual({
      routine_type: 'weekly', weekdays: [1], scheduled_time: '10:00', routine_enabled: true,
      routine_end: '2026-12-31', target_date: '2026-12-26',
    })
  })

  test('a rule edited in both stops before anything is written', () => {
    const now = { ...shown, routine_type: 'weekly', weekdays: [1] }
    expect(() => guardFrontmatter(shown, now, editedRoutineSettings(opened, { ...opened, recurrence: ['monthly', []] }))).toThrow(ChangedElsewhereError)
    expect(now).toEqual({ ...shown, routine_type: 'weekly', weekdays: [1] })
  })
})
