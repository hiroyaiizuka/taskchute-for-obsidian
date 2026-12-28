import type { App, WorkspaceLeaf } from 'obsidian'
import { ChatView, type ChatViewHost, type OnlyBot } from '@/features/ai-task/ui/chat/ChatView'
import { ChatPane, fakeTerminalScreen, settle } from './chatPane'
import { closeMenu, forgetElements, itemsOfMenu, resized } from '../chatTabs/fakeObsidian'

jest.mock('obsidian', () =>
  jest
    .requireActual<typeof import('../chatTabs/fakeObsidian')>('../chatTabs/fakeObsidian')
    .fakeObsidian(jest.requireActual<Record<string, unknown>>('../../../../__mocks__/obsidian.js')),
)
jest.mock('@/features/ai-task/ui/TerminalViewAdapter', () =>
  jest.requireActual<typeof import('./chatPane')>('./chatPane').fakeTerminalScreen(),
)

const LIST_WIDTH_KEY = 'taskchute-plus.ai-chat-list-width.v1'
const LIST_CLOSED_KEY = 'taskchute-plus.ai-chat-list-closed.v1'
const BOT_KEYS = [
  'taskchute-plus.bot-widths.v1',
  'taskchute-plus.bot-list-closed.v1',
  'taskchute-plus.bot-side-closed.v1',
] as const

interface MountedView {
  view: ChatView
  pane: ChatPane
  storage: Map<string, unknown>
  setWidth(px: number): void
  remount(widthPx?: number): Promise<void>
  close(): Promise<void>
}

async function mountRightChat(
  initialWidth = 760,
  initialStorage?: Record<string, unknown>,
  onlyBot?: OnlyBot,
): Promise<MountedView> {
  const storage = new Map<string, unknown>(Object.entries(initialStorage ?? {}))
  const pane = new ChatPane()
  const baseGetHistory = pane.manager?.getSessionHistory.bind(pane.manager)
  if (pane.manager && baseGetHistory) {
    pane.manager.getSessionHistory = () => {
      const found = baseGetHistory()
      if (!found) return undefined
      return {
        ...found,
        history: {
          ...found.history,
          prepareSearch: () => Promise.resolve(),
          isArchived: () => false,
          page: (options) =>
            options.only
              ? found.history.page(options)
              : Promise.resolve({ items: [], nextCursor: null }),
        },
      }
    }
  }
  let width = initialWidth

  const app = {
    vault: { adapter: {} },
    metadataCache: { on: () => () => undefined },
    workspace: {
      on: () => ({}),
      offref: () => undefined,
      getMostRecentLeaf: () => null,
      iterateAllLeaves: () => undefined,
      getLeavesOfType: () => [],
    },
    loadLocalStorage: (key: string) => storage.get(key) ?? null,
    saveLocalStorage: (key: string, value: unknown) => {
      if (value === null || value === undefined) storage.delete(key)
      else storage.set(key, value)
    },
  } as unknown as App

  const host: ChatViewHost = {
    app,
    recordsFolder: () => 'TaskChute/Log',
    manager: () => pane.manager,
    settings: () => ({ aiTaskEnabled: true, aiTaskEnabledHosts: ['claude'] }) as ReturnType<ChatViewHost['settings']>,
    resumeTask: () => Promise.resolve(undefined),
    stop: async ({ id }) => pane.manager?.stopRun(id),
    openSettings: () => undefined,
    projects: () => [],
    projectName: () => undefined,
    goalName: () => undefined,
    startGoalChat: () => undefined,
    createProject: () => undefined,
    openNote: () => undefined,
    editProject: () => undefined,
  }

  const build = async (): Promise<ChatView> => {
    const view = new ChatView({ app } as unknown as WorkspaceLeaf, host, onlyBot)
    Object.defineProperty(view.contentEl, 'clientWidth', {
      configurable: true,
      get: () => width,
    })
    await view.onOpen()
    await settle()
    return view
  }

  let view = await build()

  return {
    get view() {
      return view
    },
    pane,
    storage,
    setWidth(px: number) {
      width = px
      resized(view.contentEl)
    },
    async remount(widthPx = width) {
      await view.onClose()
      view.unload()
      width = widthPx
      view = await build()
    },
    async close() {
      await view.onClose()
      view.unload()
    },
  }
}

