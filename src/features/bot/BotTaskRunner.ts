import { t } from '@/i18n'
import { agentLabel } from '@/features/ai-task/chat/chatWording'
import { leaveUnstarted } from '@/features/ai-task/chat/wordsLeftInBotChats'
import { getEnabledAiHosts } from '@/features/ai-task/config/enabledAgents'
import { getAiQuotas } from '@/features/ai-task/quota/AiQuotas'
import { isUsedUp } from '@/features/ai-task/quota/aiQuota'
import type { BotPlugin } from './BotService'
import type { BotStore } from './BotStore'
import type { BotHandledTimes } from './botHandledTimes'
import { lastTime } from './botSchedule'
import { effectiveJobPermission } from './botSkipConsent'
import {
  activeChat,
  buildScheduledTaskArgs,
  firstTurnOutcome,
  hasFirstTurnEnded,
  hasUserWords,
  holdsPermission,
  isFirstTurn,
  isHandedOver,
  openPermissionDetail,
  openingFailureText,
  permissionFailedText,
  scheduledChatName,
  takeLock,
  userTookOver,
  waitUntilChatOpened,
  waitUntilUserWasHeard,
  withDowngradeNote,
  type ScheduledTaskLiveState,
  type ScheduledWaitingItem,
  type TaskChat,
} from './botTaskRun'
import type { Bot, BotJob, BotJobHost, BotJobPermission, BotRunSkipped } from './botTypes'

/** A time that passed longer ago than this is not made up for: the next one comes. */
const LATE_MS = 60 * 60_000
/** Nobody looked for this long: Obsidian was closed or the computer slept, and the vault may not be synced yet. */
const AWAY_MS = 3 * 60_000
/** Just under the minute between two looks, so that the next one can start it. */
const SYNC_MS = 50_000

/** One schedule at work in this window, from before its chat opens until its run is written. */
interface Task {
  botId: string
  job: BotJob
  /** The time of the schedule it is for; none when it was started by hand, or taken over. */
  dueAt?: number
  permission: BotJobPermission
  /** Null until its run is a note. */
  botRunId: string | null
  isDowngraded: boolean
  chat: TaskChat | null
  /** Its prompt in the chat, which was given it once the permission was checked and may still prepare it. */
  message?: symbol
  isOver: boolean
  /** Lets go of the lock, and stops watching. */
  release: (() => void)[]
}

interface Host {
  canRun(): boolean
  readonly stopping: AbortSignal
  /** Reads again which computer was chosen. */
  readChosen(): Promise<void>
}

/** Starts the schedules that work with tools as chats with the Bot, and follows each to the end of its first reply. */
export class BotTaskRunner {
  /** By Bot and schedule: one of each at a time. */
  private readonly tasks = new Map<string, Task>()
  private lastLookAt: number | null = null
  private readyAt = 0
  /** How a run ended that is not in its note yet: writing it failed, or is going on. */
  private readonly unwritten = new Map<string, Parameters<BotStore['endRun']>[2]>()

  constructor(
    private readonly plugin: BotPlugin,
    private readonly store: BotStore,
    private readonly handled: BotHandledTimes,
    private readonly host: Host,
  ) {}

  dispose(): void {
    for (const task of this.tasks.values()) {
      task.isOver = true
      letGo(task)
      // The chats can outlive this, and nothing would check the schedule any more.
      if (task.chat && !isHandedOver(task.chat.conversation, task.message)) this.holdBack(null, task.chat, task.message)
    }
    this.tasks.clear()
  }

  /** How a schedule is getting on, as its chat says; null when it is not at work. */
  state(botId: string, jobId: string): ScheduledTaskLiveState | null {
    const task = this.tasks.get(keyOf(botId, jobId))
    if (task && !task.chat) return { status: 'running', chatRunId: null, detail: '' }
    if (task) return this.stateOf(task.chat?.record.id)
    for (const run of this.store.runs(botId)) {
      const state = run.kind === jobId && run.status === 'running' ? this.stateOf(run.chatRunId) : null
      if (state) return state
    }
    return null
  }

