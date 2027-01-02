import { Notice } from 'obsidian'
import { t } from '@/i18n'
import { getEnabledAiHosts } from '@/features/ai-task/config/enabledAgents'
import type { AiTaskHost } from '@/features/ai-task/types'
import type { ReplyBlock } from '@/features/ai-task/chat/replyBlocks'
import type { BotChat, ChatBots } from '@/features/ai-task/ui/chat/chatBots'
import { textButton } from '@/features/ai-task/ui/chat/chatDom'
import { ExecutionLogService } from '@/features/log/services/ExecutionLogService'
import { createIconSpan } from '@/ui/icons'
import { hasBots, type BotPlugin } from './BotService'
import { JobIsTaskError, type BotStore } from './BotStore'
import { changeLines, readNoteChanges, type NoteChange, type WrittenNote } from './botNoteChange'
import { readBotDigest } from './botDigest'
import { chatPrompt } from './botPrompt'
import { isOfTask, readJobChanges, type JobChange } from './botJobChange'
import { isSameSchedule, nextTime } from './botSchedule'
import type { Bot } from './botTypes'
import { dayAndClock, stateText } from './ui/botText'

const ANSWERED_STORAGE_KEY = 'taskchute-plus.bot-changes.v1'
const WRITTEN_STORAGE_KEY = 'taskchute-plus.bot-notes.v1'
const SIGNED_IN_STORAGE_KEY = 'taskchute-plus.bot-signed-in.v1'
const KEPT = 200
const MAX_CHOICES = 4
const MAX_CHOICE = 60

/** What the user said to a proposed change, and what it would have changed then. */
interface AnsweredChange {
  applied: boolean
  /** Missing where it was answered before schedules were notes. */
  changes?: readonly JobChange[]
}

/** What a block of a reply put into the Bot's notes. */
interface WrittenBlock {
  notes: readonly WrittenNote[]
  isUndone?: true
}

/** The chats with the Bots: what a Bot is told, and what it can propose there. */
export class BotChats implements ChatBots {
  private logs: ExecutionLogService | null = null
  /** One write at a time: the next one sees what this one left. */
  private writing: Promise<void> = Promise.resolve()
  /** Draws a block again once it was written. */
  private readonly redraw = new Map<string, () => void>()

  constructor(
    private readonly plugin: BotPlugin,
    private readonly store: BotStore,
  ) {}

  /** Whether a chat can be opened here: not on phones. */
  get canOpen(): boolean {
    return this.plugin.aiTaskManager !== undefined && hasBots(this.plugin)
  }

  hasTerminalTabs(botId: string): boolean {
    if (!this.store.loaded) return true
    const bot = this.store.bot(botId)
    return !!bot && !bot.archived
  }

  isOfSchedule(botId: string, chatRunId: string): boolean {
    return this.store.runs(botId).some((run) => run.aiTask === true && run.chatRunId === chatRunId)
  }

  needsSignIn(chatRunId: string, host: AiTaskHost, isConnected: boolean): boolean {
    const runs = this.store.bots.flatMap(({ id }) => this.store.runs(id)).filter((run) => run.aiTask)
    const run = runs.find((one) => one.chatRunId === chatRunId && one.status === 'failed')
    const since = this.saved<string>(SIGNED_IN_STORAGE_KEY)[host] ?? ''
    if (!run?.endedAt || run.endedAt <= since || !run.text.endsWith(t('bot.run.signIn', 'The AI is signed out'))) return false
    if (isConnected) this.keep(SIGNED_IN_STORAGE_KEY, host, new Date().toISOString())
    return !isConnected && !runs.some((later) => later.kind === run.kind && later.status === 'done' && later.startedAt > run.startedAt)
  }

  onBotsChanged(update: () => void): () => void {
    return this.store.onChange(update)
  }

  name(room: string): string | undefined {
    return this.inRoom(room)?.name
  }

  host(room: string): AiTaskHost | undefined {
    const host = this.inRoom(room)?.host
    return host && getEnabledAiHosts(this.plugin.settings).includes(host) ? host : undefined
  }

  /** What the Bot in `room` knows when the chat of `runId` begins; undefined when it is gone. */
  async instructions(room: string, runId: string): Promise<string | undefined> {
    const bot = this.inRoom(room)
    if (!bot) return undefined
    // Not made while the plugin loads: making it settles the logs.
    this.logs ??= new ExecutionLogService(this.plugin)
    const digest = await readBotDigest(this.plugin, this.logs, bot, new Date())
    return chatPrompt({
      notes: await this.store.notesOf(room),
      digest: digest.text,
      items: this.store.items(bot.id).filter((item) => item.status === 'needs_you' || item.status === 'in_progress'),
      suggestions: this.store.suggestions(bot.id).filter((suggestion) => suggestion.status === 'open'),
      jobs: bot.jobs.filter(({ id, problem }) => id !== '' && problem !== 'sameId'),
      isUnattended: this.plugin.bots?.runner.isUnattended({ runId }) === true,
    })
  }