function dragHandle(handle: HTMLElement, fromX: number, toX: number): void {
  handle.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: fromX, pointerId: 1, bubbles: true }))
  handle.dispatchEvent(new PointerEvent('pointermove', { clientX: toX, pointerId: 1, bubbles: true }))
  handle.dispatchEvent(new PointerEvent('lostpointercapture', { pointerId: 1, bubbles: true }))
}

function pickFromAddMenu(root: HTMLElement, title: string): void {
  closeMenu()
  const addButton = root.querySelector<HTMLButtonElement>('.ai-chat__new')
  expect(addButton).not.toBeNull()
  addButton?.click()
  const choice = itemsOfMenu().find((item) => item.title === title && !item.isLabel)
  expect(choice).toBeDefined()
  choice?.press()
}

function readStylesCss(): string {
  const fs = jest.requireActual<typeof import('fs')>('fs')
  const path = jest.requireActual<typeof import('path')>('path')
  return fs.readFileSync(path.resolve(__dirname, '../../../../styles.css'), 'utf8')
}

function readCssRule(css: string, selectorStart: string, fromIndex = 0): string {
  const start = css.indexOf(selectorStart, fromIndex)
  expect(start).toBeGreaterThanOrEqual(fromIndex)
  const end = css.indexOf('}', start)
  expect(end).toBeGreaterThan(start)
  return css.slice(start, end + 1)
}

