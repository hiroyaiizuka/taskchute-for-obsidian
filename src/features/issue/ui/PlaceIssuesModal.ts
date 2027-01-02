import { Modal, Notice, type App } from 'obsidian'
import { t } from '@/i18n'
import { createModalFooter } from '@/ui/components/modalFooter'
import { issueTitle } from '../IssueFileName'
import type { IssuePlacement, IssuePlacementResult } from '../IssuePlacement'
import { refusalText } from './issueLabels'

/**
 * Puts notes under the issue written in them by hand, many at once: the list
 * of which goes where, then, once agreed to, what could not be written and why.
 */
export class PlaceIssuesModal extends Modal {
  constructor(
    app: App,
    private readonly placements: readonly IssuePlacement[],
    private readonly place: (placements: readonly IssuePlacement[]) => Promise<IssuePlacementResult>,
  ) {
    super(app)
  }

  onOpen(): void {
    this.modalEl.addClass('taskchute-modal')
    this.setTitle(t('issues.place.title', 'Put these under their issues ({count})', { count: this.placements.length }))
    this.list(this.placements.map((placement) => ({ placement, note: '' })))
    createModalFooter(this.contentEl, [
      { text: t('common.cancel', 'Cancel'), role: 'cancel', onClick: () => this.close() },
      { text: t('issues.place.confirm', 'Put them there'), role: 'primary', onClick: () => void this.run() },
    ])
  }

  onClose(): void {
    this.contentEl.empty()
  }

  private async run(): Promise<void> {
    this.contentEl.querySelectorAll('button').forEach((button) => {
      button.disabled = true
    })
    const { placed, left } = await this.place(this.placements)
    if (left.length === 0) {
      this.close()
      return
    }
    const title = t('issues.place.leftTitle', 'Put {count} there. These were left:', { count: placed.length })
    // Closed meanwhile: what was left is still told.
    if (!this.contentEl.isConnected) {
      new Notice([title, ...left.map(({ placement }) => nameOf(placement.path))].join('\n'))
      return
    }
    this.contentEl.empty()
    this.setTitle(title)
    this.list(
      left.map((each) => ({
        placement: each.placement,
        note:
          each.reason === 'changed'
            ? t('issues.place.changed', 'It changed meanwhile')
            : (refusalText(each.error) ?? t('issues.place.failed', 'The note could not be written')),
      })),
    )
    createModalFooter(this.contentEl, [{ text: t('common.close', 'Close'), role: 'primary', onClick: () => this.close() }])
  }

  private list(items: readonly { placement: IssuePlacement; note: string }[]): void {
    const list = this.contentEl.createEl('ul', { cls: 'issue-place' })
    for (const { placement, note } of items) {
      const item = list.createEl('li')
      item.createDiv({ text: nameOf(placement.path) })
      item.createDiv({ cls: 'goal-tree__count', text: `→ ${nameOf(placement.parentPath)}` })
      if (note) item.createDiv({ cls: 'issue-card__message', text: note })
    }
  }
}

function nameOf(path: string): string {
  return issueTitle(path.replace(/^.*\/|\.md$/g, ''))
}
