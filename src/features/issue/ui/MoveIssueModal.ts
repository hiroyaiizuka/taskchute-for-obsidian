import { SuggestModal, type App } from 'obsidian'
import { t } from '@/i18n'
import { ancestors, type IssueNode } from '../IssueTreeModel'
import { TYPE_EMOJI } from './issueLabels'

/** Picks the issue a note goes under: what a drag onto it does, without a drag. */
export class MoveIssueModal extends SuggestModal<IssueNode> {
  constructor(
    app: App,
    node: IssueNode,
    private readonly targets: readonly IssueNode[],
    private readonly onPick: (target: IssueNode) => void,
  ) {
    super(app)
    this.setPlaceholder(t('issues.move.placeholder', 'Put "{name}" under …', { name: node.issue.title }))
    this.emptyStateText = t('issues.move.none', 'No issue it can go under')
  }

  getSuggestions(query: string): IssueNode[] {
    const typed = query.trim().toLowerCase()
    return this.targets.filter(({ issue }) => issue.title.toLowerCase().includes(typed))
  }

  renderSuggestion(target: IssueNode, el: HTMLElement): void {
    el.createDiv({ text: `${TYPE_EMOJI.question} ${target.issue.title}` })
    const above = ancestors(target).slice(1).reverse()
    if (above.length > 0) el.createDiv({ cls: 'goal-tree__count', text: above.map(({ issue }) => issue.title).join(' › ') })
  }

  onChooseSuggestion(target: IssueNode): void {
    this.onPick(target)
  }
}
