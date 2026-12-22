import { SuggestModal, TFile, type App } from 'obsidian'
import { t } from '@/i18n'

/**
 * Picks a note to send along: the ones opened last, or one by its name or
 * path. The vault's notes are not all listed (see no-vault-enumeration).
 */
export class ChatNoteModal extends SuggestModal<TFile> {
  constructor(
    app: App,
    private readonly choose: (note: TFile) => void,
  ) {
    super(app)
    this.setPlaceholder(t('aiChat.addNote', 'Add note'))
  }

  getSuggestions(query: string): TFile[] {
    const text = query.trim()
    const recent = this.app.workspace
      .getLastOpenFiles()
      .map((path) => this.app.vault.getAbstractFileByPath(path))
      .filter((file): file is TFile => file instanceof TFile && file.extension === 'md')
    if (!text) return recent
    const named = this.app.metadataCache.getFirstLinkpathDest(text, '')
    const matching = recent.filter((file) => file !== named && file.path.toLowerCase().includes(text.toLowerCase()))
    return named?.extension === 'md' ? [named, ...matching] : matching
  }

  renderSuggestion(note: TFile, el: HTMLElement): void {
    el.createDiv({ text: note.basename })
    const folder = note.parent?.path
    if (folder && folder !== '/') el.createEl('small', { text: folder })
  }

  onChooseSuggestion(note: TFile): void {
    this.choose(note)
  }
}
