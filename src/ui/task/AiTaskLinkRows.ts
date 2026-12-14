import { AbstractInputSuggest, type App } from 'obsidian'

/**
 * The goal, project and recipe rows of the add-task modal. One row per kind,
 * all picked the same way.
 *
 * Each row is a search box with Obsidian's own dropdown (AbstractInputSuggest,
 * as Settings uses for a folder): focus it to see every candidate, type to
 * narrow, click or Enter to pick; × empties it. No second modal on top of the
 * dialog, and the same on phones. Only what picking needs: no
 * status, due date or contents.
 */

export interface LinkCandidate {
  /** Stable key, e.g. the note's path. */
  id: string
  name: string
  /** Shown before the name, e.g. the parent goals ("Launch › LP"). */
  context?: string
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
  /** Shown when there are no candidates at all. */
  emptyText: string
  /** Shown when the typed text matches nothing. */
  noMatchText: string
  candidates: () => readonly LinkCandidate[] | Promise<readonly LinkCandidate[]>
  onChange: (picked: LinkCandidate | null) => void
  /**
   * Offers "+ Create “typed”" at the end of the list while the typed text is
   * no candidate's name; picking it calls this and empties the box.
   */
  create?: {
    text: (typed: string) => string
    onCreate: (name: string) => void
    /**
     * Whether a note by that name is there already, picked or not: the list
     * leaves out the picked ones, so it alone would offer to make them again.
     */
    exists?: (typed: string) => boolean
  }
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
/** The "+ Create “typed”" line. */
interface CreateLine {
  create: string
}
type Suggestion = LinkCandidate | EmptyLine | CreateLine
const isEmptyLine = (value: Suggestion): value is EmptyLine => 'empty' in value
const isCreateLine = (value: Suggestion): value is CreateLine => 'create' in value

class LinkSuggest extends AbstractInputSuggest<Suggestion> {
  isOpen = false

  constructor(
    app: App,
    input: HTMLInputElement,
    /** The box the dropdown lines up with. */
    private readonly anchor: HTMLElement,
    private readonly options: LinkRowOptions,
    private readonly onPick: (picked: LinkCandidate) => void,
    private readonly onCreate: (name: string) => void,
  ) {
    super(app, input)
  }

  protected async getSuggestions(query: string): Promise<Suggestion[]> {
    const all = await Promise.resolve(this.options.candidates())
    const typed = query.trim()
    const create: CreateLine[] =
      this.options.create &&
      typed &&
      !all.some((candidate) => candidate.name === typed) &&
      !this.options.create.exists?.(typed)
        ? [{ create: typed }]
        : []
    this.alignSoon()
    if (all.length === 0) return create.length > 0 ? create : [{ empty: this.options.emptyText }]
    const shown = filterLinkCandidates(all, query)
    if (shown.length === 0 && create.length === 0) return [{ empty: this.options.noMatchText }]
    return [...shown, ...create]
  }

  renderSuggestion(value: Suggestion, el: HTMLElement): void {
    el.addClass('ai-task-link-suggest__item')
    if (isEmptyLine(value)) {
      el.addClass('is-empty')
      el.setText(value.empty)
      return
    }
    if (isCreateLine(value)) {
      el.addClass('is-create')
      el.setText(this.options.create?.text(value.create) ?? value.create)
      return
    }
    el.setAttr('data-id', value.id)
    if (value.context) el.createDiv({ cls: 'ai-task-link-suggest__context', text: `${value.context} ›` })
    el.createDiv({ cls: 'ai-task-link-suggest__name', text: `${this.options.icon} ${value.name}` })
  }

  selectSuggestion(value: Suggestion, _evt: MouseEvent | KeyboardEvent): void {
    if (isEmptyLine(value)) return
    if (isCreateLine(value)) {
      this.onCreate(value.create)
      this.close()
      return
    }
    this.onPick(value)
    this.close()
  }

  open(): void {
    super.open()
    this.isOpen = true
    this.align()
  }

  /**
   * Lines the dropdown up with the row's box, which reads as the search box:
   * same left edge and width, just under it. Obsidian places the dropdown
   * itself (left edge of the input, its own width), so this runs after it,
   * on opening and after each new list. `suggestEl` is the dropdown's own
   * element; it is not in the typings. When Obsidian puts it above the box
   * for lack of room below, only the left edge and width change.
   */
  private align(): void {
    const dropdown = (this as unknown as { suggestEl?: HTMLElement }).suggestEl
    if (!dropdown || !this.isOpen) return
    const box = this.anchor.getBoundingClientRect()
    const below = dropdown.getBoundingClientRect().top >= box.top
    dropdown.addClass('ai-task-link-suggest')
    dropdown.setCssStyles({
      left: `${Math.round(box.left + dropdown.win.scrollX)}px`,
      width: `${Math.round(box.width)}px`,
      ...(below ? { top: `${Math.round(box.bottom + dropdown.win.scrollY + 2)}px` } : {}),
    })
  }

  /** After Obsidian has drawn and placed a new list. */
  private alignSoon(): void {
    this.anchor.win.requestAnimationFrame(() => this.align())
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
  const input = row.createEl('input', {
    cls: 'ai-task-link-row__input',
    type: 'text',
    attr: { id: inputId, placeholder: options.searchPlaceholder, autocomplete: 'off', spellcheck: 'false' },
  })
  const clear = row.createEl('button', {
    cls: 'clickable-icon ai-task-link-row__clear',
    text: '×',
    attr: { type: 'button', 'aria-label': options.clearLabel, title: options.clearLabel },
  })
  const syncClear = () => clear.classList.toggle('hidden', input.value === '' && value === null)
  const render = () => {
    row.classList.toggle('is-set', value !== null)
    input.value = value?.name ?? ''
    input.setAttr('aria-label', `${options.label}: ${value ? value.name : options.unsetText}`)
    syncClear()
  }

  const pick = (picked: LinkCandidate | null) => {
    value = picked
    render()
    options.onChange(picked)
  }

  const suggest = new LinkSuggest(
    options.app,
    input,
    row,
    options,
    (picked) => pick(picked),
    (name) => {
      input.value = ''
      syncClear()
      options.create?.onCreate(name)
    },
  )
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
    // A box emptied by hand counts as unpicked at once, not only after the
    // blur timer above: a dialog saved straight away must not send the old pick.
    get value() {
      return input.value.trim() === '' ? null : value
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
