import type { App } from 'obsidian'
import { applyTaskDate } from '@/features/goal/taskDate'
import { TaskEditModal, type TaskEditValue } from '@/features/goal/ui/TaskEditModal'

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve()
}

// beta.21 feedback ⑥: a task put on today can be taken off, from its ⋯ → "Edit".
describe('a task\'s day', () => {
  const today = '2026-12-06'
  const madeEarlier = new Date(2026, 11, 1).getTime()
  const madeToday = new Date(2026, 11, 6, 9).getTime()

  test('today, a day picked, or none', () => {
    const fm: Record<string, unknown> = {}
    applyTaskDate(fm, { kind: 'today' }, madeEarlier, today)
    expect(fm.target_date).toBe('2026-12-06')
    applyTaskDate(fm, { kind: 'date', date: '2026-12-20' }, madeEarlier, today)
    expect(fm.target_date).toBe('2026-12-20')
    applyTaskDate(fm, { kind: 'none' }, madeEarlier, today)
    expect(fm).not.toHaveProperty('target_date')
  })

  test('with no day, a task made today goes to tomorrow, or it would stay on today', () => {
    const fm: Record<string, unknown> = { target_date: today }
    applyTaskDate(fm, { kind: 'none' }, madeToday, today)
    expect(fm.target_date).toBe('2026-12-07')
  })
})

describe('TaskEditModal', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  const open = (initial: TaskEditValue) => {
    const onSubmit = jest.fn<Promise<void>, [TaskEditValue]>(async () => undefined)
    new TaskEditModal({ app: {} as App, taskName: '台本', initial, onSubmit }).open()
    const choice = (kind: string) => document.querySelector<HTMLButtonElement>(`.task-edit-date__choice--${kind}`)!
    const save = () => document.querySelector<HTMLButtonElement>('.modal-button-container .create')!.click()
    return { onSubmit, choice, save }
  }

  test('opens on what the task has, and saves the day and state chosen', async () => {
    const { onSubmit, choice, save } = open({ date: { kind: 'today' }, status: 'todo' })
    expect(choice('today').classList.contains('is-active')).toBe(true)
    expect(document.querySelector('.task-edit-date__input')!.classList.contains('hidden')).toBe(true)
    choice('none').click()
    document.querySelector<HTMLSelectElement>('.task-edit-status')!.value = 'done'
    save()
    await flush()
    expect(onSubmit).toHaveBeenCalledWith({ date: { kind: 'none' }, status: 'done' })
  })

  test('"Pick a date" needs a date', async () => {
    const { onSubmit, choice, save } = open({ date: { kind: 'none' }, status: 'in-progress' })
    choice('date').click()
    const input = document.querySelector<HTMLInputElement>('.task-edit-date__input')!
    expect(input.classList.contains('hidden')).toBe(false)
    save()
    await flush()
    expect(onSubmit).not.toHaveBeenCalled()
    input.value = '2026-12-20'
    save()
    await flush()
    expect(onSubmit).toHaveBeenCalledWith({ date: { kind: 'date', date: '2026-12-20' }, status: 'in-progress' })
  })

  test('the date field and the state have names, and the date field hides unless a day is picked', () => {
    open({ date: { kind: 'today' }, status: 'todo' })
    const input = document.querySelector<HTMLInputElement>('.task-edit-date__input')!
    expect(input.getAttribute('aria-label')).toBeTruthy()
    expect(document.querySelector('.task-edit-status')!.getAttribute('aria-label')).toBeTruthy()
    expect(input.classList.contains('hidden')).toBe(true)
  })
})
