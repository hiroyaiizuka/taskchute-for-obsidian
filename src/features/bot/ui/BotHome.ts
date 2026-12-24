import { Menu, Notice, Platform, ToggleComponent, type App } from 'obsidian'
import { t } from '@/i18n'
import { createIconSpan } from '@/ui/icons'
import { iconButton, textButton } from '@/features/ai-task/ui/chat/chatDom'
import { openMenuAt } from '@/features/ai-task/ui/chat/chatPicker'
import { drawQuota } from '@/features/ai-task/ui/quotaRow'
import { RUNS_PER_DAY } from '../BotService'
import type { BotRunner } from '../BotRunner'
import { runsOfDay } from '../botRuns'
import type { TopGoal } from '../botScope'
import { JobNameTakenError, type BotStore } from '../BotStore'
import type { Bot, BotItem, BotJob, BotRun, BotRunStatus, BotSuggestion } from '../botTypes'
import { drawBadge, iconTextButton } from './botButton'
import { jobText, runText } from './botText'
import { BotJobModal } from './BotJobModal'
import { trashIsRecoverable } from '@/features/goal/ui/trashWording'
import { showConfirmModal } from '@/ui/modals/ConfirmModal'

const RUNS_SHOWN = 10
/** The runs of the day are told of from here on. */
const MANY_RUNS = RUNS_PER_DAY * 0.8
const FOLDED_STORAGE_KEY = 'taskchute-plus.bot-folded.v1'

type Section = 'items' | 'suggestions' | 'schedule' | 'runs'

const RUN_ICONS: Record<BotRunStatus, string> = {
  running: 'loader',
  done: 'check',
  failed: 'circle-x',
  skipped: 'circle-minus',
}

export interface BotHomeHost {
  app: App
  store: BotStore
  runner: Pick<BotRunner, 'host' | 'canRun' | 'isAtWork' | 'run' | 'runHere' | 'lowQuota'>
  /** The goals above the Bot's projects. */
  goals(bot: Bot): readonly TopGoal[]
  /** The top goal of what a question or a suggestion is about. */
  goalOf(about: BotItem | BotSuggestion): string | null
  makeTask(bot: Bot, suggestion: BotSuggestion): Promise<void>
  openNote: (path: string) => void
}

/** What a Bot asks and offers, when it works, and what it did. */
export class BotHome {
  /** Null for all of them. */
  private goal: string | null = null

  constructor(
    private readonly el: HTMLElement,
    private readonly host: BotHomeHost,
  ) {}

  draw(bot: Bot): void {
    const now = new Date()
    this.el.empty()
    this.drawRunner()
    this.drawItems(bot, now)
    this.drawSuggestions(bot)
    this.drawSchedule(bot, now)
    this.drawRuns(bot, now)
  }

  /** Folded, only its heading is left, with what is counted there. */
  private section(name: Section, title: string): { head: HTMLElement; body: HTMLElement } {
    const { app } = this.host
    const folded = (app.loadLocalStorage(FOLDED_STORAGE_KEY) ?? {}) as Partial<Record<Section, boolean>>
    const isFolded = folded[name] === true
    const section = this.el.createDiv({ cls: `bot-section${isFolded ? ' is-folded' : ''}`, attr: { 'data-section': name } })
    const head = section.createDiv({ cls: 'bot-section__head' })
    const button = head.createEl('h3', { cls: 'bot-section__title' }).createEl('button', {
      cls: 'bot-section__fold',
      attr: { type: 'button', 'aria-expanded': String(!isFolded) },
    })
    createIconSpan(button, 'chevron-down')
    button.createSpan({ text: title })
    button.addEventListener('click', () => {
      const isNowFolded = !section.hasClass('is-folded')
      section.toggleClass('is-folded', isNowFolded)
      button.setAttr('aria-expanded', String(!isNowFolded))
      const saved = (app.loadLocalStorage(FOLDED_STORAGE_KEY) ?? {}) as Partial<Record<Section, boolean>>
      app.saveLocalStorage(FOLDED_STORAGE_KEY, { ...saved, [name]: isNowFolded })
    })
    return { head, body: section.createDiv({ cls: 'bot-section__body' }) }
  }