  private stateOf(chatRunId: string | null | undefined): ScheduledTaskLiveState | null {
    const chat = activeChat(this.plugin.aiTaskManager, chatRunId)
    if (!chat || hasFirstTurnEnded(chat)) return null
    const { record, conversation } = chat
    return { status: conversation.needsUser ? 'waiting' : 'running', chatRunId: record.id, detail: openPermissionDetail(conversation) }
  }

  /** Those that wait for an answer of the user, also of schedules that were deleted since. */
  waiting(botId?: string): ScheduledWaitingItem[] {
    return this.store.bots
      .filter((bot) => (botId === undefined ? !bot.archived : bot.id === botId))
      .flatMap((bot) =>
        this.store.runs(bot.id).flatMap((run) => {
          const state = run.aiTask && run.status === 'running' ? this.stateOf(run.chatRunId) : null
          if (state?.status !== 'waiting' || !state.chatRunId) return []
          return [{ botId: bot.id, jobId: run.kind, jobName: run.name ?? '', chatRunId: state.chatRunId, detail: state.detail }]
        }),
      )
  }

  /** Whether what is said in this chat now answers a schedule, and not the user. */
  isUnattended(chat: { runId: string } | { sessionId: string }): boolean {
    return [...this.tasks.values()].some(({ chat: own }) => {
      if (!own) return false
      const isIt = 'runId' in chat ? own.record.id === chat.runId : own.conversation.sessionId === chat.sessionId
      return isIt && isFirstTurn(own.conversation)
    })
  }

  /** Once for each look at what is due. */
  beginLook(): void {
    const now = Date.now()
    // A clock that was put back would otherwise keep them waiting.
    if (this.lastLookAt === null || now < this.lastLookAt || now - this.lastLookAt >= AWAY_MS) this.readyAt = now + SYNC_MS
    this.lastLookAt = now
  }

  async runDue(bot: Bot): Promise<void> {
    await this.settle(bot)
    const now = new Date()
    for (const job of bot.jobs) {
      if (job.kind !== 'ai-task' || job.problem !== null || job.id === '') continue
      const at = job.on ? lastTime(job, now) : null
      const handled = this.handled.of(bot, job)
      // A job that was just made, or turned on, begins with its next time.
      if (!at || handled === null) this.handled.set(bot, job, now)
      // Not waited for: they can take long, and do not get in each other's way.
      else if (at.getTime() > handled && now.getTime() >= this.readyAt) void this.run(bot, job, at)
    }
  }

  /** Starts a schedule now, or for the time `dueAt`, which is taken first so that it is never started for it again. */
  async run(bot: Bot, job: BotJob, dueAt?: Date): Promise<void> {
    if (!this.host.canRun() || job.problem !== null || job.id === '') return
    const key = keyOf(bot.id, job.id)
    const at = dueAt ?? new Date()
    const previous = this.tasks.get(key)
    try {
      if (previous) {
        // Looked at again before the lock was given: the one that waits for it takes this time.
        if (dueAt && previous.dueAt === dueAt.getTime()) return
        if (!dueAt || this.take(bot, job, dueAt)) await this.skip(bot, job, at, 'busy', previous.chat?.record.id)
        return
      }
      const task = newTask(bot.id, job)
      task.dueAt = dueAt?.getTime()
      this.tasks.set(key, task)
      try {
        const release = await takeLock(lockOf(key))
        if (!release) {
          // At work in another window, which also looks after the times of it.
          const other = this.store.runs(bot.id).find((run) => run.kind === job.id && run.status === 'running')
          if (!dueAt) await this.skip(bot, job, at, 'busy', other?.chatRunId)
          return
        }
        task.release.push(release)
        if (dueAt) {
          if (!this.take(bot, job, dueAt)) return
          if (Date.now() - dueAt.getTime() > LATE_MS) return await this.skip(bot, job, at, 'closed')
          if (job.aiHost && isUsedUp(getAiQuotas(this.plugin.app).get(job.aiHost), new Date())) return await this.skip(bot, job, at, 'quota')
        }
        await this.start(task, at)
      } catch (error) {
        if (this.host.stopping.aborted) return
        console.warn('[Bot] A schedule stopped halfway', error)
        await this.end(task, 'failed', '')
      } finally {
        // Otherwise it goes on until its first reply, and is ended by what it says then.
        if (!task.message && !task.isOver) this.forget(task)
      }
    } catch (error) {
      console.error('[Bot] Could not keep a run', error)
    }
  }

