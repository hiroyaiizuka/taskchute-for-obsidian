import { TFile, type App } from 'obsidian'
import { DayForecastController, type DayForecastHost } from '@/features/estimate/DayForecastController'
import { openEstimateEditor } from '@/features/estimate/ui/EstimateEditor'
import TaskRowController, { type TaskRowControllerHost } from '@/ui/tasklist/TaskRowController'
import type { TaskInstance } from '@/types'

const tv: DayForecastHost['tv'] = (_key, fallback, vars) =>
  fallback.replace(/\{(\w+)\}/gu, (_m, name: string) => String(vars?.[name] ?? ''))

function inst(over: Partial<TaskInstance>, fm: Record<string, unknown> = {}, task: Partial<TaskInstance['task']> = {}): TaskInstance {
  return {
    instanceId: 'i', state: 'idle', slotKey: 'none', ...over,
    task: { file: null, path: 'a.md', name: 'a', frontmatter: fm, ...task },
  }
}

describe('the forecast line', () => {
  const now = new Date(2026, 11, 22, 23, 0)
  beforeEach(() => jest.useFakeTimers().setSystemTime(now))
  afterEach(() => jest.useRealTimers())

  function draw(tasks: TaskInstance[], over: Partial<DayForecastHost> = {}): HTMLElement {
    const bar = document.createElement('div')
    new DayForecastController({
      app: {} as App, tv, getCurrentDate: () => now, getBoardView: () => 'human',
      getDesiredEndTimes: () => undefined, getPastMinutes: () => Promise.resolve(null), renderTaskList: jest.fn(), registerDisposer: jest.fn(), ...over,
    }).render(bar, tasks)
    return bar
  }

  it('counts only the person\'s tasks, and says when the day ends tomorrow', () => {
    const bar = draw([
      inst({}, { estimatedMinutes: 140 }), inst({}),
      inst({}, { ai_task: true, estimatedMinutes: 300 }), inst({}, { ai_task: true }),
    ])
    expect(bar.querySelector('[data-testid="tc-forecast-end"]')?.textContent).toBe('01:20 (next day)')
    expect(bar.textContent).toContain('02:20 left')
    expect(bar.textContent).toContain('1 without estimate')
  })

  it('shows what runs past a wanted end after midnight', () => {
    const bar = draw([inst({}, { estimatedMinutes: 140 })], { getDesiredEndTimes: () => Array<string>(7).fill('25:00') })
    expect(bar.querySelector('[data-testid="tc-forecast-overflow"]')?.textContent).toBe('00:20 over')
  })

  it('stays past midnight until the wanted end of that day', () => {
    const over = { getCurrentDate: () => new Date(2026, 11, 22), getDesiredEndTimes: () => Array<string>(7).fill('25:00') }
    const task = inst({}, { estimatedMinutes: 90 }, { scheduledTime: '10:00' })
    jest.setSystemTime(new Date(2026, 11, 23, 0, 10))
    const bar = draw([task], over)
    expect(bar.querySelector('[data-testid="tc-forecast-end"]')?.textContent).toBe('01:40')
    expect(bar.querySelector('[data-testid="tc-forecast-overflow"]')?.textContent).toBe('00:40 over')
    jest.setSystemTime(new Date(2026, 11, 23, 1, 0))
    expect(draw([task], over).classList.contains('is-hidden')).toBe(true)
  })

  it.each([
    ['no estimate', [inst({})], {}],
    ['nothing left', [inst({ state: 'done', estimatedMinutes: 30 }, { estimatedMinutes: 30 })], {}],
    ['the AI board', [inst({}, { estimatedMinutes: 30 })], { getBoardView: () => 'ai' as const }],
    ['another day', [inst({}, { estimatedMinutes: 30 })], { getCurrentDate: () => new Date(2026, 11, 21) }],
  ])('is hidden with %s', (_name, tasks, over) => {
    expect(draw(tasks, over).classList.contains('is-hidden')).toBe(true)
  })
})

