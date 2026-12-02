import { AbstractInputSuggest, type App } from 'obsidian'

/**
 * The goal, project and recipe rows of the add-task modal (Hiroya's plan C,
 * 2026-12-02). One row per kind, all picked the same way.
 *
 * Each row is a search box with Obsidian's own dropdown (AbstractInputSuggest,
 * as Settings uses for a folder): focus it to see every candidate, type to
 * narrow, click or Enter to pick; × empties it. No second modal on top of the
 * dialog, and the same on phones (2026-12-02). What the picked one holds sits
 * in a fold under the row, since a dropdown has no room for a preview.
 */

/** One label/value line of a candidate's details. */
export type LinkPreviewLine = readonly [label: string, value: string]

export interface LinkCandidate {
  /** Stable key, e.g. the note's path. */
  id: string
  name: string
  /** Shown before the name, e.g. the parent goals ("Launch › LP"). */
  context?: string
  /** One short line shown with the candidate and under the picked one. */
  summary?: string
  preview: () => readonly LinkPreviewLine[] | Promise<readonly LinkPreviewLine[]>
}

export interface LinkRowOptions {
  app: App
  kind: string
  icon: string
  label: string
  /** Read out while nothing is picked. */
  unsetText: string
  clearLabel: string
  /** The search box's placeholder. */
  searchPlaceholder: string
  /** The fold's label, e.g. "Details". */
  detailsLabel: string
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

/** The open dropdowns' closers, by the container their rows sit in. */
const openSuggests = new WeakMap<HTMLElement, Set<() => boolean>>()

/**
 * Closes a dropdown open in `container`; true when one was. The dialog asks
 * this before it closes, so Escape closes only the dropdown.
 */
export function closeOpenLinkPanel(container: HTMLElement): boolean {
  let closed = false
  for (const close of openSuggests.get(container) ?? []) closed = close() || closed
  return closed
}

/** Whether every character of `query` appears in `text`, in order (spaces ignored). */
function fuzzyIncludes(text: string, query: string): boolean {
  let at = 0
  for (const char of query) {
    if (char === ' ') continue
    at = text.indexOf(char, at)
    if (at < 0) return false
    at += 1
  }
  return true
}

/** Candidates matching `query`: by name first, then by the parents' names, then loosely. */
export function filterLinkCandidates(all: readonly LinkCandidate[], query: string): LinkCandidate[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...all]
  const rank = (candidate: LinkCandidate): number => {
    const name = candidate.name.toLowerCase()
    const context = (candidate.context ?? '').toLowerCase()
    if (name.includes(q)) return 0
    if (context.includes(q)) return 1
    if (fuzzyIncludes(`${context} ${name}`, q)) return 2
    return -1
  }
  return all
    .map((candidate) => ({ candidate, rank: rank(candidate) }))
    .filter((entry) => entry.rank >= 0)
    .sort((a, b) => a.rank - b.rank)
    .map((entry) => entry.candidate)
}

/** A line in the dropdown that says why it is empty; picking it does nothing. */
interface EmptyLine {
  empty: string
}
type Suggestion = LinkCandidate | EmptyLine
const isEmptyLine = (value: Suggestion): value is EmptyLine => 'empty' in value

class LinkSuggest extends AbstractInputSuggest<Suggestion> {
  isOpen = false

  constructor(
    app: App,
    input: HTMLInputElement,
    /** The box the dropdown lines up with. */
    private readonly anchor: HTMLElement,
    private readonly options: LinkRowOptions,
    private readonly onPick: (picked: LinkCandidate) => void,
  ) {
    super(app, input)
  }

  protected async getSuggestions(query: string): Promise<Suggestion[]> {
    const all = await Promise.resolve(this.options.candidates())
    if (all.length === 0) return [{ empty: this.options.emptyText }]
    const shown = filterLinkCandidates(all, query)
    return shown.length > 0 ? shown : [{ empty: this.options.noMatchText }]
  }

  renderSuggestion(value: Suggestion, el: HTMLElement): void {
    el.addClass('ai-task-link-suggest__item')
    if (isEmptyLine(value)) {
      el.addClass('is-empty')
      el.setText(value.empty)
      return
    }
    el.setAttr('data-id', value.id)
    if (value.context) el.createDiv({ cls: 'ai-task-link-suggest__context', text: `${value.context} ›` })
    el.createDiv({ cls: 'ai-task-link-suggest__name', text: `${this.options.icon} ${value.name}` })
    if (value.summary) el.createDiv({ cls: 'ai-task-link-suggest__summary', text: value.summary })
  }

  selectSuggestion(value: Suggestion, _evt: MouseEvent | KeyboardEvent): void {
    if (isEmptyLine(value)) return
    this.onPick(value)
    this.close()
  }

