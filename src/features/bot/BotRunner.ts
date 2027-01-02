import { Notice, Platform } from 'obsidian'
import { t } from '@/i18n'
import { replyOnlyHost, replyOnlyHosts } from '@/features/ai-task/acp/replyOnlyHost'
import { isAiTaskSettingEnabled } from '@/features/ai-task/availability'
import { AiAskError } from '@/features/ai-task/chat/askOnce'
import { getAiQuotas } from '@/features/ai-task/quota/AiQuotas'
import { isUsedUp, lowLimit, type AiQuotaLimit } from '@/features/ai-task/quota/aiQuota'
import type { AiTaskHost } from '@/features/ai-task/types'
import { describeDeviceLabel } from '@/features/license'
import { ExecutionLogService } from '@/features/log/services/ExecutionLogService'
import { DeviceIdentityService } from '@/services/DeviceIdentityService'
import { showUndoNotice } from '@/ui/components/undoNotice'
import { formatDate } from '@/utils/date'
import type { BotStore } from './BotStore'
import { BotHandledTimes } from './botHandledTimes'
import { MEMORY_NOTE } from './botNoteNames'
import { hasBots, type BotPlugin } from './BotService'
import { readBotDigest } from './botDigest'
import { answerPrompt, lookAroundPrompt, memoryPrompt } from './botPrompt'
import { readLookAround, readMemory, readTakenAnswers } from './botReply'
import { lastTime } from './botSchedule'
import { findTarget } from './botScope'
import type { ScheduledTaskLiveState, ScheduledWaitingItem } from './botTaskRun'
import { BotTaskRunner } from './BotTaskRunner'
import { targetOf, type Bot, type BotItem, type BotItemExchange, type BotJob, type BotRun } from './botTypes'

const TICK_MS = 60_000
/** A time that passed longer ago than this is not made up for: the next one comes. */
const LATE_MS = 60 * 60_000
const DAY_MS = 86_400_000
/** Answers that could not be taken are tried again after this. */
const ANSWER_AGAIN_MS = 60 * 60_000
/** After this many attempts, wait for a new answer or a manual retry. */
const ANSWER_TRIES = 3

type Outcome = { cards?: number; suggestions?: number; text?: string }

/** Runs the Bots' jobs at their times, on the one computer that was chosen for it. */
export class BotRunner {
  private readonly devices: DeviceIdentityService
  private logService: ExecutionLogService | null = null
  private machineId: string | null = null
  private readonly atWork = new Set<string>()
  /** A reply can come from a computer whose clock is ahead of this one. */
  private readonly answersLeft = new Map<string, { at: number; times: number; sent: Set<string> }>()
  private readonly stopping = new AbortController()
  private isTicking = false
  /** Another computer had the Bots, or AI was off, since the last look. */
  private isResting = false
  private readonly handled: BotHandledTimes
  private readonly tasks: BotTaskRunner

  constructor(
    private readonly plugin: BotPlugin,
    private readonly store: BotStore,
  ) {
    this.devices = new DeviceIdentityService(plugin)
    this.handled = new BotHandledTimes(plugin.app)
    this.tasks = new BotTaskRunner(plugin, store, this.handled, {
      canRun: () => this.canRun,
      stopping: this.stopping.signal,
      readChosen: () => this.readChosen(),
    })
  }

  /** Made when it is first needed: making it settles the logs, too early while the plugin loads. */
  private get logs(): ExecutionLogService {
    this.logService ??= new ExecutionLogService(this.plugin)
    return this.logService
  }

  /** Returns how to stop. */
  start(): () => void {
    if (!Platform.isDesktopApp) return () => undefined
    const tick = (): void => void this.tick().catch((error: unknown) => console.error('[Bot] Could not look for what is due', error))
    const interval = window.setInterval(tick, TICK_MS)
    // The clock stands still while the computer sleeps.
    window.addEventListener('focus', tick)
    // An answer is taken at once.
    const unwatch = this.store.onChange(tick)
    void this.notesKnown().then(() => this.begin()).then(tick, (error: unknown) => console.error('[Bot] Could not begin', error))
    return () => {
      window.clearInterval(interval)
      window.removeEventListener('focus', tick)
      unwatch()
      this.stopping.abort()
      this.tasks.dispose()
    }
  }