describe('clearing an estimate', () => {
  afterEach(() => document.body.replaceChildren())

  it.each([
    ['is all that marks the note as a task', {}, '', ['task']],
    ['is on a note with other tags', { tags: 'home' }, '', ['home', 'task']],
    ['is on a note tagged as a task', { tags: ['task'] }, '', ['task']],
    ['is on a note with #task in its text', {}, '#task', undefined],
  ])('keeps the note a task when it %s', async (_name, rest, content, tags) => {
    const file = Object.assign(new TFile(), { path: 'a.md' })
    const fm: Record<string, unknown> = { ...rest, estimatedMinutes: 30 }
    const app = {
      vault: { cachedRead: () => Promise.resolve(content), getAbstractFileByPath: () => file },
      fileManager: { processFrontMatter: (_file: TFile, write: (fm: Record<string, unknown>) => void) => Promise.resolve(write(fm)) },
    } as unknown as App
    const renderTaskList = jest.fn()
    const controller = new DayForecastController({
      app, tv, getCurrentDate: () => new Date(), getBoardView: () => 'human',
      getDesiredEndTimes: () => undefined, getPastMinutes: () => Promise.resolve(null), renderTaskList, registerDisposer: jest.fn(),
    })
    controller.edit(inst({}, fm, { file }), document.body.appendChild(document.createElement('span')))
    const input = document.querySelector<HTMLInputElement>('.tc-estimate-editor__input')!
    input.value = ''
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(renderTaskList).toHaveBeenCalled()
    expect(fm.estimatedMinutes).toBeUndefined()
    expect(fm.tags).toEqual(tags)
  })
})

describe('the estimate on a row', () => {
  const editEstimate = jest.fn()
  const rows = new TaskRowController({
    tv, editEstimate, calculateCrossDayDuration: (a: Date, b: Date) => b.getTime() - a.getTime(),
  } as unknown as TaskRowControllerHost)
  const draw = (row: TaskInstance) => {
    const main = document.createElement('div')
    rows.renderTimeRangeDisplay(main, row)
    rows.renderEstimate(main, row)
    rows.renderDurationDisplay(main, row)
    return main
  }
  const at = (h: number, m = 0) => new Date(2026, 11, 22, h, m)
  const finished = { state: 'done' as const, startTime: at(8, 31), stopTime: at(8, 52) }

  beforeEach(() => editEstimate.mockClear())

  it('is a dash that can be pressed when there is none', () => {
    const el = draw(inst({})).querySelector<HTMLElement>('.tc-estimate')!
    expect(el.textContent).toBe('—')
    el.click()
    expect(editEstimate).toHaveBeenCalledTimes(1)
  })

  it('shows the estimate a run was finished with beside its time, not editable', () => {
    const main = draw(inst({ ...finished, estimatedMinutes: 20 }, { estimatedMinutes: 45 }))
    expect(main.querySelector('.tc-estimate-cell')?.textContent).toBe('00:20→ 00:21')
    expect(main.querySelector('.tc-estimate')?.classList.contains('is-exceeded')).toBe(true)
    expect(main.querySelector('.task-duration')).toBeNull()
    // A narrow list draws the estimate alone, so its label says both.
    expect(main.querySelector('.tc-estimate')?.getAttribute('title')).toMatch(/00:20 → .*00:21$/)
    expect(main.querySelector('.tc-estimate')?.getAttribute('aria-label')).toMatch(/00:20 → .*00:21$/)
    main.querySelector<HTMLElement>('.tc-estimate')!.click()
    expect(editEstimate).not.toHaveBeenCalled()
  })

  it('leaves a run finished without an estimate as it was', () => {
    const main = draw(inst(finished, { estimatedMinutes: 45 }))
    expect(main.querySelector('.tc-estimate-cell')).toBeNull()
    expect(main.querySelector('.task-duration')?.textContent).toBe('00:21')
  })

  it('is not drawn on an AI task', () => {
    expect(draw(inst({}, { ai_task: true })).querySelector('.tc-estimate-cell')).toBeNull()
  })

  it.each([false, true])('hides the scheduled start until the task runs (AI task: %s)', (ai) => {
    const main = draw(inst({}, ai ? { ai_task: true } : {}, { scheduledTime: '13:00' }))
    expect(main.querySelector('.task-time-start')?.textContent).toBe('--:--')
    expect(main.querySelector('.task-time-range')?.classList.contains('time-hidden')).toBe(true)
  })
})

