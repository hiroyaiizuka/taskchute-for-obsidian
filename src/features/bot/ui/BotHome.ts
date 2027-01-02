import { Menu, Notice, Platform, type App } from 'obsidian'
import { t } from '@/i18n'
import { drawSectionHeading } from '@/ui/components/sectionHeading'
import { createIconSpan } from '@/ui/icons'
import { deliveryWarning } from '@/features/ai-task/chat/ChatConversation'
import { iconButton, textButton } from '@/features/ai-task/ui/chat/chatDom'
import { openMenuAt } from '@/features/ai-task/ui/chat/chatPicker'
import { drawQuota } from '@/features/ai-task/ui/quotaRow'
import type { BotRunner } from '../BotRunner'
import type { TopGoal } from '../botScope'
import { JobNameTakenError, type BotStore } from '../BotStore'
import type { Bot, BotItem, BotItemStatus, BotJob, BotRun, BotRunStatus, BotSuggestion } from '../botTypes'
import { iconTextButton } from './botButton'
import { BotItemCard, itemRowTimestamp } from './BotItemCard'
import { dayAndClock, jobText, runHead, runText, taskResult, taskStateText, taskText } from './botText'
import type { TaskWatch } from './taskWatch'
import type { ScheduledWaitingItem } from '../botTaskRun'
import { effectiveJobPermission } from '../botSkipConsent'
import { BotJobModal } from './BotJobModal'
import { trashIsRecoverable } from '@/features/goal/ui/trashWording'
import { showConfirmModal } from '@/ui/modals/ConfirmModal'

const FOLDED_STORAGE_KEY = 'taskchute-plus.bot-folded.v1'

type Section = 'items' | 'done' | 'suggestions' | 'schedule' | 'runs'

const RUN_ICONS: Record<BotRunStatus, string> = {
  running: 'loader',
  done: 'check',
  failed: 'circle-x',
  skipped: 'circle-minus',
}

const TASK_RUN_ICONS: Record<BotRunStatus | 'waiting', string> = {
  running: 'loader',
  waiting: 'circle-help',
  done: 'check',
  failed: 'circle-alert',
  skipped: 'circle-alert',
}

const ITEM_ICONS: Record<Exclude<BotItemStatus, 'canceled'>, string> = {
  needs_you: 'circle-help',
  in_progress: 'loader',
  done: 'circle-check',
}

function itemKindLabel(status: Exclude<BotItemStatus, 'canceled'>): string {
  if (status === 'needs_you') return t('bot.item.needsYou', 'Needs your answer')
  if (status === 'in_progress') return t('bot.received', 'Waiting for the bot')
  return t('bot.item.done', 'Done')
}

export interface BotHomeHost {
  app: App
  store: BotStore
  runner: Pick<BotRunner, 'host' | 'canRun' | 'isAtWork' | 'run' | 'runHere' | 'lowQuota'> & TaskWatch
  /** The goals above the Bot's projects. */
  goals(bot: Bot): readonly TopGoal[]
  /** The top goal of what a question or a suggestion is about. */
  goalOf(about: BotItem | BotSuggestion): string | null
  makeTask(bot: Bot, suggestion: BotSuggestion): Promise<void>
  openNote: (path: string) => void
  /** The chat of a run that did the work; says so when it cannot be opened. */
  openChat: (chatRunId: string) => void
}

function buttonsOf(el: HTMLElement): HTMLButtonElement[] {
  return [...(el.instanceOf(HTMLButtonElement) ? [el] : []), ...Array.from(el.querySelectorAll('button'))]
}

/** Whether it left a text to read. */
function hasReport(run: BotRun): boolean {
  return run.status === 'done' && run.kind !== 'answer' && run.text !== ''
}

/** What a Bot asks and offers, when it works, and what it did. */
export class BotHome {
  /** Null for all of them. */
  private goal: string | null = null
  private isAsking = false
  private selectedItemId: string | null = null
  private lastBot: Bot | null = null
  private readonly expandedSuggestions = new Set<string>()
  private readonly card: BotItemCard

