import { Notice } from 'obsidian'
import { t } from '@/i18n'
import { MEMORY_NOTE, SOUL_NOTE, type BotStore } from '../BotStore'
import type { Bot } from '../botTypes'

/** The two notes a Bot goes by, written in place. */
export class BotMemo {
  private disposed = false

  constructor(
    private readonly el: HTMLElement,
    private readonly bot: Bot,
    private readonly store: BotStore,
    private readonly openNote: (path: string) => void,
  ) {
    this.note(SOUL_NOTE, t('bot.memo.soul', 'What this bot is for, and what it keeps to'))
    this.note(MEMORY_NOTE, t('bot.memo.memory', 'What this bot remembers. The nightly tidy-up rewrites it'))
  }

  /** What is being written is saved. */
  destroy(): void {
    this.el.querySelectorAll('textarea').forEach((field) => field.dispatchEvent(new Event('change')))
    this.disposed = true
  }

  /** Shows what was written elsewhere, except over what is being typed here. */
  async update(): Promise<void> {
    for (const field of Array.from(this.el.querySelectorAll('textarea'))) {
      const text = await this.store.readNote(this.pathOf(field.dataset.note ?? ''))
      if (this.disposed) return
      if (field.value !== field.dataset.saved || text === field.dataset.saved) continue
      field.value = text
      field.dataset.saved = text
    }
  }

  /** The room may have another name by now. */
  private pathOf(name: string): string {
    return `${(this.store.bot(this.bot.id) ?? this.bot).room}/${name}`
  }

  private async save(name: string, text: string, before: string): Promise<void> {
    const path = await this.store.saveTyped(this.bot.id, name, text, before)
    if (path === null) {
      new Notice(t('bot.memo.gone', 'The bot was deleted, so the note was not saved.'))
    } else if (path !== this.pathOf(name)) {
      new Notice(t('bot.memo.changed', 'The note was changed elsewhere. What you wrote was saved as "{path}".', { path }))
      await this.update()
    }
  }

  private note(name: string, about: string): void {
    const head = this.el.createDiv({ cls: 'bot-memo__head' })
    head.createSpan({ cls: 'bot-section__title', text: name })
    head.createSpan({ cls: 'bot-memo__about', text: about })
    const open = head.createEl('button', { text: t('bot.memo.open', 'Open note'), attr: { type: 'button' } })
    open.addEventListener('click', () => this.openNote(this.pathOf(name)))
    const field = this.el.createEl('textarea', { cls: 'bot-memo__text', attr: { 'data-note': name, 'aria-label': name, spellcheck: 'false' } })
    field.dataset.saved = ''
    void this.update()
    field.addEventListener('change', () => {
      const text = field.value
      const before = field.dataset.saved ?? ''
      if (text === before) return
      field.dataset.saved = text
      this.save(name, text, before).catch((error: unknown) => {
        console.error('[Bot] Could not save the note', error)
        field.dataset.saved = before
        new Notice(t('bot.memo.failed', 'Could not save the note.'))
      })
    })
  }
}
