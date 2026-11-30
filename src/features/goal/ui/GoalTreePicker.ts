import { t } from '@/i18n'

export interface GoalTreePickerItem {
  path: string
  name: string
  /** The parent goal's path, or null for a top-level goal. */
  parentPath: string | null
}

export interface GoalTreePickerOptions {
  goals: readonly GoalTreePickerItem[]
  /** The chosen goal's path, or null for "no goal". */
  value: string | null
  /** The label of the "no goal" choice. */
  noneLabel: string
  onChange?: (path: string | null) => void
}

/**
 * Picks one goal in a form (LEV-421): a search box above a list that scrolls
 * past its maximum height. With no search text the list is the goal tree,
 * folded except along the way to the chosen goal; with text it is the goals
 * whose name contains it, each with the goals above it.
 */
export class GoalTreePicker {
  readonly el: HTMLElement
  private readonly searchInput: HTMLInputElement
  private readonly currentEl: HTMLElement
  private readonly listEl: HTMLElement
  private readonly byPath: Map<string, GoalTreePickerItem>
  private readonly childrenOf = new Map<string | null, GoalTreePickerItem[]>()
  private readonly expanded = new Set<string>()
  private value: string | null
  private query = ''

  constructor(
    parent: HTMLElement,
    private readonly options: GoalTreePickerOptions,
  ) {
    this.byPath = new Map(options.goals.map((goal) => [goal.path, goal]))
    this.value = options.value && this.byPath.has(options.value) ? options.value : null
    this.buildTree()
    this.expandTo(this.value)

    this.el = parent.createDiv({ cls: 'goal-tree-picker' })
    this.searchInput = this.el.createEl('input', {
      cls: 'goal-tree-picker__search',
      type: 'search',
      attr: { placeholder: t('goals.treePicker.search', 'Search goals'), 'aria-label': t('goals.treePicker.search', 'Search goals') },
    })
    this.currentEl = this.el.createDiv({ cls: 'goal-tree-picker__current' })
    this.listEl = this.el.createDiv({ cls: 'goal-tree-picker__list', attr: { role: 'listbox' } })

    this.searchInput.addEventListener('input', () => {
      this.query = this.searchInput.value.trim()
      this.renderList()
      this.listEl.scrollTop = 0
    })
    this.searchInput.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        this.visibleOptions()[0]?.focus()
      }
    })
    this.listEl.addEventListener('keydown', (event) => this.onListKey(event))

    this.renderCurrent()
    this.renderList()
  }

  getValue(): string | null {
    return this.value
  }

  /**
   * Escape with search text clears it, and says so; the dialog should then
   * stay open (Obsidian handles Escape before the input hears it).
   */
  clearSearchOnEscape(): boolean {
    if (!this.searchInput.value || this.el.ownerDocument.activeElement !== this.searchInput) return false
    this.searchInput.value = ''
    this.query = ''
    this.renderList()
    return true
  }

  /** The way from the top goal down to `path`, by name. */
  pathNames(path: string): string[] {
    const names: string[] = []
    const seen = new Set<string>()
    let current = this.byPath.get(path) ?? null
    while (current && !seen.has(current.path)) {
      seen.add(current.path)
      names.unshift(current.name)
      current = current.parentPath ? (this.byPath.get(current.parentPath) ?? null) : null
    }
    return names
  }

  private buildTree(): void {
    for (const goal of this.options.goals) {
      const parent = goal.parentPath && this.byPath.has(goal.parentPath) ? goal.parentPath : null
      const siblings = this.childrenOf.get(parent) ?? []
      siblings.push(goal)
      this.childrenOf.set(parent, siblings)
    }
    // A loop written by hand has no top goal; show its goals at the top.
    const reached = new Set<string>()
    const walk = (parent: string | null) => {
      for (const child of this.childrenOf.get(parent) ?? []) {
        if (reached.has(child.path)) continue
        reached.add(child.path)
        walk(child.path)
      }
    }
    walk(null)
    for (const goal of this.options.goals) {
      if (reached.has(goal.path)) continue
      const roots = this.childrenOf.get(null) ?? []
      roots.push(goal)
      this.childrenOf.set(null, roots)
      this.removeChild(goal.parentPath, goal)
      walk(goal.path)
      reached.add(goal.path)
    }
  }

  private removeChild(parent: string | null, goal: GoalTreePickerItem): void {
    const siblings = this.childrenOf.get(parent)
    if (!siblings) return
    const index = siblings.indexOf(goal)
    if (index >= 0) siblings.splice(index, 1)
  }

  private expandTo(path: string | null): void {
    const seen = new Set<string>()
    let current = path ? this.byPath.get(path)?.parentPath ?? null : null
    while (current && this.byPath.has(current) && !seen.has(current)) {
      seen.add(current)
      this.expanded.add(current)
      current = this.byPath.get(current)?.parentPath ?? null
    }
  }

  private select(path: string | null): void {
    this.value = path
    this.expandTo(path)
    this.renderCurrent()
    const scroll = this.listEl.scrollTop
    this.renderList()
    this.listEl.scrollTop = scroll
    this.listEl.querySelector<HTMLElement>('.goal-tree-picker__option.is-selected')?.focus({ preventScroll: true })
    this.options.onChange?.(path)
  }

  private renderCurrent(): void {
    this.currentEl.empty()
    this.currentEl.createSpan({ cls: 'goal-tree-picker__current-label', text: t('goals.treePicker.current', 'Chosen:') })
    this.currentEl.createSpan({
      cls: 'goal-tree-picker__current-value',
      text: this.value ? this.pathNames(this.value).join(' › ') : this.options.noneLabel,
    })
  }

  private renderList(): void {
    this.listEl.empty()
    if (this.query) {
      this.renderMatches()
      return
    }
    this.renderOption(this.listEl, null, this.options.noneLabel)
    const roots = this.childrenOf.get(null) ?? []
    if (roots.length > 0) this.renderLevel(this.listEl.createDiv({ cls: 'goal-tree-picker__tree' }), roots, new Set())
  }

  private renderLevel(container: HTMLElement, goals: readonly GoalTreePickerItem[], ancestors: Set<string>): void {
    for (const goal of goals) {
      const node = container.createDiv({ cls: 'goal-tree-picker__node' })
      const row = node.createDiv({ cls: 'goal-tree-picker__row' })
      const children = (this.childrenOf.get(goal.path) ?? []).filter((child) => !ancestors.has(child.path))
      const open = this.expanded.has(goal.path)
      if (children.length > 0) {
        const toggle = row.createEl('button', {
          cls: 'goal-tree-picker__toggle clickable-icon',
          text: open ? '▾' : '▸',
          attr: {
            type: 'button',
            tabindex: '-1',
            'aria-expanded': String(open),
            'aria-label': open ? t('goals.treePicker.collapse', 'Collapse') : t('goals.treePicker.expand', 'Expand'),
          },
        })
        toggle.addEventListener('click', () => this.toggle(goal.path))
      } else {
        row.createSpan({ cls: 'goal-tree-picker__spacer' })
      }
      this.renderOption(row, goal.path, goal.name, children.length > 0 ? open : undefined)
      if (open && children.length > 0) {
        const next = new Set(ancestors).add(goal.path)
        this.renderLevel(node.createDiv({ cls: 'goal-tree-picker__children' }), children, next)
      }
    }
  }

  private renderMatches(): void {
    const needle = this.query.toLowerCase()
    const matches = this.options.goals.filter((goal) => goal.name.toLowerCase().includes(needle))
    if (matches.length === 0) {
      this.listEl.createDiv({ cls: 'goal-tree-picker__empty', text: t('goals.treePicker.noMatch', 'No goals match.') })
      return
    }
    for (const goal of matches) {
      const option = this.renderOption(this.listEl, goal.path, goal.name)
      const above = this.pathNames(goal.path).slice(0, -1)
      if (above.length > 0) {
        option.prepend(createSpan({ cls: 'goal-tree-picker__path', text: `${above.join(' › ')} ›` }))
      }
    }
  }

  private renderOption(parent: HTMLElement, path: string | null, name: string, expanded?: boolean): HTMLElement {
    const selected = this.value === path
    const option = parent.createDiv({
      cls: `goal-tree-picker__option${selected ? ' is-selected' : ''}${path === null ? ' is-none' : ''}`,
      attr: { tabindex: '0', role: 'option', 'aria-selected': String(selected), 'data-path': path ?? '' },
    })
    if (expanded !== undefined) option.setAttribute('data-expanded', String(expanded))
    option.createSpan({ cls: 'goal-tree-picker__name', text: name })
    if (selected) option.createSpan({ cls: 'goal-tree-picker__check', text: '✓' })
    option.addEventListener('click', () => this.select(path))
    return option
  }

  private toggle(path: string): void {
    if (this.expanded.has(path)) this.expanded.delete(path)
    else this.expanded.add(path)
    const scroll = this.listEl.scrollTop
    this.renderList()
    this.listEl.scrollTop = scroll
    this.optionFor(path)?.focus({ preventScroll: true })
  }

  private visibleOptions(): HTMLElement[] {
    return Array.from(this.listEl.querySelectorAll<HTMLElement>('.goal-tree-picker__option'))
  }

  private optionFor(path: string): HTMLElement | null {
    return this.visibleOptions().find((option) => option.dataset.path === path) ?? null
  }

  /** ↑↓ move, → opens, ← folds, Enter and Space choose. */
  private onListKey(event: KeyboardEvent): void {
    const options = this.visibleOptions()
    const index = options.indexOf(this.el.ownerDocument.activeElement as HTMLElement)
    if (index < 0) return
    const path = options[index].dataset.path || null
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      this.select(path)
    } else if (event.key === 'ArrowDown') {
      event.preventDefault()
      options[Math.min(index + 1, options.length - 1)].focus()
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (index === 0) this.searchInput.focus()
      else options[index - 1].focus()
    } else if (path && !this.query && event.key === 'ArrowRight' && options[index].dataset.expanded === 'false') {
      event.preventDefault()
      this.toggle(path)
    } else if (path && !this.query && event.key === 'ArrowLeft' && options[index].dataset.expanded === 'true') {
      event.preventDefault()
      this.toggle(path)
    }
  }
}