  /** Whether a computer was chosen, and whether it is this one. */
  get host(): 'none' | 'here' | 'elsewhere' {
    const chosen = this.plugin.settings.activeRunnerMachineId
    if (!chosen) return 'none'
    return chosen === this.machineId ? 'here' : 'elsewhere'
  }

  /** Whether a job can be started by hand here. */
  get canRun(): boolean {
    return this.host === 'here' && this.plugin.aiTaskManager !== undefined && hasBots(this.plugin)
  }

  /** The AI a Bot works with: its own, unless that is off or cannot be kept from changing anything. */
  private aiOf(bot: Bot): AiTaskHost | null {
    const { settings } = this.plugin
    return bot.host !== null && replyOnlyHosts(settings).includes(bot.host) ? bot.host : replyOnlyHost(settings)
  }

  /** The AI a Bot works with, when little is left of its plan. */
  lowQuota(bot: Bot, now: Date): { host: AiTaskHost; limit: AiQuotaLimit } | null {
    const host = this.aiOf(bot)
    const limit = host && lowLimit(getAiQuotas(this.plugin.app).get(host), now)
    return host && limit ? { host, limit } : null
  }

  /** What is started by hand is tried all the same: it also shows when there is something left again. */
  private isOutOfQuota(bot: Bot, now: Date): boolean {
    const host = this.aiOf(bot)
    return host !== null && isUsedUp(getAiQuotas(this.plugin.app).get(host), now)
  }

  /** From now on the Bots work on this computer, and on no other. */
  async runHere(): Promise<void> {
    if (!Platform.isDesktopApp) return
    const { settings } = this.plugin
    settings.activeRunnerMachineId = this.machineId ??= await this.devices.getOrCreateDeviceId()
    settings.activeRunnerMachineName = describeDeviceLabel()
    await this.plugin.saveSettings()
    this.beginFromNow()
    this.store.tell()
  }

  /** What passed while the Bots worked elsewhere, or not at all, is not made up for. */
  private beginFromNow(): void {
    const now = new Date()
    for (const bot of this.store.bots) for (const job of bot.jobs) this.handled.set(bot, job, now)
    this.isResting = false
  }

  /** The Bots work nowhere until a computer is chosen again. */
  async stopHere(): Promise<void> {
    if (this.host !== 'here') return
    this.plugin.settings.activeRunnerMachineId = null
    delete this.plugin.settings.activeRunnerMachineName
    await this.plugin.saveSettings()
    this.store.tell()
  }

  isAtWork(bot: Bot): boolean {
    return this.atWork.has(bot.id)
  }

  /** How a schedule that works with tools is getting on; null when it is not at work. */
  taskState(botId: string, jobId: string): ScheduledTaskLiveState | null {
    return this.tasks.state(botId, jobId)
  }

  /** The chats of schedules that wait for the user: a permission, or a sign-in. */
  waitingTasks(botId?: string): ScheduledWaitingItem[] {
    return this.tasks.waiting(botId)
  }

  /** What waits for the user: questions, and chats of schedules. */
  waitingCount(botId?: string): number {
    return this.store.waiting(botId) + this.waitingTasks(botId).length
  }

  /** Whether a chat now answers a schedule, and the user has said nothing in it. */
  isUnattended(chat: { runId: string } | { sessionId: string }): boolean {
    return this.tasks.isUnattended(chat)
  }

  /** Runs a job now. A Bot does one thing at a time; what comes meanwhile waits for the next look. */
  async run(bot: Bot, job: BotJob | 'answer'): Promise<void> {
    if (job === 'answer') await this.work(bot, { kind: 'answer' }, () => this.takeAnswers(bot))
    else if (job.kind === 'ai-task') await this.tasks.run(bot, job)
    else await this.work(bot, { kind: job.id || job.name, name: job.name }, () => (job.kind === 'memory' ? this.tidyUp(bot, job) : this.lookAround(bot, job)))
  }

