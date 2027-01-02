import { App, Modal } from 'obsidian'
import { t } from '@/i18n'
import type { FolderKind } from '@/services/folderNames'
import { createElCompat } from '../components/domCompat'
import { createModalFooter } from '../components/modalFooter'

export interface ChooseFolderModalOptions {
  kind: FolderKind
  singular: string
  plural: string
  singularPath: string
  pluralPath: string
}

export function folderKindLabel(kind: FolderKind): string {
  switch (kind) {
    case 'task':
      return t('paths.taskFolder', 'Task folder')
    case 'log':
      return t('paths.logDataFolder', 'Log data folder')
    case 'review':
      return t('paths.reviewDataFolder', 'Review data folder')
    case 'project':
      return t('paths.projectFolder', 'Project folder')
    case 'goal':
      return t('settings.goals.folderName', 'Goal files location')
    case 'issue':
      return t('paths.issueFolder', 'Issue folder')
  }
}

class ChooseFolderModal extends Modal {
  private readonly options: ChooseFolderModalOptions
  private readonly resolve: (choice: string | null) => void
  private settled = false

  constructor(app: App, options: ChooseFolderModalOptions, resolve: (choice: string | null) => void) {
    super(app)
    this.options = options
    this.resolve = resolve
  }

  onOpen(): void {
    const { contentEl } = this
    if (typeof (contentEl as HTMLElement & { empty?: () => void }).empty === 'function') {
      contentEl.empty()
    } else {
      while (contentEl.firstChild) {
        contentEl.removeChild(contentEl.firstChild)
      }
    }
    this.modalEl?.classList.add('taskchute-modal', 'taskchute-modal--no-close', 'taskchute-confirm-modal')

    const { kind, singular, plural, singularPath, pluralPath } = this.options
    const header = createElCompat(contentEl, 'div', { cls: 'modal-header' })
    createElCompat(header, 'h3', { text: folderKindLabel(kind) })

    createElCompat(contentEl, 'p', {
      cls: 'modal-message',
      text: t(
        'chooseFolder.message',
        'Both {first} and {second} contain files. Choose which folder to use.',
        { first: singularPath, second: pluralPath },
      ),
    })

    let cancelButton: HTMLButtonElement | undefined
    createModalFooter(contentEl, [
      {
        text: t('common.cancel', 'Cancel'),
        role: 'cancel',
        ref: (button) => {
          cancelButton = button
        },
        onClick: () => {
          this.closeWith(null)
        },
      },
      {
        text: singularPath,
        role: 'primary',
        attr: { 'data-folder-choice': singular },
        onClick: () => {
          this.closeWith(singular)
        },
      },
      {
        text: pluralPath,
        role: 'primary',
        attr: { 'data-folder-choice': plural },
        onClick: () => {
          this.closeWith(plural)
        },
      },
    ])

    cancelButton?.focus()
  }

  onClose(): void {
    this.settle(null)
    if (typeof (this.contentEl as HTMLElement & { empty?: () => void }).empty === 'function') {
      this.contentEl.empty()
    } else {
      while (this.contentEl.firstChild) {
        this.contentEl.removeChild(this.contentEl.firstChild)
      }
    }
    this.modalEl?.classList.remove('taskchute-modal', 'taskchute-modal--no-close', 'taskchute-confirm-modal')
  }

  private closeWith(choice: string | null): void {
    this.settle(choice)
    this.close()
  }

  private settle(choice: string | null): void {
    if (this.settled) return
    this.settled = true
    this.resolve(choice)
  }
}

export function showChooseFolderModal(
  app: App,
  options: ChooseFolderModalOptions,
): Promise<string | null> {
  return new Promise((resolve) => {
    const modal = new ChooseFolderModal(app, options, resolve)
    modal.open()
  })
}
