/** What was typed into a note that is not there any more (LEV-757): it is saved nowhere, only shown to copy. */
import { t } from '@/i18n'
import { copyButton } from '@/features/ai-task/ui/chat/chatDom'
import type { IssueType } from '../IssueConfig'
import { renderCardTop } from './IssueCard'
import { renderCardField, type CardField } from './IssueCardFields'
import type { Draft } from './issueDrafts'

export interface GoneNoteHandlers {
  /** Left out when the card under it has this. */
  close?: () => void
  /** The texts are not needed. */
  discard: () => void
}

export function renderGoneNote(parent: HTMLElement, drafts: ReadonlyMap<CardField, Draft>, handlers: GoneNoteHandlers): void {
  const root = parent.createDiv({ cls: 'issue-card issue-gone' })
  if (handlers.close) renderCardTop(root, handlers.close)
  const [first] = drafts.values()
  const message = root.createDiv({ cls: 'issue-card__message is-blocking' })
  message.createDiv({ text: goneText() })
  message.createDiv({
    text: t('issues.gone.hint', '"{name}" was deleted, or renamed elsewhere. What you wrote is not saved. Copy what you need.', {
      name: first.shown.note.title,
    }),
  })
  for (const [field, { text, shown }] of drafts) {
    const options = { field, label: fieldLabel(field, shown.note.type), value: text, kind: field === 'due' ? 'date' : 'text' } as const
    copyButton(renderCardField(root, options, null), () => text).addClass('issue-gone__copy')
  }
  const discard = root.createEl('button', {
    cls: 'issue-gone__discard',
    attr: { type: 'button' },
    text: t('issues.gone.discard', 'Discard this text'),
  })
  discard.addEventListener('click', () => handlers.discard())
}

/** Says on a card that is still written in whether its note is gone: the field, and the cursor in it, stay. */
export function markGone(cardEl: HTMLElement, isGone: boolean): void {
  const mark = cardEl.querySelector('.issue-card__gone')
  const card = cardEl.querySelector('.issue-card:not(.issue-gone)')
  if (!isGone) mark?.remove()
  else if (card && !mark) {
    card.querySelector('.issue-card__top')?.after(card.createDiv({ cls: 'issue-card__message is-blocking issue-card__gone', text: goneText() }))
  }
}

function goneText(): string {
  return t('issues.gone.title', 'The note is not there')
}

function fieldLabel(field: CardField, type: IssueType): string {
  if (field === 'aim') return type === 'question' ? t('issues.card.questionAim', 'By when and how much') : t('issues.card.hypothesisAim', 'Aim')
  if (field === 'due') return type === 'question' ? t('issues.card.questionDue', 'Due date') : t('issues.card.hypothesisDue', 'Answer by')
  return t(`issues.card.${field}`)
}
