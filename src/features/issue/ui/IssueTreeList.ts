/**
 * Issues and hypotheses as rows of a tree (LEV-757). It knows nothing of the
 * screen it is on: what a row does is in the handlers, and a part with no
 * handler is not drawn.
 */
import { setIcon, type Menu } from 'obsidian'
import { t } from '@/i18n'
import { renderTreeView, type TreeViewNode } from '@/ui/components/tree/TreeView'
import type { IssueScreenData } from '../IssueScreenData'
import type { IssueNode } from '../IssueTreeModel'
import { createStatusPill, problemLabel, TYPE_EMOJI } from './issueLabels'

export interface IssueRowHandlers {
  /** Shows the note's card. */
  select: (node: IssueNode) => void
  /** ＋ on an issue: what can be added under it. */
  addMenu?: (node: IssueNode) => Menu
  /** ⋯ and a right click. */
  menu?: (node: IssueNode) => Menu
  /** Makes the row one that can be dragged. */
  attach?: (row: HTMLElement, node: IssueNode) => void
}

export interface IssueRowInput {
  data: Pick<IssueScreenData, 'nameOf' | 'taskCount'>
  /** With what each hypothesis aims for and what came of it. */
  showValues: boolean
  handlers: IssueRowHandlers
}

export interface IssueTreeInput extends IssueRowInput {
  roots: readonly IssueNode[]
  isVisible: (node: IssueNode) => boolean
  isExpanded: (node: IssueNode) => boolean
  onToggle: (node: IssueNode) => void
  selectedPath: string | null
}

export function renderIssueTree(parent: HTMLElement, input: IssueTreeInput): HTMLElement {
  const byPath = new Map<string, IssueNode>()
  const shown = (nodes: readonly IssueNode[]): TreeViewNode<IssueNode>[] =>
    nodes.filter(input.isVisible).map((node) => {
      byPath.set(node.issue.path, node)
      return { id: node.issue.path, data: node, children: shown(node.children) }
    })
  const at = <T>(path: string, use: (node: IssueNode) => T): T | undefined => {
    const node = byPath.get(path)
    return node && use(node)
  }
  return renderTreeView(parent, {
    nodes: shown(input.roots),
    className: 'goal-tree issue-tree',
    isExpanded: (path) => at(path, input.isExpanded) ?? true,
    onToggle: (path) => void at(path, input.onToggle),
    itemAttrs: ({ id }) => ({ 'aria-selected': String(id === input.selectedPath) }),
    rowClass: ({ id, data }) =>
      `goal-tree__row issue-row issue-row--${data.issue.type}${id === input.selectedPath ? ' is-selected' : ''}`,
    renderRow: (row, { data }) => renderIssueRow(row, data, input),
  })
}

/** Fills one row: the title, then what is known about the note, then its buttons. */
export function renderIssueRow(row: HTMLElement, node: IssueNode, { data, showValues, handlers }: IssueRowInput): void {
  const { issue } = node
  handlers.attach?.(row, node)
  if (issue.type === 'hypothesis' && issue.status === 'lost') row.addClass('is-lost')
  row.addEventListener('click', (event) => {
    event.preventDefault()
    handlers.select(node)
  })

  const name = row.createEl('a', { cls: 'goal-tree__name issue-row__name', href: '#' })
  name.createSpan({ cls: 'issue-row__type', text: TYPE_EMOJI[issue.type] })
  name.createSpan({ text: issue.title })

  // One box, so that what wraps in a narrow pane starts where the title does.
  const facts = row.createDiv({ cls: 'issue-row__facts' })
  const problem = problemLabel(node)
  if (problem) facts.createSpan({ cls: 'goal-tree__count issue-row__problem', text: problem })
  if (issue.link) {
    facts.createSpan({
      cls: 'goal-tree__inherited issue-row__link',
      text: `${issue.link.kind === 'goal' ? '🎯' : '📁'} ${data.nameOf(issue.link)}`,
    })
  }
  const count = (text: string) => facts.createSpan({ cls: 'goal-tree__count', text })
  if (issue.type === 'question') {
    const hypotheses = node.children.filter((child) => child.issue.type === 'hypothesis').length
    if (hypotheses > 0) count(t('issues.count.hypotheses', 'Hypotheses {count}', { count: hypotheses }))
  } else {
    if (showValues && issue.aim !== null) count(t('issues.value.aim', 'Aim {value}', { value: issue.aim }))
    if (showValues && issue.result !== null) count(t('issues.value.result', 'Result {value}', { value: issue.result }))
    const tasks = data.taskCount(issue.path)
    if (tasks > 0) count(t('issues.count.tasks', 'Tasks {count}', { count: tasks }))
    createStatusPill(facts, issue.status)
  }
  renderActions(row, node, handlers)
}

function renderActions(row: HTMLElement, node: IssueNode, { addMenu, menu }: IssueRowHandlers): void {
  if (!addMenu && !menu) return
  const actions = row.createDiv({ cls: 'goal-tree__actions' })
  const name = node.issue.title
  if (addMenu) {
    // Nothing goes under a hypothesis here; the ⋯ of each row stays in its column.
    if (node.issue.type === 'hypothesis') actions.createSpan({ cls: 'goal-tree__slot' })
    else menuButton(actions, 'plus', 'goal-tree__add-child', t('issues.screen.addUnder', 'Add under "{name}"', { name }), () => addMenu(node))
  }
  if (!menu) return
  menuButton(actions, 'more-horizontal', 'goal-tree__more', t('issues.screen.more', 'More for "{name}"', { name }), () => menu(node))
  row.addEventListener('contextmenu', (event) => {
    event.preventDefault()
    menu(node).showAtMouseEvent(event)
  })
}

/** An icon that opens a menu under it. */
export function menuButton(parent: HTMLElement, icon: string, cls: string, label: string, menu: () => Menu): HTMLButtonElement {
  const button = parent.createEl('button', {
    cls: `clickable-icon ${cls}`,
    attr: { type: 'button', 'aria-label': label, 'aria-haspopup': 'menu' },
  })
  setIcon(button, icon)
  button.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    button.focus()
    const { right, bottom } = button.getBoundingClientRect()
    menu().showAtPosition({ x: right, y: bottom + 4, left: true }, button.doc)
  })
  return button
}