  constructor(
    private readonly el: HTMLElement,
    private readonly host: BotHomeHost,
  ) {
    this.el.tabIndex = -1
    this.card = new BotItemCard(this.el, {
      onBack: () => this.closeCard(),
      onAnswer: (itemId, text) => this.host.store.answer(itemId, text),
      onDismiss: (itemId) => this.dismissFromCard(itemId),
    })
    const scope = this.el.parentElement ?? this.el
    const onKeydown = (event: KeyboardEvent): void => {
      if (scope !== this.el && !scope.contains(this.el)) {
        scope.removeEventListener('keydown', onKeydown, true)
        return
      }
      if (event.key !== 'Escape' || event.isComposing || this.selectedItemId === null) return
      event.preventDefault()
      event.stopPropagation()
      this.closeCard()
    }
    scope.addEventListener('keydown', onKeydown, true)
  }

  draw(bot: Bot): void {
    this.lastBot = bot
    const now = new Date()
    if (this.selectedItemId !== null) {
      const selected = this.host.store
        .items(bot.id)
        .find((item) => item.itemId === this.selectedItemId && item.status !== 'canceled')
      if (selected) {
        this.el.removeClass('has-sections')
        this.card.draw(selected, now)
        return
      }
      this.selectedItemId = null
    }

    const active = this.el.ownerDocument.activeElement
    const focusedRowId =
      active && this.el.contains(active) ? active.closest<HTMLElement>('.tc-bot-item-row')?.dataset.item : undefined
    const refocus = focusedRowId === undefined ? this.focusedButton(active) : undefined

    this.card.unmount()
    this.el.empty()
    this.el.addClass('has-sections')
    this.drawRunner()
    this.drawItems(bot, now)
    this.drawSuggestions(bot, now)
    this.drawSchedule(bot)
    this.drawRuns(bot, now)
    this.drawDoneItems(bot, now)

    if (focusedRowId) this.focusRow(focusedRowId)
    refocus?.()
  }

  /** A task at work draws this again and again: the keyboard stays on the button it was on. */
  private focusedButton(active: Element | null): (() => void) | undefined {
    const placeOf = '[data-chat], [data-job], [data-run], [data-suggestion], [data-section]'
    const place = active && this.el.contains(active) ? active.closest<HTMLElement>(placeOf) : null
    if (!active || !place) return undefined
    const keyOf = (el: HTMLElement): string => JSON.stringify(el.dataset)
    const key = keyOf(place)
    const index = buttonsOf(place).findIndex((button) => button === active)
    return () => {
      const same = Array.from(this.el.querySelectorAll<HTMLElement>(placeOf)).find((el) => keyOf(el) === key)
      const button = same && buttonsOf(same)[index]
      ;(button ?? this.el).focus({ preventScroll: true })
    }
  }

  private openCard(bot: Bot, itemId: string): void {
    this.selectedItemId = itemId
    this.draw(bot)
  }

  private closeCard(): void {
    const closedId = this.selectedItemId
    if (closedId === null) return
    this.selectedItemId = null
    if (this.lastBot) this.draw(this.lastBot)
    this.focusRow(closedId)
  }

  private dismissFromCard(itemId: string): void {
    this.selectedItemId = null
    if (this.lastBot) this.draw(this.lastBot)
    this.el.focus({ preventScroll: true })
    this.save(this.host.store.cancel(itemId))
  }

  private focusRow(itemId: string): void {
    const row = Array.from(this.el.querySelectorAll<HTMLElement>('.tc-bot-item-row')).find((candidate) => candidate.dataset.item === itemId)
    row?.focus({ preventScroll: true })
    if (this.el.ownerDocument.activeElement !== row) this.el.focus({ preventScroll: true })
  }

  private section(name: Section, title: string, count: number, failed = false): { head: HTMLElement; body: HTMLElement } {
    const { app } = this.host
    const folded = (app.loadLocalStorage(FOLDED_STORAGE_KEY) ?? {}) as Partial<Record<Section, boolean>>
    const isFolded = folded[name] ?? (name === 'schedule' || name === 'runs' || name === 'done')
    const section = this.el.createDiv({ cls: `bot-section${isFolded ? ' is-folded' : ''}`, attr: { 'data-section': name } })
    const head = section.createDiv({ cls: 'bot-section__head' })
    const button = head.createEl('h3', { cls: 'bot-section__title' }).createEl('button', {
      cls: 'bot-section__fold',
      attr: { type: 'button', 'aria-expanded': String(!isFolded) },
    })
    drawSectionHeading(button, { title, count, waiting: name === 'items', failed })
    button.addEventListener('click', () => {
      const isNowFolded = section.classList.toggle('is-folded')
      button.setAttr('aria-expanded', String(!isNowFolded))
      const saved = (app.loadLocalStorage(FOLDED_STORAGE_KEY) ?? {}) as Partial<Record<Section, boolean>>
      app.saveLocalStorage(FOLDED_STORAGE_KEY, { ...saved, [name]: isNowFolded })
    })
    return { head, body: section.createDiv({ cls: 'bot-section__body' }) }
  }

