import { Notice } from 'obsidian'
import { t } from '@/i18n'
import type { ReplyBlock } from '@/features/ai-task/chat/replyBlocks'
import type { BotChat, ChatBots } from '@/features/ai-task/ui/chat/chatBots'
import { textButton } from '@/features/ai-task/ui/chat/chatDom'
import { ExecutionLogService } from '@/features/log/services/ExecutionLogService'
import { createIconSpan } from '@/ui/icons'
import { hasBots, type BotPlugin } from './BotService'
import { MEMORY_NOTE, SOUL_NOTE, type BotStore } from './BotStore'
import { readBotDigest } from './botDigest'
import { chatPrompt } from './botPrompt'
import { readJobChanges, type JobChange } from './botJobChange'
import { isSameSchedule, nextTime } from './botSchedule'
import type { Bot } from './botTypes'
import { dayAndClock, runText, stateText } from './ui/botText'

const ANSWERED_STORAGE_KEY = 'taskchute-plus.bot-changes.v1'
const KEPT = 200
const MAX_CHOICES = 4
const MAX_CHOICE = 60

/** What the user said to a proposed change, and what it would have changed then. */
interface AnsweredChange {
  applied: boolean
  /** Missing where it was answered before schedules were notes. */
  changes?: readonly JobChange[]
}

/** The chats with the Bots: what a Bot is told, and what it can propose there. */
export class BotChats implements ChatBots {
  private logs: ExecutionLogService | null = null

  constructor(
    private readonly plugin: BotPlugin,
    private readonly store: BotStore,
  ) {}

  /** Whether a chat can be opened here: not on phones. */
  get canOpen(): boolean {
    return this.plugin.aiTaskManager !== undefined && hasBots(this.plugin)
  }

  name(room: string): string | undefined {
    return this.inRoom(room)?.name
  }

  lastRun(room: string): string {
    const run = this.store.runs(this.inRoom(room)?.id ?? '')[0]
    return run ? runText(run, new Date()) : ''
  }

  /** What the Bot in `room` knows when a chat begins; undefined when it is gone. */
  async instructions(room: string): Promise<string | undefined> {
    const bot = this.inRoom(room)
    if (!bot) return undefined
    // Not made while the plugin loads: making it settles the logs.
    this.logs ??= new ExecutionLogService(this.plugin)
    const digest = await readBotDigest(this.plugin, this.logs, bot, new Date())
    return chatPrompt({
      notes: {
        soul: await this.store.readNote(`${room}/${SOUL_NOTE}`),
        memory: await this.store.readNote(`${room}/${MEMORY_NOTE}`),
      },
      digest: digest.text,
      items: this.store.items(bot.id).filter((item) => item.status === 'needs_you' || item.status === 'in_progress'),
      suggestions: this.store.suggestions(bot.id).filter((suggestion) => suggestion.status === 'open'),
      jobs: bot.jobs.filter(({ id, problem }) => id !== '' && problem !== 'sameId'),
    })
  }

  drawBlock(el: HTMLElement, block: ReplyBlock, chat: BotChat): void {
    if (block.kind === 'choices') this.drawChoices(el, block.code, chat)
    else this.drawChange(el, block.code, chat)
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
        text: changes ? t('bot.change.same', 'This is how the schedule is now.') : t('bot.change.unreadable', 'This change could not be read.'),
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
        (error: unknown) => {
          console.error('[Bot] Could not save the schedule', error)
          new Notice(t('bot.saveFailed', 'Could not save it.'))
          apply.disabled = false
        },
      )
    }, 'mod-cta')
    textButton(buttons, t('bot.change.decline', 'Leave it'), () => answer(false))
  }

  private answered(): Record<string, AnsweredChange | undefined> {
    const saved: unknown = this.plugin.app.loadLocalStorage(ANSWERED_STORAGE_KEY)
    return typeof saved === 'object' && saved !== null ? (saved as Record<string, AnsweredChange>) : {}
  }

  private keepAnswer(blockId: string, change: AnsweredChange): void {
    const all = Object.entries({ ...this.answered(), [blockId]: change })
    this.plugin.app.saveLocalStorage(ANSWERED_STORAGE_KEY, Object.fromEntries(all.slice(-KEPT)))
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