  /** False when it was started for this time before, or that cannot be kept in mind. */
  private take(bot: Bot, job: BotJob, at: Date): boolean {
    const handled = this.handled.of(bot, job)
    if (handled === null || at.getTime() <= handled) return false
    try {
      this.handled.set(bot, job, at)
    } catch (error) {
      console.error('[Bot] Could not keep that a time was taken', error)
      return false
    }
    if (this.handled.of(bot, job) !== at.getTime()) return false
    // What this computer has in mind can be lost, or be another computer's.
    return !this.store.runs(bot.id).some((run) => run.kind === job.id && run.startedAt === at.toISOString())
  }

  private async skip(bot: Bot, job: BotJob, at: Date, skipped: BotRunSkipped, chatRunId?: string | null): Promise<void> {
    await this.store.addRun(bot, { kind: job.id, name: job.name, status: 'skipped', skipped, aiTask: true, chatRunId }, at)
  }

  private async start(task: Task, at: Date): Promise<void> {
    await this.host.readChosen()
    const bot = this.store.bot(task.botId)
    const job = bot?.jobs.find(({ id }) => id === task.job.id)
    if (!bot || !job || (task.job.on && !job.on)) return
    task.job = job
    const { app, aiTaskManager: manager, settings } = this.plugin
    task.permission = effectiveJobPermission(app, bot.id, job)
    task.isDowngraded = job.aiPermission === 'skip-permissions' && task.permission !== 'skip-permissions'
    if (!this.isWanted(task)) return
    const { aiHost: host } = job
    if (!host) return
    task.botRunId = await this.store.addRun(bot, { kind: job.id, name: job.name, status: 'running', skipped: null, aiTask: true }, at)
    if (!getEnabledAiHosts(settings).includes(host)) {
      await this.end(task, 'failed', hostDisabledText(host))
      return
    }
    const cwd = manager?.getSessionHistory()?.folder
    if (!manager || !cwd) {
      await this.end(task, 'failed', t('bot.run.setup', 'The AI is not ready to use'))
      return
    }
    // Opened without a message: an agent that cannot take the permission only says so, and would answer all the same.
    const record = await manager.startAgentSession({
      host,
      cwd,
      name: scheduledChatName(job.name, at),
      prompt: '',
      bot: bot.room,
      isScheduled: true,
      extraArgs: buildScheduledTaskArgs(host, job, task.permission),
    })
    const conversation = manager.getConversation(record.id)
    if (!conversation || this.host.stopping.aborted) {
      manager.stopRun(record.id)
      if (!conversation) await this.end(task, 'failed', '')
      return
    }
    task.chat = { record, conversation }
    this.watch(task)
    await this.store.setRunChat(bot, task.botRunId, record.id)
    await waitUntilChatOpened(conversation, this.host.stopping)
    // What was changed meanwhile, here or on another computer.
    await this.host.readChosen()
    await this.store.reload()
    await waitUntilUserWasHeard(conversation, this.host.stopping)
    if (this.host.stopping.aborted) manager.stopRun(record.id)
    if (this.host.stopping.aborted || task.isOver) return
    const { kind } = conversation.phase
    if (kind !== 'idle' && kind !== 'working') {
      await this.end(task, 'failed', openingFailureText(conversation))
      return
    }
    // The user opened it meanwhile, and has it now.
    if (userTookOver(conversation, undefined)) {
      await this.end(task, 'failed', t('bot.run.writtenFirst', 'Did not start because something was written in its chat first'))
      return
    }
    if (!this.checkBeforeHandover(task, true)) return
    conversation.send({ text: job.prompt, attachments: [] })
    task.message = conversation.deliveries.at(-1)?.message
  }