  private none(body: HTMLElement): void {
    body.createDiv({ cls: 'bot-section__row bot-section__none', text: t('bot.none', 'None') })
  }

  private isOfGoal(about: BotItem | BotSuggestion): boolean {
    return this.goal === null || this.host.goalOf(about) === this.goal
  }

  /** Without a computer to work on, the schedule would say what does not happen. */
  private drawRunner(): void {
    const { runner } = this.host
    if (runner.host !== 'none') return
    const row = this.el.createDiv({ cls: 'bot-runner' })
    row.createSpan({ text: t('bot.runner.none', 'No computer is chosen for the bots to work on.') })
    if (Platform.isDesktopApp) textButton(row, t('bot.runner.here', 'Use this computer'), () => this.save(runner.runHere()))
  }

  private drawItems(bot: Bot, now: Date): void {
    const items = this.host.store.items(bot.id)
    const tasks = this.host.runner.waitingTasks(bot.id)
    const count = items.filter((item) => item.status === 'needs_you').length + tasks.length
    const { head, body } = this.section('items', t('bot.waiting', 'Waiting for you'), count)
    const right = head.createDiv({ cls: 'bot-section__right' })
    const { runner } = this.host
    // Elsewhere the Bots may work with another account.
    const low = runner.host === 'here' ? runner.lowQuota(bot, now) : null
    if (low) drawQuota(right, low.host, low.limit, now)
    this.drawGoalPicker(right, bot)
    const shown = items.filter((item) => this.isOfGoal(item))
    const waiting = shown.filter((item): item is BotItem & { status: 'needs_you' } => item.status === 'needs_you')
    const answered = shown.filter((item): item is BotItem & { status: 'in_progress' } => item.status === 'in_progress')
    const active = [...waiting, ...answered]
    if (active.length + tasks.length === 0) {
      this.none(body)
      return
    }
    body.addClass('tc-bot-item-list')
    // Whatever goal is chosen: the work stands still until it is answered.
    for (const task of tasks) this.drawTaskRow(body, task)
    for (const item of active) this.drawItemRow(body, bot, item, now)
  }

  private drawDoneItems(bot: Bot, now: Date): void {
    const done = this.host.store
      .items(bot.id)
      .filter((item): item is BotItem & { status: 'done' } => item.status === 'done' && this.isOfGoal(item))
    const { body } = this.section('done', t('bot.item.done', 'Done'), done.length)
    if (done.length === 0) {
      this.none(body)
      return
    }
    body.addClass('tc-bot-item-list')
    for (const item of done) this.drawItemRow(body, bot, item, now)
  }

  /** A task that stopped to ask. It is answered in its chat. */
  private drawTaskRow(body: HTMLElement, { jobName, chatRunId, detail }: ScheduledWaitingItem): void {
    const text = detail
      ? t('bot.task.asks', '“{name}” is waiting for your permission: {detail}', { name: jobName, detail })
      : t('bot.task.asksAny', '“{name}” is waiting for your answer', { name: jobName })
    const row = body.createEl('button', {
      cls: 'bot-section__row tc-bot-item-row is-needs_you',
      attr: { type: 'button', 'data-chat': chatRunId, title: text },
    })
    createIconSpan(row, ITEM_ICONS.needs_you, 'tc-bot-item-row__kind').setAttr('aria-hidden', 'true')
    row.createSpan({ cls: 'tc-bot-item-row__title', text })
    row.addEventListener('click', () => this.host.openChat(chatRunId))
  }

