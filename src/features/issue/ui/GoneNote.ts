/** What was typed and is in no note, where no card can have it (LEV-757): it is only shown to copy. */
import { t } from '@/i18n'
import { copyButton } from '@/features/ai-task/ui/chat/chatDom'
import type { IssueType } from '../IssueConfig'
import { renderCardTop } from './IssueCard'
import { renderCardField, type CardField } from './IssueCardFields'
import type { Draft } from './issueDrafts'

type Drafts = ReadonlyMap<CardField, Draft>

export interface GoneNoteHandlers {
  /** Left out when the card under it has this. */
  close?: () => void
  /** The texts are not needed. */
  discard: () => void
}

/** The note is not there any more. */
export function renderGoneNote(parent: HTMLElement, drafts: Drafts, handlers: GoneNoteHandlers): void {
  const root = parent.createDiv({ cls: 'issue-card issue-gone' })
  if (handlers.close) renderCardTop(root, handlers.close)
  const [first] = drafts.values()
  const message = root.createDiv({ cls: 'issue-card__message is-blocking' })
  message.createDiv({ text: t('issues.gone.title', 'The note is not there') })
  message.createDiv({
    text: t('issues.gone.hint', '"{name}" was deleted, or renamed elsewhere. What you wrote is not saved. Copy what you need.', {
      name: first.shown.note.title,
    }),
  })
  renderDraftTexts(root, drafts)
  renderDiscard(root, handlers.discard)
}

/** The note is there, but this screen has no card of it, as while issues are off. */
export function renderUnsavedNote(parent: HTMLElement, name: string, drafts: Drafts, handlers: Required<GoneNoteHandlers>): void {
  const root = parent.createDiv({ cls: 'issue-card' })
  renderCardTop(root, handlers.close)
  renderUnsavedTexts(root, name, drafts, handlers.discard)
}

/** The note is there, and nothing on its card takes these texts. */
export function renderUnsavedTexts(root: HTMLElement, name: string, drafts: Drafts, discard: () => void): void {
  root.createDiv({ cls: 'issue-card__message', text: unsavedText(name) })
  renderDraftTexts(root, drafts)
  renderDiscard(root, discard)
}

function renderDiscard(root: HTMLElement, discard: () => void): void {
  const button = root.createEl('button', {
    cls: 'issue-gone__discard',
    attr: { type: 'button' },
    text: t('issues.gone.discard', 'Discard this text'),
  })
  button.addEventListener('click', () => {
    // A tap on an iPhone can leave the cursor in the text, and the card waits for that.
    button.focus()
    discard()
  })
}

/** A line in the list for a note with a text that is not on the screen. */
export function renderUnsavedLine(parent: HTMLElement, name: string, open: () => void): void {
  const line = parent.createDiv({ cls: 'issues-view__place issues-view__unsaved' })
  line.createSpan({ text: unsavedText(name) })
  line.createEl('button', { attr: { type: 'button' }, text: t('issues.unsaved.open', 'Open') }).addEventListener('click', () => open())
}

export function renderDraftTexts(root: HTMLElement, drafts: Drafts): void {
  for (const [field, { text, shown }] of drafts) {
    const options = { field, label: fieldLabel(field, shown.note.type), value: text, kind: field === 'due' ? 'date' : 'text' } as const
    copyButton(renderCardField(root, options, null), () => text).addClass('issue-gone__copy')
  }
}

/** Says on a card that is still written in whether its note is gone: the field, and the cursor in it, stay. */
export function markGone(cardEl: HTMLElement, isGone: boolean): void {
  const mark = cardEl.querySelector('.issue-card__gone')
  const card = cardEl.querySelector('.issue-card:not(.issue-gone)')
  if (!isGone) mark?.remove()
  else if (card && !mark) {
    const text = t('issues.gone.typing', 'The note is not there. What you wrote is not saved')
    card.querySelector('.issue-card__top')?.after(card.createDiv({ cls: 'issue-card__message is-blocking issue-card__gone', text }))
  }
}

function unsavedText(name: string): string {
  return t('issues.unsaved.text', 'Text for "{name}" is not saved', { name })
}

function fieldLabel(field: CardField, type: IssueType): string {
  if (field === 'aim') return type === 'question' ? t('issues.card.questionAim', 'By when and how much') : t('issues.card.hypothesisAim', 'Aim')
  if (field === 'due') return type === 'question' ? t('issues.card.questionDue', 'Due date') : t('issues.card.hypothesisDue', 'Answer by')
  return t(`issues.card.${field}`)
}
