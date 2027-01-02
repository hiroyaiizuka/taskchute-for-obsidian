/**
 * One issue or hypothesis, opened (LEV-757). Like the rows, it knows nothing
 * of the screen it is on.
 */
import { setIcon, type Menu } from 'obsidian'
import { t } from '@/i18n'
import { HYPOTHESIS_STATUSES, QUESTION_STATUSES, type HypothesisStatus, type QuestionStatus } from '../IssueConfig'
import { effectiveLink } from '../IssueLinks'
import type { IssueNote } from '../IssueNoteReader'
import type { FieldsProblem } from '../IssueNoteSections'
import type { ShownCard } from '../IssueRepository'
import type { IssueScreenData } from '../IssueScreenData'
import { ancestors, type IssueNode } from '../IssueTreeModel'
import { renderCardField, type CardEditing, type CardField, type CardFieldOptions } from './IssueCardFields'
import { createStatusPill, problemLabel, statusLabel, TYPE_EMOJI, typeLabel } from './issueLabels'
import { menuButton } from './IssueTreeList'

export interface IssueCardHandlers {
  close: () => void
  /** Shows another note's card. */
  select: (node: IssueNode) => void
  openNote: () => void
  menu?: () => Menu
}

export interface IssueCardInput {
  node: IssueNode
  card: ShownCard
  data: Pick<IssueScreenData, 'goalOf' | 'nameOf'>
  /** Null for a card that is only read. */
  editing: (CardEditing & { setStatus: (status: QuestionStatus | HypothesisStatus) => void }) | null
  handlers: IssueCardHandlers
  /** Adds to the fields, once they are there. */
  afterFields?: (root: HTMLElement) => void
}

export function renderIssueCard(parent: HTMLElement, input: IssueCardInput): HTMLElement {
  const { node, card, handlers } = input
  const { note } = card
  const root = parent.createDiv({ cls: 'issue-card', attr: { 'data-issue-path': note.path } })
  const { menu } = handlers
  renderCardTop(root, () => handlers.close(), menu && { name: node.issue.title, menu })
  renderPath(root, node, handlers)

  const kind = root.createDiv({ cls: 'issue-card__kind' })
  kind.createSpan({ text: `${TYPE_EMOJI[note.type]} ${typeLabel(note.type)}` })
  createStatusPill(kind, note.status)
  const problem = problemLabel(node)
  if (problem) root.createDiv({ cls: 'issue-card__message', text: problem })
  if (card.problem) renderFieldsProblem(root, card.problem, handlers)

  const editing = card.problem ? null : input.editing
  const field = (parentEl: HTMLElement, options: Omit<CardFieldOptions, 'value'>) =>
    renderCardField(parentEl, { ...options, value: cardText(card, options.field) }, editing)
  const pair = (...fields: Omit<CardFieldOptions, 'value'>[]) => {
    const row = root.createDiv({ cls: 'issue-card__pair' })
    fields.forEach((options) => field(row, options))
  }

  field(root, { field: 'title', label: t('issues.card.title', 'Title'), kind: 'line', hideLabel: true })
  renderStatuses(root, note, editing)
  if (note.type === 'question') {
    pair(
      { field: 'aim', label: t('issues.card.questionAim', 'By when and how much'), kind: 'line' },
      { field: 'due', label: t('issues.card.questionDue', 'Due date'), kind: 'date' },
    )
    field(root, {
      field: 'background',
      label: t('issues.card.background', 'Background'),
      hint: t('issues.card.backgroundHint', 'What you know so far'),
    })
    field(root, {
      field: 'answer',
      label: t('issues.card.answer', 'Answer'),
      hint: t('issues.card.answerHint', 'No answer yet'),
    })
  } else {
    field(root, { field: 'reason', label: t('issues.card.reason', 'Why we think so') })
    field(root, { field: 'plan', label: t('issues.card.plan', 'What to try') })
    pair(
      { field: 'aim', label: t('issues.card.hypothesisAim', 'Aim'), kind: 'line' },
      { field: 'due', label: t('issues.card.hypothesisDue', 'Answer by'), kind: 'date' },
    )
    // Nothing has come of an idea yet.
    if (note.status !== 'idea') {
      pair(
        { field: 'result', label: t('issues.card.result', 'Result'), hint: t('issues.card.resultHint', 'What happened'), kind: 'line' },
        { field: 'learning', label: t('issues.card.learning', 'Learnings'), hint: t('issues.card.learningHint', 'In one line') },
      )
    }
  }
  input.afterFields?.(root)
  renderLinks(root, input)
  renderChildren(root, node, handlers)
  return root
}

/** In place of the card of a note that Obsidian could not read, as one that is not on this device yet. */
export function renderUnreadCard(parent: HTMLElement, { issue }: IssueNode, onClose: () => void): HTMLElement {
  const root = parent.createDiv({ cls: 'issue-card' })
  renderCardTop(root, onClose)
  root.createDiv({ cls: 'issue-card__kind', text: `${TYPE_EMOJI[issue.type]} ${issue.title}` })
  root.createDiv({
    cls: 'issue-card__message',
    text: notReadText(),
  })
  return root
}

export function notReadText(): string {
  return t('issues.card.notRead', 'Could not read the note. Wait a moment, then choose it in the list again.')
}

/** What the note says for a field, as the card shows it. */
export function cardText({ note, sections }: ShownCard, field: CardField): string {
  if (field === 'title') return note.title
  if (field === 'due') return note.due ?? ''
  if (field === 'aim') return String(note.aim ?? '')
  if (field === 'result') return note.type === 'hypothesis' ? String(note.result ?? '') : ''
  return sections[field] ?? ''
}