  private drawItemRow(
    body: HTMLElement,
    bot: Bot,
    item: BotItem & { status: Exclude<BotItemStatus, 'canceled'> },
    now: Date,
  ): void {
    const row = body.createEl('button', {
      cls: `bot-section__row tc-bot-item-row is-${item.status}`,
      attr: { type: 'button', 'data-item': item.itemId, title: item.question },
    })
    const kind = createIconSpan(row, ITEM_ICONS[item.status], 'tc-bot-item-row__kind')
    kind.setAttr('aria-hidden', 'true')
    row.setAttr('aria-label', `${itemKindLabel(item.status)} · ${item.question}`)
    row.createSpan({ cls: 'tc-bot-item-row__title', text: item.question })
    const time = itemRowTimestamp(item, now)
    if (time) row.createSpan({ cls: 'tc-bot-item-row__time', text: time })
    row.addEventListener('click', () => this.openCard(bot, item.itemId))
  }

  /** In a menu; on the heading only while it leaves something out. */
  private drawGoalPicker(parent: HTMLElement, bot: Bot): void {
    const goals = this.host.goals(bot)
    const current = goals.find(({ path }) => path === this.goal)
    if (!current) this.goal = null
    if (goals.length === 0) return
    const filter = parent.createDiv({ cls: 'bot-section__filter' })
    if (current) filter.createSpan({ cls: 'bot-goal__name', text: `🎯 ${current.name}`, attr: { title: current.name } })
    const button = iconButton(filter, 'more-horizontal', t('bot.goal.label', 'Goal'), () => {
      const menu = new Menu()
      const add = (name: string, path: string | null): void => {
        menu.addItem((item) =>
          item
            .setTitle(`🎯 ${name}`)
            .setChecked(this.goal === path)
            .onClick(() => {
              this.goal = path
              this.draw(bot)
            }),
        )
      }
      add(t('bot.goal.all', 'All'), null)
      menu.addSeparator()
      for (const goal of goals) add(goal.name, goal.path)
      openMenuAt(menu, button)
    })
    button.addClass('bot-goal')
    button.setAttr('aria-haspopup', 'menu')
  }

  private drawSuggestions(bot: Bot, now: Date): void {
    const shown = this.host.store.suggestions(bot.id).filter((suggestion) => suggestion.status === 'open' && this.isOfGoal(suggestion))
    const { body } = this.section('suggestions', t('bot.suggestions', 'Suggestions'), shown.length)
    if (shown.length === 0) this.none(body)
    for (const suggestion of shown) {
      const { suggestionId, title, createdAt, reason } = suggestion
      const row = body.createDiv({ cls: 'bot-suggestion', attr: { 'data-suggestion': suggestionId } })
      const summary = row.createEl('button', {
        cls: 'bot-section__row bot-suggestion__summary',
        attr: { type: 'button', title },
      })
      createIconSpan(summary, 'lightbulb')
      summary.createSpan({ cls: 'bot-suggestion__title', text: title })
      const created = Date.parse(createdAt)
      if (!Number.isNaN(created)) summary.createSpan({ cls: 'bot-suggestion__time', text: dayAndClock(new Date(created), now) })

      const details = row.createDiv({ cls: 'bot-suggestion__details' })
      const refresh = (): void => {
        const expanded = this.expandedSuggestions.has(suggestionId)
        summary.setAttr('aria-expanded', String(expanded))
        details.hidden = !expanded
      }
      refresh()
      summary.addEventListener('click', () => {
        if (this.expandedSuggestions.has(suggestionId)) this.expandedSuggestions.delete(suggestionId)
        else this.expandedSuggestions.add(suggestionId)
        refresh()
      })
      if (reason) details.createDiv({ cls: 'bot-row__reason', text: reason })
      const actions = details.createDiv({ cls: 'bot-card__actions' })
      const make = textButton(actions, t('bot.makeTask', 'Make it a task for today'), () => {
        make.disabled = true
        this.save(this.host.makeTask(bot, suggestion).finally(() => (make.disabled = false)))
      })
      iconButton(actions, 'x', t('bot.dismiss', 'Dismiss'), () => this.save(this.host.store.setSuggestion(bot, suggestionId, 'dismissed')))
    }
  }

