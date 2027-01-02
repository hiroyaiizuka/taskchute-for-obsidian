/**
 * The issue screen's filter (LEV-757), with the looks of the goal tree's: one
 * icon that lights up while anything can be hidden, and a panel of chips that
 * apply at once. Under them is how many are hidden.
 */
import { setIcon } from 'obsidian'
import { t } from '@/i18n'
import { HYPOTHESIS_STATUSES } from '../IssueConfig'
import { CLEARED_ISSUE_FILTER, isNarrowing, type IssueScreenFilter } from '../IssueScreenFilter'
import { statusLabel } from './issueLabels'

export interface IssueFilterOptions {
  filter: IssueScreenFilter
  hidden: number
  isOpen: boolean
  onChange: (filter: IssueScreenFilter) => void
  onOpen: (isOpen: boolean) => void
  /** The lost hypotheses, shown or not, and what trashes them all. */
  lost: { count: number; trash: () => void }
}

export function renderIssueFilter(parent: HTMLElement, options: IssueFilterOptions): void {
  const { filter, hidden, isOpen } = options
  const isActive = isNarrowing(filter)
  const wrap = parent.createDiv({ cls: 'goal-tree-filter issue-filter' })
  if (hidden > 0) wrap.createSpan({ cls: 'goal-tree__count issue-filter__hidden', text: hiddenText(hidden) })
  const label = t('issues.filter.button', 'Filter')
  const button = wrap.createEl('button', {
    cls: `clickable-icon goal-tree-filter__button${isActive ? ' is-active' : ''}${isOpen ? ' is-open' : ''}`,
    attr: { type: 'button', 'aria-label': label, 'aria-haspopup': 'dialog', 'aria-expanded': String(isOpen) },
  })
  setIcon(button, 'list-filter')
  if (isActive) button.createSpan({ cls: 'goal-tree-filter__dot', attr: { 'aria-hidden': 'true' } })
  button.addEventListener('click', (event) => {
    // A click anywhere else closes the panel.
    event.stopPropagation()
    options.onOpen(!isOpen)
  })
  if (isOpen) renderPanel(wrap, options)
}

function renderPanel(wrap: HTMLElement, { filter, hidden, onChange, lost }: IssueFilterOptions): void {
  const panel = wrap.createDiv({ cls: 'goal-tree-filter__panel issue-filter__panel', attr: { role: 'dialog' } })
  panel.addEventListener('click', (event) => event.stopPropagation())

  const statuses = section(panel, t('issues.filter.status', 'State of the hypotheses'))
  for (const status of HYPOTHESIS_STATUSES) {
    const isOn = filter.statuses.includes(status)
    chip(statuses, status, statusLabel(status), isOn, () =>
      onChange({
        ...filter,
        statuses: HYPOTHESIS_STATUSES.filter((each) => (each === status ? !isOn : filter.statuses.includes(each))),
      }),
    )
  }
  const links = section(panel, t('issues.filter.link', 'Link'))
  const byLink = (link: 'linked' | 'unlinked', text: string) => {
    const isOn = filter.link === link
    chip(links, link, text, isOn, () => onChange({ ...filter, link: isOn ? 'all' : link }))
  }
  byLink('linked', t('issues.filter.linked', 'Linked to a goal or project'))
  byLink('unlinked', t('issues.filter.unlinked', 'Not linked yet'))
  const show = section(panel, t('issues.filter.show', 'How it looks'))
  chip(show, 'values', t('issues.filter.values', 'Show aims and results'), filter.showValues, () =>
    onChange({ ...filter, showValues: !filter.showValues }),
  )
  chip(show, 'answered', t('issues.filter.hideAnswered', 'Hide answered issues'), filter.hideAnswered, () =>
    onChange({ ...filter, hideAnswered: !filter.hideAnswered }),
  )

  const footer = panel.createDiv({ cls: 'goal-tree-filter__footer' })
  footer.createSpan({
    cls: 'goal-tree-filter__hidden',
    text: hidden > 0 ? hiddenText(hidden) : t('issues.filter.allShown', 'Everything is shown'),
  })
  if (isNarrowing(filter)) {
    const clear = footer.createEl('a', { cls: 'goal-tree-filter__clear', href: '#', text: t('issues.filter.clear', 'Clear all') })
    clear.addEventListener('click', (event) => {
      event.preventDefault()
      onChange({ ...CLEARED_ISSUE_FILTER, showValues: filter.showValues })
    })
  }
  if (lost.count > 0) {
    const trash = panel.createEl('button', {
      cls: 'issue-filter__trash',
      attr: { type: 'button' },
      text: t('issues.filter.trashLost', 'Delete all lost hypotheses ({count})', { count: lost.count }),
    })
    trash.addEventListener('click', () => lost.trash())
  }
}

function hiddenText(count: number): string {
  return t('issues.filter.hidden', '{count} hidden', { count })
}

function section(panel: HTMLElement, heading: string): HTMLElement {
  const group = panel.createDiv({ attr: { role: 'group' } })
  group.createDiv({ cls: 'goal-tree-filter__heading', text: heading })
  return group.createDiv({ cls: 'goal-tree-filter__options' })
}

function chip(parent: HTMLElement, value: string, label: string, isOn: boolean, onPick: () => void): void {
  const button = parent.createEl('button', {
    cls: `goal-tree-filter__choice${isOn ? ' is-selected' : ''}`,
    attr: { type: 'button', 'aria-pressed': String(isOn), 'data-value': value },
    text: label,
  })
  button.addEventListener('click', onPick)
}