  /** Whether the schedule is still to be started, and as it was when this began. */
  private isWanted({ botId, job, permission }: Task): boolean {
    const bot = this.store.bot(botId)
    const now = bot?.jobs.find(({ id }) => id === job.id)
    return (
      this.host.canRun() &&
      bot?.archived === false &&
      now?.kind === 'ai-task' &&
      now.problem === null &&
      // One that is off is started by hand only.
      (now.on || !job.on) &&
      now.prompt === job.prompt &&
      now.aiHost === job.aiHost &&
      now.aiModel === job.aiModel &&
      now.aiEffort === job.aiEffort &&
      effectiveJobPermission(this.plugin.app, botId, now) === permission
    )
  }

  /** Stops it at once when it must not go on. It can still be held back until the agent has the prompt. */
  private checkBeforeHandover(task: Task, hasPermission: boolean): boolean {
    const { chat, job, permission } = task
    if (!chat || !job.aiHost || !this.host.canRun()) {
      void this.end(task, 'failed', '')
      return false
    }
    if (!getEnabledAiHosts(this.plugin.settings).includes(job.aiHost)) {
      void this.end(task, 'failed', hostDisabledText(job.aiHost))
      return false
    }
    if (!this.isWanted(task)) {
      void this.end(task, 'failed', t('bot.run.changedFirst', 'Did not start because the schedule was changed before it began'))
      return false
    }
    if (hasPermission && !holdsPermission(chat.conversation, job.aiHost, permission)) {
      void this.end(task, 'failed', permissionFailedText())
      return false
    }
    return true
  }

  private watch(task: Task): void {
    const { chat } = task
    if (!chat) return
    let shown = ''
    const offChat = chat.conversation.onChange(() => {
      this.look(task)
      const { phase, needsUser } = chat.conversation
      const now = `${phase.kind} ${needsUser}`
      if (now === shown) return
      shown = now
      this.store.tell()
    })
    task.release.push(offChat, this.store.onChange(() => this.look(task)))
  }

  private look(task: Task): void {
    const { chat } = task
    if (!chat || task.isOver || this.host.stopping.aborted) return
    const { conversation } = chat
    if (!isHandedOver(conversation, task.message)) {
      const { kind } = conversation.phase
      if (kind === 'ended' || kind === 'interrupted') void this.end(task, 'failed', openingFailureText(conversation))
      else {
        // While it is opened, or nobody is signed in, there is no permission to look at yet.
        const isConnected = task.message !== undefined && (kind === 'working' || kind === 'idle')
        // Back to idle it was held back, as when the user stops it or chooses another permission.
        if (this.checkBeforeHandover(task, isConnected) && isConnected && kind === 'idle') void this.end(task, 'failed', '')
      }
      return
    }
    const { kind } = conversation.phase
    if (hasFirstTurnEnded(chat)) {
      const { status, text } = firstTurnOutcome(chat)
      void this.end(task, status, text)
    } else if (kind === 'idle' || kind === 'signIn' || !activeChat(this.plugin.aiTaskManager, chat.record.id)) {
      // What may have been done already is not asked again once somebody signs in.
      conversation.giveUpSignIn()
      void this.end(task, 'failed', openingFailureText(conversation))
    }
  }

  /** The schedule's message never reaches the agent. Its chat ends, and what the user wrote there waits in the home chat; where the agent has words of the user, it goes on as theirs. Without a Bot, as the plugin is let go of, they stay in the chat, which is saved. */
  private holdBack(botId: string | null, { record, conversation }: TaskChat, message: symbol | undefined): void {
    if (message) conversation.withdraw(message)
    if (hasUserWords(conversation, message)) return
    if (botId === null) {
      this.plugin.aiTaskManager?.stopRun(record.id)
      return
    }
    const words = conversation.takeUndelivered()
    this.plugin.aiTaskManager?.dropUnstarted(record.id)
    leaveUnstarted(botId, { runId: record.id, words })
  }