  private drawSchedule(bot: Bot): void {
    const { head, body } = this.section('schedule', t('bot.schedule.heading', 'Schedule'), bot.jobs.length)
    iconButton(head, 'plus', t('bot.schedule.add', 'Add a schedule'), () => this.editJob(bot)).addClass('bot-schedule__add')
    if (bot.jobs.length === 0) this.none(body)
    for (const job of bot.jobs) {
      const row = body.createDiv({ cls: 'bot-section__row bot-row', attr: { 'data-job': job.id } })
      const when = jobText(job)
      createIconSpan(row, job.problem ? 'triangle-alert' : job.on ? 'clock' : 'circle-pause')
      const text = row.createDiv({ cls: 'bot-row__text' })
      const name = text.createDiv({ cls: 'bot-row__name', text: job.name, attr: { title: job.name } })
      text.createDiv({ cls: `bot-row__when${job.problem ? ' is-wrong' : ''}`, text: when, attr: { title: when } })
      if (job.kind === 'ai-task') {
        row.addClass('is-task')
        name.prepend(createIconSpan(name, 'play', 'bot-row__play'))
        text.createDiv({ cls: 'bot-row__how', text: taskText(job, effectiveJobPermission(this.host.app, bot.id, job)) })
        const state = this.host.runner.taskState(bot.id, job.id)
        if (state) row.createSpan({ cls: `bot-row__state is-${state.status}`, text: taskStateText(state.status) })
      }
      iconButton(row, 'more-horizontal', t('bot.more', 'More'), (button) => openMenuAt(this.jobMenu(bot, job), button))
    }
  }

  /** Whether it has to wait: a task only for its own last run, everything else for what the Bot is at. */
  private isBusy(bot: Bot, job: BotJob | 'answer'): boolean {
    const { runner } = this.host
    if (job === 'answer' || job.kind !== 'ai-task') return runner.isAtWork(bot)
    return !!runner.taskState(bot.id, job.id)
  }

  private jobMenu(bot: Bot, job: BotJob): Menu {
    const { runner, store, openNote } = this.host
    const { path } = job
    const menu = new Menu()
    if (runner.canRun && job.problem === null) {
      menu.addItem((item) =>
        item
          .setTitle(t('bot.runNow', 'Run now'))
          .setIcon('play')
          .setDisabled(this.isBusy(bot, job))
          .onClick(() => void runner.run(bot, job)),
      )
    }
    if (job.problem === null) {
      menu.addItem((item) =>
        item
          .setTitle(job.on ? t('bot.schedule.pause', 'Pause') : t('bot.schedule.resume', 'Resume'))
          .setIcon(job.on ? 'circle-pause' : 'circle-play')
          .onClick(() => this.save(store.changeJob(bot, job, { on: !job.on }))),
      )
    }
    const told = store.runs(bot.id).find((run) => run.kind === job.id && hasReport(run))
    if (told) {
      menu.addItem((item) =>
        item.setTitle(t('bot.run.openLast', 'Read the last result')).setIcon('file-text').onClick(() => this.openRun(bot, told)),
      )
    }
    menu.addItem((item) => item.setTitle(t('bot.edit', 'Edit')).setIcon('pencil').onClick(() => this.editJob(bot, job)))
    if (path !== null) menu.addItem((item) => item.setTitle(t('bot.memo.open', 'Open the note')).setIcon('file').onClick(() => openNote(path)))
    menu.addSeparator()
    menu.addItem((item) =>
      item
        .setTitle(t('bot.delete', 'Delete'))
        .setIcon('trash-2')
        .setWarning(true)
        .onClick(() => void this.deleteJob(bot, job)),
    )
    return menu
  }

  private editJob(bot: Bot, job?: BotJob): void {
    const { app, store, openNote } = this.host
    new BotJobModal(app, {
      job,
      botId: bot.id,
      defaultHost: bot.host,
      openNote,
      save: async (input) => {
        try {
          if (!job) return await store.addJob(bot, { ...input, on: true })
          await store.changeJob(bot, job, input, true)
          return store.bot(bot.id)?.jobs.find(({ id, name }) => id === job.id && name === input.name) ?? true
        } catch (error) {
          if (error instanceof JobNameTakenError) return false
          throw error
        }
      },
    }).open()
  }

  private async deleteJob(bot: Bot, job: BotJob): Promise<void> {
    const { app, store } = this.host
    const confirmed = await showConfirmModal(app, {
      title: t('bot.schedule.deleteTitle', 'Delete the schedule'),
      message: t('bot.deleteConfirm', 'Delete "{name}"?', { name: job.name }),
      description: trashIsRecoverable(app)
        ? t('bot.schedule.deleteAbout', 'Its note goes to the trash.')
        : t('goals.trashPermanent', "The note is deleted permanently and cannot be restored, as set in Obsidian's files and links settings."),
      confirmText: t('bot.delete', 'Delete'),
      cancelText: t('common.cancel', 'Cancel'),
      destructive: true,
    })
    if (confirmed) this.save(store.removeJob(bot, job))
  }

