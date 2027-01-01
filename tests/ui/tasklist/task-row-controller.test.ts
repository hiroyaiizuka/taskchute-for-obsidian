import TaskRowController, { TaskRowControllerHost } from '@/ui/tasklist/TaskRowController'
import type { TaskInstance } from '@/types'

jest.mock('obsidian', () => {
  const actual = jest.requireActual('obsidian')
  return {
    ...actual,
    Notice: jest.fn(),
  }
})

describe('TaskRowController', () => {
  const attachCreateEl = (target: HTMLElement) => {
    const typed = target
    typed.createEl = (function (this: HTMLElement, tag: string, options: Record<string, unknown> = {}) {
      const el = document.createElement(tag)
      if (options.cls) {
        el.className = options.cls as string
      }
      if (options.text) {
        el.textContent = options.text as string
      }
      if (options.attr) {
        Object.entries(options.attr as Record<string, string>).forEach(([key, value]) => {
          el.setAttribute(key, value)
        })
      }
      attachCreateEl(el)
      this.appendChild(el)
      return el
    }) as unknown as HTMLElement['createEl']
  }

  const createHost = (overrides: Partial<TaskRowControllerHost> = {}): TaskRowControllerHost => ({
    tv: (_key, fallback) => fallback,
    startInstance: jest.fn(),
    stopInstance: jest.fn(),
    duplicateAndStartInstance: jest.fn(),
    showStartTimePopup: jest.fn(),
    showStopTimePopup: jest.fn(),
    showReminderSettingsModal: jest.fn(),
    calculateCrossDayDuration: (start: Date, stop: Date) => stop.getTime() - start.getTime(),
    app: {
      workspace: {
        openLinkText: jest.fn(),
      },
    },
    ...overrides,
  })

  const createInstance = (overrides: Partial<TaskInstance> = {}): TaskInstance => ({
    task: {
      name: 'Sample',
      path: 'Tasks/sample.md',
      isRoutine: false,
    },
    state: 'idle',
    slotKey: 'none',
    ...overrides,
  }) as TaskInstance

  beforeEach(() => {
    document.body.innerHTML = ''
    jest.clearAllMocks()
  })

  test('renderPlayStopButton respects future task guard', () => {
    const host = createHost()
    const controller = new TaskRowController(host)
    const container = document.createElement('div')
    attachCreateEl(container)
    const inst = createInstance({ state: 'idle' })

    controller.renderPlayStopButton(container, inst, true)
    const button = container.querySelector('button') as HTMLButtonElement
    expect(button).toBeTruthy()
    expect(button.disabled).toBe(true)
    button.click()
    expect(host.startInstance).not.toHaveBeenCalled()
  })

  test('renderPlayStopButton triggers start/stop/duplicate', () => {
    const host = createHost()
    const controller = new TaskRowController(host)
    const container = document.createElement('div')
    attachCreateEl(container)

    const idle = createInstance({ state: 'idle' })
    controller.renderPlayStopButton(container, idle, false)
    container.querySelector('button')?.click()
    expect(host.startInstance).toHaveBeenCalledWith(idle)

    container.innerHTML = ''
    controller.renderPlayStopButton(container, createInstance({ state: 'running' }), false)
    container.querySelector('button')?.click()
    expect(host.stopInstance).toHaveBeenCalled()

    container.innerHTML = ''
    controller.renderPlayStopButton(container, createInstance({ state: 'done' }), false)
    container.querySelector('button')?.click()
    expect(host.duplicateAndStartInstance).toHaveBeenCalled()
  })

  test('renderTaskName opens task path and handles failure', async () => {
    const openLinkText = jest.fn().mockRejectedValueOnce(new Error('fail')).mockResolvedValue(undefined)
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    const host = createHost({ app: { workspace: { openLinkText } } })
    const controller = new TaskRowController(host)
    const container = document.createElement('div')
    attachCreateEl(container)
    controller.renderTaskName(container, createInstance())
    const nameEl = container.querySelector('.task-name') as HTMLElement
    expect(nameEl).toBeTruthy()
    nameEl.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(openLinkText).toHaveBeenCalled()
    errorSpy.mockRestore()
  })

  test('renderTimeRangeDisplay marks editable spans and click triggers popup', () => {
    const host = createHost({ showStartTimePopup: jest.fn(), showStopTimePopup: jest.fn() })
    const controller = new TaskRowController(host)
    const container = document.createElement('div')
    attachCreateEl(container)
    const inst = createInstance({ startTime: new Date(2025, 9, 9, 8, 0, 0), stopTime: new Date(2025, 9, 9, 9, 0, 0) })

    controller.renderTimeRangeDisplay(container, inst)
    const startSpan = container.querySelector('.task-time-start') as HTMLElement
    expect(startSpan?.textContent).toContain('08:00')
    startSpan?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(host.showStartTimePopup).toHaveBeenCalledWith(inst, startSpan)

    const stopSpan = container.querySelector('.task-time-stop') as HTMLElement
    expect(stopSpan?.textContent).toContain('09:00')
    stopSpan?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(host.showStopTimePopup).toHaveBeenCalledWith(inst, stopSpan)
  })

  test('renderDurationDisplay renders timer for running tasks', () => {
    jest.useFakeTimers().setSystemTime(new Date('2025-10-09T08:05:15Z'))
    const host = createHost({ calculateCrossDayDuration: jest.fn(() => 3600000) })
    const controller = new TaskRowController(host)
    const container = document.createElement('div')
    attachCreateEl(container)
    const running = createInstance({ state: 'running', startTime: new Date('2025-10-09T08:00:00Z') })

    controller.renderDurationDisplay(container, running)
    const timer = container.querySelector('.task-timer-display') as HTMLElement
    expect(timer).toBeTruthy()
    controller.updateTimerDisplay(timer, running)
    expect(timer.textContent).toMatch(/00:05:1[45]/)
    expect(timer.getAttribute('title')).toBe('Elapsed time')
    jest.useRealTimers()
  })

  test('time range and duration expose explanatory tooltips', () => {
    const host = createHost()
    const controller = new TaskRowController(host)
    const container = document.createElement('div')
    attachCreateEl(container)
    const inst = createInstance({
      state: 'done',
      startTime: new Date(2025, 9, 9, 8, 0, 0),
      stopTime: new Date(2025, 9, 9, 9, 0, 0),
    })

    controller.renderTimeRangeDisplay(container, inst)
    controller.renderDurationDisplay(container, inst)

    expect(container.querySelector('.task-time-start')?.getAttribute('title')).toBe('Start time')
    expect(container.querySelector('.task-time-stop')?.getAttribute('title')).toBe('End time')
    expect(container.querySelector('.task-duration')?.getAttribute('title')).toBe('Duration')
  })

  test('cross-day duration tooltip keeps the cross-day hint', () => {
    const host = createHost()
    const controller = new TaskRowController(host)
    const container = document.createElement('div')
    attachCreateEl(container)
    const inst = createInstance({
      state: 'done',
      startTime: new Date(2025, 9, 9, 23, 0, 0),
      stopTime: new Date(2025, 9, 10, 1, 0, 0),
    })

    controller.renderDurationDisplay(container, inst)

    expect(container.querySelector('.task-duration')?.getAttribute('title')).toBe(
      'Duration (Cross-day task)',
    )
  })

  describe.each([true, false])('with estimates enabled: %s', (enabled) => {
    describe.each(['13:00', undefined])('with scheduled time %s', (scheduledTime) => {
      test.each(['idle', 'running', 'done'] as const)('shows the correct times for %s', (state) => {
        const host = createHost({ isEstimateEnabled: () => enabled })
        const inst = createInstance({
          state,
          startTime: state === 'idle' ? undefined : new Date(2026, 0, 1, 8, 15),
          stopTime: state === 'done' ? new Date(2026, 0, 1, 9, 30) : undefined,
        })
        inst.task.scheduledTime = scheduledTime
        const main = document.createElement('div')
        new TaskRowController(host).renderTimeRangeDisplay(main, inst)

        const start = main.querySelector<HTMLElement>('.task-time-start')!
        const stop = main.querySelector<HTMLElement>('.task-time-stop')!
        const scheduled = state === 'idle' && enabled && !!scheduledTime
        const placeholder = state === 'idle' && !scheduled
        expect(start.textContent).toBe(state !== 'idle' ? '08:15' : scheduled ? '13:00' : '--:--')
        expect(start.classList.contains('is-scheduled')).toBe(scheduled)
        expect(start.classList.contains('idle-placeholder')).toBe(placeholder)
        expect(start.title).toBe(scheduled ? 'Scheduled start time' : 'Start time')
        expect(main.querySelector('.time-hidden') !== null).toBe(placeholder)
        expect(stop.classList.contains('is-hidden')).toBe(state === 'idle')
        expect(stop.textContent).toBe(state === 'done' ? '09:30' : state === 'running' ? '--:--' : '')
        start.click()
        expect(host.showStartTimePopup).toHaveBeenCalledWith(inst, start)
      })
    })
  })
})
