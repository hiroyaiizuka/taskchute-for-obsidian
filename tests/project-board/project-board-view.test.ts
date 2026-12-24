import { WorkspaceLeaf, TFile } from 'obsidian'

import ProjectBoardView from '@/ui/project/ProjectBoardView'
import type { TaskChutePluginLike, ProjectBoardItem } from '@/types'
import type { ProjectBoardService } from '@/services/projects'
import { ProjectBoardStatus } from '@/types'

jest.mock('obsidian', () => {
  const actual = jest.requireActual('obsidian')
  class MockNotice {
    constructor(public message: string) {}
  }

  class MockMenu {
    static shown: Array<{ x: number; y: number }> = []
    addItem(): this {
      return this
    }
    showAtPosition(position: { x: number; y: number }): void {
      MockMenu.shown.push(position)
    }
    showAtMouseEvent(): void {
      MockMenu.shown.push({ x: -1, y: -1 })
    }
  }

  return {
    ...actual,
    Menu: MockMenu,
    Notice: jest.fn((message: string) => new MockNotice(message)),
    TFile: class MockTFile {
      path = ''
      basename = ''
      extension = 'md'
    },
  }
})

jest.mock('@/features/project/deleteProject', () => ({
  confirmAndDeleteProject: jest.fn(async () => true),
}))