  drawBlock(el: HTMLElement, block: ReplyBlock, chat: BotChat): void {
    if (block.kind === 'choices') this.drawChoices(el, block.code, chat)
    else if (block.kind === 'note') this.drawNotes(el, block.code, chat)
    else this.drawChange(el, block.code, chat)
  }

  /** A Bot said in a chat what is to be in its notes. */
  writeNotes(room: string, blockId: string, code: string): void {
    // What it read while nobody looked on is not to guide it from then on.
    if (this.plugin.bots?.runner.isUnattended({ sessionId: blockId.slice(0, blockId.indexOf(':')) })) return
    const changes = readNoteChanges(code)
    if (!changes?.length) return
    this.writing = this.writing
      .then(async () => {
        const notes: WrittenNote[] = []
        try {
          for (const change of changes) await this.writeOne(room, change, notes)
        } finally {
          // Also what went well before it failed can be taken back.
          this.keep(WRITTEN_STORAGE_KEY, blockId, { notes } satisfies WrittenBlock)
        }
      })
      .catch((error: unknown) => {
        console.error('[Bot] Could not write its notes', error)
        new Notice(t('bot.memo.failed', 'Could not save the note.'))
      })
      .finally(() => {
        this.redraw.get(blockId)?.()
        this.redraw.delete(blockId)
      })
  }

  private async writeOne(room: string, change: NoteChange, written: WrittenNote[]): Promise<void> {
    const { note } = change
    const path = `${room}/${note}`
    if ('text' in change) {
      const before = this.plugin.app.vault.getFileByPath(path) ? await this.store.readNote(path) : null
      if (before === change.text) return
      await this.store.writeNote(path, change.text)
      written.push({ note, text: change.text, before })
      return
    }
    let added: string[] = []
    let removed: string[] = []
    await this.store.changeText(path, (text) => {
      const changed = changeLines(text, change.add, change.remove)
      ;({ added, removed } = changed)
      return changed.text
    })
    if (added.length + removed.length > 0) written.push({ note, added, removed })
  }

  /** What was written since stays: only these lines go back, and a skill only while it is as it was written. */
  private async takeBack(room: string, notes: readonly WrittenNote[]): Promise<void> {
    for (const written of notes) {
      const path = `${room}/${written.note}`
      if (!('text' in written)) await this.store.changeText(path, (text) => changeLines(text, written.removed, written.added).text)
      else if ((await this.store.readNote(path)) !== written.text) continue
      else if (written.before === null) await this.store.removeNote(path)
      else await this.store.writeNote(path, written.before)
    }
  }

  /** What went into its notes, with the way back. */
  private drawNotes(el: HTMLElement, code: string, chat: BotChat): void {
    el.empty()
    const written = this.saved<WrittenBlock>(WRITTEN_STORAGE_KEY)[chat.blockId]
    // Still being written, or written on another device, where it can be taken back.
    if (!written) this.redraw.set(chat.blockId, () => this.drawNotes(el, code, chat))
    const notes = written?.notes ?? readNoteChanges(code) ?? []
    if (notes.length === 0) return
    const card = el.createDiv({ cls: `bot-written${written?.isUndone ? ' is-undone' : ''}` })
    for (const note of notes) {
      card.createDiv({ cls: 'bot-written__note', text: note.note })
      if ('text' in note) {
        card.createDiv({ cls: 'bot-written__skill', text: note.text })
        continue
      }
      const [removed, added] = 'added' in note ? [note.removed, note.added] : [note.remove, note.add]
      for (const line of removed) card.createDiv({ cls: 'bot-written__line' }).createEl('s', { text: line })
      for (const line of added) card.createDiv({ cls: 'bot-written__line is-added', text: line })
    }
    if (!written) return
    if (written.isUndone) {
      card.createDiv({ cls: 'bot-written__note', text: t('bot.written.undone', 'Taken back') })
      return
    }
    const undo = textButton(card, t('common.undo', 'Undo'), () => {
      const room = this.inRoom(chat.room)?.room
      if (room === undefined) return
      undo.disabled = true
      this.writing = this.writing
        .then(() => this.takeBack(room, written.notes))
        .then(
          () => {
            this.keep(WRITTEN_STORAGE_KEY, chat.blockId, { ...written, isUndone: true } satisfies WrittenBlock)
            chat.mention(`The user took back what you wrote into your notes: ${code}`)
            this.drawNotes(el, code, chat)
          },
          (error: unknown) => {
            console.error('[Bot] Could not take it back', error)
            new Notice(t('bot.memo.failed', 'Could not save the note.'))
            undo.disabled = false
          },
        )
    })
  }

  private inRoom(room: string): Bot | undefined {
    return this.store.bots.find((bot) => bot.room === room)
  }

  /** Answers to press. Only under what was said last (styles.css). */
  private drawChoices(el: HTMLElement, code: string, chat: BotChat): void {
    const value = parse(code)
    const choices = Array.isArray(value)
      ? value.filter((choice): choice is string => typeof choice === 'string' && choice.trim() !== '' && choice.length <= MAX_CHOICE)
      : []
    if (choices.length === 0) return
    const row = el.createDiv({ cls: 'bot-choices' })
    for (const choice of choices.slice(0, MAX_CHOICES)) textButton(row, choice, () => chat.send(choice))
  }