/** The way back to the list: where both show at a time, it only closes the card. */
export function renderCardTop(root: HTMLElement, onClose: () => void, more?: { name: string; menu: () => Menu }): void {
  const top = root.createDiv({ cls: 'issue-card__top' })
  const back = top.createEl('button', { cls: 'issue-card__back', attr: { type: 'button' } })
  setIcon(back.createSpan({ cls: 'goals-view__button-icon' }), 'chevron-left')
  back.createSpan({ text: t('issues.screen.back', 'List') })
  back.addEventListener('click', () => onClose())
  if (more) {
    menuButton(top, 'more-horizontal', 'issue-card__more', t('issues.screen.more', 'More for "{name}"', { name: more.name }), more.menu)
  }
  const close = top.createEl('button', {
    cls: 'clickable-icon issue-card__close',
    attr: { type: 'button', 'aria-label': t('issues.screen.closeCard', 'Close the card') },
  })
  setIcon(close, 'x')
  close.addEventListener('click', () => onClose())
}

/** The issues above, from the top down. */
function renderPath(root: HTMLElement, node: IssueNode, handlers: IssueCardHandlers): void {
  const above = ancestors(node).slice(1).reverse()
  if (above.length === 0) return
  const path = root.createDiv({ cls: 'issue-card__path' })
  for (const each of above) issueLink(path, each, `${TYPE_EMOJI.question} ${each.issue.title} ›`, handlers)
}

function issueLink(parent: HTMLElement, node: IssueNode, text: string, handlers: IssueCardHandlers): void {
  const link = parent.createEl('a', { cls: 'issue-card__issue', href: '#', text })
  link.addEventListener('click', (event) => {
    event.preventDefault()
    handlers.select(node)
  })
}

function renderFieldsProblem(root: HTMLElement, problem: FieldsProblem, handlers: IssueCardHandlers): void {
  const message = root.createDiv({ cls: 'issue-card__message is-blocking' })
  message.createDiv({ text: t(`issues.card.${problem}`) })
  const open = message.createEl('button', { attr: { type: 'button' }, text: t('issues.card.openNote', 'Open the note') })
  open.addEventListener('click', () => handlers.openNote())
}

function renderStatuses(root: HTMLElement, note: IssueNote, editing: IssueCardInput['editing']): void {
  const group = root.createDiv({ cls: 'issue-card__statuses', attr: { role: 'group' } })
  for (const status of note.type === 'question' ? QUESTION_STATUSES : HYPOTHESIS_STATUSES) {
    const isNow = status === note.status
    const button = group.createEl('button', {
      cls: `issue-card__status is-${status}${isNow ? ' is-selected' : ''}`,
      attr: { type: 'button', 'aria-pressed': String(isNow), 'data-status': status },
      text: statusLabel(status),
    })
    if (editing) {
      button.addEventListener('click', () => {
        // A tap on an iPhone leaves the focus in the field that is written in, which the card waits for.
        button.focus()
        if (!isNow) editing.setStatus(status)
      })
    }
    else button.disabled = true
  }
}

/** The goal and the project, its own or from above. Read only here. */
function renderLinks(root: HTMLElement, { node, card: { note }, data }: IssueCardInput): void {
  const box = root.createDiv({ cls: 'issue-card__part' })
  box.createDiv({ cls: 'issue-card__heading', text: t('issues.card.links', 'Linked to') })
  const link = effectiveLink(node, data.goalOf)
  const line = (label: string, name: string, from: string | null) => {
    const row = box.createDiv({ cls: 'issue-card__link' })
    row.createSpan({ cls: 'issue-card__link-kind', text: label })
    const value = row.createDiv({ cls: 'issue-card__link-value' })
    value.createSpan({ cls: 'goal-tree__inherited issue-row__link', text: name })
    if (from) value.createDiv({ cls: 'issue-card__link-from', text: from })
  }
  const fromAbove = link && link.from !== node ? t('issues.card.fromAbove', 'From the issue above') : null
  if (link?.goalPath) {
    const from = link.place.kind === 'project' ? t('issues.card.fromProject', 'From the project') : fromAbove
    line(`🎯 ${t('issues.card.goal', 'Goal')}`, `🎯 ${data.nameOf({ kind: 'goal', path: link.goalPath })}`, from)
  }
  if (link?.place.kind === 'project') {
    line(`📁 ${t('issues.card.project', 'Project')}`, `📁 ${data.nameOf(link.place)}`, fromAbove)
  }
  const broken = note.link ? [] : [note.project, note.goal].filter((each) => each !== null)
  for (const { link: name } of broken) {
    box.createDiv({ cls: 'issue-card__none', text: t('issues.card.brokenLink', '"{name}" is not found', { name }) })
  }
  if (!link && broken.length === 0) box.createDiv({ cls: 'issue-card__none', text: t('issues.card.noLink', 'Not linked yet') })
}

function renderChildren(root: HTMLElement, { children }: IssueNode, handlers: IssueCardHandlers): void {
  if (children.length === 0) return
  const box = root.createDiv({ cls: 'issue-card__part' })
  box.createDiv({ cls: 'issue-card__heading', text: t('issues.card.under', 'Under it: {count}', { count: children.length }) })
  for (const child of children) {
    const row = box.createDiv({ cls: 'issue-card__child' })
    issueLink(row, child, `${TYPE_EMOJI[child.issue.type]} ${child.issue.title}`, handlers)
    createStatusPill(row, child.issue.status)
  }
}