  /** Projects and tasks are read from what Obsidian knows of the notes, which takes a moment after it opens. */
  private notesKnown(): Promise<void> {
    const { metadataCache } = this.plugin.app
    if ((metadataCache as unknown as { resolved?: boolean }).resolved !== false) return Promise.resolve()
    return new Promise((resolve) => {
      const ref = metadataCache.on('resolved', () => {
        metadataCache.offref(ref)
        resolve()
      })
    })
  }

  private async begin(): Promise<void> {
    this.machineId = await this.devices.getOrCreateDeviceId()
    await this.store.reload()
    if (this.host !== 'here') return
    // Obsidian was closed in the middle of these.
    for (const bot of this.store.bots) {
      for (const run of this.store.runs(bot.id)) {
        if (run.status === 'running' && !run.aiTask) await this.store.endRun(bot, run.runId, { status: 'failed', text: '' })
      }
      await this.tasks.settle(bot)
    }
  }

  /** Another computer may have been chosen since: the settings are synced, and Obsidian does not read them again. */
  private async readChosen(): Promise<void> {
    const { settings } = this.plugin
    const saved = (await this.plugin.loadData?.()) as Partial<typeof settings> | null | undefined
    if (!saved || (saved.activeRunnerMachineId ?? null) === (settings.activeRunnerMachineId ?? null)) return
    settings.activeRunnerMachineId = saved.activeRunnerMachineId
    settings.activeRunnerMachineName = saved.activeRunnerMachineName
    this.store.tell()
  }

  private async tick(): Promise<void> {
    if (this.isTicking || this.stopping.signal.aborted || !this.store.loaded || this.machineId === null) return
    this.isTicking = true
    try {
      if (this.store.bots.length > 0) await this.readChosen()
      if (this.host !== 'here' || !isAiTaskSettingEnabled(this.plugin)) this.isResting = true
      if (!this.canRun) return
      if (this.isResting) this.beginFromNow()
      this.tasks.beginLook()
      for (const { id } of this.store.bots.filter((bot) => !bot.archived)) {
        await this.store.settleJobs(id)
        const bot = this.store.bot(id)
        if (!bot) continue
        await this.runDue(bot)
        await this.tasks.runDue(bot)
      }
    } finally {
      this.isTicking = false
    }
  }

  private async runDue(bot: Bot): Promise<void> {
    if (this.isAtWork(bot)) return
    const now = new Date()
    for (const job of bot.jobs) {
      if (job.kind === 'ai-task' || job.problem !== null || job.id === '') continue
      const at = job.on ? lastTime(job, now) : null
      const handled = this.handled.of(bot, job)
      // A job that was just made, or turned on, begins with its next time.
      if (!at || handled === null) {
        this.handled.set(bot, job, now)
        continue
      }
      if (at.getTime() <= handled) continue
      this.handled.set(bot, job, at)
      if (now.getTime() - at.getTime() > LATE_MS) {
        await this.store.addRun(bot, { kind: job.id, name: job.name, status: 'skipped', skipped: 'closed' }, at)
        continue
      }
      if (this.isOutOfQuota(bot, now)) {
        await this.store.addRun(bot, { kind: job.id, name: job.name, status: 'skipped', skipped: 'quota' }, at)
        continue
      }
      // Not waited for: the other Bots have their times too.
      void this.run(bot, job)
      return
    }
    if (this.hasNewAnswers(bot, now)) void this.run(bot, 'answer')
  }

  private hasNewAnswers(bot: Bot, now: Date): boolean {
    const answered = this.pendingAnswers(bot)
    if (answered.length === 0 || this.isOutOfQuota(bot, now)) return false
    const left = this.answersLeft.get(bot.id)
    return (
      left === undefined ||
      (left.times < ANSWER_TRIES && now.getTime() - left.at > ANSWER_AGAIN_MS) ||
      answered.some(({ exchange }) => !left.sent.has(exchange.id))
    )
  }