  private drawChange(el: HTMLElement, code: string, chat: BotChat): void {
    el.empty()
    const bot = this.inRoom(chat.room)
    if (!bot) return
    const answered = this.answered()[chat.blockId]
    const changes = answered ? (answered.changes ?? []) : readJobChanges(parse(code), bot.jobs)
    const card = el.createDiv({ cls: 'ai-chat__card bot-change' })
    card.createDiv({ cls: 'bot-section__title', text: t('bot.change.title', 'Change of the schedule') })
    if (!answered && !changes?.length) {
      card.createDiv({
        text: changes
          ? t('bot.change.same', 'This is how the schedule is now.')
          : isOfTask(parse(code), bot.jobs)
            ? t('bot.change.ofTask', 'A schedule that does the work cannot be changed from a chat. Change it in the window where you edit the schedule.')
            : t('bot.change.unreadable', 'This change could not be read.'),
      })
      return
    }
    for (const change of changes ?? []) drawJobChange(card, change)
    if (answered) {
      const done = card.createDiv({ cls: `bot-change__done${answered.applied ? ' is-applied' : ''}` })
      createIconSpan(done, answered.applied ? 'check' : 'x')
      done.createSpan({ text: answered.applied ? t('bot.change.applied', 'Changed to this') : t('bot.change.declined', 'Left as it was') })
      if (!answered.applied) return
      const now = new Date()
      for (const { after } of changes ?? []) {
        const at = after?.on ? nextTime(after, now) : null
        if (after && at) card.createDiv({ cls: 'bot-row__reason', text: t('bot.change.next', '{job}: next {time}', { job: after.name, time: dayAndClock(at, now) }) })
      }
      return
    }
    const answer = (applied: boolean): void => {
      this.keepAnswer(chat.blockId, { applied, changes: changes ?? [] })
      chat.mention(
        applied ? `The user applied this change of the schedule: ${code}` : `The user declined this change of the schedule: ${code}`,
      )
      this.drawChange(el, code, chat)
    }
    const buttons = card.createDiv({ cls: 'ai-chat__card-buttons' })
    const apply = textButton(buttons, t('bot.change.apply', 'Change to this'), () => {
      apply.disabled = true
      // It may have been changed since the card was drawn.
      const current = this.inRoom(chat.room)
      const wanted = current && readJobChanges(parse(code), current.jobs)
      if (!current || !wanted) {
        this.drawChange(el, code, chat)
        return
      }
      this.store.applyJobChanges(current, wanted).then(
        () => answer(true),
        async (error: unknown) => {
          if (error instanceof JobIsTaskError) {
            await this.store.reload()
            this.drawChange(el, code, chat)
            return
          }
          console.error('[Bot] Could not save the schedule', error)
          new Notice(t('bot.saveFailed', 'Could not save it.'))
          apply.disabled = false
        },
      )
    }, 'mod-cta')
    textButton(buttons, t('bot.change.decline', 'Leave it'), () => answer(false))
  }

  private answered(): Record<string, AnsweredChange | undefined> {
    return this.saved<AnsweredChange>(ANSWERED_STORAGE_KEY)
  }

  private keepAnswer(blockId: string, change: AnsweredChange): void {
    this.keep(ANSWERED_STORAGE_KEY, blockId, change)
  }

  private saved<T>(key: string): Record<string, T | undefined> {
    const saved: unknown = this.plugin.app.loadLocalStorage(key)
    return typeof saved === 'object' && saved !== null ? (saved as Record<string, T>) : {}
  }

  private keep(key: string, blockId: string, value: unknown): void {
    const all = Object.entries({ ...this.saved(key), [blockId]: value })
    this.plugin.app.saveLocalStorage(key, Object.fromEntries(all.slice(-KEPT)))
  }
}

/** What was and what will be: the times on one line, what it does under them where that changes. */
function drawJobChange(card: HTMLElement, { before, after }: JobChange): void {
  card.createDiv({ cls: 'ai-chat__card-title', text: (after ?? before)?.name ?? '' })
  const row = card.createDiv({ cls: 'bot-change__row' })
  if (!before || !after) {
    row.createSpan({ cls: 'bot-card__state', text: after ? t('bot.change.new', 'New') : t('bot.delete', 'Delete') })
    row.createEl(after ? 'strong' : 's', { text: stateText(after ?? before ?? { on: false, days: [], times: [] }) })
  } else if (isSameSchedule(before, after)) row.createSpan({ text: stateText(after) })
  else {
    if (before.times.length > 0) {
      row.createEl('s', { text: stateText(before) })
      createIconSpan(row, 'arrow-right')
    }
    row.createEl('strong', { text: stateText(after) })
  }
  if (after && after.prompt !== before?.prompt) card.createDiv({ cls: 'bot-change__prompt', text: after.prompt })
}

function parse(code: string): unknown {
  try {
    return JSON.parse(code)
  } catch {
    return null
  }
}
