import { Modal, type App } from 'obsidian'
import { t } from '@/i18n'
import type { AiProposalUpdateKey } from './AiProposal'
import { renderDiffPreview } from './proposalDiff'

/** The reviewed fields, each saved only when true. */
export type ProjectUpdateApproval = Partial<Record<AiProposalUpdateKey, boolean>>

interface Preview {
  path: string
  before: string | null
  after: string
}

export type ProjectUpdateConfirmRequest = Partial<Record<AiProposalUpdateKey, Preview>>

const FIELDS = ['purpose', 'successLine', 'content', 'instructions'] as const

function fieldName(field: AiProposalUpdateKey): string {
  switch (field) {
    case 'purpose': return t('goals.template.purpose', 'Purpose')
    case 'successLine': return t('goals.template.successLine', 'Success line')
    case 'content': return t('goals.proposalConfirm.content', 'Project note')
    case 'instructions': return t('goals.proposalConfirm.instructions', 'AI instructions')
  }
}

/** Reviews text a proposal would replace: a project's note and AI instructions, or a goal's sections. */
export class ProjectUpdateConfirmModal extends Modal {
  // Obsidian sets Modal.selection on open. Only our buttons can decide this review.
  #decision: ProjectUpdateApproval | null = null

  constructor(
    app: App,
    private readonly request: ProjectUpdateConfirmRequest,
    private readonly finish: (approval: ProjectUpdateApproval | null) => void,
  ) {
    super(app)
  }

  onOpen(): void {
    if (!FIELDS.some(field => this.request[field])) {
      this.#decision = this.approval(() => false)
      this.close()
      return
    }
    this.modalEl.addClass('taskchute-modal', 'taskchute-proposal-confirm')
    this.setTitle(this.request.purpose || this.request.successLine
      ? t('goals.proposalConfirm.goalTitle', 'Review goal changes')
      : t('goals.proposalConfirm.title', 'Review project changes'))
    const root = this.contentEl
    root.createEl('p', { cls: 'taskchute-proposal-confirm__hint', text: t('goals.proposalConfirm.hint',
      'Select the changes to save. Note properties (frontmatter) stay intact.') })
    const list = root.createDiv({ cls: 'taskchute-proposal-confirm__list' })
    const checks = new Map<AiProposalUpdateKey, HTMLInputElement>()
    const footer = root.createDiv({ cls: 'taskchute-proposal-confirm__footer' })
    const cancel = footer.createEl('button', { text: t('goals.proposalConfirm.cancel', 'Cancel') })
    const save = footer.createEl('button', { cls: 'mod-cta', text: t('goals.proposalConfirm.save', 'Save selected changes') })
    save.disabled = true
    const selected = () => [...checks.values()].some(input => input.checked)
    for (const key of FIELDS) {
      const item = this.request[key]
      if (!item) continue
      const section = list.createEl('section', { cls: 'taskchute-proposal-confirm__item' })
      const label = section.createEl('label', { cls: 'taskchute-proposal-confirm__choice' })
      const input = label.createEl('input', { type: 'checkbox', attr: { 'data-field': key } })
      checks.set(key, input)
      const title = label.createDiv()
      title.createEl('strong', { text: fieldName(key) })
      if (item.before === null) title.createSpan({ cls: 'taskchute-proposal-confirm__new', text: t('goals.proposalConfirm.newFile', 'New file') })
      title.createDiv({ cls: 'taskchute-proposal-confirm__path', text: item.path })
      input.addEventListener('change', () => { save.disabled = !selected() })
      renderDiffPreview(section, item.before ?? '', item.after, {
        empty: t('goals.proposalConfirm.empty', 'Empty'),
        unchanged: t('goals.proposalConfirm.unchanged', 'No changes'),
      })
    }
    cancel.addEventListener('click', () => {
      this.#decision = this.approval(() => false)
      this.close()
    })
    save.addEventListener('click', () => {
      if (save.disabled || !selected()) return
      this.#decision = this.approval(field => checks.get(field)?.checked === true)
      this.close()
    })
  }

  private approval(checked: (field: AiProposalUpdateKey) => boolean): ProjectUpdateApproval {
    return Object.fromEntries(FIELDS.filter(field => field in this.request).map(field => [field, checked(field)]))
  }

  onClose(): void {
    this.finish(this.#decision)
    this.contentEl.empty()
  }
}
