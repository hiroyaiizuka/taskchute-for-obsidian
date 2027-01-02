import type { App } from 'obsidian'
import { observeClearance } from '@/features/ai-task/ui/chat/composerClearance'

beforeAll(() => {
  window.ResizeObserver = class {
    observe = jest.fn()
    unobserve = jest.fn()
    disconnect = jest.fn()
  }
})

afterEach(() => document.body.empty())

const rect = (left: number, top: number, width: number, height: number): DOMRect =>
  ({ left, top, width, height, right: left + width, bottom: top + height } as DOMRect)

test('keeps at least 5px above the status bar at 5px, 3px, and 0px gaps without drifting on remeasure (LEV-854)', () => {
  const bar = document.body.createDiv({ cls: 'status-bar' })
  const parent = document.body.createDiv()
  const box = parent.createDiv({ cls: 'ai-chat__composer' })
  const onChange = jest.fn()
  const stop = observeClearance(box, {} as App, onChange)
  const clearance = () => parent.style.getPropertyValue('--ai-chat-clearance')

  // In a 600px-tall pane with CSS fallback 17px, the 68px composer rests at top = 515, bottom = 583.
  jest.spyOn(box, 'getBoundingClientRect').mockImplementation(() => {
    const pad = parseFloat(clearance()) || 17
    return rect(100, 600 - 68 - pad, 300, 68)
  })
  jest.spyOn(parent, 'getBoundingClientRect').mockImplementation(() => rect(100, 520, 300, 80))

  let barTop = 588
  jest.spyOn(bar, 'getBoundingClientRect').mockImplementation(() => rect(100, barTop, 300, 600 - barTop))

  // Exactly 5px gap (barTop 588 - resting bottom 583 = 5px): default 17px CSS gap suffices, no override needed.
  for (let i = 0; i < 4; i += 1) window.dispatchEvent(new Event('resize'))
  expect(clearance()).toBe('')
  expect(onChange).not.toHaveBeenCalled()

  // 3px gap (barTop 586 - resting bottom 583 = 3px): lifts by the missing 2px to 19px and stays stable.
  barTop = 586
  for (let i = 0; i < 4; i += 1) window.dispatchEvent(new Event('resize'))
  expect(clearance()).toBe('19px')
  expect(onChange).toHaveBeenCalledTimes(1)

  // 0px gap (barTop 583 - resting bottom 583 = 0px): lifts by 5px to 22px and stays stable across remeasures.
  barTop = 583
  for (let i = 0; i < 4; i += 1) window.dispatchEvent(new Event('resize'))
  expect(clearance()).toBe('22px')
  expect(onChange).toHaveBeenCalledTimes(2)

  stop()
  expect(clearance()).toBe('')
})
