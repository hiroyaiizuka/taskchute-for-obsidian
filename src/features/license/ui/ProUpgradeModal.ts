import { Modal, type App } from 'obsidian'
import { t } from '@/i18n'
import { renderProUpgradePrompt } from './ProUpgradePrompt'

/** The upgrade prompt in a dialog, for menu entries that open one (LEV-432). */
export class ProUpgradeModal extends Modal {
  constructor(
    app: App,
    private readonly options: { pluginId: string; title: string; message: string },
  ) {
    super(app)
  }

  onOpen(): void {
    this.contentEl.empty()
    this.modalEl.addClass('taskchute-modal', 'taskchute-pro-upgrade-modal')
    this.setTitle(this.options.title)
    renderProUpgradePrompt(this.contentEl, {
      app: this.app,
      pluginId: this.options.pluginId,
      message: this.options.message,
    })
  }

  onClose(): void {
    this.contentEl.empty()
  }
}

export function proUpgradeTitle(): string {
  return t('proUpgrade.title', 'Upgrade to TaskChute Plus Pro')
}