describe('right AI chat list layout, resize, and open/close persistence (LEV-820)', () => {
  void fakeTerminalScreen
  let mounted: MountedView | null = null

  beforeEach(() => {
    jest.useFakeTimers()
    forgetElements()
    document.body.empty()
  })

  afterEach(async () => {
    if (mounted) {
      await mounted.close()
      mounted = null
    }
    jest.useRealTimers()
  })

  test('places tabs, conversation, resize handle, and list in left-to-right DOM and Tab focus order', async () => {
    mounted = await mountRightChat(760)
    pickFromAddMenu(mounted.view.contentEl, 'Claude')
    await settle()

    const { contentEl } = mounted.view
    expect(contentEl.hasClass('is-wide')).toBe(true)

    const directChildClasses = Array.from(contentEl.children, (child) => {
      if (child.classList.contains('ai-chat__pane-tabs')) return 'pane-tabs'
      if (child.classList.contains('ai-chat__chat')) return 'chat'
      if (child.classList.contains('taskchute-resize-handle')) return 'resize-handle'
      if (child.classList.contains('ai-chat__list')) return 'list'
      return child.className
    })
    expect(directChildClasses).toEqual(['pane-tabs', 'chat', 'resize-handle', 'list'])

    const paneTabs = contentEl.querySelector<HTMLElement>('.ai-chat__pane-tabs')!
    const toggleButton = paneTabs.querySelector<HTMLButtonElement>('.ai-chat__toggle-list')
    expect(toggleButton).not.toBeNull()
    expect(paneTabs.lastElementChild).toBe(toggleButton)
    expect(toggleButton?.getAttribute('aria-expanded')).toBe('true')
    expect(toggleButton?.getAttribute('aria-label')).toBe('Close the list')

    const tabStops = Array.from(
      contentEl.querySelectorAll<HTMLElement>('button, textarea, input, [tabindex="0"]'),
    )
    const addIndex = tabStops.indexOf(contentEl.querySelector<HTMLElement>('.ai-chat__new')!)
    const toggleIndex = tabStops.indexOf(toggleButton!)
    const inputIndex = tabStops.indexOf(contentEl.querySelector<HTMLElement>('.ai-chat__input')!)
    const handleIndex = tabStops.indexOf(contentEl.querySelector<HTMLElement>('.taskchute-resize-handle')!)
    const firstListButton = contentEl.querySelector<HTMLElement>('.ai-chat__list button')!
    const listIndex = tabStops.indexOf(firstListButton)

    expect(addIndex).toBeGreaterThanOrEqual(0)
    expect(toggleIndex).toBeGreaterThan(addIndex)
    expect(inputIndex).toBeGreaterThan(toggleIndex)
    expect(handleIndex).toBeGreaterThan(inputIndex)
    expect(listIndex).toBeGreaterThan(handleIndex)
  })

  test('starts at 240px, widens on leftward drag, clamps to min 180px and conversation room, and stores in its own key', async () => {
    mounted = await mountRightChat(760)
    const { contentEl } = mounted.view
    expect(contentEl.style.getPropertyValue('--ai-chat-list-width')).toBe('240px')

    const handle = contentEl.querySelector<HTMLElement>('.taskchute-resize-handle')
    expect(handle).not.toBeNull()

    // Dragging left (isBefore: true) widens the right list from 240px to 300px.
    dragHandle(handle!, 520, 460)
    expect(contentEl.style.getPropertyValue('--ai-chat-list-width')).toBe('300px')
    expect(mounted.storage.get(LIST_WIDTH_KEY)).toBe(300)

    // Dragging right past 180px clamps at 180px.
    dragHandle(handle!, 460, 640)
    expect(contentEl.style.getPropertyValue('--ai-chat-list-width')).toBe('180px')
    expect(mounted.storage.get(LIST_WIDTH_KEY)).toBe(180)

    // Dragging left too far in a 680px pane leaves at least 320px for the conversation (max 360px).
    mounted.setWidth(680)
    dragHandle(handle!, 500, 100)
    expect(contentEl.style.getPropertyValue('--ai-chat-list-width')).toBe('360px')
    expect(mounted.storage.get(LIST_WIDTH_KEY)).toBe(360)

    // Keyboard ArrowRight narrows by 16px (isBefore: true) and saves.
    handle!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    expect(contentEl.style.getPropertyValue('--ai-chat-list-width')).toBe('344px')
    expect(mounted.storage.get(LIST_WIDTH_KEY)).toBe(344)

    for (const botKey of BOT_KEYS) {
      expect(mounted.storage.has(botKey)).toBe(false)
    }
  })

  test('remembers width and closed state across ChatView reopen and allows starting a new chat with + while closed', async () => {
    mounted = await mountRightChat(760)
    const handle = mounted.view.contentEl.querySelector<HTMLElement>('.taskchute-resize-handle')
    expect(handle).not.toBeNull()
    dragHandle(handle!, 520, 448)
    expect(mounted.view.contentEl.style.getPropertyValue('--ai-chat-list-width')).toBe('312px')

    const toggle = mounted.view.contentEl.querySelector<HTMLButtonElement>('.ai-chat__toggle-list')!
    toggle.click()
    expect(mounted.view.contentEl.hasClass('is-list-closed')).toBe(true)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.getAttribute('aria-label')).toBe('Open the list')
    expect(mounted.storage.get(LIST_CLOSED_KEY)).toBe(true)
    for (const botKey of BOT_KEYS) {
      expect(mounted.storage.has(botKey)).toBe(false)
    }

    // Recreate ChatView (simulating Obsidian restart / view reopen).
    await mounted.remount(760)
    const reopenedEl = mounted.view.contentEl
    const reopenedToggle = reopenedEl.querySelector<HTMLButtonElement>('.ai-chat__toggle-list')!
    expect(reopenedEl.style.getPropertyValue('--ai-chat-list-width')).toBe('312px')
    expect(reopenedEl.hasClass('is-list-closed')).toBe(true)
    expect(reopenedToggle.getAttribute('aria-expanded')).toBe('false')
    expect(reopenedToggle.getAttribute('aria-label')).toBe('Open the list')

    // Even while the list is closed, + in PaneTabs starts a new chat without reopening the list.
    pickFromAddMenu(reopenedEl, 'Claude')
    await settle()
    expect(reopenedEl.hasClass('is-chat')).toBe(true)
    expect(reopenedEl.hasClass('is-list-closed')).toBe(true)
    expect(reopenedEl.querySelector('.ai-chat__input')).not.toBeNull()

    // Clicking the right-end toggle reopens the list and clears the closed flag.
    reopenedToggle.click()
    expect(reopenedEl.hasClass('is-list-closed')).toBe(false)
    expect(reopenedToggle.getAttribute('aria-expanded')).toBe('true')
    expect(reopenedToggle.getAttribute('aria-label')).toBe('Close the list')
    expect(mounted.storage.has(LIST_CLOSED_KEY)).toBe(false)
  })

  test('keeps narrow (< 640px) single-pane list/chat navigation and leaves onlyBot views untouched', async () => {
    mounted = await mountRightChat(760, { [LIST_CLOSED_KEY]: true })
    expect(mounted.view.contentEl.hasClass('is-wide')).toBe(true)
    expect(mounted.view.contentEl.hasClass('is-list-closed')).toBe(true)

    mounted.setWidth(420)
    expect(mounted.view.contentEl.hasClass('is-wide')).toBe(false)

    pickFromAddMenu(mounted.view.contentEl, 'Claude')
    await settle()
    expect(mounted.view.contentEl.hasClass('is-chat')).toBe(true)

    mounted.view.contentEl.querySelector<HTMLButtonElement>('.ai-chat__back')?.click()
    await settle()
    expect(mounted.view.contentEl.hasClass('is-chat')).toBe(false)
    expect(mounted.storage.get(LIST_CLOSED_KEY)).toBe(true)

    await mounted.close()
    mounted = await mountRightChat(760, undefined, { id: 'coach', room: 'Bots/Coach' })
    expect(mounted.view.contentEl.hasClass('is-only-chat')).toBe(true)
    expect(mounted.view.contentEl.querySelector('.ai-chat__pane-tabs')).toBeNull()
    expect(mounted.view.contentEl.querySelector('.taskchute-resize-handle')).toBeNull()
    expect(mounted.view.contentEl.querySelector('.ai-chat__list')).toBeNull()
  })

  test('styles.css keeps conversation in left column 1, puts wide list in right column 3, and hides handle and list when closed', () => {
    const css = readStylesCss()
    const sectionStart = css.indexOf('AI chats (LEV-508)')
    expect(sectionStart).toBeGreaterThanOrEqual(0)

    const baseGrid = readCssRule(css, '.workspace-leaf-content .view-content.ai-chat {', sectionStart)
    expect(baseGrid).toMatch(/grid-template:\s*auto minmax\(0,\s*1fr\)\s*\/\s*minmax\(0,\s*1fr\);/)

    const wideOpenGrid = readCssRule(
      css,
      '.workspace-leaf-content .view-content.ai-chat.is-wide:not(.is-list-closed) {',
      sectionStart,
    )
    expect(wideOpenGrid).toMatch(
      /grid-template-columns:\s*minmax\(0,\s*1fr\)\s+0\s+minmax\(180px,\s*min\(var\(--ai-chat-list-width,\s*240px\),\s*calc\(100%\s*-\s*320px\)\)\);/,
    )

    const paneTabs = readCssRule(css, '.ai-chat__pane-tabs {', sectionStart)
    expect(paneTabs).toMatch(/grid-column:\s*1;/)

    const chatAndList = readCssRule(css, '.ai-chat > .ai-chat__list,', sectionStart)
    expect(chatAndList).toMatch(/grid-column:\s*1;/)

    const wideList = readCssRule(css, '.ai-chat.is-wide > .ai-chat__list {', sectionStart)
    expect(wideList).toMatch(/grid-row:\s*1\s*\/\s*-1;/)
    expect(wideList).toMatch(/grid-column:\s*3;/)
    expect(wideList).toMatch(/border-inline-start:\s*1px solid var\(--divider-color\);/)
    expect(wideList).not.toMatch(/border-inline-end:/)

    const hiddenBlock = readCssRule(css, '.ai-chat:not(.is-chat, .is-only-chat) > .ai-chat__chat,', sectionStart)
    expect(hiddenBlock).toContain('.ai-chat.is-wide.is-list-closed > .ai-chat__list')
    expect(hiddenBlock).toContain('.ai-chat:not(.is-wide) > .taskchute-resize-handle')
    expect(hiddenBlock).toContain('.ai-chat.is-list-closed > .taskchute-resize-handle')
    expect(hiddenBlock).toMatch(/display:\s*none;/)

    const toggleRule = readCssRule(css, '.ai-chat .ai-chat__pane-tabs > button.ai-chat__toggle-list {', sectionStart)
    expect(toggleRule).toMatch(/margin-inline-start:\s*auto;/)
  })
})