  private none(body: HTMLElement): void {
    body.createDiv({ cls: 'bot-section__none', text: t('bot.none', 'None') })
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
    const { head, body } = this.section('items', t('bot.waiting', 'Waiting for you'))
    const items = this.host.store.items(bot.id)
    drawBadge(head.createSpan({ cls: 'bot-badge' }), items.filter((item) => item.status === 'needs_you').length)
    const right = head.createDiv({ cls: 'bot-section__right' })
    this.drawGoalPicker(right, bot)
    this.drawLimits(right, bot, now)
    const shown = [
      ...items.filter((item) => item.status === 'needs_you'),
      ...items.filter((item) => item.status === 'in_progress'),
    ].filter((item) => this.isOfGoal(item))
    if (shown.length === 0) this.none(body)
    for (const item of shown) this.drawItem(body, item)
  }

  /** What soon keeps the Bot from working; nothing as long as there is plenty. */
  private drawLimits(parent: HTMLElement, bot: Bot, now: Date): void {
    const { runner, store } = this.host
    // Elsewhere the Bots may work with another account.
    const low = runner.host === 'here' ? runner.lowQuota(now) : null
    if (low) drawQuota(parent, low.host, low.limit, now)
    const count = runsOfDay(store.runs(bot.id), now)
    if (count < MANY_RUNS) return
    const runs = parent.createSpan({ cls: 'bot-runs-today' })
    createIconSpan(runs, 'bot')
    runs.createSpan({ text: t('bot.runsToday', 'Runs today {count} / {limit}', { count, limit: RUNS_PER_DAY }) })
  }

  private drawGoalPicker(parent: HTMLElement, bot: Bot): void {
    const goals = this.host.goals(bot)
    if (!goals.some(({ path }) => path === this.goal)) this.goal = null
    if (goals.length === 0) return
    const all = t('bot.goal.all', 'All')
    parent.createSpan({ cls: 'bot-goal__label', text: t('bot.goal.label', 'Goal') })
    const button = parent.createEl('button', { cls: 'bot-goal', attr: { type: 'button', 'aria-haspopup': 'menu' } })
    button.createSpan({ cls: 'bot-goal__name', text: `🎯 ${goals.find(({ path }) => path === this.goal)?.name ?? all}` })
    createIconSpan(button, 'chevron-down')
    button.addEventListener('click', () => {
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
      add(all, null)
      menu.addSeparator()
      for (const goal of goals) add(goal.name, goal.path)
      openMenuAt(menu, button)
    })
  }

  private drawItem(body: HTMLElement, item: BotItem): void {
    const waits = item.status === 'needs_you'
    const card = body.createDiv({ cls: `bot-card${waits ? ' is-waiting' : ''}`, attr: { 'data-item': item.itemId } })
    const text = card.createDiv({ cls: 'bot-card__text' })
    text.createDiv({ cls: 'bot-card__question', text: item.question })
    if (waits && item.reason) text.createDiv({ cls: 'bot-row__reason', text: item.reason })
    const actions = card.createDiv({ cls: 'bot-row__actions' })
    if (waits) {
      item.options.forEach((option, index) => {
        textButton(actions, option, () => this.save(this.host.store.answer(item.itemId, option)), index === 0 ? 'mod-cta' : '')
      })
    } else {
      actions.createSpan({ cls: 'bot-card__state', text: t('bot.received', 'Waiting for the bot'), attr: { title: item.answer ?? '' } })
    }
    iconButton(actions, 'x', t('bot.dismiss', 'Dismiss'), () => this.save(this.host.store.cancel(item.itemId)))
  }

  private drawSuggestions(bot: Bot): void {
    const { body } = this.section('suggestions', t('bot.suggestions', 'Suggestions'))
    const shown = this.host.store.suggestions(bot.id).filter((suggestion) => suggestion.status === 'open' && this.isOfGoal(suggestion))
    if (shown.length === 0) this.none(body)
    for (const suggestion of shown) {
      const row = body.createDiv({ cls: 'bot-row', attr: { 'data-suggestion': suggestion.suggestionId } })
      const text = row.createDiv({ cls: 'bot-card__text' })
      text.createDiv({ text: suggestion.title })
      if (suggestion.reason) text.createDiv({ cls: 'bot-row__reason', text: suggestion.reason })
      const actions = row.createDiv({ cls: 'bot-row__actions' })
      const make = textButton(actions, t('bot.makeTask', 'Make it a task'), () => {
        make.disabled = true
        this.save(this.host.makeTask(bot, suggestion).finally(() => (make.disabled = false)))
      })
      iconButton(actions, 'x', t('bot.dismiss', 'Dismiss'), () =>
        this.save(this.host.store.setSuggestion(bot, suggestion.suggestionId, 'dismissed')),
      )
    }
  }

