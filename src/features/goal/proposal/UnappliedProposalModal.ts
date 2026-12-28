import { Modal } from 'obsidian'
import { t } from '@/i18n'
import { PURPOSE_HEADINGS, SUCCESS_LINE_HEADINGS } from '../GoalPath'
import { extractGoalSection, extractNoteBody, renderDiffPreview } from './proposalDiff'
import { ReviewError, type Choice, type Preview, type UnappliedProposalImporter } from './UnappliedProposalImporter'

export type ImportStatus = Awaited<ReturnType<UnappliedProposalImporter['apply' | 'discard']>> | 'changed' | ReviewError

export class UnappliedProposalModal extends Modal {
  private saving = false
  private closed = false
  private timer?: number

  constructor(
    private readonly importer: UnappliedProposalImporter,
    private readonly preview: Preview | string,
    private readonly finish: (status?: ImportStatus) => void,
  ) {
    super(importer.plugin.app)
  }

  dismissForSession(): boolean {
    if (this.saving) return false
    this.close()
    return true
  }

  onOpen(): void {
    this.modalEl.addClass('taskchute-modal', 'taskchute-proposal-confirm', 'taskchute-proposal-import')
    const root = this.contentEl
    const data = this.preview
    this.setTitle(typeof data === 'string' ? t('goals.proposal.review')
      : t('goals.proposal.reviewTitle', undefined, { name: data.proposal.target.name }))
    const list = root.createDiv({ cls: 'taskchute-proposal-confirm__list' })
    const footer = root.createDiv({ cls: 'taskchute-proposal-confirm__footer' })
    const cancel = footer.createEl('button', { text: t('goals.proposalConfirm.cancel') })
    const save = footer.createEl('button', { cls: 'mod-cta', text: t('goals.proposal.importSelected') })
    save.disabled = true
    cancel.addEventListener('click', () => this.close())
    const discard = footer.createEl('button', { cls: 'taskchute-proposal-import__discard', text: t('goals.proposal.discard') })
    discard.disabled = !this.importer.canDiscard()
    const start = (run: () => Promise<ImportStatus>) => {
      this.saving = true
      for (const button of [save, cancel, discard]) button.disabled = true
      void this.submit(run)
    }
    discard.addEventListener('click', () => {
      if (this.closed || this.saving || discard.disabled) return
      start(() => this.importer.discard(() => !this.closed))
    })
    const path = (text: string) => list.createDiv({ cls: 'taskchute-proposal-confirm__path', text })
    if (typeof data !== 'string') path(data.note.path)
    const warning = (text: string) => list.createDiv({ cls: 'taskchute-proposal-import__warning', text, attr: { role: 'alert' } })
    if (typeof data === 'string') {
      warning(data)
      return
    }
    list.createEl('p', { cls: 'taskchute-proposal-confirm__hint', text: t('goals.proposal.manual') })
    if (data.caution) warning(t('goals.proposal.caution'))
    if (data.proposal.target.kind === 'project' && data.proposal.update) {
      list.createEl('p', { cls: 'taskchute-proposal-confirm__hint', text: t('goals.proposalConfirm.hint') })
    }
    const checks = new Map<string, HTMLInputElement>()
    const selected = () => new Set([...checks].filter(([, input]) => input.checked && !input.disabled).map(([key]) => key))
    const refresh = () => {
      if (!this.importer.available()) {
        window.clearInterval(this.timer)
        list.empty()
        warning(t('goals.proposal.busy'))
        save.disabled = true
        discard.disabled = true
        return
      }
      save.disabled = this.saving || !selected().size
    }
    for (const item of data.items) {
      const input = renderItem(list, item, data)
      checks.set(item.key, input)
      input.addEventListener('change', refresh)
    }
    this.timer = window.setInterval(refresh, 1000)
    save.addEventListener('click', () => {
      if (this.closed || this.saving || save.disabled || !selected().size) return
      const keys = selected()
      for (const input of checks.values()) input.disabled = true
      start(() => this.importer.apply(data, keys, () => !this.closed))
    })
  }

  private async submit(run: () => Promise<ImportStatus>): Promise<void> {
    let status: ImportStatus
    try {
      status = await run()
    } catch (error) {
      status = error instanceof ReviewError ? error : 'changed'
    }
    const dismissed = this.closed
    if (!dismissed) this.close()
    this.finish(dismissed && (status === 'changed' || status instanceof ReviewError) ? undefined : status)
  }

  onClose(): void {
    if (this.closed) return
    this.closed = true
    window.clearInterval(this.timer)
    this.contentEl.empty()
    if (!this.saving) this.finish()
  }
}

function renderItem(list: HTMLElement, item: Choice, data: Preview): HTMLInputElement {
  const section = list.createEl('section', { cls: 'taskchute-proposal-confirm__item' })
  const label = section.createEl('label', { cls: 'taskchute-proposal-confirm__choice' })
  const input = label.createEl('input', { type: 'checkbox', attr: { 'data-field': item.field } })
  input.disabled = data.written.has(item.key) || data.matched.has(item.key)
  const title = label.createDiv()
  const heading = title.createEl('strong')
  if (input.disabled) title.createSpan({ cls: 'taskchute-proposal-confirm__new', text: `✓ ${t('goals.proposal.already')}` })
  const details = (lines: (string | null)[]) => title.createDiv({
    cls: 'taskchute-proposal-confirm__path', text: lines.filter(Boolean).join('\n'),
  })
  switch (item.kind) {
    case 'task':
      heading.setText(t('goals.proposal.task', undefined, { name: item.value.name }))
      details([item.value.date ?? t('goals.proposal.today'), item.value.memo])
      break
    case 'goal':
      heading.setText(t('goals.proposal.child', undefined, { name: item.value.name }))
      details([item.value.due, item.value.purpose, item.value.successLine])
      break
    case 'log':
      heading.setText(t('goals.proposal.log', undefined, { date: item.value.date }))
      details([item.value.text])
      break
    case 'update': {
      const field = item.field
      const snapshot = field === 'instructions' ? data.rules ?? data.writtenRulesForDisplay : data.note
      const goal = field === 'purpose' || field === 'successLine'
      heading.setText(goal ? t(`goals.template.${field}`) : t(`goals.proposalConfirm.${field}`))
      if (!snapshot) break
      if (!goal) details([snapshot.path, snapshot.raw === null ? t('goals.proposalConfirm.newFile') : null])
      const raw = snapshot.raw ?? ''
      const before = goal ? extractGoalSection(raw, field === 'purpose' ? PURPOSE_HEADINGS : SUCCESS_LINE_HEADINGS)
        : extractNoteBody(raw)
      renderDiffPreview(section, before, item.value, {
        empty: t('goals.proposalConfirm.empty'), unchanged: t('goals.proposalConfirm.unchanged'),
      })
      break
    }
  }
  return input
}
