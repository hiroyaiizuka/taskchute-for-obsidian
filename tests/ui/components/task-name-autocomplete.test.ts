import { TFile, TFolder } from 'obsidian'
import { TaskNameAutocomplete } from '@/ui/components/TaskNameAutocomplete'

function createRect(top: number, bottom: number, left = 24, width = 340): DOMRect {
  return {
    top,
    bottom,
    left,
    right: left + width,
    width,
    height: bottom - top,
    x: left,
    y: top,
    toJSON: () => ({}),
  }
}

function createPluginStub(taskCount = 15) {
  const folder = Object.assign(Object.create(TFolder.prototype) as TFolder, {
    path: 'TaskChute/Task',
    name: 'Task',
    children: [] as TFile[],
  })
  folder.children = Array.from({ length: taskCount }, (_, i) => {
    const num = String(i + 1).padStart(2, '0')
    const file = Object.assign(Object.create(TFile.prototype) as TFile, {
      path: `TaskChute/Task/Task ${num}.md`,
      basename: `Task ${num}`,
      extension: 'md',
      stat: { mtime: 1000 + i * 100, ctime: 1000 + i * 100, size: 10 },
    })
    return file
  })

  return {
    app: {
      vault: {
        getAbstractFileByPath: (p: string) => (p === 'TaskChute/Task' ? folder : null),
        on: jest.fn(() => ({})),
        offref: jest.fn(),
      },
      metadataCache: {
        getFileCache: () => ({ frontmatter: { tags: ['task'] } }),
      },
    },
    pathManager: {
      getTaskFolderPath: () => 'TaskChute/Task',
      getProjectFolderPath: () => null,
    },
  } as unknown as ConstructorParameters<typeof TaskNameAutocomplete>[0]
}

describe('TaskNameAutocomplete popout scroll handling', () => {
  test('handleWindowScroll respects injected Node constructor', () => {
    const pluginStub = { app: {} } as unknown as ConstructorParameters<
      typeof TaskNameAutocomplete
    >[0]
    const inputEl = document.createElement('input')
    const containerEl = document.createElement('div')

    class PopoutNode {}
    const popoutWindow = {
      Node: PopoutNode as unknown as typeof Node,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      setTimeout: window.setTimeout.bind(window),
      clearTimeout: window.clearTimeout.bind(window),
    } as unknown as Window & typeof globalThis

    const autocomplete = new TaskNameAutocomplete(
      pluginStub,
      inputEl,
      containerEl,
      { doc: document, win: popoutWindow },
    )

    const hideSpy = jest.fn()
    ;(autocomplete as unknown as { hideSuggestions: () => void }).hideSuggestions = hideSpy

    const containsMock = jest.fn().mockReturnValue(true)
    ;(autocomplete as unknown as { suggestionsElement?: HTMLElement }).suggestionsElement = {
      contains: containsMock,
    } as unknown as HTMLElement

    const eventTarget = new PopoutNode() as unknown as Node
    const event = { target: eventTarget } as unknown as Event
    ;(autocomplete as unknown as { handleWindowScroll: (event: Event) => void }).handleWindowScroll(event)

    expect(containsMock).toHaveBeenCalledWith(eventTarget)
    expect(hideSpy).not.toHaveBeenCalled()
  })
})