  /** Only the last one; the notes of the others stay in the Bot's room. */
  private drawRuns(bot: Bot, now: Date): void {
    const { store } = this.host
    const [run] = store.runs(bot.id)
    const { body } = this.section('runs', t('bot.runs', 'Last run'), run ? 1 : 0, run?.status === 'failed')
    if (!run) {
      this.none(body)
      return
    }
    const job =
      run.kind === 'answer'
        ? store.items(bot.id).some((item) => item.status === 'in_progress') && 'answer'
        : bot.jobs.find(({ id, problem }) => id === run.kind && problem === null)
    if (run.aiTask) this.drawTaskRun(body, bot, run, now, job || undefined)
    else this.drawRun(body, bot, run, now, job || undefined)
  }

  /** A run that did the work: what came of it, and the way to its chat. */
  private drawTaskRun(body: HTMLElement, bot: Bot, run: BotRun, now: Date, job: BotJob | 'answer' | undefined): void {
    const { runner, openChat } = this.host
    const { chatRunId } = run
    const live = runner.taskState(bot.id, run.kind)
    const isLive = !!live && live.chatRunId === (chatRunId ?? null)
    const status = run.status === 'running' && isLive ? live.status : run.status
    const row = body.createDiv({ cls: `bot-section__row bot-run is-task is-${status}`, attr: { 'data-run': run.runId } })
    createIconSpan(row, TASK_RUN_ICONS[status], 'bot-run__icon').setAttr('aria-hidden', 'true')
    const text = row.createDiv({ cls: 'bot-run__body' })
    text.createDiv({ cls: 'bot-run__head', text: runHead(run, now) })
    const result = status === 'running' || status === 'waiting' ? taskStateText(status) : taskResult(run)
    text.createDiv({ cls: 'bot-run__text', text: result, attr: { title: result } })
    if (chatRunId) {
      const label =
        run.status === 'skipped' && isLive ? t('bot.task.openRunning', 'Open the running chat ›') : t('bot.task.openChat', 'Open the chat ›')
      textButton(text, label, () => openChat(chatRunId), 'bot-run__open')
    }
    if (run.status !== 'failed' || !job || !runner.canRun || this.isBusy(bot, job)) return
    iconTextButton(text, 'rotate-ccw', t('bot.runAgain', 'Run again'), () => void (chatRunId ? this.askRunAgain(bot, job) : runner.run(bot, job)))
  }

  /** Its AI had the message, so what it did may be done twice. */
  private async askRunAgain(bot: Bot, job: BotJob | 'answer'): Promise<void> {
    if (this.isAsking) return
    this.isAsking = true
    const title = t('bot.runAgain', 'Run again')
    const confirmed = await showConfirmModal(this.host.app, { title, message: deliveryWarning(), confirmText: title, cancelText: t('common.cancel', 'Cancel') })
    this.isAsking = false
    if (confirmed && this.host.runner.canRun && !this.isBusy(bot, job)) void this.host.runner.run(bot, job)
  }

  /** `job` is what can be run again when this one failed. */
  private drawRun(body: HTMLElement, bot: Bot, run: BotRun, now: Date, job: BotJob | 'answer' | undefined): void {
    const row = body.createDiv({ cls: `bot-section__row bot-run is-${run.status}`, attr: { 'data-run': run.runId } })
    createIconSpan(row, RUN_ICONS[run.status], 'bot-run__icon')
    const text = runText(run, now)
    row.createSpan({ cls: 'bot-run__text', text, attr: { title: text } })
    const { runner } = this.host
    if (hasReport(run)) iconTextButton(row, 'file-text', t('bot.run.open', 'Read'), () => this.openRun(bot, run))
    if (run.status !== 'failed' || !job || !runner.canRun || runner.isAtWork(bot)) return
    iconTextButton(row, 'rotate-ccw', t('bot.runAgain', 'Run again'), () => void runner.run(bot, job))
  }

  private openRun(bot: Bot, run: BotRun): void {
    this.host.openNote(`${bot.room}/runs/${run.runId}.md`)
  }

  private save(saving: Promise<void>): void {
    saving.catch((error: unknown) => {
      console.error('[Bot] Could not save', error)
      new Notice(t('bot.saveFailed', 'Could not save it.'))
    })
  }
}