describe('ProjectBoardView', () => {
  /** Private members of ProjectBoardView driven directly by these tests. */
  type MutableView = {
    items: ProjectBoardItem[]
    statusDefs: Array<{ id: ProjectBoardStatus; label: string }>
    render: () => void
  }
  type TimeoutWindow = Window & {
    setTimeout: jest.Mock<number, [TimerHandler, number?]>
    clearTimeout: jest.Mock<void, [number]>
  }

  const setActiveWindow = (win: Window): void => {
    ;(globalThis as typeof globalThis & { activeWindow: Window }).activeWindow = win
  }

  const createTimeoutWindow = (timeoutId: number): TimeoutWindow => (
    {
      setTimeout: jest.fn(() => timeoutId),
      clearTimeout: jest.fn(),
    } as unknown as TimeoutWindow
  )

  const flushMicrotasks = () => new Promise<void>((resolve) => {
    void Promise.resolve().then(() => resolve())
  })

  function createPluginStub(options: {
    items?: ProjectBoardItem[]
    createProjectResult?: ProjectBoardItem
    loadProjectItems?: () => ProjectBoardItem[]
  }) {
    const items = options.items ?? []

    const loadProjectItems = jest.fn(options.loadProjectItems ?? (() => items))
    const createProject = jest.fn(async () =>
      options.createProjectResult ?? items[0] ?? createItem('todo', 'New project'),
    )
    const updateProjectStatus = jest.fn(async () => {})
    const service = {
      loadProjectItems,
      createProject,
      updateProjectStatus,
    } as unknown as ProjectBoardService

    const plugin = {
      app: {
        vault: {
          getAbstractFileByPath: jest.fn(),
        },
        workspace: {
          splitActiveLeaf: jest.fn(() => ({ openFile: jest.fn(), setViewState: jest.fn() })),
          getLeaf: jest.fn(() => ({ setViewState: jest.fn(), openFile: jest.fn() })),
          setActiveLeaf: jest.fn(),
        },
        i18n: {
          translate: jest.fn((key: string) => key),
        },
      },
      settings: {
        projectsFolder: 'Projects',
      },
      pathManager: {
        getProjectFolderPath: () => 'Projects',
      },
    } as unknown as TaskChutePluginLike

    return { plugin, service }
  }

  function attachCreateEl(element: HTMLElement): void {
    const typed = element as HTMLElement & {
      createEl?: (tag: string, options?: Record<string, unknown>) => HTMLElement
      addClass?: (cls: string) => void
      empty?: () => void
    }
    typed.createEl = (function (this: HTMLElement, tag: string, options: Record<string, unknown> = {}) {
      const node = document.createElement(tag)
      if (options.cls) node.className = options.cls as string
      if (options.text) node.textContent = options.text as string
      if (options.attr) {
        Object.entries(options.attr as Record<string, string>).forEach(([key, value]) => {
          node.setAttribute(key, value)
        })
      }
      attachCreateEl(node)
      this.appendChild(node)
      return node
      // Cast to the property being assigned, not to HTMLElement['createEl']:
      // `typed.createEl` is the intersection of obsidian's generic overload and
      // the string-tag stub above, and only the intersection accepts both.
    }) as unknown as typeof typed.createEl
    typed.addClass = function (this: HTMLElement, cls: string) {
      this.classList.add(cls)
    }
    typed.empty = function (this: HTMLElement) {
      this.textContent = ''
    }
  }

  function createItem(status: ProjectBoardStatus, title: string): ProjectBoardItem {
    const file = new TFile()
    file.path = `Projects/${title}.md`
    file.basename = title
    return {
      file,
      path: file.path,
      basename: file.basename,
      title,
      displayTitle: title,
      status,
      order: null,
      frontmatter: {},
    }
  }

  function createView(options: {
    items?: ProjectBoardItem[]
    createProjectResult?: ProjectBoardItem
    loadProjectItems?: () => ProjectBoardItem[]
  }) {
    const { plugin, service } = createPluginStub(options)
    const leaf = { containerEl: document.createElement('div') } as unknown as WorkspaceLeaf
    const view = new ProjectBoardView(leaf, plugin, {
      boardService: service,
    })
    view.containerEl = document.createElement('div')
    attachCreateEl(view.containerEl)
    view.app = plugin.app
    return { view, plugin, service }
  }

  test('renders status columns and project cards', () => {
    const items = [
      createItem('todo', 'Alpha'),
      createItem('in-progress', 'Beta'),
      createItem('done', 'Gamma'),
    ]

    const { view } = createView({ items })
    const mutable = view as unknown as MutableView
    mutable.items = items
    mutable.statusDefs = [
      { id: 'todo', label: 'To Do' },
      { id: 'in-progress', label: 'In Progress' },
      { id: 'done', label: 'Done' },
    ]

    mutable.render()

    expect(view.containerEl.querySelectorAll('.project-board-column').length).toBe(3)
    expect(view.containerEl.querySelectorAll('.project-board-card').length).toBe(3)
  })

  test('a card shows only the name and a ⋯, not the goal it is linked to', () => {
    const linked = createItem('todo', 'Alpha')
    linked.frontmatter = { goal: '[[講座を開く]]' }
    const { view, plugin } = createView({ items: [linked] })
    const goal = new TFile()
    goal.path = 'Goals/講座を開く.md'
    goal.basename = '講座を開く'
    Object.assign(plugin.settings, { goalFeatureEnabled: true, goalsFolder: 'Goals' })
    ;(plugin.app as unknown as { metadataCache: unknown }).metadataCache = {
      getFirstLinkpathDest: () => goal,
    }
    const mutable = view as unknown as MutableView
    mutable.items = [linked]
    mutable.statusDefs = [{ id: 'todo', label: 'To Do' }]
    mutable.render()
    const card = view.containerEl.querySelector('.project-board-card')
    expect(card?.textContent).not.toContain('講座を開く')
    expect(card?.querySelector('.project-board-card__title')?.textContent).toBe('Alpha')
    expect(card?.querySelector('.project-board-card__menu')).not.toBeNull()
  })

  test('the card ⋯ is reachable by Tab and opens its menu on Enter or Space, not the note', () => {
    const items = [createItem('todo', 'Alpha')]
    const { view } = createView({ items })
    const mutable = view as unknown as MutableView
    mutable.items = items
    mutable.statusDefs = [{ id: 'todo', label: 'To Do' }]
    mutable.render()
    const open = jest.spyOn(view as unknown as { handleOpenProject: () => Promise<void> }, 'handleOpenProject')
    const menuButton = view.containerEl.querySelector<HTMLElement>('.project-board-card__menu')!
    expect(menuButton.getAttribute('tabindex')).toBe('0')
    const { Menu } = jest.requireMock('obsidian')
    Menu.shown.length = 0
    for (const key of ['Enter', ' ']) {
      const down = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
      menuButton.dispatchEvent(down)
      expect(down.defaultPrevented).toBe(true)
    }
    const up = new KeyboardEvent('keyup', { key: ' ', bubbles: true, cancelable: true })
    menuButton.dispatchEvent(up)
    expect(up.defaultPrevented).toBe(true)
    expect(Menu.shown).toHaveLength(2)
    expect(open).not.toHaveBeenCalled()
  })

  test('always shows all status columns without menu button', () => {
    const items = [createItem('todo', 'Alpha'), createItem('in-progress', 'Beta')]
    const { view } = createView({ items })
    const mutable = view as unknown as MutableView
    mutable.items = items
    mutable.statusDefs = [
      { id: 'todo', label: 'To Do' },
      { id: 'in-progress', label: 'In Progress' },
      { id: 'done', label: 'Done' },
    ]

    mutable.render()

    expect(view.containerEl.querySelectorAll('.project-board-column[data-status="todo"]').length).toBe(1)
    expect(view.containerEl.querySelectorAll('.project-board-column[data-status="in-progress"]').length).toBe(1)
    expect(view.containerEl.querySelectorAll('.project-board-column[data-status="done"]').length).toBe(1)
    expect(view.containerEl.querySelector('.project-board-button--menu')).toBeNull()
  })

  test('limits cards per column until load more is clicked', () => {
    const items = Array.from({ length: 12 }, (_, index) => createItem('todo', `Project ${index + 1}`))
    const { view } = createView({ items })
    const mutable = view as unknown as MutableView
    mutable.items = items
    mutable.statusDefs = [
      { id: 'todo', label: 'To Do' },
      { id: 'in-progress', label: 'In Progress' },
      { id: 'done', label: 'Done' },
    ]

    mutable.render()

    const todoColumn = view.containerEl.querySelector('.project-board-column[data-status="todo"]') as HTMLElement
    const renderedCards = todoColumn.querySelectorAll('.project-board-card')
    expect(renderedCards.length).toBe(10)

    const loadMore = todoColumn.querySelector('.project-board-column__load-more') as HTMLButtonElement
    expect(loadMore).not.toBeNull()

    loadMore.click()

    const cardsAfter = view.containerEl.querySelectorAll('.project-board-column[data-status="todo"] .project-board-card')
    expect(cardsAfter.length).toBe(12)
    expect(view.containerEl.querySelector('.project-board-column__load-more')).toBeNull()
  })

  test('reserves fixed-height body and scrollable card regions', () => {
    const items = Array.from({ length: 15 }, (_, index) => createItem('in-progress', `Project ${index + 1}`))
    const { view } = createView({ items })
    const mutable = view as unknown as MutableView
    mutable.items = items
    mutable.statusDefs = [
      { id: 'todo', label: 'To Do' },
      { id: 'in-progress', label: 'In Progress' },
      { id: 'done', label: 'Done' },
    ]

    mutable.render()

    const body = view.containerEl.querySelector('.project-board-view__body') as HTMLElement
    expect(body).not.toBeNull()
    expect(body?.getAttribute('data-layout')).toBe('fixed')

    const columns = Array.from(view.containerEl.querySelectorAll('.project-board-column__cards'))
    expect(columns.length).toBeGreaterThan(0)
    columns.forEach((list) => {
      expect(list.getAttribute('data-scroll-region')).toBe('cards')
    })
  })

  test('creates project in selected column without relying on metadata cache', async () => {
    const createdItem = createItem('in-progress', 'New project')
    const loadProjectItems = jest.fn(() => [createItem('todo', 'New project')])
    const { view, service } = createView({
      items: [],
      createProjectResult: createdItem,
      loadProjectItems,
    })
    const mutable = view as unknown as MutableView
    mutable.items = []
    mutable.statusDefs = [
      { id: 'todo', label: 'To Do' },
      { id: 'in-progress', label: 'In Progress' },
      { id: 'done', label: 'Done' },
    ]

    const scheduleMetadataRefresh = jest.fn()
    ;(view as unknown as { scheduleMetadataRefresh: jest.Mock }).scheduleMetadataRefresh = scheduleMetadataRefresh

    mutable.render()

    const addButton = view.containerEl.querySelector(
      '.project-board-column[data-status="in-progress"] > .taskchute-add-row',
    ) as HTMLButtonElement
    expect(addButton.textContent).toBe('Add project')
    addButton.click()

    // The create dialog asks for the name only; AI instructions are for the edit dialog.
    const overlay = document.querySelector('.modal-container') as HTMLElement
    const input = overlay.querySelector('.project-edit-title') as HTMLInputElement
    input.value = 'New project'
    expect(overlay.querySelector('.project-instructions-input')).toBeNull()

    ;(overlay.querySelector('.modal-button-container .create') as HTMLButtonElement).click()

    await flushMicrotasks()

    expect((service as unknown as { createProject: jest.Mock }).createProject).toHaveBeenCalledWith({
      title: 'New project',
      status: 'in-progress',
    })

    const inProgressCards = view.containerEl.querySelectorAll(
      '.project-board-column[data-status="in-progress"] .project-board-card',
    )
    const todoCards = view.containerEl.querySelectorAll(
      '.project-board-column[data-status="todo"] .project-board-card',
    )
    expect(inProgressCards.length).toBe(1)
    expect(inProgressCards[0].querySelector('.project-board-card__title')?.textContent).toBe('New project')
    expect(todoCards.length).toBe(0)
    expect(scheduleMetadataRefresh).toHaveBeenCalledWith(createdItem.path, 'in-progress')
  })

  test('clears metadata sync timeout on the same Window that created it', async () => {
    const originalActiveWindow = activeWindow
    const sourceWindow = createTimeoutWindow(789)
    const focusedWindow = createTimeoutWindow(456)
    const file = new TFile()
    file.path = 'Projects/Alpha.md'
    let cachedStatus: ProjectBoardStatus = 'todo'
    let changedHandler: ((changedFile: TFile) => void) | null = null
    const eventRef = { unload: jest.fn() }
    const metadataCache = {
      getCache: jest.fn(() => ({ frontmatter: { status: cachedStatus } })),
      on: jest.fn((_eventName: string, handler: (changedFile: TFile) => void) => {
        changedHandler = handler
        return eventRef
      }),
      offref: jest.fn(),
    }
    const { view, plugin } = createView({})
    ;(plugin.app as unknown as { metadataCache: typeof metadataCache }).metadataCache = metadataCache
    view.app = plugin.app

    try {
      setActiveWindow(sourceWindow)
      const waitPromise = (view as unknown as {
        waitForMetadataSync: (
          path: string,
          status: ProjectBoardStatus,
          timeout?: number,
        ) => Promise<void>
      }).waitForMetadataSync(file.path, 'done', 2000)

      expect(sourceWindow.setTimeout).toHaveBeenCalledWith(expect.any(Function), 2000)
      expect(changedHandler).not.toBeNull()

      cachedStatus = 'done'
      setActiveWindow(focusedWindow)
      ;(changedHandler as ((changedFile: TFile) => void) | null)?.(file)
      await waitPromise

      expect(metadataCache.offref).toHaveBeenCalledWith(eventRef)
      expect(sourceWindow.clearTimeout).toHaveBeenCalledWith(789)
      expect(focusedWindow.clearTimeout).not.toHaveBeenCalled()
    } finally {
      setActiveWindow(originalActiveWindow)
    }
  })

  describe('dragging a card', () => {
    type DragView = MutableView & {
      beginCardDrag: (event: PointerEvent, card: HTMLElement, path: string, byGrip: boolean) => void
      moveCardDrag: (event: PointerEvent) => void
      finishCardDrag: (event: PointerEvent, drop: boolean) => void
      cardDrag: unknown
      dropHint: unknown
    }
    const pointer = (x: number, y: number): PointerEvent =>
      ({ isPrimary: true, button: 0, pointerId: 1, clientX: x, clientY: y, preventDefault: jest.fn(), stopPropagation: jest.fn() }) as unknown as PointerEvent

    function setup(more: ProjectBoardItem[] = []) {
      const items = [createItem('todo', 'Alpha'), createItem('todo', 'Beta'), createItem('todo', 'Gamma'), ...more]
      const { view, service } = createView({ items })
      const mutable = view as unknown as DragView
      mutable.items = items
      mutable.statusDefs = [{ id: 'todo', label: 'To Do' }, { id: 'done', label: 'Done' }]
      mutable.render()
      document.body.appendChild(view.containerEl)
      const cards = Array.from(view.containerEl.querySelectorAll<HTMLElement>('.project-board-card'))
      view.containerEl.querySelector('.project-board-column__cards')!.getBoundingClientRect = () => ({ top: 0, bottom: 110 }) as DOMRect
      cards.forEach((card, index) => {
        card.getBoundingClientRect = () => ({ top: index * 40, bottom: index * 40 + 30, height: 30, left: 0, right: 200, width: 200 }) as DOMRect
      })
      return { view, mutable, service, cards }
    }

    afterEach(() => {
      document.body.innerHTML = ''
      ;(document as { elementFromPoint?: unknown }).elementFromPoint = undefined
    })

    test('dropping a card back onto itself leaves the order alone', () => {
      const { mutable, service, cards } = setup()
      document.elementFromPoint = jest.fn(() => cards[0])
      mutable.beginCardDrag(pointer(10, 10), cards[0], 'Projects/Alpha.md', true)
      mutable.moveCardDrag(pointer(10, 20))
      expect(mutable.dropHint).toBeNull()
      mutable.finishCardDrag(pointer(10, 20), true)
      expect(service.updateProjectStatus).not.toHaveBeenCalled()
    })

    test.each([
      ['on an empty column', '[data-status="done"] > .project-board-column__cards', 'done', 'empty', null],
      ['in the space under an empty column', '[data-status="done"]', 'done', 'empty', null],
      ['on the add button of an empty column', '[data-status="done"] > .taskchute-add-row', 'done', 'empty', null],
      ['in the space under the last card', '[data-status="todo"]', 'todo', 'after', 'Projects/Gamma.md'],
      ['on the add button under the last card', '[data-status="todo"] > .taskchute-add-row', 'todo', 'after', 'Projects/Gamma.md'],
    ] as const)('a card dropped %s lands in that column', async (_where, selector, status, position, anchorPath) => {
      const { view, mutable, service, cards } = setup()
      const under = view.containerEl.querySelector<HTMLElement>(`.project-board-column${selector}`)!
      const list = view.containerEl.querySelector<HTMLElement>(`[data-status="${status}"] > .project-board-column__cards`)!
      const move = jest.spyOn(view as unknown as { handleStatusChange: () => Promise<void> }, 'handleStatusChange')
        .mockResolvedValue(undefined)
      document.elementFromPoint = jest.fn(() => under)
      mutable.beginCardDrag(pointer(10, 10), cards[0], 'Projects/Alpha.md', true)
      mutable.moveCardDrag(pointer(10, 400))
      expect(list.classList.contains('project-board-column__cards--drop-target-empty')).toBe(position === 'empty')
      expect(cards[2].classList.contains('project-board-card--drop-after')).toBe(position === 'after')
      mutable.finishCardDrag(pointer(10, 400), true)
      expect(move).toHaveBeenCalledWith('Projects/Alpha.md', status, { status, position, anchorPath })
      expect(service.createProject).not.toHaveBeenCalled()
    })

    // Three cards in a list with room for one and a half: 100-160 on the screen, 58px more to scroll.
    test.each([
      ['Delta', 'on the add button', 0, '.taskchute-add-row', 175, { position: 'after', anchorPath: 'Projects/Gamma.md' }, 58],
      ['Beta', 'on the add button', 0, '.taskchute-add-row', 175, { position: 'after', anchorPath: 'Projects/Gamma.md' }, 58],
      ['Delta', 'on the heading', 40, '.project-board-column__header', 80, { position: 'before', anchorPath: 'Projects/Alpha.md' }, 0],
      ['Beta', 'on the heading', 40, '.project-board-column__header', 80, { position: 'before', anchorPath: 'Projects/Alpha.md' }, 0],
      ['Gamma', 'on the add button', 0, '.taskchute-add-row', 175, null, 58],
      ['Alpha', 'on the heading', 40, '.project-board-column__header', 80, null, 0],
    ] as const)('%s dropped %s of a column whose cards do not fit goes to that end', (name, _where, start, selector, y, lands, scrolled) => {
      const { view, mutable, cards } = setup([createItem('done', 'Delta')])
      const column = view.containerEl.querySelector<HTMLElement>('.project-board-column[data-status="todo"]')!
      const list = column.querySelector<HTMLElement>('.project-board-column__cards')!
      let scrollTop: number = start
      Object.defineProperties(list, {
        scrollTop: { get: () => scrollTop, set: (value: number) => { scrollTop = Math.max(0, Math.min(58, value)) } },
        scrollHeight: { value: 118 },
        clientHeight: { value: 60 },
      })
      list.getBoundingClientRect = () => ({ top: 100, bottom: 160, height: 60, left: 0, right: 200, width: 200 }) as DOMRect
      cards.slice(0, 3).forEach((card, index) => {
        card.getBoundingClientRect = () => {
          const top = 104 + index * 40 - scrollTop
          return { top, bottom: top + 30, height: 30, left: 0, right: 200, width: 200 } as DOMRect
        }
      })
      const frames: FrameRequestCallback[] = []
      const frame = jest.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => frames.push(callback))
      const move = jest.spyOn(view as unknown as { handleStatusChange: () => Promise<void> }, 'handleStatusChange')
        .mockResolvedValue(undefined)
      document.elementFromPoint = jest.fn(() => column.querySelector(`:scope > ${selector}`))
      const path = `Projects/${name}.md`
      mutable.beginCardDrag(pointer(10, 300), cards.find((card) => card.dataset.path === path)!, path, true)

      // The list stays at that end while the pointer rests there and the edge scroll runs.
      for (let step = 0; step < 3; step += 1) {
        mutable.moveCardDrag(pointer(10 + step, y))
        const marks = ['before', 'after'].flatMap((position) =>
          Array.from(view.containerEl.querySelectorAll<HTMLElement>(`.project-board-card--drop-${position}`), (card) => ({ position, anchorPath: card.dataset.path })))
        expect(marks).toEqual(lands ? [lands] : [])
        frames.splice(0).forEach((callback) => callback(0))
        expect(scrollTop).toBe(scrolled)
      }
      mutable.finishCardDrag(pointer(12, y), true)
      frame.mockRestore()
      expect(move.mock.calls).toEqual(lands ? [[path, 'todo', { status: 'todo', ...lands }]] : [])
    })

    /** The lists that make room for the drop mark, and at which end. */
    const roomIn = (lists: HTMLElement[]) => lists.flatMap((list) => ['first', 'last']
      .filter((end) => list.classList.contains(`project-board-column__cards--drop-${end}`))
      .map((end) => `${list.dataset.status} ${end}`))

    function dragDelta(more: ProjectBoardItem[] = []) {
      const { view, mutable, cards } = setup([createItem('done', 'Delta'), createItem('done', 'Echo'), ...more])
      jest.spyOn(view as unknown as { handleStatusChange: () => Promise<void> }, 'handleStatusChange').mockResolvedValue(undefined)
      const lists = Array.from(view.containerEl.querySelectorAll<HTMLElement>('.project-board-column__cards'))
      const find = (name: string) => cards.find((card) => card.dataset.path === `Projects/${name}.md`)!
      const over = (target: Element, low: boolean) => {
        document.elementFromPoint = jest.fn(() => target)
        const { top } = target.getBoundingClientRect()
        mutable.moveCardDrag(pointer(50, top + (low ? 25 : 5)))
      }
      mutable.beginCardDrag(pointer(10, 300), find('Delta'), 'Projects/Delta.md', true)
      return { view, mutable, lists, find, over }
    }

    test('the list makes room for the mark before its first card and after its last, not between two', () => {
      const { lists, find, over } = dragDelta()
      const seen = (['Alpha', 'Beta', 'Gamma', 'Echo'] as const).flatMap((name) => [false, true].map((low) => {
        over(find(name), low)
        return [name, low ? 'after' : 'before', ...roomIn(lists)]
      }))
      expect(seen).toEqual([
        ['Alpha', 'before', 'todo first'], ['Alpha', 'after'],
        ['Beta', 'before'], ['Beta', 'after'],
        ['Gamma', 'before'], ['Gamma', 'after', 'todo last'],
        ['Echo', 'before'], ['Echo', 'after', 'done last'],
      ])
    })

    test('"Load more" under the last card leaves room for the mark by itself', () => {
      const { lists, find, over } = dragDelta(Array.from({ length: 8 }, (_, i) => createItem('todo', `More ${i}`)))
      over(find('More 6'), true)
      expect(find('More 6').nextElementSibling?.classList.contains('project-board-column__load-more')).toBe(true)
      expect(find('More 6').classList.contains('project-board-card--drop-after')).toBe(true)
      expect(roomIn(lists)).toEqual([])
    })

    type Dragging = ReturnType<typeof dragDelta>
    test.each<[string, (drag: Dragging) => unknown]>([
      ['the card is let go', ({ mutable }) => mutable.finishCardDrag(pointer(50, 0), true)],
      ['the drag is cancelled', ({ mutable }) => mutable.finishCardDrag(pointer(50, 0), false)],
      ['the pointer is back over its own card', ({ over, find }) => over(find('Delta'), true)],
      ['the pointer is between two columns', ({ over, view }) => over(view.containerEl.querySelector('.project-board-columns')!, true)],
      ['the board is drawn again', ({ mutable }) => mutable.render()],
      ['the board is closed', ({ view }) => ProjectBoardView.prototype.onClose.call(view)],
    ])('no list keeps the room for the mark once %s', async (_when, end) => {
      for (const [name, low, room] of [['Alpha', false, 'todo first'], ['Gamma', true, 'todo last']] as const) {
        const drag = dragDelta()
        drag.over(drag.find(name), low)
        expect(roomIn(drag.lists)).toEqual([room])
        await end(drag)
        expect(roomIn([...drag.lists, ...Array.from(drag.view.containerEl.querySelectorAll<HTMLElement>('.project-board-column__cards'))])).toEqual([])
        drag.mutable.finishCardDrag(pointer(50, 0), false)
      }
    })

    test('a card let go between two columns stays where it was', () => {
      const { view, mutable, cards } = setup()
      const move = jest.spyOn(view as unknown as { handleStatusChange: () => Promise<void> }, 'handleStatusChange')
      document.elementFromPoint = jest.fn(() => view.containerEl.querySelector('.project-board-columns'))
      mutable.beginCardDrag(pointer(10, 10), cards[0], 'Projects/Alpha.md', true)
      mutable.moveCardDrag(pointer(10, 400))
      mutable.finishCardDrag(pointer(10, 400), true)
      expect(move).not.toHaveBeenCalled()
    })

    test('drawing the board again, or closing it, ends a drag without dropping', async () => {
      const { mutable, service, cards } = setup()
      document.elementFromPoint = jest.fn(() => cards[2])
      mutable.beginCardDrag(pointer(10, 10), cards[0], 'Projects/Alpha.md', true)
      mutable.moveCardDrag(pointer(10, 95))
      expect(mutable.dropHint).not.toBeNull()
      mutable.render()
      expect(mutable.cardDrag).toBeNull()
      expect(mutable.dropHint).toBeNull()
      document.dispatchEvent(Object.assign(new Event('pointerup'), { pointerId: 1 }))
      expect(service.updateProjectStatus).not.toHaveBeenCalled()

      const again = setup()
      document.elementFromPoint = jest.fn(() => again.cards[2])
      again.mutable.beginCardDrag(pointer(10, 10), again.cards[0], 'Projects/Alpha.md', true)
      again.mutable.moveCardDrag(pointer(10, 95))
      // The obsidian mock stubs onClose on the instance; run the view's own.
      await ProjectBoardView.prototype.onClose.call(again.view)
      expect(again.mutable.cardDrag).toBeNull()
      expect(again.service.updateProjectStatus).not.toHaveBeenCalled()
    })
  })

  describe('reloadItemsPreservingState', () => {
    type ReloadableView = {
      items: ProjectBoardItem[]
      optimisticItems: Map<string, { status: ProjectBoardStatus; order: number; updated: string; completed?: string }>
      reloadItemsPreservingState: () => boolean
    }

    function createItemWithOrder(
      status: ProjectBoardStatus,
      title: string,
      order: number | null,
    ): ProjectBoardItem {
      const file = new TFile()
      file.path = `Projects/${title}.md`
      file.basename = title
      return {
        file,
        path: file.path,
        basename: file.basename,
        title,
        displayTitle: title,
        status,
        order,
        frontmatter: { status, order },
      }
    }

    test('preserves optimistic order when status matches but order differs', () => {
      // Scenario: User drags project E before project D within same status column
      // - Initial state: items have order [1000, 2000, 3000, 4000, 5000] (A, B, C, D, E)
      // - User drags E to position before D
      // - optimisticItems stores new order for E (e.g., 3500)
      // - metadataCache hasn't updated yet, so loadProjectItems returns old order (5000)
      // - reloadItemsPreservingState should preserve the optimistic order (3500)

      const itemA = createItemWithOrder('in-progress', 'A', 1000)
      const itemB = createItemWithOrder('in-progress', 'B', 2000)
      const itemC = createItemWithOrder('in-progress', 'C', 3000)
      const itemD = createItemWithOrder('in-progress', 'D', 4000)
      const itemE = createItemWithOrder('in-progress', 'E', 5000)

      const initialItems = [itemA, itemB, itemC, itemD, itemE]

      // Service returns items with OLD order (metadataCache not yet updated)
      const loadProjectItems = jest.fn(() => [
        createItemWithOrder('in-progress', 'A', 1000),
        createItemWithOrder('in-progress', 'B', 2000),
        createItemWithOrder('in-progress', 'C', 3000),
        createItemWithOrder('in-progress', 'D', 4000),
        createItemWithOrder('in-progress', 'E', 5000), // Still old order
      ])

      const service = {
        loadProjectItems,
        createProject: jest.fn(),
        updateProjectStatus: jest.fn(),
      } as unknown as ProjectBoardService

      const plugin = {
        app: {
          vault: { getAbstractFileByPath: jest.fn() },
          workspace: {
            splitActiveLeaf: jest.fn(),
            getLeaf: jest.fn(),
            setActiveLeaf: jest.fn(),
          },
          i18n: { translate: jest.fn((key: string) => key) },
        },
        settings: { projectsFolder: 'Projects' },
        pathManager: { getProjectFolderPath: () => 'Projects' },
      } as unknown as TaskChutePluginLike

      const leaf = { containerEl: document.createElement('div') } as unknown as WorkspaceLeaf
      const view = new ProjectBoardView(leaf, plugin, { boardService: service }) as unknown as ReloadableView

      // Set initial items
      view.items = initialItems

      // Simulate optimistic update: E moved to order 3500 (between C and D)
      const newOrderForE = 3500
      view.optimisticItems.set(itemE.path, {
        status: 'in-progress', // Same status
        order: newOrderForE,
        updated: new Date().toISOString(),
      })

      // Call reloadItemsPreservingState
      view.reloadItemsPreservingState()

      // Find item E in the reloaded items
      const reloadedE = view.items.find((item) => item.title === 'E')

      // The order should be preserved from optimisticItems, not the old metadataCache value
      expect(reloadedE?.order).toBe(newOrderForE)
    })

    test('clears optimisticItems only when both status and order match', () => {
      // When metadataCache catches up (both status AND order match), optimisticItems should be cleared

      const itemE = createItemWithOrder('in-progress', 'E', 3500)

      // Service returns item with UPDATED order (metadataCache has caught up)
      const loadProjectItems = jest.fn(() => [createItemWithOrder('in-progress', 'E', 3500)])

      const service = {
        loadProjectItems,
        createProject: jest.fn(),
        updateProjectStatus: jest.fn(),
      } as unknown as ProjectBoardService

      const plugin = {
        app: {
          vault: { getAbstractFileByPath: jest.fn() },
          workspace: {
            splitActiveLeaf: jest.fn(),
            getLeaf: jest.fn(),
            setActiveLeaf: jest.fn(),
          },
          i18n: { translate: jest.fn((key: string) => key) },
        },
        settings: { projectsFolder: 'Projects' },
        pathManager: { getProjectFolderPath: () => 'Projects' },
      } as unknown as TaskChutePluginLike

      const leaf = { containerEl: document.createElement('div') } as unknown as WorkspaceLeaf
      const view = new ProjectBoardView(leaf, plugin, { boardService: service }) as unknown as ReloadableView

      view.items = [itemE]

      // Optimistic state matches what metadataCache will return
      view.optimisticItems.set(itemE.path, {
        status: 'in-progress',
        order: 3500,
        updated: new Date().toISOString(),
      })

      view.reloadItemsPreservingState()

      // optimisticItems should be cleared since metadataCache has caught up
      expect(view.optimisticItems.has(itemE.path)).toBe(false)
    })

    test('deleting a project keeps the pending move of another card', async () => {
      const itemA = createItemWithOrder('in-progress', 'A', 1000)
      const itemB = createItemWithOrder('in-progress', 'B', 2000)
      const itemE = createItemWithOrder('in-progress', 'E', 5000)

      // B is gone; E's metadata still has its old order.
      const loadProjectItems = jest.fn(() => [
        createItemWithOrder('in-progress', 'A', 1000),
        createItemWithOrder('in-progress', 'E', 5000),
      ])
      const service = {
        loadProjectItems,
        createProject: jest.fn(),
        updateProjectStatus: jest.fn(),
      } as unknown as ProjectBoardService
      const plugin = {
        app: {
          vault: { getAbstractFileByPath: jest.fn() },
          workspace: { splitActiveLeaf: jest.fn(), getLeaf: jest.fn(), setActiveLeaf: jest.fn() },
          i18n: { translate: jest.fn((key: string) => key) },
        },
        settings: { projectsFolder: 'Projects' },
        pathManager: { getProjectFolderPath: () => 'Projects' },
      } as unknown as TaskChutePluginLike

      const leaf = { containerEl: document.createElement('div') } as unknown as WorkspaceLeaf
      const view = new ProjectBoardView(leaf, plugin, { boardService: service }) as unknown as ReloadableView & {
        render: () => void
        handleDeleteProject: (item: ProjectBoardItem) => Promise<void>
      }
      view.render = jest.fn()
      view.items = [itemA, itemB, itemE]
      view.optimisticItems.set(itemE.path, { status: 'in-progress', order: 1500, updated: new Date().toISOString() })

      await view.handleDeleteProject(itemB)

      expect(view.items.map((item) => item.title)).toEqual(['A', 'E'])
      expect(view.items.find((item) => item.title === 'E')?.order).toBe(1500)
    })
  })
})
