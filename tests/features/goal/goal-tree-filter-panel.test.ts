import { renderFilterControl } from '@/features/goal/ui/GoalTreeFilterBar'
import type { GoalTreeFilter } from '@/features/goal/GoalTreeFilter'

const filter: GoalTreeFilter = { states: [], due: [], kind: [] }

function rect(left: number, right: number): DOMRect {
  return { left, right, top: 0, bottom: 0, width: right - left, height: 0, x: left, y: 0, toJSON: () => ({}) }
}

describe('goal tree filter panel on a narrow screen', () => {
  // Where the panel hangs before it is moved; the test moves the icon by changing it.
  let panelRect = rect(-40, 300)
  let observed: { callback: () => void; disconnect: jest.Mock } | null = null

  beforeEach(() => {
    panelRect = rect(-40, 300)
    observed = null
    jest.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      callback(0)
      return 0
    })
    jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (!this.classList.contains('goal-tree-filter__panel')) return rect(0, window.innerWidth)
      // A move already made by `right` shifts the panel; placing again starts from no move.
      const shift = parseFloat(this.style.right) || 0
      return rect(panelRect.left - shift, panelRect.right - shift)
    })
    ;(window as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      disconnect = jest.fn()
      constructor(callback: () => void) {
        observed = { callback, disconnect: this.disconnect }
      }
      observe(): void {}
    }
  })

  afterEach(() => {
    document.body.empty()
    delete (window as unknown as { ResizeObserver?: unknown }).ResizeObserver
    jest.restoreAllMocks()
  })

  function open(): HTMLElement {
    const parent = document.body.createDiv()
    renderFilterControl(parent, { filter, hiddenCount: 0, open: true, onChange: () => {}, onOpen: () => {} })
    return parent.querySelector<HTMLElement>('.goal-tree-filter__panel')!
  }

  it('moves right until it is on the screen', () => {
    expect(open().style.right).toBe('-48px')
  })

  it('is placed again from scratch when the icon moves after it opens', () => {
    const panel = open()
    // The buttons after the icon are drawn, and the icon moves 100px further left.
    panelRect = rect(-140, 200)
    observed!.callback()
    expect(panel.style.right).toBe('-148px')
  })

  it('stops watching once the panel is gone', () => {
    const panel = open()
    panel.remove()
    observed!.callback()
    expect(observed!.disconnect).toHaveBeenCalled()
  })
})
