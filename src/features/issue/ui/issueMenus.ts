/** What ＋, ⋯ and a right click on an issue or hypothesis offer (LEV-757). */
import { Menu, type MenuItem } from 'obsidian'
import { t } from '@/i18n'
import { HYPOTHESIS_STATUSES, type HypothesisStatus, type IssueType, type QuestionStatus } from '../IssueConfig'
import type { IssueNode, IssueTree } from '../IssueTreeModel'
import { canGoUnder, type IssueDropPosition } from '../IssueTreeMove'
import { statusLabel, TYPE_EMOJI } from './issueLabels'

export interface IssueMenuHandlers {
  /** Left out in the menu of the card itself. */
  select?: (node: IssueNode) => void
  openNote: (node: IssueNode) => void
  setStatus: (node: IssueNode, status: QuestionStatus | HypothesisStatus) => void
  moveBeside: (node: IssueNode, target: IssueNode, position: IssueDropPosition) => void
  /** Asks for the issue it goes under. */
  moveUnder: (node: IssueNode, targets: IssueNode[]) => void
  moveToTop: (node: IssueNode) => void
  trash: (node: IssueNode) => void
}

export function issueAddMenu(node: IssueNode, add: (type: IssueType, parent: IssueNode) => void): Menu {
  const menu = new Menu()
  const item = (type: IssueType, title: string) =>
    menu.addItem((each) => each.setTitle(`${TYPE_EMOJI[type]} ${title}`).onClick(() => add(type, node)))
  item('hypothesis', t('issues.add.hypothesis', 'Add a hypothesis'))
  item('question', t('issues.add.question', 'Add an issue'))
  return menu
}

export function issueMenu(
  node: IssueNode,
  tree: IssueTree,
  isVisible: (node: IssueNode) => boolean,
  handlers: IssueMenuHandlers,
): Menu {
  const { issue } = node
  const menu = new Menu()
  const { select } = handlers
  if (select) item(menu, t('issues.menu.open', 'Open the card'), 'panel-right', () => select(node))
  item(menu, t('issues.card.openNote', 'Open the note'), 'file-text', () => handlers.openNote(node))
  if (issue.type === 'question') {
    const next = issue.status === 'open' ? 'answered' : 'open'
    const title = next === 'answered' ? statusLabel(next) : t('issues.menu.reopen', 'Back to thinking')
    item(menu, title, next === 'answered' ? 'check' : 'undo-2', () => handlers.setStatus(node, next))
  } else {
    menu.addItem((each) => {
      const states = submenuOf(each.setTitle(t('issues.card.status', 'State')).setIcon('circle-dot'))
      for (const status of HYPOTHESIS_STATUSES) {
        states.addItem((state) =>
          state
            .setTitle(statusLabel(status))
            .setChecked(status === issue.status)
            .onClick(() => status !== issue.status && handlers.setStatus(node, status)),
        )
      }
    })
  }
  addMoves(menu, node, tree, isVisible, handlers)
  menu.addItem((each) =>
    each
      .setTitle(t('issues.trash.confirm', 'Delete'))
      .setIcon('trash-2')
      .setWarning(true)
      .onClick(() => handlers.trash(node)),
  )
  return menu
}

/** Only the moves that are possible, and no "Move" when none is. */
function addMoves(
  menu: Menu,
  node: IssueNode,
  tree: IssueTree,
  isVisible: (node: IssueNode) => boolean,
  handlers: IssueMenuHandlers,
): void {
  // One step among what is on the screen, whatever is hidden between.
  const beside = (node.parent?.children ?? tree.roots).filter((each) => each === node || isVisible(each))
  const [previous, next] = [beside[beside.indexOf(node) - 1], beside[beside.indexOf(node) + 1]]
  const canStay = canGoUnder(tree, node.issue.path, node.parent?.issue.path ?? null)
  const targets = [...tree.byPath.values()].filter(
    (each) => each !== node.parent && canGoUnder(tree, node.issue.path, each.issue.path),
  )
  const moves: [boolean, string, string, () => void][] = [
    [canStay && !!previous, t('issues.move.up', 'Up'), 'arrow-up', () => handlers.moveBeside(node, previous, 'before')],
    [canStay && !!next, t('issues.move.down', 'Down'), 'arrow-down', () => handlers.moveBeside(node, next, 'after')],
    [targets.length > 0, t('issues.move.under', 'Under another issue …'), 'corner-down-right', () => handlers.moveUnder(node, targets)],
    [canMoveToTop(node), t('issues.move.top', 'To the top'), 'arrow-up-to-line', () => handlers.moveToTop(node)],
  ]
  const possible = moves.filter(([isPossible]) => isPossible)
  if (possible.length === 0) return
  menu.addItem((each) => {
    const submenu = submenuOf(each.setTitle(t('issues.move.title', 'Move')).setIcon('move'))
    for (const [, title, icon, run] of possible) item(submenu, title, icon, run)
  })
}

/** An issue that is under another one, or at the top though it names one. */
function canMoveToTop({ issue, parent, problem }: IssueNode): boolean {
  return issue.type === 'question' && (parent !== null || problem !== null)
}

function item(menu: Menu, title: string, icon: string, run: () => void): void {
  menu.addItem((each) => each.setTitle(title).setIcon(icon).onClick(run))
}

/** `setSubmenu` works in every Obsidian this plugin supports, but its types leave it out. */
function submenuOf(each: MenuItem): Menu {
  return (each as MenuItem & { setSubmenu(): Menu }).setSubmenu()
}