  private async work(bot: Bot, what: Pick<BotRun, 'kind'> & Partial<Pick<BotRun, 'name'>>, doIt: () => Promise<Outcome>): Promise<void> {
    if (this.isAtWork(bot) || !this.canRun) return
    this.atWork.add(bot.id)
    try {
      await this.readChosen()
      if (!this.canRun) return
      const runId = await this.store.addRun(bot, { ...what, status: 'running', skipped: null })
      try {
        const { text = '', ...counts } = await doIt()
        await this.store.endRun(bot, runId, { status: 'done', text, ...counts })
      } catch (error) {
        // The plugin is being left: the next start says so.
        if (this.stopping.signal.aborted) return
        console.warn('[Bot] A run stopped halfway', error)
        await this.store.endRun(bot, runId, { status: 'failed', text: problemText(error) })
      }
    } catch (error) {
      console.error('[Bot] Could not keep a run', error)
    } finally {
      this.atWork.delete(bot.id)
      this.store.tell()
    }
  }

  private async lookAround(bot: Bot, job: BotJob): Promise<Outcome> {
    const now = new Date()
    const digest = await readBotDigest(this.plugin, this.logs, bot, now)
    const known = { items: this.store.items(bot.id), suggestions: this.store.suggestions(bot.id) }
    const answer = await this.ask(
      bot,
      lookAroundPrompt({ prompt: job.prompt, notes: await this.store.notesOf(bot.room), digest: digest.text, items: known.items.slice(0, 40), suggestions: known.suggestions.slice(0, 40) }),
    )
    // What the user answered while it was at work counts too.
    await this.store.reload()
    if (!this.store.bot(bot.id)) return {}
    const found = readLookAround(answer, {
      job: job.id || job.name,
      targets: digest.targets,
      items: this.store.items(bot.id),
      suggestions: this.store.suggestions(bot.id),
      now,
    })
    if (!found) throw new Error('The answer was not in the right shape')
    for (const card of found.cards) await this.store.addItem({ bot: bot.id, ...card })
    for (const suggestion of found.suggestions) await this.store.addSuggestion(bot, suggestion)
    return { cards: found.cards.length, suggestions: found.suggestions.length, text: found.report }
  }

  private pendingAnswers(bot: Bot): { item: BotItem; exchange: BotItemExchange }[] {
    return this.store.items(bot.id)
      .filter((item) => item.status === 'in_progress')
      .flatMap((item) => item.exchanges.filter((turn) => turn.pending).map((exchange) => ({ item, exchange })))
  }

  /** Gives the Bot what the user answered; a task goes to the day the answer says. */
  private async takeAnswers(bot: Bot): Promise<Outcome> {
    const now = new Date()
    const pending = this.pendingAnswers(bot)
    if (pending.length === 0) return {}
    this.answersLeft.set(bot.id, {
      at: now.getTime(),
      times: (this.answersLeft.get(bot.id)?.times ?? 0) + 1,
      sent: new Set(pending.map(({ exchange }) => exchange.id)),
    })
    const digest = await readBotDigest(this.plugin, this.logs, bot, now)
    const taskOf = (item: BotItem): string | null =>
      [...digest.targets].find(([, target]) => target.kind === 'task' && target.hasDay && target.key === targetOf(item))?.[0] ?? null
    const answers = pending.map(({ item, exchange }) => ({
      item: { ...item, answer: exchange.answer },
      exchange,
      task: taskOf(item),
    }))
    const taken = readTakenAnswers(
      await this.ask(bot, answerPrompt({ notes: await this.store.notesOf(bot.room), digest: digest.text, answers })),
      answers.length,
      formatDate(now),
    )
    if (!taken) throw new Error('The answer was not in the right shape')
    await this.store.reload()
    // A task may have been started or done meanwhile.
    const current = (await readBotDigest(this.plugin, this.logs, bot, now)).targets
    const canMove = new Set([...current.values()].flatMap((target) => (target.kind === 'task' && target.hasDay ? target.key : [])))
    // A later comment need not change the date. Only a later move supersedes it.
    const dated = new Set(taken.filter(({ date }) => date !== null).map(({ index }) => answers[index].exchange.id))
    for (const { index, reply, date } of taken) {
      const { item, exchange, task } = answers[index]
      const latest = this.store.item(item.itemId)
      if (latest?.status !== 'in_progress') continue
      const turn = latest.exchanges.findIndex((entry) => entry.id === exchange.id && entry.pending)
      if (turn < 0) continue
      const superseded = latest.exchanges.slice(turn + 1).some((entry) => entry.movedTo || dated.has(entry.id))
      const movedTo = !superseded && task !== null && canMove.has(targetOf(latest)) ? date : null
      if (movedTo) await this.moveTask(targetOf(latest), movedTo)
      await this.store.received(item.itemId, { exchangeId: exchange.id, reply, movedTo })
    }
    if (taken.length === answers.length) this.answersLeft.delete(bot.id)
    return { text: taken.map(({ reply }) => reply).join(' ') }
  }

