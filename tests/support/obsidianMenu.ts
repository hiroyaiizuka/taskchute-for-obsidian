import type { MenuItem as ObsidianMenuItem } from 'obsidian'

/**
 * Obsidian's Menu as its own source draws it (1.13), for tests that press its rows.
 * Two differences: a submenu is in the page from the start, inside its row, and
 * an icon is only its name, in `data-icon`.
 */
export class FakeMenuItem {
  readonly dom = document.createElement('div')
  private readonly iconEl = document.createElement('div')
  private readonly titleEl = document.createElement('div')
  private submenu: FakeMenu | null = null
  private callback?: (event: MouseEvent | KeyboardEvent) => unknown
  private disabled = false

  constructor(private readonly menu: FakeMenu) {
    this.dom.className = 'menu-item'
    this.titleEl.className = 'menu-item-title'
    this.dom.append(this.iconEl, this.titleEl)
    this.dom.addEventListener('click', (event) => {
      if (this.submenu?.dom.contains(event.target as Node)) return
      this.menu.root.choosing = false
      if (this.disabled || this.submenu) return
      this.callback?.(event)
      this.menu.hide()
      if (FakeMenu.rowsCloseAll === 'by hide()') this.menu.root.hide()
      if (FakeMenu.rowsCloseAll === 'another way') FakeMenu.prototype.hide.call(this.menu.root)
    })
  }

  setTitle(title: string | DocumentFragment): this {
    this.titleEl.replaceChildren(title)
    return this
  }

  setIcon(icon: string | null): this {
    if (icon) this.dom.dataset.icon = icon
    else delete this.dom.dataset.icon
    return this
  }

  setChecked(checked: boolean | null): this {
    this.dom.classList.toggle('mod-checked', !!checked)
    return this
  }

  setDisabled(disabled: boolean): this {
    this.disabled = disabled
    this.dom.classList.toggle('is-disabled', disabled)
    return this
  }

  setIsLabel(isLabel: boolean): this {
    this.dom.classList.toggle('is-label', isLabel)
    return this
  }

  setWarning(): this {
    return this
  }

  setSection(): this {
    return this
  }

  onClick(callback: (event: MouseEvent | KeyboardEvent) => unknown): this {
    this.callback = callback
    return this
  }

  setSubmenu(): FakeMenu {
    if (!this.submenu) {
      this.submenu = new FakeMenu(this.menu)
      this.dom.append(this.submenu.dom)
    }
    return this.submenu
  }
}

export class FakeMenu {
  /**
   * A row closes every menu itself, not the click on its way to the window: by
   * `hide()`, as in Obsidian 1.16.2, or in some way of a later one.
   */
  static rowsCloseAll: false | 'by hide()' | 'another way' = false
  readonly dom = document.createElement('div')
  /** Whether the click now on its way chose a row of a submenu. */
  choosing = false
  private hidden?: () => unknown
  private loaded = false

  constructor(private readonly parent?: FakeMenu) {
    this.dom.className = 'menu'
  }

  get root(): FakeMenu {
    return this.parent?.root ?? this
  }

  addItem(callback: (item: ObsidianMenuItem) => unknown): this {
    const item = new FakeMenuItem(this)
    this.dom.append(item.dom)
    callback(item)
    return this
  }

  addSeparator(): this {
    this.dom.append(Object.assign(document.createElement('div'), { className: 'menu-separator' }))
    return this
  }

  setUseNativeMenu(): this {
    return this
  }

  onHide(callback: () => unknown): void {
    this.hidden = callback
  }

  showAtPosition(): this {
    document.body.append(this.dom)
    // The click that opened the menu must be over before clicks can close it.
    queueMicrotask(() => {
      if (!this.dom.isConnected) return
      this.loaded = true
      window.addEventListener('mousedown', this.outside)
      window.addEventListener('click', this.outside)
      window.addEventListener('keydown', this.escape, true)
    })
    return this
  }

  showAtMouseEvent(): this {
    return this.showAtPosition()
  }

  /** A submenu goes alone; the click that chose from it then closes the menus above it. */
  hide(): this {
    if (this.parent) {
      this.root.choosing = true
      return this
    }
    if (this.loaded) {
      window.removeEventListener('mousedown', this.outside)
      window.removeEventListener('click', this.outside)
      window.removeEventListener('keydown', this.escape, true)
    }
    this.loaded = false
    this.dom.remove()
    const { hidden } = this
    this.hidden = undefined
    hidden?.()
    return this
  }

  private readonly outside = (event: Event): void => {
    if (this.choosing || !this.dom.contains(event.target as Node)) this.hide()
  }

  private readonly escape = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    this.hide()
  }
}

/** The AI's row in the open "AI ▾" menu; under Advance unless told otherwise. */
export function aiRow(host: string, mode: 'advance' | 'brainstorm' = 'advance'): HTMLElement {
  const group = document.querySelector(`.menu-item[data-icon="${mode === 'advance' ? 'play' : 'message-circle'}"]`)
  return (group ?? document).querySelector<HTMLElement>(`.menu-item[data-icon="taskchute-agent-${host}"]`)!
}

/** The rows below "Effort", by their names. */
export function effortRows(): HTMLElement[] {
  const list = document.querySelector('.menu-item[data-icon="brain"] > .menu')
  return Array.from(list?.querySelectorAll<HTMLElement>('.menu-item') ?? [])
}

export function pickEffort(name: string): void {
  const row = effortRows().find(each => each.textContent === name)
  if (!row) throw new Error(`No effort "${name}" among ${effortRows().map(each => each.textContent).join()}`)
  row.click()
}
