import { Modal, type App } from 'obsidian'
import { t } from '@/i18n'
import { renderDiffPreview } from './proposalDiff'

export interface ProjectUpdateApproval {
  content: boolean
  instructions: boolean
}

interface Preview {
  path: string
  before: string | null
  after: string
}

export interface ProjectUpdateConfirmRequest {
  content?: Preview
  instructions?: Preview
}

export class ProjectUpdateConfirmModal extends Modal {
  // Closing without a decision interrupts the review. Only Cancel discards pending changes.
  private selection: ProjectUpdateApproval | null = null

  constructor(
    app: App,
    private readonly request: ProjectUpdateConfirmRequest,
    private readonly finish: (approval: ProjectUpdateApproval | null) => void,
  ) {
    super(app)
  }

  onOpen(): void {
    if (!this.request.content && !this.request.instructions) {
      this.selection = { content: false, instructions: false }
      this.close()
      return
    }
    this.modalEl.addClass('taskchute-modal', 'taskchute-proposal-confirm')
    this.setTitle(t('goals.proposalConfirm.title', 'Review project changes'))
    const root = this.contentEl
    root.createEl('p', { cls: 'taskchute-proposal-confirm__hint', text: t('goals.proposalConfirm.hint',
      'Select the changes to save. Note properties (frontmatter) stay intact.') })
    const list = root.createDiv({ cls: 'taskchute-proposal-confirm__list' })
    const checks = new Map<keyof ProjectUpdateApproval, HTMLInputElement>()
    const footer = root.createDiv({ cls: 'taskchute-proposal-confirm__footer' })
    const cancel = footer.createEl('button', { text: t('goals.proposalConfirm.cancel', 'Cancel') })
    const save = footer.createEl('button', { cls: 'mod-cta', text: t('goals.proposalConfirm.save', 'Save selected changes') })
    save.disabled = true
    const selected = () => [...checks.values()].some(input => input.checked)
    for (const key of ['content', 'instructions'] as const) {
      const item = this.request[key]
      if (!item) continue
      const section = list.createEl('section', { cls: 'taskchute-proposal-confirm__item' })
      const label = section.createEl('label', { cls: 'taskchute-proposal-confirm__choice' })
      const input = label.createEl('input', { type: 'checkbox', attr: { 'data-field': key } })
      checks.set(key, input)
      const title = label.createDiv()
      title.createEl('strong', { text: key === 'content' ? t('goals.proposalConfirm.content', 'Project note')
        : t('goals.proposalConfirm.instructions', 'AI instructions') })
      if (item.before === null) title.createSpan({ cls: 'taskchute-proposal-confirm__new', text: t('goals.proposalConfirm.newFile', 'New file') })
      title.createDiv({ cls: 'taskchute-proposal-confirm__path', text: item.path })
      input.addEventListener('change', () => { save.disabled = !selected() })
      renderDiffPreview(section, item.before ?? '', item.after, {
        empty: t('goals.proposalConfirm.empty', 'Empty'),
        unchanged: t('goals.proposalConfirm.unchanged', 'No changes'),
      })
    }
    cancel.addEventListener('click', () => {
      this.selection = { content: false, instructions: false }
      this.close()
    })
    save.addEventListener('click', () => {
      if (save.disabled || !selected()) return
      this.selection = { content: checks.get('content')?.checked === true, instructions: checks.get('instructions')?.checked === true }
      this.close()
    })
  }

  onClose(): void {
    this.finish(this.selection)
    this.contentEl.empty()
  }
}