  private drawSchedule(bot: Bot, now: Date): void {
    const { head, body } = this.section('schedule', t('bot.schedule.title', 'Schedule'))
    iconButton(head, 'plus', t('bot.schedule.add', 'Add a schedule'), () => this.editJob(bot)).addClass('bot-schedule__add')
    if (bot.jobs.length === 0) this.none(body)
    for (const job of bot.jobs) {
      const row = body.createDiv({ cls: 'bot-row', attr: { 'data-job': job.id } })
      const text = row.createDiv({ cls: 'bot-card__text' })
      text.createDiv({ cls: 'bot-row__name', text: job.name })
      text.createDiv({ cls: `bot-row__when${job.problem ? ' is-wrong' : ''}`, text: jobText(job, now) })
      const actions = row.createDiv({ cls: 'bot-row__actions' })
      iconButton(actions, 'more-horizontal', t('bot.more', 'More'), (button) => openMenuAt(this.jobMenu(bot, job), button))
      new ToggleComponent(actions)
        .setValue(job.on)
        .setDisabled(job.problem !== null)
        .setTooltip(job.name)
        .onChange((on) => this.save(this.host.store.changeJob(bot, job, { on })))
    }
  }

  private jobMenu(bot: Bot, job: BotJob): Menu {
    const { runner, openNote } = this.host
    const { path } = job
    const menu = new Menu()
    if (runner.canRun && job.problem === null) {
      menu.addItem((item) =>
        item
          .setTitle(t('bot.runNow', 'Run now'))
          .setIcon('play')
          .setDisabled(runner.isAtWork(bot))
          .onClick(() => void runner.run(bot, job)),
      )
    }
    menu.addItem((item) => item.setTitle(t('bot.edit', 'Edit')).setIcon('pencil').onClick(() => this.editJob(bot, job)))
    if (path !== null) menu.addItem((item) => item.setTitle(t('bot.memo.open', 'Open the note')).setIcon('file-text').onClick(() => openNote(path)))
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
      openNote,
      save: async (input) => {
        try {
          if (job) await store.changeJob(bot, job, input)
          else await store.addJob(bot, { ...input, on: true })
          return true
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

  private drawRuns(bot: Bot, now: Date): void {
    const { body } = this.section('runs', t('bot.runs', 'Runs'))
    const runs = this.host.store.runs(bot.id).slice(0, RUNS_SHOWN)
    if (runs.length === 0) this.none(body)
    // Only the last one of its kind: an earlier failure is over when a later run went well.
    const jobs = new Map<string, BotJob | 'answer'>(bot.jobs.filter(({ problem }) => problem === null).map((job) => [job.id, job]))
    if (this.host.store.items(bot.id).some((item) => item.status === 'in_progress')) jobs.set('answer', 'answer')
    for (const run of runs) {
      const isLast = runs.find(({ kind }) => kind === run.kind) === run
      this.drawRun(body, bot, run, now, isLast ? jobs.get(run.kind) : undefined)
    }
  }

  /** `job` is what can be run again when this one failed. */
  private drawRun(body: HTMLElement, bot: Bot, run: BotRun, now: Date, job: BotJob | 'answer' | undefined): void {
    const row = body.createDiv({ cls: `bot-run is-${run.status}`, attr: { 'data-run': run.runId } })
    createIconSpan(row, RUN_ICONS[run.status], 'bot-run__icon')
    row.createSpan({ cls: 'bot-run__text', text: runText(run, now) })
    const { runner, openNote } = this.host
    if (run.status === 'done' && run.kind !== 'answer' && run.text !== '') {
      iconTextButton(row, 'file-text', t('bot.run.open', 'Read'), () => openNote(`${bot.room}/runs/${run.runId}.md`))
    }
    if (run.status !== 'failed' || !job || !runner.canRun || runner.isAtWork(bot)) return
    iconTextButton(row, 'rotate-ccw', t('bot.runAgain', 'Run again'), () => void runner.run(bot, job))
  }

  private save(saving: Promise<void>): void {
    saving.catch((error: unknown) => {
      console.error('[Bot] Could not save', error)
      new Notice(t('bot.saveFailed', 'Could not save it.'))
    })
  }
}
