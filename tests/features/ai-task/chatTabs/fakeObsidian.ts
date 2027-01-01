/** Obsidian's own parts the chats need, over what the shared mock has. Imports nothing of `src`, as it is made before that is loaded. */

type Item = { dom: HTMLElement; title: string; isLabel: boolean; press: () => void }

/** A menu that is open; the last one opened is the one on screen. */
class Menu {
  static last: Menu | null = null
  readonly items: Item[] = []

  addItem(fill: (item: unknown) => void): this {
    const made: Item = { dom: document.createElement('div'), title: '', isLabel: false, press: () => undefined }
    const item = {
      dom: made.dom,
      setTitle: (title: string) => ((made.title = title), item),
      setIcon: () => item,
      setChecked: () => item,
      setIsLabel: (isLabel: boolean) => ((made.isLabel = isLabel), item),
      onClick: (press: () => void) => ((made.press = press), item),
    }
    fill(item)
    this.items.push(made)
    return this
  }

  setUseNativeMenu(): this {
    return this
  }

  hide(): void {
    closeMenu()
  }

  addSeparator(): this {
    return this
  }

  showAtPosition(): this {
    Menu.last = this
    return this
  }
}

class ItemView {
  readonly containerEl = document.body.createDiv()
  readonly contentEl = this.containerEl.createDiv()
  readonly app: unknown
  private readonly cleanups: (() => void)[] = []

  constructor(readonly leaf: { app: unknown }) {
    this.app = leaf.app
  }

  register(cleanup: () => void): void {
    this.cleanups.push(cleanup)
  }

  registerEvent(): void {}

  registerDomEvent(): void {}

  addChild<T extends { load?(): void }>(child: T): T {
    child.load?.()
    return child
  }

  removeChild<T extends { unload?(): void }>(child: T): T {
    child.unload?.()
    return child
  }

  /** What Obsidian does with a pane that is closed. */
  unload(): void {
    for (const cleanup of this.cleanups.splice(0)) cleanup()
    this.containerEl.remove()
  }
}

/** Runs a moment after the first call. */
function debounce(run: () => void, ms: number): () => void {
  let timer: number | undefined
  return () => {
    timer ??= window.setTimeout(() => {
      timer = undefined
      run()
    }, ms)
  }
}

class SearchComponent {
  setPlaceholder(): this {
    return this
  }
  onChange(): this {
    return this
  }
  getValue(): string {
    return ''
  }
}

/** Paragraphs and fenced code, which is all the chats of the test hold. */
function renderMarkdown(_app: unknown, text: string, el: HTMLElement): Promise<void> {
  text.split('```').forEach((part, index) => {
    if (index % 2 === 0) {
      if (part.trim()) el.createEl('p', { text: part.trim() })
      return
    }
    const [language, ...lines] = part.split('\n')
    el.createEl('pre').createEl('code', { cls: `language-${language}`, text: lines.join('\n') })
  })
  return Promise.resolve()
}

/** The dialog that was opened last, to choose one of a list. */
class FuzzySuggestModal {
  static last: FuzzySuggestModal | null = null
  emptyStateText = ''
  setPlaceholder(): void {}
  getItems(): unknown[] {
    return []
  }
  onChooseItem?(item: unknown): void
  open(): void {
    FuzzySuggestModal.last = this
  }
}

/** Chooses the first; false when there is none. */
export function chooseFirst(title?: string): boolean {
  const modal = FuzzySuggestModal.last
  FuzzySuggestModal.last = null
  const first = modal?.getItems().find(item => title === undefined || (item as { title: string }).title === title)
  if (first !== undefined) modal?.onChooseItem?.(first)
  return first !== undefined
}

/** Panes whose width is looked at, so that the test can change it. */
const observed = new Map<Element, () => void>()

export function forgetElements(): void {
  observed.clear()
  FuzzySuggestModal.last = null
  closeMenu()
}

/** Of the menu that was opened last. */
export function itemsOfMenu(): readonly Item[] {
  return Menu.last?.items ?? []
}

export function closeMenu(): void {
  Menu.last = null
}

export function resized(el: Element): void {
  observed.get(el)?.()
}

/** What Obsidian adds to elements, and Chromium has and jsdom does not. */
function addToElements(): void {
  Object.assign(Element.prototype, {
    hasClass(this: Element, name: string) {
      return this.classList.contains(name)
    },
    addClasses(this: Element, names: string[]) {
      this.classList.add(...names)
      return this
    },
    getText(this: Element) {
      return this.textContent ?? ''
    },
    isShown: () => true,
    scrollIntoView: () => undefined,
  })
  // The row of tabs in the middle draws nothing where it has no room.
  Object.defineProperty(Element.prototype, 'clientWidth', {
    configurable: true,
    get(this: Element) {
      return this.classList.contains('ai-chat__tab-row') ? 2000 : 0
    },
  })
  window.ResizeObserver = class {
    private readonly changed: () => void
    constructor(changed: ResizeObserverCallback) {
      this.changed = () => changed([], this)
    }
    observe(el: Element): void {
      observed.set(el, this.changed)
      this.changed()
    }
    unobserve = (): void => undefined
    disconnect = (): void => undefined
  }
}

export function fakeObsidian(shared: Record<string, unknown>): Record<string, unknown> {
  addToElements()
  return { ...shared, debounce, FuzzySuggestModal, Menu, ItemView, SearchComponent, MarkdownRenderer: { render: renderMarkdown }, Keymap: { isModEvent: () => false } }
}
