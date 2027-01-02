/** The row an issue or hypothesis is added with, one after another (LEV-757). */
import { setIcon } from 'obsidian'
import { t } from '@/i18n'
import type { IssueType } from '../IssueConfig'
import type { IssueNote } from '../IssueNoteReader'
import { onEnter } from './enterKey'
import { TYPE_EMOJI } from './issueLabels'

/** What is being added: kept by the screen, so that it outlives the row when the list is drawn again. */
export interface AddingIssue {
  type: IssueType
  /** The issue it goes under, as it was shown when the row was opened; null for the top. */
  parent: IssueNote | null
  text: string
  /** Words are being converted: the input must not be taken away meanwhile. */
  isConverting: boolean
}

export interface AddIssueHandlers {
  /** The row is empty by then, for the next one. */
  add: (title: string) => void
  cancel: () => void
  /** A conversion is over. */
  onConverted: () => void
}

/** Puts the row under `item`, the tree's item of its parent, or at the end of `list`. */
export function renderAddRow(list: HTMLElement, item: HTMLElement | null, adding: AddingIssue, handlers: AddIssueHandlers): void {
  const children =
    item?.querySelector<HTMLElement>(':scope > .taskchute-tree__children') ?? item?.createDiv({ cls: 'taskchute-tree__children' })
  const row = (children ?? list)
    .createDiv({ cls: 'taskchute-tree__item is-leaf issue-add' })
    .createDiv({ cls: 'taskchute-tree__row goal-tree__row issue-add__row' })
  row.createSpan({ cls: 'taskchute-tree__spacer' })
  row.createSpan({ text: TYPE_EMOJI[adding.type] })
  const label =
    adding.type === 'question'
      ? t('issues.add.questionHint', 'Write an issue (such as: Why is it that …?)')
      : t('issues.add.hypothesisHint', 'Write a hypothesis (such as: If we …, then …)')
  const input = row.createEl('input', {
    cls: 'issue-add__input',
    attr: { type: 'text', placeholder: label, 'aria-label': label },
  })
  input.value = adding.text
  input.addEventListener('input', () => {
    adding.text = input.value
  })
  input.addEventListener('compositionstart', () => {
    adding.isConverting = true
  })
  input.addEventListener('compositionend', () => {
    adding.isConverting = false
    handlers.onConverted()
  })
  const submit = () => {
    const title = input.value
    input.value = adding.text = ''
    handlers.add(title)
  }
  onEnter(input, submit)
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !event.isComposing) handlers.cancel()
  })
  const button = row.createEl('button', { attr: { type: 'button' }, text: t('issues.add.submit', 'Add') })
  button.addEventListener('click', () => {
    submit()
    input.focus()
  })
  const cancel = row.createEl('button', {
    cls: 'clickable-icon',
    attr: { type: 'button', 'aria-label': t('issues.add.cancel', 'Stop adding') },
  })
  setIcon(cancel, 'x')
  cancel.addEventListener('click', () => handlers.cancel())
}
