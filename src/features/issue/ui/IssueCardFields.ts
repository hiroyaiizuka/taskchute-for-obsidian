/** The fields of a card: each is its own, and grows with its text. */
import { t } from '@/i18n'
import type { SectionKey } from '../IssueNoteSections'
import { onEnter } from './enterKey'

/** What is written in a card, other than the state. */
export type CardField = 'title' | 'aim' | 'due' | 'result' | SectionKey

/** What the fields do when they are written in. Without it a card is only read. */
export interface CardEditing {
  /** What was typed and is not saved, or else what the note says. */
  textOf: (field: CardField) => string
  isUnsaved: (field: CardField) => boolean
  /** The text could not be saved, and the note says something that can be shown instead. */
  hasLatest: (field: CardField) => boolean
  type: (field: CardField, text: string) => void
  /** Whether the note has the text now. What is not saved stays in the field. */
  save: (field: CardField) => Promise<boolean>
  /** `run` is called when the field may have to show something else: it was saved, or was not. */
  watch: (field: CardField, run: () => void) => void
  /** Gives up what was typed, for what the note says now. */
  showLatest: (field: CardField) => void
}

export interface CardFieldOptions {
  field: CardField
  label: string
  hint?: string
  kind?: 'text' | 'line' | 'date'
  /** What the note says. */
  value: string
  /** Left out where something else says what the field is. */
  hideLabel?: boolean
}

export function renderCardField(parent: HTMLElement, options: CardFieldOptions, editing: CardEditing | null): HTMLElement {
  const { field, label, hint = '', kind = 'text', hideLabel = false } = options
  const wrap = parent.createDiv({ cls: `issue-card__field issue-card__field--${field}` })
  const box = wrap.createEl('label', { cls: 'goals-view__field' })
  if (!hideLabel) box.createSpan({ cls: 'goals-view__label', text: label })
  const attr = { 'data-field': field, ...(hideLabel ? { 'aria-label': label } : {}) }
  // As high as its text, by a copy of it under the field (`.issue-card__grow`).
  const grow = kind === 'date' ? null : box.createDiv({ cls: 'issue-card__grow' })
  const input =
    grow?.createEl('textarea', { cls: 'goals-view__text', attr: { ...attr, rows: '1', placeholder: hint } }) ??
    box.createEl('input', { cls: 'issue-card__date', attr: { ...attr, type: 'date' } })
  const show = (text: string) => {
    input.value = text
    grow?.setAttr('data-text', text)
  }
  if (!editing) {
    show(options.value)
    input.readOnly = true
    return wrap
  }

  show(editing.textOf(field))
  let latest: HTMLElement | null = null
  const showState = (): void => {
    latest?.remove()
    latest = null
    if (!editing.hasLatest(field)) return
    latest = wrap.createEl('button', {
      cls: 'taskchute-show-latest',
      attr: { type: 'button' },
      text: t('common.showLatest', 'Show the latest'),
    })
    const button = latest
    button.addEventListener('click', () => {
      button.focus()
      editing.showLatest(field)
    })
  }
  showState()
  editing.watch(field, () => {
    // What was typed meanwhile stays; else the words are the note's, as a title is when it was made a file name.
    if (!input.validity?.badInput && !editing.isUnsaved(field) && input.value !== editing.textOf(field)) show(editing.textOf(field))
    showState()
  })
  input.addEventListener('input', () => {
    grow?.setAttr('data-text', input.value)
    // A date that is half typed reads as none.
    if (!input.validity?.badInput) editing.type(field, input.value)
  })
  input.addEventListener('blur', () => {
    if (!input.validity?.badInput) void editing.save(field)
  })
  if (kind === 'line') onEnter(input, () => input.blur())
  return wrap
}
