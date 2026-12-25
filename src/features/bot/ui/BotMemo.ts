import { ChangedElsewhereError, noticeChangedElsewhere } from '@/utils/changedElsewhere'
import { dropUnsavedText, hideLatestButton, keepUnsavedText, showLatestButton, unsavedText } from '@/ui/components/unsavedText'
import { Notice } from 'obsidian'
import { t } from '@/i18n'
import { iconButton } from '@/features/ai-task/ui/chat/chatDom'
import type { BotStore } from '../BotStore'
import { AGENTS_NOTE, MEMORY_NOTE, SOUL_NOTE } from '../botNoteNames'
import type { Bot } from '../botTypes'

/** The notes a Bot goes by, written in place, and its skills. */
export class BotMemo {
  private disposed = false
  private readonly skillsEl: HTMLElement

  constructor(
    private readonly el: HTMLElement,
    private readonly bot: Bot,
    private readonly store: BotStore,
    private readonly openNote: (path: string) => void,
  ) {
    this.note(SOUL_NOTE, t('bot.memo.soul', 'Who this bot is, and what it does'))
    this.note(AGENTS_NOTE, t('bot.memo.agents', 'How it works, and what it keeps to'))
    this.note(MEMORY_NOTE, t('bot.memo.memory', 'What this bot remembers. The nightly tidy-up rewrites it'))
    this.skillsEl = this.el.createDiv({ cls: 'bot-memo__skills' })
    this.drawSkills()
  }

  /** What is being written is saved. */
  destroy(): void {
    this.el.querySelectorAll('textarea').forEach((field) => field.dispatchEvent(new Event('change')))
    this.disposed = true
  }

  /** Shows what was written elsewhere, except over what is being typed here. */
  async update(): Promise<void> {
    this.drawSkills()
    for (const field of Array.from(this.el.querySelectorAll('textarea'))) {
      const text = await this.store.readNote(this.pathOf(field.dataset.note ?? ''))
      if (this.disposed) return
      if (field.value !== field.dataset.saved || text === field.dataset.saved) continue
      field.value = text
      field.dataset.saved = text
    }
  }

  private drawSkills(): void {
    // Not there yet while the notes above are made.
    if (!this.skillsEl) return
    this.skillsEl.empty()
    const files = this.store.skills(this.pathOf('').slice(0, -1))
    if (files.length === 0) return
    this.skillsEl.createSpan({ cls: 'bot-section__title', text: t('bot.memo.skills', 'Skills') })
    for (const { basename, path } of files) {
      const row = this.skillsEl.createDiv({ cls: 'bot-memo__head' })
      row.createSpan({ cls: 'bot-memo__skill', text: basename })
      iconButton(row, 'file-text', t('bot.memo.open', 'Open note'), () => this.openNote(path))
    }
  }

  /** The room may have another name by now. */
  private pathOf(name: string): string {
    return `${(this.store.bot(this.bot.id) ?? this.bot).room}/${name}`
  }

  private async save(field: HTMLTextAreaElement, name: string, text: string, before: string): Promise<void> {
    const file = this.store.noteFile(this.pathOf(name))
    try {
      const path = await this.store.saveTyped(this.bot.id, name, text, before)
      if (path === null) new Notice(t('bot.memo.gone', 'The bot was deleted, so the note was not saved.'))
      if (file) dropUnsavedText(file, name)
      hideLatestButton(field)
    } catch (error) {
      if (!(error instanceof ChangedElsewhereError) || !file) throw error
      // Given up for the latest, or typed on, while it was being saved.
      if (field.value !== text) return
      field.dataset.saved = before
      const isTold = unsavedText(file, name)?.text === text
      keepUnsavedText(file, name, { text, shown: before })
      this.offerLatest(field, name)
      if (!isTold) noticeChangedElsewhere()
    }
  }

  private offerLatest(field: HTMLTextAreaElement, name: string): void {
    showLatestButton(field, () => this.showLatest(field, name))
  }

  private showLatest(field: HTMLTextAreaElement, name: string): void {
    const file = this.store.noteFile(this.pathOf(name))
    if (file) dropUnsavedText(file, name)
    hideLatestButton(field)
    field.value = ''
    field.dataset.saved = ''
    void this.update()
  }

  private note(name: string, about: string): void {
    const head = this.el.createDiv({ cls: 'bot-memo__head' })
    head.createSpan({ cls: 'bot-section__title', text: name })
    head.createSpan({ cls: 'bot-memo__about', text: about })
    const open = head.createEl('button', { text: t('bot.memo.open', 'Open note'), attr: { type: 'button' } })
    open.addEventListener('click', () => {
      // A Bot made before may be without it.
      void this.store.changeText(this.pathOf(name), (text) => text).then(() => this.openNote(this.pathOf(name)))
    })
    const field = this.el.createEl('textarea', { cls: 'bot-memo__text', attr: { 'data-note': name, 'aria-label': name, spellcheck: 'false' } })
    const file = this.store.noteFile(this.pathOf(name))
    const unsaved = file ? unsavedText(file, name) : undefined
    field.value = unsaved?.text ?? ''
    field.dataset.saved = unsaved?.shown ?? ''
    if (unsaved) this.offerLatest(field, name)
    void this.update()
    field.addEventListener('change', () => {
      const text = field.value
      const before = field.dataset.saved ?? ''
      if (text === before) {
        // What could not be saved was taken back.
        const kept = this.store.noteFile(this.pathOf(name))
        if (kept && unsavedText(kept, name)) this.showLatest(field, name)
        return
      }
      field.dataset.saved = text
      this.save(field, name, text, before).catch((error: unknown) => {
        console.error('[Bot] Could not save the note', error)
        field.dataset.saved = before
        new Notice(t('bot.memo.failed', 'Could not save the note.'))
      })
    })
  }
}
