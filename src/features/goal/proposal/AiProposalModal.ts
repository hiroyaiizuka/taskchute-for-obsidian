import { Modal, type App } from 'obsidian'
import { t } from '@/i18n'
import { createElCompat } from '@/ui/components/domCompat'
import { createModalFooter } from '@/ui/components/modalFooter'
import { AI_PROPOSAL_UPDATE_KEYS, type AiProposal, type AiProposalUpdate, type AiProposalUpdateKey } from './AiProposal'

function updateLabel(key: AiProposalUpdateKey): string {
  switch (key) {
    case 'content':
      return t('goals.proposal.fields.content', 'Note body')
    case 'instructions':
      return t('goals.proposal.fields.instructions', 'AI instructions')
    case 'purpose':
      return t('goals.proposal.fields.purpose', 'Purpose')
    case 'successLine':
      return t('goals.proposal.fields.successLine', 'Success line')
  }
}

/**
 * The person's check of an AI proposal before any note is made: every item
 * with a checkbox (all on), and a date field for tasks and child goals. What
 * would be written into the target note is shown in full.
 * Resolves with what was kept, or null when cancelled.
 */
class AiProposalModal extends Modal {
  private settled = false
  private readonly kept: AiProposal

  constructor(
    app: App,
    private readonly proposal: AiProposal,
    private readonly resolve: (value: AiProposal | null) => void,
  ) {
    super(app)
    this.kept = {
      ...proposal,
      ...(proposal.update ? { update: { ...proposal.update } } : {}),
      tasks: proposal.tasks.map((task) => ({ ...task })),
      goals: proposal.goals.map((goal) => ({ ...goal })),
      log: proposal.log.map((entry) => ({ ...entry })),
    }
  }

  onOpen(): void {
    const { contentEl } = this
    contentEl.empty()
    this.modalEl?.classList.add('taskchute-modal', 'taskchute-ai-proposal-modal')
    const header = createElCompat(contentEl, 'div', { cls: 'modal-header' })
    createElCompat(header, 'h3', { text: t('goals.proposal.title', 'AI proposal - {name}', { name: this.proposal.target.name }) })
    createElCompat(contentEl, 'p', { cls: 'modal-message', text: t('goals.proposal.intro', 'Choose what to make. You can change the dates.') })

    const off = { tasks: new Set<number>(), goals: new Set<number>(), log: new Set<number>(), update: new Set<number>() }
    const updateKeys = AI_PROPOSAL_UPDATE_KEYS[this.proposal.target.kind].filter((key) => this.kept.update?.[key])

    const section = (title: string) => {
      createElCompat(contentEl, 'h4', { text: title })
      return createElCompat(contentEl, 'div', { cls: 'taskchute-ai-proposal__list' })
    }
    const row = (
      list: HTMLElement,
      label: string,
      toggle: (on: boolean) => void,
      date?: { value: string | null; set: (value: string | null) => void },
    ) => {
      const line = createElCompat(list, 'label', { cls: 'taskchute-ai-proposal__row' })
      const box = createElCompat(line, 'input', { attr: { type: 'checkbox' } })
      box.checked = true
      box.addEventListener('change', () => toggle(box.checked))
      createElCompat(line, 'span', { cls: 'taskchute-ai-proposal__name', text: label })
      if (date) {
        const input = createElCompat(line, 'input', {
          cls: 'taskchute-ai-proposal__date',
          attr: { type: 'date', placeholder: t('goals.proposal.noDate', 'Today') },
        })
        input.value = date.value ?? ''
        input.addEventListener('change', () => date.set(input.value || null))
      }
    }
    const flip = (set: Set<number>, index: number) => (on: boolean) => {
      if (on) set.delete(index)
      else set.add(index)
    }

    if (updateKeys.length > 0) {
      const list = section(t('goals.proposal.update', 'Write into the note'))
      updateKeys.forEach((key, i) => {
        row(list, updateLabel(key), flip(off.update, i))
        createElCompat(list, 'div', { cls: 'taskchute-ai-proposal__text', text: this.kept.update?.[key] ?? '' })
      })
    }
    if (this.kept.tasks.length > 0) {
      const list = section(t('goals.proposal.tasks', 'Tasks'))
      this.kept.tasks.forEach((task, i) =>
        row(list, task.name, flip(off.tasks, i), { value: task.date, set: (value) => (task.date = value) }),
      )
    }
    if (this.kept.goals.length > 0) {
      const list = section(t('goals.proposal.goals', 'Child goals'))
      this.kept.goals.forEach((goal, i) =>
        row(list, `${goal.name}：${goal.successLine}`, flip(off.goals, i), { value: goal.due, set: (value) => (goal.due = value) }),
      )
    }
    if (this.kept.log.length > 0) {
      const list = section(t('goals.proposal.log', 'Log for the goal note'))
      this.kept.log.forEach((entry, i) => row(list, `${entry.date} ${entry.text}`, flip(off.log, i)))
    }

    createModalFooter(contentEl, [
      { text: t('goals.proposal.cancel', 'Cancel'), role: 'cancel', onClick: () => this.finish(null) },
      {
        text: t('goals.proposal.create', 'Create'),
        role: 'primary',
        onClick: () => {
          const kept: AiProposal = {
            ...this.kept,
            tasks: this.kept.tasks.filter((_, i) => !off.tasks.has(i)),
            goals: this.kept.goals.filter((_, i) => !off.goals.has(i)),
            log: this.kept.log.filter((_, i) => !off.log.has(i)),
          }
          delete kept.update
          const update: AiProposalUpdate = {}
          updateKeys.forEach((key, i) => {
            if (!off.update.has(i)) update[key] = this.kept.update?.[key]
          })
          if (Object.keys(update).length > 0) kept.update = update
          this.finish(kept)
        },
      },
    ])
  }

  onClose(): void {
    // Closed without a button: nothing is made.
    this.settle(null)
    this.contentEl.empty()
  }

  private finish(value: AiProposal | null): void {
    this.settle(value)
    this.close()
  }

  private settle(value: AiProposal | null): void {
    if (this.settled) return
    this.settled = true
    this.resolve(value)
  }
}

export function confirmAiProposal(app: App, proposal: AiProposal): Promise<AiProposal | null> {
  return new Promise((resolve) => new AiProposalModal(app, proposal, resolve).open())
}