describe('TaskNameAutocomplete iOS WKWebView & mobile keyboard positioning', () => {
  let originalInnerHeight: PropertyDescriptor | undefined
  let originalScrollY: PropertyDescriptor | undefined
  let originalClientHeight: PropertyDescriptor | undefined
  let originalVisualViewport: PropertyDescriptor | undefined

  beforeEach(() => {
    jest.useFakeTimers()
    originalInnerHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight')
    originalScrollY = Object.getOwnPropertyDescriptor(window, 'scrollY')
    originalClientHeight = Object.getOwnPropertyDescriptor(document.documentElement, 'clientHeight')
    originalVisualViewport = Object.getOwnPropertyDescriptor(window, 'visualViewport')
    document.body.innerHTML = ''
    document.body.className = 'is-mobile is-ios'
    document.body.style.removeProperty('--keyboard-height')
    document.body.style.removeProperty('--safe-area-inset-top')
    document.documentElement.style.removeProperty('--keyboard-height')
    document.documentElement.style.removeProperty('--safe-area-inset-top')
  })

  afterEach(() => {
    jest.useRealTimers()
    document.body.innerHTML = ''
    document.body.className = ''
    document.body.style.removeProperty('--keyboard-height')
    document.body.style.removeProperty('--safe-area-inset-top')
    document.documentElement.style.removeProperty('--keyboard-height')
    document.documentElement.style.removeProperty('--safe-area-inset-top')
    if (originalInnerHeight) Object.defineProperty(window, 'innerHeight', originalInnerHeight)
    if (originalScrollY) Object.defineProperty(window, 'scrollY', originalScrollY)
    if (originalClientHeight) Object.defineProperty(document.documentElement, 'clientHeight', originalClientHeight)
    if (originalVisualViewport) {
      Object.defineProperty(window, 'visualViewport', originalVisualViewport)
    } else {
      delete (window as unknown as Record<string, unknown>).visualViewport
    }
  })

  function setViewportMetrics(opts: {
    innerHeight: number
    clientHeight?: number
    scrollY?: number
    vvHeight: number
    vvOffsetTop?: number
    vvPageTop?: number
  }) {
    Object.defineProperty(window, 'innerHeight', { value: opts.innerHeight, configurable: true })
    Object.defineProperty(window, 'scrollY', { value: opts.scrollY ?? 0, configurable: true })
    Object.defineProperty(document.documentElement, 'clientHeight', {
      value: opts.clientHeight ?? opts.innerHeight,
      configurable: true,
    })
    const vv = {
      height: opts.vvHeight,
      offsetTop: opts.vvOffsetTop ?? 0,
      pageTop: opts.vvPageTop ?? (opts.vvOffsetTop ?? 0),
      width: 400,
      offsetLeft: 0,
      scale: 1,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    }
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true })
    return vv
  }

  function mountInput(rect: DOMRect) {
    const modalContainer = document.createElement('div')
    modalContainer.className = 'modal-container'
    const modal = document.createElement('div')
    modal.className = 'modal taskchute-name-modal'
    const group = document.createElement('div')
    const input = document.createElement('input')
    input.type = 'text'
    input.value = 'Task'
    input.getBoundingClientRect = () => rect
    group.appendChild(input)
    modal.appendChild(group)
    modalContainer.appendChild(modal)
    document.body.appendChild(modalContainer)
    return { modalContainer, modal, group, input }
  }

  test('does not double-count scrollY when iOS WKWebView reports visualViewport.offsetTop === pageTop === scrollY', () => {
    // Real iPad mini (A17 Pro) landscape iOS 26.2 measurement:
    // screen=744, scrollY=175, vv.height=316, vv.offsetTop=175, vv.pageTop=175
    setViewportMetrics({
      innerHeight: 569,
      clientHeight: 744,
      scrollY: 175,
      vvHeight: 316,
      vvOffsetTop: 175,
      vvPageTop: 175,
    })
    const { group, input } = mountInput(createRect(137.5, 179.5, 303.5, 526))
    const ac = new TaskNameAutocomplete(createPluginStub(), input, group, { doc: document, win: window })
    ac.initialize()

    input.dispatchEvent(new Event('focus'))
    const list = document.querySelector<HTMLElement>('.taskchute-autocomplete-suggestions')
    expect(list).not.toBeNull()

    // Keyboard top is 316 (NOT 175 + 316 = 491!). With 4px mobile edge margin:
    // bottomBound = 312, belowStart = 181.5 => available = 130.5px.
    expect(list!.style.getPropertyValue('--tc-task-name-space')).toBe('130.5px')
    ac.destroy()
  })

  test('clamps against --keyboard-height when Capacitor KeyboardResize.None leaves visualViewport.height unchanged', () => {
    setViewportMetrics({
      innerHeight: 874,
      clientHeight: 874,
      scrollY: 0,
      vvHeight: 874,
      vvOffsetTop: 0,
      vvPageTop: 0,
    })
    document.body.style.setProperty('--keyboard-height', '379px')

    const { group, input } = mountInput(createRect(197, 239, 29, 344))
    const ac = new TaskNameAutocomplete(createPluginStub(), input, group, { doc: document, win: window })
    ac.initialize()

    input.dispatchEvent(new Event('focus'))
    const list = document.querySelector<HTMLElement>('.taskchute-autocomplete-suggestions')
    expect(list).not.toBeNull()

    // 874 - 379 = 495; minus 4px mobile margin = 491; 491 - 241 = 250px
    expect(list!.style.getPropertyValue('--tc-task-name-space')).toBe('250px')
    ac.destroy()
  })

  test('uses the stricter bottom bound without double-subtracting when both visualViewport and --keyboard-height report keyboard', () => {
    // Real iPhone 16 Pro portrait measurement: screen=874, vv.height=539, --keyboard-height=379px (495 top)
    setViewportMetrics({
      innerHeight: 874,
      clientHeight: 874,
      scrollY: 0,
      vvHeight: 539,
      vvOffsetTop: 0,
      vvPageTop: 0,
    })
    document.body.style.setProperty('--keyboard-height', '379px')

    const { group, input } = mountInput(createRect(197, 239, 29, 344))
    const ac = new TaskNameAutocomplete(createPluginStub(), input, group, { doc: document, win: window })
    ac.initialize()

    input.dispatchEvent(new Event('focus'))
    const list = document.querySelector<HTMLElement>('.taskchute-autocomplete-suggestions')
    expect(list).not.toBeNull()

    // min(539, 874 - 379 = 495) = 495 (NOT 539 - 379 = 160); 495 - 4 - 241 = 250px
    expect(list!.style.getPropertyValue('--tc-task-name-space')).toBe('250px')
    ac.destroy()
  })

  test('re-clamps when --keyboard-height changes dynamically on document.body', async () => {
    setViewportMetrics({
      innerHeight: 844,
      clientHeight: 844,
      scrollY: 0,
      vvHeight: 844,
    })
    const { group, input } = mountInput(createRect(120, 160, 20, 350))
    const ac = new TaskNameAutocomplete(createPluginStub(), input, group, { doc: document, win: window })
    ac.initialize()

    input.dispatchEvent(new Event('focus'))
    const list = document.querySelector<HTMLElement>('.taskchute-autocomplete-suggestions')!
    expect(list.style.getPropertyValue('--tc-task-name-space')).toBe('678px')

    document.body.style.setProperty('--keyboard-height', '360px')
    // Flush MutationObserver microtask + RAF
    await Promise.resolve()
    jest.advanceTimersByTime(50)

    // 844 - 360 - 4 - 162 = 318px
    expect(list.style.getPropertyValue('--tc-task-name-space')).toBe('318px')
    ac.destroy()
  })

  test('keeps suggestions open during touch-scroll and closes automatically after touchend if input lost focus (no second blur needed)', () => {
    setViewportMetrics({ innerHeight: 844, vvHeight: 500 })
    const { group, input } = mountInput(createRect(120, 160, 20, 350))
    const ac = new TaskNameAutocomplete(createPluginStub(), input, group, { doc: document, win: window })
    ac.initialize()

    input.focus()
    const list = document.querySelector<HTMLElement>('.taskchute-autocomplete-suggestions')!
    expect(ac.isSuggestionsVisible()).toBe(true)

    // Path 1: input blurs while finger is touching the suggestion list
    list.dispatchEvent(new Event('touchstart'))
    input.blur()
    jest.advanceTimersByTime(250)
    expect(ac.isSuggestionsVisible()).toBe(true)

    // After touchend + 300ms release window, popup closes without any synthetic 2nd blur
    list.dispatchEvent(new Event('touchend'))
    jest.advanceTimersByTime(300)
    expect(ac.isSuggestionsVisible()).toBe(false)
    ac.destroy()
  })

  test('closes after touchend release timer when input blurs shortly after swiping (e.g. keyboard Done at 50ms)', () => {
    setViewportMetrics({ innerHeight: 844, vvHeight: 500 })
    const { group, input } = mountInput(createRect(120, 160, 20, 350))
    const ac = new TaskNameAutocomplete(createPluginStub(), input, group, { doc: document, win: window })
    ac.initialize()

    input.focus()
    const list = document.querySelector<HTMLElement>('.taskchute-autocomplete-suggestions')!
    expect(ac.isSuggestionsVisible()).toBe(true)

    // Path 2: touchstart -> touchend (300ms timer), then blur at 50ms (blurTimer fires at 250ms < 300ms)
    list.dispatchEvent(new Event('touchstart'))
    list.dispatchEvent(new Event('touchend'))
    jest.advanceTimersByTime(50)
    input.blur()

    // At 250ms (blurTimer), still guarded by touchReleaseTimer
    jest.advanceTimersByTime(200)
    expect(ac.isSuggestionsVisible()).toBe(true)

    // At 300ms (touchReleaseTimer), rechecks activeElement !== input and closes
    jest.advanceTimersByTime(60)
    expect(ac.isSuggestionsVisible()).toBe(false)
    ac.destroy()
  })

  test('closes immediately on outside tap or mousedown even while touch guard is active', () => {
    setViewportMetrics({ innerHeight: 844, vvHeight: 500 })
    const { modal, group, input } = mountInput(createRect(120, 160, 20, 350))
    const outsideButton = document.createElement('button')
    outsideButton.textContent = 'Advanced'
    modal.appendChild(outsideButton)

    const ac = new TaskNameAutocomplete(createPluginStub(), input, group, { doc: document, win: window })
    ac.initialize()

    input.focus()
    const list = document.querySelector<HTMLElement>('.taskchute-autocomplete-suggestions')!
    expect(ac.isSuggestionsVisible()).toBe(true)

    list.dispatchEvent(new Event('touchstart'))
    outsideButton.dispatchEvent(new Event('touchstart', { bubbles: true }))
    expect(ac.isSuggestionsVisible()).toBe(false)

    // Re-open and verify mousedown outside also dismisses immediately
    input.dispatchEvent(new Event('focus'))
    expect(ac.isSuggestionsVisible()).toBe(true)
    outsideButton.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    expect(ac.isSuggestionsVisible()).toBe(false)
    ac.destroy()
  })

  test('resets touch guard when showSuggestions re-renders while touching old list', () => {
    setViewportMetrics({ innerHeight: 844, vvHeight: 500 })
    const { group, input } = mountInput(createRect(120, 160, 20, 350))
    const ac = new TaskNameAutocomplete(createPluginStub(), input, group, { doc: document, win: window })
    ac.initialize()

    input.focus()
    const firstList = document.querySelector<HTMLElement>('.taskchute-autocomplete-suggestions')!
    // Path 3: touching old list when input re-renders suggestions (old list detaches without touchend)
    firstList.dispatchEvent(new Event('touchstart'))
    input.value = 'Task 1'
    input.dispatchEvent(new Event('input'))
    jest.advanceTimersByTime(120)

    const secondList = document.querySelector<HTMLElement>('.taskchute-autocomplete-suggestions')
    expect(secondList).not.toBeNull()
    expect(secondList).not.toBe(firstList)

    // Subsequent blur must NOT be permanently blocked by stale isTouchingSuggestions
    input.blur()
    jest.advanceTimersByTime(210)
    expect(ac.isSuggestionsVisible()).toBe(false)
    ac.destroy()
  })

  test('scrolls active item into view on ArrowDown/ArrowUp but not on mouseenter', () => {
    setViewportMetrics({ innerHeight: 844, vvHeight: 500 })
    const { group, input } = mountInput(createRect(120, 160, 20, 350))
    const ac = new TaskNameAutocomplete(createPluginStub(), input, group, { doc: document, win: window })
    ac.initialize()

    input.focus()
    const items = Array.from(
      document.querySelectorAll<HTMLElement>('.taskchute-autocomplete-suggestions .suggestion-item'),
    )
    const scrollSpies = items.map((item) => {
      const spy = jest.fn()
      item.scrollIntoView = spy
      return spy
    })

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    expect(scrollSpies[0]).toHaveBeenCalledWith({ block: 'nearest' })

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
    expect(scrollSpies[items.length - 1]).toHaveBeenCalledWith({ block: 'nearest' })

    scrollSpies.forEach((s) => s.mockClear())
    items[3].dispatchEvent(new MouseEvent('mouseenter'))
    expect(scrollSpies[3]).not.toHaveBeenCalled()
    ac.destroy()
  })

  test('flips above the input with modifier class when below space fits less than one row', () => {
    setViewportMetrics({ innerHeight: 500, vvHeight: 300 })
    const { group, input } = mountInput(createRect(240, 280, 20, 350))
    const ac = new TaskNameAutocomplete(createPluginStub(), input, group, { doc: document, win: window })
    ac.initialize()

    input.dispatchEvent(new Event('focus'))
    const list = document.querySelector<HTMLElement>('.taskchute-autocomplete-suggestions')!
    const lastRow = list.lastElementChild as HTMLElement
    lastRow.getBoundingClientRect = () => createRect(0, 36, 20, 350)

    ;(ac as unknown as { positionSuggestions: () => void }).positionSuggestions()

    expect(list.classList.contains('taskchute-autocomplete-suggestions--above')).toBe(true)
    // topBound = 4, aboveEnd = 238 => available = 234px
    expect(list.style.getPropertyValue('--tc-task-name-space')).toBe('234px')
    ac.destroy()
  })
})
