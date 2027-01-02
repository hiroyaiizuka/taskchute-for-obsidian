import { Notice, type TFile } from 'obsidian'
import { t } from '@/i18n'
import type { TaskChutePluginLike } from '@/types'
import { createNameModal } from '@/ui/components/NameModal'
import { getIssueFolderPath } from './IssueConfig'
import { IssueRepository } from './IssueRepository'
import { newNoteOf, refusalText } from './ui/issueLabels'

/** "Create issue": asks for the title of an issue at the top. The dialog stays until there is a note. */
export function openCreateIssue(
  { app, settings }: Pick<TaskChutePluginLike, 'app' | 'settings'>,
  onCreated: (file: TFile) => void,
): void {
  const folder = getIssueFolderPath(settings)
  if (!folder) {
    new Notice(t('issues.screen.folderUnset', 'Choose a folder for issues in the settings first.'))
    return
  }
  const modal = createNameModal({
    app,
    title: t('issues.command.create', 'Create issue'),
    label: t('issues.add.titleLabel', 'Title'),
    placeholder: t('issues.add.createHint', 'Why does it not work?'),
    submitText: t('issues.add.createSubmit', 'Create'),
    cancelText: t('common.cancel', 'Cancel'),
    closeLabel: t('common.close', 'Close'),
  })
  const create = async () => {
    modal.submitButton.disabled = true
    try {
      const title = modal.input.value
      const file = await new IssueRepository(app, folder).create({ ...newNoteOf('question'), title, parent: null })
      modal.close()
      onCreated(file)
    } catch (error) {
      const refusal = refusalText(error)
      if (!refusal) console.error('[Issues] Could not create the issue', error)
      modal.warning.setText(refusal ?? t('issues.refused.failed', 'Could not save.'))
      modal.warning.removeClass('hidden')
      modal.submitButton.disabled = false
      modal.input.focus()
    }
  }
  modal.form.addEventListener('submit', (event) => {
    event.preventDefault()
    if (!modal.submitButton.disabled) void create()
  })
}