  /** Writes how it went, and ends its agent unless the user went on with the chat. */
  private async end(task: Task, status: 'done' | 'failed', text: string): Promise<void> {
    if (task.isOver) return
    task.isOver = true
    const { chat, botId, botRunId, message } = task
    const wasHandedOver = !!chat && isHandedOver(chat.conversation, message)
    // Nothing may go out any more. After a reply the run comes first: stopping takes the chat out of the list.
    if (chat && !wasHandedOver) this.holdBack(botId, chat, message)
    try {
      const bot = this.store.bot(botId)
      if (bot && botRunId) {
        const said = wasHandedOver && task.isDowngraded ? withDowngradeNote(text) : text
        // One in which no agent was asked anything is gone.
        const isKept = wasHandedOver || (!!chat && hasUserWords(chat.conversation, message))
        this.unwritten.set(botRunId, { status, text: said, chatRunId: isKept ? chat?.record.id : null })
        await this.writeEnd(bot, botRunId)
      }
    } catch (error) {
      console.error('[Bot] Could not keep a run', error)
    } finally {
      if (chat && wasHandedOver && !userTookOver(chat.conversation, message)) this.plugin.aiTaskManager?.stopRun(chat.record.id)
      this.forget(task)
    }
  }

  private async writeEnd(bot: Bot, botRunId: string): Promise<void> {
    const end = this.unwritten.get(botRunId)
    if (!end) return
    await this.store.endRun(bot, botRunId, end)
    this.unwritten.delete(botRunId)
  }

  private forget(task: Task): void {
    letGo(task)
    const key = keyOf(task.botId, task.job.id)
    if (this.tasks.get(key) === task) this.tasks.delete(key)
    this.store.tell()
  }

  /** Of the runs that are said to be going on: those whose chat is here are followed again, and those that were cut off have failed. */
  async settle(bot: Bot): Promise<void> {
    for (const run of this.store.runs(bot.id)) {
      if (run.status !== 'running' || !run.aiTask) continue
      const key = keyOf(bot.id, run.kind)
      const own = this.tasks.get(key)
      if (own && (own.botRunId === null || own.botRunId === run.runId)) continue
      const release = own ? () => undefined : await takeLock(lockOf(key))
      // Another window has it.
      if (!release) continue
      const chat = activeChat(this.plugin.aiTaskManager, run.chatRunId)
      const message = chat?.conversation.deliveries[0]?.message
      const isGoingOn = !own && chat && !this.unwritten.has(run.runId) && isHandedOver(chat.conversation, message)
      if (!isGoingOn) {
        try {
          // Opened, and cut off before its message went out.
          if (chat && !message) this.plugin.aiTaskManager?.stopRun(chat.record.id)
          if (!this.unwritten.has(run.runId)) {
            // Without its chat nobody knows whether its agent was asked.
            const isKept = !chat || isHandedOver(chat.conversation, message) || hasUserWords(chat.conversation, message)
            this.unwritten.set(run.runId, { status: 'failed', text: '', chatRunId: isKept ? undefined : null })
          }
          await this.writeEnd(bot, run.runId)
        } finally {
          release()
        }
        continue
      }
      const job = bot.jobs.find(({ id }) => id === run.kind)
      const task = newTask(bot.id, job ?? { ...NO_JOB, id: run.kind })
      Object.assign(task, { botRunId: run.runId, chat, message, release: [release] } satisfies Partial<Task>)
      this.tasks.set(key, task)
      this.watch(task)
      this.look(task)
    }
  }
}

const NO_JOB: BotJob = { id: '', name: '', prompt: '', kind: 'ai-task', on: false, days: [], times: [], path: null, problem: null }

function hostDisabledText(host: BotJobHost): string {
  return t('bot.run.hostDisabled', '{agent} is turned off in the settings', { agent: agentLabel(host) })
}

function newTask(botId: string, job: BotJob): Task {
  return { botId, job, permission: 'manual', botRunId: null, isDowngraded: false, chat: null, isOver: false, release: [] }
}

function letGo(task: Task): void {
  for (const release of task.release.splice(0)) release()
}

function keyOf(botId: string, jobId: string): string {
  return `${botId}:${jobId}`
}

function lockOf(key: string): string {
  return `taskchute-plus.bot-task:${key}`
}
