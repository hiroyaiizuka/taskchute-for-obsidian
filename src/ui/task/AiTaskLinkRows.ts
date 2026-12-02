/**
 * "🎯 Goal  Not set" style rows of the add-task modal (Hiroya's plan C,
 * 2026-12-02). One row per kind — goal, project, recipe — so the three are
 * picked the same way: press the row, type to narrow, hover a candidate to
 * see what it holds, pick it.
 *
 * The search opens right under the row, inside the same dialog: no second
 * modal on top of the first (2026-12-02). One panel is open at a time.
 */

/** One label/value line of a candidate's preview. */
export type LinkPreviewLine = readonly [label: string, value: string]

export interface LinkCandidate {
  /** Stable key, e.g. the note's path. */
  id: string
  name: string
  /** Shown before the name, e.g. the parent goals ("Launch › LP"). */
  context?: string
  /** One short line shown under the name in the row once picked. */
  summary?: string
  preview: () => readonly LinkPreviewLine[] | Promise<readonly LinkPreviewLine[]>
}

export interface LinkRowOptions {
  kind: string
  icon: string
  label: string
  /** The row's text while nothing is picked. */
  unsetText: string
  clearLabel: string
  searchPlaceholder: string
  /** Shown when there are no candidates at all. */
  emptyText: string
  /** Shown when the typed text matches nothing. */
  noMatchText: string
  candidates: () => readonly LinkCandidate[] | Promise<readonly LinkCandidate[]>
  onChange: (picked: LinkCandidate | null) => void
}

export interface LinkRow {
  readonly el: HTMLElement
  readonly value: LinkCandidate | null
  set(picked: LinkCandidate | null): void
  setVisible(visible: boolean): void
}

/** The panel open under some row of `container`, and how to close it. */
const openPanels = new WeakMap<HTMLElement, () => void>()

/**
 * Closes the search panel open in `container`, if any; true when one was.
 * The dialog asks this before it closes, so Escape (which Obsidian gives the
 * dialog first) closes only the panel.
 */
export function closeOpenLinkPanel(container: HTMLElement): boolean {
  const close = openPanels.get(container)
  if (!close) return false
  close()
  return true
}

export function createLinkRow(parent: HTMLElement, options: LinkRowOptions): LinkRow {
  let value: LinkCandidate | null = null
  const row = parent.createDiv({
    cls: `ai-task-link-row ai-task-link-row--${options.kind}`,
    attr: { role: 'button', tabindex: '0', 'aria-expanded': 'false' },
  })
  row.createSpan({ cls: 'ai-task-link-row__icon', text: options.icon })
  row.createSpan({ cls: 'ai-task-link-row__label', text: options.label })
  const body = row.createSpan({ cls: 'ai-task-link-row__value' })
  const name = body.createSpan({ cls: 'ai-task-link-row__name' })
  const summary = body.createSpan({ cls: 'ai-task-link-row__summary' })
  const clear = row.createEl('button', {
    cls: 'clickable-icon ai-task-link-row__clear',
    text: '×',
    attr: { type: 'button', 'aria-label': options.clearLabel, title: options.clearLabel },
  })

  const render = () => {
    row.classList.toggle('is-set', value !== null)
    name.setText(value ? value.name : options.unsetText)
    summary.setText(value?.summary ?? '')
    summary.classList.toggle('hidden', !value?.summary)
    clear.classList.toggle('hidden', value === null)
    row.setAttr('aria-label', `${options.label}: ${value ? value.name : options.unsetText}`)
  }

  const pick = (picked: LinkCandidate | null) => {
    value = picked
    render()
    options.onChange(picked)
  }

  let panel: LinkSearchPanel | null = null
  const closePanel = () => {
    if (!panel) return
    panel.destroy()
    panel = null
    row.classList.remove('is-open')
    row.setAttr('aria-expanded', 'false')
    if (openPanels.get(parent) === closePanel) openPanels.delete(parent)
  }
  const togglePanel = () => {
    if (panel) {
      closePanel()
      row.focus()
      return
    }
    // One at a time: opening this one closes another row's.
    closeOpenLinkPanel(parent)
    panel = new LinkSearchPanel(row, options, value?.id ?? null, (picked) => {
      closePanel()
      pick(picked)
      row.focus()
    })
    row.classList.add('is-open')
    row.setAttr('aria-expanded', 'true')
    openPanels.set(parent, closePanel)
  }

  // The × stops its own click, so a click that reaches the row toggles the panel.
  row.addEventListener('click', () => togglePanel())
  row.addEventListener('keydown', (event) => {
    if (event.target !== row) return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      togglePanel()
    }
  })
  clear.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    closePanel()
    pick(null)
  })
  render()

  return {
    el: row,
    get value() {
      return value
    },
    set(picked) {
      value = picked
      render()
    },
    setVisible(visible) {
      if (!visible) closePanel()
      row.classList.toggle('hidden', !visible)
    },
  }
}