  private async moveTask(target: string, date: string): Promise<void> {
    const { app } = this.plugin
    const file = findTarget(this.plugin, target)
    if (!file) return
    let before: unknown
    let wrote = false
    await app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
      before = frontmatter['target_date']
      if (before === date) return
      frontmatter['target_date'] = date
      wrote = true
    })
    if (!wrote) return
    const [, month, day] = date.split('-').map(Number)
    showUndoNotice(t('bot.moved', 'Moved "{task}" to {date}', { task: file.basename, date: `${month}/${day}` }), () => {
      app.fileManager
        .processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
          if (frontmatter['target_date'] !== date) return
          if (before === undefined) delete frontmatter['target_date']
          else frontmatter['target_date'] = before
        })
        .catch((error: unknown) => {
          console.error('[Bot] Could not take the move back', error)
          new Notice(t('bot.saveFailed', 'Could not save it.'))
        })
    })
  }

  private async tidyUp(bot: Bot, job: BotJob): Promise<Outcome> {
    const now = new Date()
    const notes = await this.store.notesOf(bot.room)
    const digest = await readBotDigest(this.plugin, this.logs, bot, now)
    const closed = this.store
      .items(bot.id)
      .filter((item) => (item.status === 'done' || item.status === 'canceled') && now.getTime() - item.changedAt < 7 * DAY_MS)
    const memory = readMemory(await this.ask(bot, memoryPrompt({ prompt: job.prompt, notes, digest: digest.text, items: closed })))
    if (memory === null) throw new Error('The answer was not in the right shape')
    const room = this.store.bot(bot.id)?.room
    if (!room) return {}
    const path = `${room}/${MEMORY_NOTE}`
    // Written by the user meanwhile: that stays, and tomorrow is another night.
    if ((await this.store.readNote(path)) !== notes.memory) throw new Error('The memory was changed meanwhile')
    if (memory.trim() === notes.memory.trim()) return {}
    await this.store.writeNote(`${room}/memory/previous.md`, notes.memory)
    await this.store.writeNote(path, memory)
    return {}
  }

  private ask(bot: Bot, message: string): Promise<string> {
    const manager = this.plugin.aiTaskManager
    if (!manager) throw new AiAskError('setup')
    const host = this.aiOf(bot)
    if (!host) throw new AiAskError('host')
    return manager.ask({
      host,
      message,
      env: { TCO_BOT_ID: bot.id },
      signal: this.stopping.signal,
    })
  }
}

function problemText(error: unknown): string {
  const problem = error instanceof AiAskError ? error.problem : 'failed'
  if (problem === 'host') return t('bot.run.host', 'A bot needs Claude Code or Codex')
  if (problem === 'setup') return t('bot.run.setup', 'The AI is not ready to use')
  if (problem === 'signIn') return t('bot.run.signIn', 'The AI is signed out')
  return ''
}