  open(): void {
    super.open()
    this.isOpen = true
    // Lined up with the row's box, which reads as the search box: same left
    // edge and width, just under it. `suggestEl` is the dropdown's own
    // element; it is not in the typings. Obsidian puts it above the box when
    // there is no room below; then only the left edge and width change.
    const dropdown = (this as unknown as { suggestEl?: HTMLElement }).suggestEl
    if (!dropdown) return
    const box = this.anchor.getBoundingClientRect()
    const below = dropdown.getBoundingClientRect().top >= box.top
    dropdown.addClass('ai-task-link-suggest')
    dropdown.classList.toggle('is-below', below)
    dropdown.setCssProps({
      '--ai-task-link-suggest-left': `${Math.round(box.left + dropdown.win.scrollX)}px`,
      '--ai-task-link-suggest-top': `${Math.round(box.bottom + dropdown.win.scrollY + 2)}px`,
      '--ai-task-link-suggest-width': `${Math.round(box.width)}px`,
    })
  }

  close(): void {
    super.close()
    this.isOpen = false
  }
}

export function createLinkRow(parent: HTMLElement, options: LinkRowOptions): LinkRow {
  let value: LinkCandidate | null = null
  const wrap = parent.createDiv({ cls: `ai-task-link ai-task-link--${options.kind}` })
  const row = wrap.createDiv({ cls: `ai-task-link-row ai-task-link-row--${options.kind}` })
  row.createSpan({ cls: 'ai-task-link-row__icon', text: options.icon })
  const inputId = `ai-task-link-${options.kind}-${Math.random().toString(36).slice(2, 8)}`
  row.createEl('label', { cls: 'ai-task-link-row__label', text: options.label, attr: { for: inputId } })
  const field = row.createDiv({ cls: 'ai-task-link-row__field' })
  const input = field.createEl('input', {
    cls: 'ai-task-link-row__input',
    type: 'text',
    attr: { id: inputId, placeholder: options.searchPlaceholder, autocomplete: 'off', spellcheck: 'false' },
  })
  const summary = field.createDiv({ cls: 'ai-task-link-row__summary' })
  const clear = row.createEl('button', {
    cls: 'clickable-icon ai-task-link-row__clear',
    text: '×',
    attr: { type: 'button', 'aria-label': options.clearLabel, title: options.clearLabel },
  })
  const details = wrap.createEl('details', { cls: 'ai-task-link-row__details' })
  details.createEl('summary', { text: options.detailsLabel })
  const detailsBody = details.createEl('dl')
  let detailsToken = 0

  const renderDetails = async () => {
    const token = ++detailsToken
    detailsBody.empty()
    if (!value) return
    const lines = await Promise.resolve(value.preview())
    if (token !== detailsToken) return
    for (const [label, text] of lines) {
      detailsBody.createEl('dt', { text: label })
      detailsBody.createEl('dd', { text: text || '—' })
    }
    details.classList.toggle('hidden', lines.length === 0)
  }

  const syncClear = () => clear.classList.toggle('hidden', input.value === '' && value === null)
  const render = () => {
    row.classList.toggle('is-set', value !== null)
    input.value = value?.name ?? ''
    summary.setText(value?.summary ?? '')
    summary.classList.toggle('hidden', !value?.summary)
    details.classList.toggle('hidden', value === null)
    if (value === null) details.open = false
    input.setAttr('aria-label', `${options.label}: ${value ? value.name : options.unsetText}`)
    syncClear()
    void renderDetails()
  }

  const pick = (picked: LinkCandidate | null) => {
    value = picked
    render()
    options.onChange(picked)
  }

  const suggest = new LinkSuggest(options.app, input, row, options, (picked) => pick(picked))
  const closeIfOpen = () => {
    if (!suggest.isOpen) return false
    suggest.close()
    return true
  }
  let closers = openSuggests.get(parent)
  if (!closers) {
    closers = new Set()
    openSuggests.set(parent, closers)
  }
  closers.add(closeIfOpen)

  // Every candidate as soon as the box is focused, not only after typing.
  const showAll = () => {
    if (!suggest.isOpen) input.dispatchEvent(new Event('input'))
  }
  input.addEventListener('focus', showAll)
  input.addEventListener('click', showAll)
  input.addEventListener('input', syncClear)
  input.addEventListener('keydown', (event) => {
    // Enter picks in the dropdown; it must not submit the dialog.
    if (event.key === 'Enter') event.preventDefault()
  })
  // Leaving the box: an emptied box unpicks; half-typed text goes back to the pick.
  input.addEventListener('blur', () => {
    input.win.setTimeout(() => {
      if (input.doc.activeElement === input) return
      if (input.value.trim() === '') {
        if (value !== null) pick(null)
        else syncClear()
      } else if (input.value !== (value?.name ?? '')) {
        render()
      }
    }, 200)
  })
  clear.addEventListener('mousedown', (event) => event.preventDefault())
  clear.addEventListener('click', (event) => {
    event.preventDefault()
    input.value = ''
    if (value !== null) pick(null)
    else syncClear()
    input.focus()
    input.dispatchEvent(new Event('input'))
  })
  render()

  return {
    el: wrap,
    get value() {
      return value
    },
    set(picked) {
      value = picked
      render()
    },
    setVisible(visible) {
      if (!visible) closeIfOpen()
      wrap.classList.toggle('hidden', !visible)
    },
  }
}