/** The search under a row: a search box, the candidates, and what the hovered one holds. */
class LinkSearchPanel {
  private all: readonly LinkCandidate[] = []
  private shown: LinkCandidate[] = []
  private active = 0
  private previewToken = 0
  private readonly el: HTMLElement
  private readonly input: HTMLInputElement
  private readonly list: HTMLElement
  private readonly preview: HTMLElement

  constructor(
    row: HTMLElement,
    private readonly options: LinkRowOptions,
    private readonly currentId: string | null,
    private readonly onPick: (picked: LinkCandidate) => void,
  ) {
    this.el = row.ownerDocument.win.createDiv({
      cls: `ai-task-link-search ai-task-link-search--${options.kind}`,
    })
    row.insertAdjacentElement('afterend', this.el)
    this.input = this.el.createEl('input', {
      cls: 'ai-task-link-search__input',
      type: 'search',
      attr: { placeholder: options.searchPlaceholder, 'aria-label': options.searchPlaceholder },
    })
    const body = this.el.createDiv({ cls: 'ai-task-link-search__body' })
    this.list = body.createDiv({ cls: 'ai-task-link-search__list', attr: { role: 'listbox' } })
    this.preview = body.createDiv({ cls: 'ai-task-link-search__preview', attr: { 'aria-live': 'polite' } })

    this.input.addEventListener('input', () => this.filter())
    this.input.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        if (this.shown.length === 0) return
        const step = event.key === 'ArrowDown' ? 1 : -1
        this.setActive((this.active + step + this.shown.length) % this.shown.length)
      } else if (event.key === 'Enter') {
        // Picks here; the dialog's form must not submit.
        event.preventDefault()
        event.stopPropagation()
        const candidate = this.shown[this.active]
        if (candidate) this.onPick(candidate)
      }
    })
    void Promise.resolve(options.candidates()).then((all) => {
      this.all = all
      this.filter()
      const current = this.shown.findIndex((candidate) => candidate.id === this.currentId)
      if (current >= 0) this.setActive(current)
    })
    this.input.focus({ preventScroll: true })
    // The rows sit low in the dialog: bring the whole panel, preview included, into view.
    this.el.scrollIntoView?.({ block: 'nearest' })
  }

  destroy(): void {
    this.previewToken++
    this.el.remove()
  }

  private filter(): void {
    const query = this.input.value.trim().toLowerCase()
    this.shown = this.all.filter(
      (candidate) =>
        !query ||
        candidate.name.toLowerCase().includes(query) ||
        (candidate.context ?? '').toLowerCase().includes(query),
    )
    this.list.empty()
    if (this.shown.length === 0) {
      this.list.createDiv({
        cls: 'ai-task-link-search__empty',
        text: query ? this.options.noMatchText : this.options.emptyText,
      })
      this.preview.empty()
      return
    }
    this.shown.forEach((candidate, index) => {
      const item = this.list.createDiv({
        cls: 'ai-task-link-search__item',
        attr: { role: 'option', 'data-id': candidate.id },
      })
      if (candidate.id === this.currentId) item.addClass('is-current')
      if (candidate.context) item.createDiv({ cls: 'ai-task-link-search__context', text: `${candidate.context} ›` })
      item.createDiv({ cls: 'ai-task-link-search__name', text: `${this.options.icon} ${candidate.name}` })
      item.addEventListener('mouseenter', () => this.setActive(index))
      // Keep the focus in the search box while clicking a candidate.
      item.addEventListener('mousedown', (event) => event.preventDefault())
      item.addEventListener('click', () => this.onPick(candidate))
    })
    this.setActive(0)
  }

  private setActive(index: number): void {
    this.active = index
    const items = Array.from(this.list.querySelectorAll<HTMLElement>('.ai-task-link-search__item'))
    items.forEach((item, i) => {
      item.classList.toggle('is-active', i === index)
      item.setAttr('aria-selected', String(i === index))
    })
    items[index]?.scrollIntoView?.({ block: 'nearest' })
    void this.showPreview(this.shown[index])
  }

  private async showPreview(candidate: LinkCandidate | undefined): Promise<void> {
    const token = ++this.previewToken
    if (!candidate) {
      this.preview.empty()
      return
    }
    const lines = await Promise.resolve(candidate.preview())
    if (token !== this.previewToken) return
    this.preview.empty()
    this.preview.createDiv({ cls: 'ai-task-link-search__preview-title', text: candidate.name })
    const dl = this.preview.createEl('dl')
    for (const [label, text] of lines) {
      dl.createEl('dt', { text: label })
      dl.createEl('dd', { text: text || '—' })
    }
  }
}