describe('the estimate box', () => {
  function open(value: string) {
    const anchor = document.body.appendChild(document.createElement('span'))
    const onSave = jest.fn()
    openEstimateEditor({ anchor, initial: null, minutesOnly: false, tv, pastMinutes: () => Promise.resolve(25), onSave })
    document.querySelector<HTMLInputElement>('.tc-estimate-editor__input')!.value = value
    return onSave
  }
  const isOpen = () => document.querySelector('.tc-estimate-editor') !== null
  afterEach(() => document.body.replaceChildren())

  it.each([['1h30', [90]], ['soon', []]])('closes on a press outside: %s', (value, saved) => {
    const onSave = open(value)
    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    expect(onSave.mock.calls.map(([minutes]) => minutes as number)).toEqual(saved)
    expect(isOpen()).toBe(false)
  })

  it.each([['15 min', 15], ['From past runs 00:25', 25], ['Clear', 0]])('a button saves at once: %s', async (name, minutes) => {
    const onSave = open('')
    await Promise.resolve()
    const button = Array.from(document.querySelectorAll('button')).find((each) => each.textContent === name)!
    button.click()
    expect(onSave.mock.calls.map(([saved]) => saved as number)).toEqual([minutes])
    expect(isOpen()).toBe(false)
  })

  it('holds the redraw until the press that closed it is over', async () => {
    const onSave = open('30')
    let released = false
    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    void (onSave.mock.calls[0] as [number, Promise<void>])[1].then(() => { released = true })
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(released).toBe(false)
    document.body.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(released).toBe(true)
  })

  it('closes with the view, and when another is opened', () => {
    const cleanups: Array<() => void> = []
    const now = new Date()
    const controller = new DayForecastController({
      app: {} as App, tv, getCurrentDate: () => now, getBoardView: () => 'human',
      getDesiredEndTimes: () => undefined, getPastMinutes: () => Promise.resolve(null), renderTaskList: jest.fn(),
      registerDisposer: (cleanup) => cleanups.push(cleanup),
    })
    controller.render(document.createElement('div'), [])
    const anchor = document.body.appendChild(document.createElement('span'))
    controller.edit(inst({}), anchor)
    controller.edit(inst({}), anchor)
    expect(document.querySelectorAll('.tc-estimate-editor')).toHaveLength(1)
    cleanups.forEach((cleanup) => cleanup())
    expect(isOpen()).toBe(false)
  })

  it('opens above a row at the bottom of the window', () => {
    const anchor = document.body.appendChild(document.createElement('span'))
    const top = window.innerHeight - 20
    anchor.getBoundingClientRect = () => ({ left: 10, top, bottom: top + 18 }) as DOMRect
    openEstimateEditor({ anchor, initial: null, minutesOnly: false, tv, pastMinutes: () => Promise.resolve(25), onSave: jest.fn() })
    const box = document.querySelector<HTMLElement>('.tc-estimate-editor')!
    expect(parseFloat(box.style.getPropertyValue('--tc-estimate-top'))).toBeLessThan(top)
  })

  it('leaves the Enter that confirms an IME conversion alone', () => {
    const onSave = open('1時間')
    document.querySelector('.tc-estimate-editor__input')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true }))
    expect(onSave).not.toHaveBeenCalled()
    expect(isOpen()).toBe(true)
  })

  it.each(['input', 'button'])('closes on Escape without saving: %s', (tag) => {
    const onSave = open('45')
    document.querySelector(`.tc-estimate-editor ${tag}`)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(onSave).not.toHaveBeenCalled()
    expect(isOpen()).toBe(false)
  })

  it('stays open on Enter when the text cannot be read', () => {
    const onSave = open('soon')
    document.querySelector('.tc-estimate-editor__input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    expect(onSave).not.toHaveBeenCalled()
    expect(isOpen()).toBe(true)
  })
})
