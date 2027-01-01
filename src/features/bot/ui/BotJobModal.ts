import { Modal, Notice, type App } from 'obsidian'
import { getAcpAgent } from '@/features/ai-task/acp/acpAgents'
import { getAiAgent } from '@/features/ai-task/agents'
import { ChatCommandStore } from '@/features/ai-task/chat/ChatCommandStore'
import { chatAgentName } from '@/features/ai-task/chat/chatWording'
import { buildReasoningArgs } from '@/features/ai-task/config/AiTaskAdvancedOptions'
import { DEFAULT_AI_EXEC_MODE } from '@/features/ai-task/config/AiTaskArgsCodec'
import type { AiModelCatalog } from '@/features/ai-task/models/AiModelCatalog'
import {
  isSkipPermissionsAllowedOnThisDevice,
  setSkipPermissionsAllowedOnThisDevice,
} from '@/features/ai-task/services/AiSkipPermissionsConsent'
import type { AiTaskHost } from '@/features/ai-task/types'
import {
  createAiLaunchControls,
  type AiLaunchControls,
  type AiLaunchControlsInitialValue,
  type SelectedAiExecMode,
} from '@/features/ai-task/ui/AiLaunchControls'
import { ChatSlashMenu } from '@/features/ai-task/ui/chat/ChatSlashMenu'
import { iconButton } from '@/features/ai-task/ui/chat/chatDom'
import { modeChoice } from '@/features/ai-task/ui/chat/chatModeText'
import { skipPermissionsConfirmOptions } from '@/features/ai-task/ui/skipPermissionsConfirm'
import { getCurrentLocale, t, type TranslationKey } from '@/i18n'
import type { TaskChuteSettings } from '@/types'
import { createModalFooter } from '@/ui/components/modalFooter'
import { showConfirmModal } from '@/ui/modals/ConfirmModal'
import { ChangedElsewhereError, noticeChangedElsewhere } from '@/utils/changedElsewhere'
import { safeNoteName } from '@/utils/safeNoteName'
import { readJobHost, type JobInput } from '../botJobs'
import { MAX_TIMES, readJobSchedule } from '../botSchedule'
import type { BotService } from '../BotService'
import { allowSkipPermissions } from '../botSkipConsent'
import {
  BOT_JOB_HOSTS,
  type BotJob,
  type BotJobEffort,
  type BotJobPermission,
} from '../botTypes'

type ScheduleWay = 'look' | 'ai-task'

export interface BotJobModalOptions {
  /** Undefined for a new one. */
  job?: BotJob
  /** Owning Bot ID, used to record per-schedule skip-permissions consent. */
  botId?: string
  /** Preferred default AI of the Bot when enabled. */
  defaultHost?: AiTaskHost | null
  settings?: Pick<
    TaskChuteSettings,
    'aiTaskEnabledHosts' | 'aiTaskDefaultHost' | 'aiTaskAgentDefaults'
  >
  catalog?: AiModelCatalog
  commandStore?: ChatCommandStore
  cwd?: string
  /** Resolves to false when the name is taken, or true / the saved job on success. */
  save(input: Omit<JobInput, 'on'>): Promise<boolean | BotJob>
  openNote: (path: string) => void
}

/** The week starts on Monday here. */
const WEEK = [1, 2, 3, 4, 5, 6, 0]

let modalFieldSequence = 0

interface HostPluginLike {
  settings?: TaskChuteSettings
  aiTaskManager?: { getModelCatalog?: () => AiModelCatalog | undefined }
  bots?: Pick<BotService, 'store'>
}

function resolvePlugin(app: App): HostPluginLike | undefined {
  const registry = (
    app as unknown as {
      plugins?: {
        getPlugin?: (id: string) => HostPluginLike | null
        plugins?: Record<string, HostPluginLike | undefined>
      }
    }
  ).plugins
  return (
    registry?.getPlugin?.('taskchute-plus') ??
    registry?.plugins?.['taskchute-plus']
  )
}

function resolveVaultBasePath(app: App): string {
  const adapter = app.vault?.adapter as unknown as {
    getBasePath?: () => unknown
  } | undefined
  try {
    const value = adapter?.getBasePath?.()
    return typeof value === 'string' ? value.trim() : ''
  } catch {
    return ''
  }
}

function initialLaunchValue(
  job: BotJob | undefined,
): AiLaunchControlsInitialValue | undefined {
  if (job?.kind !== 'ai-task' || !job.aiHost) return undefined
  const host = job.aiHost
  const permission = job.aiPermission ?? 'manual'
  const args: string[] = [...getAiAgent(host).execModes[permission]]
  if (job.aiModel) args.push(`--model=${job.aiModel}`)
  if (job.aiEffort === 'ultra') args.push(...buildReasoningArgs(host, 'ultra', ''))
  else if (job.aiEffort) args.push(...buildReasoningArgs(host, 'specified', job.aiEffort))
  return { host, args }
}

function execModeDescription(host: AiTaskHost, mode: SelectedAiExecMode): string {
  if (mode === '') return ''
  const acpMode = getAcpAgent(host).modes?.[mode]
  if (!acpMode) return ''
  return modeChoice(host, { value: acpMode, name: '' }).description
}

/** What a Bot does by itself, and when. */
export class BotJobModal extends Modal {
  private readonly days: Set<number>
  private times: string[]
  private way: ScheduleWay
  private timesEl!: HTMLElement
  private errorEl!: HTMLElement
  private launchControls: AiLaunchControls | null = null
  private slash: ChatSlashMenu | null = null
  private isSaving = false

  constructor(
    app: App,
    private readonly options: BotJobModalOptions,
  ) {
    super(app)
    const { job } = options
    this.way = job?.kind === 'ai-task' ? 'ai-task' : 'look'
    this.days = new Set(job?.days ?? [1, 2, 3, 4, 5])
    this.times = [...(job?.times ?? [])]
    if (this.times.length === 0) this.times = ['09:00']
  }

  override onOpen(): void {
    const { job } = this.options
    const doc = this.contentEl.doc
    const plugin = resolvePlugin(this.app)
    const settings = this.options.settings ?? plugin?.settings ?? {}
    const catalog = this.options.catalog ?? plugin?.aiTaskManager?.getModelCatalog?.()
    const commandStore = this.options.commandStore ?? new ChatCommandStore(this.app)
    const cwd = this.options.cwd ?? resolveVaultBasePath(this.app)

    this.modalEl.addClass('taskchute-modal', 'bot-job-modal')
    this.setTitle(job ? t('bot.schedule.edit', 'Edit the schedule') : t('bot.schedule.add', 'Add a schedule'))
    if (job?.path) {
      const { path } = job
      iconButton(this.titleEl, 'file-text', t('bot.memo.open', 'Open the note'), () => {
        this.forceClose()
        this.options.openNote(path)
      })
    }

    const form = this.contentEl.createEl('form', { cls: 'task-form' })
    const name = this.field(form, t('bot.create.name', 'Name')).createEl('input', {
      cls: 'form-input',
      attr: { type: 'text' },
    })
    name.value = job?.name ?? ''

    // How it works: Look and ask vs Run and do the work.
    const waysGroup = this.group(form, t('bot.schedule.how' as TranslationKey, 'How it works'))
    const waysRow = waysGroup.createDiv({ cls: 'bot-job-modal__ways' })
    const lookCard = this.createWayCard(
      waysRow,
      'look',
      t('bot.schedule.look' as TranslationKey, 'Look and ask'),
      t(
        'bot.schedule.lookAbout' as TranslationKey,
        'Changes nothing. Only outputs questions and suggestions.',
      ),
    )
    const runCard = this.createWayCard(
      waysRow,
      'ai-task',
      t('bot.schedule.run' as TranslationKey, 'Run and do the work'),
      t(
        'bot.schedule.runAbout' as TranslationKey,
        'Uses skills and commands to carry out the work.',
      ),
    )

    // AI / Model / Reasoning / Execution mode (shown only for "Run and do the work").
    const aiSection = form.createDiv({ cls: 'bot-job-modal__ai' })
    const modeDesc = doc.win.createDiv()
    const modeDescId = `bot-job-mode-desc-${modalFieldSequence += 1}`
    modeDesc.id = modeDescId
    modeDesc.className = 'ai-task-field-description bot-job-modal__mode-desc'

    const updateModeDescription = () => {
      if (!this.launchControls) return
      modeDesc.textContent = execModeDescription(
        this.launchControls.getHost(),
        this.launchControls.getExecModeId(),
      )
    }

    const launchControls = createAiLaunchControls({
      app: this.app,
      doc,
      settings,
      catalog,
      allowedHosts: BOT_JOB_HOSTS,
      defaultHost: this.options.defaultHost,
      initialValue: initialLaunchValue(job),
      onChange: () => {
        updateModeDescription()
        this.slash?.reset(true)
        this.slash?.refresh()
      },
    })
    this.launchControls = launchControls
    launchControls.execModeField
      .querySelector<HTMLSelectElement>('.ai-task-exec-mode')
      ?.setAttribute('aria-describedby', modeDescId)
    launchControls.execModeField.appendChild(modeDesc)
    aiSection.append(
      launchControls.agentField,
      launchControls.modelField,
      launchControls.reasoningModeField,
      launchControls.reasoningBudgetField,
      launchControls.execModeField,
    )
    updateModeDescription()

    // What to do (multi-line textarea + ChatSlashMenu at start of text in AI-task mode).
    const promptId = `bot-job-prompt-${modalFieldSequence += 1}`
    const promptGroup = form.createDiv({ cls: 'form-group' })
    promptGroup.createEl('label', {
      cls: 'form-label',
      text: t('bot.schedule.what', 'What to do'),
      attr: { for: promptId },
    })
    const promptBox = promptGroup.createDiv({ cls: 'bot-job-modal__prompt' })
    const prompt = promptBox.createEl('textarea', {
      cls: 'form-input',
      attr: { id: promptId, rows: '7' },
    })
    prompt.value = job?.prompt ?? ''

    const slash = new ChatSlashMenu(promptBox, {
      commands: () =>
        commandStore.readLatest({
          host: launchControls.getHost(),
          cwd,
        }) ?? [],
      agent: () => chatAgentName(launchControls.getHost()),
      options: () => [],
      insert: (text) => {
        const { value, selectionStart } = prompt
        prompt.value = text + value.slice(selectionStart)
        prompt.setSelectionRange(text.length, text.length)
        prompt.focus()
      },
      setOption: () => undefined,
    })
    this.slash = slash

    const updateSlash = () => {
      if (this.way !== 'ai-task') {
        slash.close()
        return
      }
      slash.update(prompt.value.slice(0, prompt.selectionStart))
    }

    let composing = false
    prompt.addEventListener('compositionstart', () => {
      composing = true
    })
    prompt.addEventListener('compositionend', () => {
      composing = false
    })
    prompt.addEventListener('input', updateSlash)
    prompt.addEventListener('click', updateSlash)
    prompt.addEventListener('blur', () => slash.close())
    prompt.addEventListener('keydown', (event) => {
      if (composing || event.isComposing) return
      if (slash.handleKey(event)) {
        event.preventDefault()
        event.stopPropagation()
      }
    })

    const syncWay = (nextWay: ScheduleWay, focusCard = false) => {
      this.way = nextWay
      const isRun = nextWay === 'ai-task'
      lookCard.toggleClass('is-selected', !isRun)
      lookCard.setAttr('aria-pressed', String(!isRun))
      runCard.toggleClass('is-selected', isRun)
      runCard.setAttr('aria-pressed', String(isRun))
      aiSection.hidden = !isRun
      prompt.placeholder = isRun
        ? t(
          'bot.schedule.whatRunPlaceholder' as TranslationKey,
          'e.g. Type / to choose a skill, or write the work to do',
        )
        : t(
          'bot.schedule.whatLookPlaceholder' as TranslationKey,
          'e.g. Ask about tasks untouched for three days or more',
        )
      if (!isRun) slash.close()
      if (focusCard) (isRun ? runCard : lookCard).focus()
    }

    lookCard.addEventListener('click', () => syncWay('look'))
    runCard.addEventListener('click', () => syncWay('ai-task'))
    const handleWayKey = (event: KeyboardEvent) => {
      if (
        event.key !== 'ArrowLeft' &&
        event.key !== 'ArrowRight' &&
        event.key !== 'ArrowUp' &&
        event.key !== 'ArrowDown'
      ) {
        return
      }
      event.preventDefault()
      syncWay(this.way === 'look' ? 'ai-task' : 'look', true)
    }
    lookCard.addEventListener('keydown', handleWayKey)
    runCard.addEventListener('keydown', handleWayKey)
    syncWay(this.way)

    this.drawDays(this.group(form, t('bot.schedule.days', 'Days')))
    this.timesEl = this.group(form, t('bot.schedule.times', 'Times')).createDiv({
      cls: 'bot-job-modal__times',
    })
    this.drawTimes()
    this.errorEl = form.createEl('p', {
      cls: 'bot-job-modal__error',
      attr: { role: 'alert' },
    })
    const { buttons } = createModalFooter(form, [
      { text: t('common.cancel', 'Cancel'), role: 'cancel', onClick: () => this.forceClose() },
      { text: t('taskChuteView.buttons.save', 'Save'), role: 'primary', type: 'submit' },
    ])
    form.addEventListener('submit', (event) => {
      event.preventDefault()
      void this.submit(name, prompt, buttons[1])
    })
    if (!job) name.focus()
  }

  override close(): void {
    if (this.slash?.handleKey(new KeyboardEvent('keydown', { key: 'Escape' }))) return
    if (this.contentEl.querySelector('.ai-model-select__menu:not(.is-hidden)')) {
      this.contentEl.doc.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      return
    }
    super.close()
  }

  private forceClose(): void {
    super.close()
  }

  override onClose(): void {
    this.slash?.close()
    this.slash = null
    this.launchControls?.destroy()
    this.launchControls = null
    this.contentEl.empty()
  }

  private async submit(
    name: HTMLInputElement,
    prompt: HTMLTextAreaElement,
    saveButton: HTMLButtonElement,
  ): Promise<void> {
    if (this.isSaving) return
    const input = this.read(name, prompt)
    if (!input) return
    this.isSaving = true
    saveButton.disabled = true
    try {
      const wantsSkip =
        input.kind === 'ai-task' && input.aiPermission === 'skip-permissions'
      if (wantsSkip && !isSkipPermissionsAllowedOnThisDevice(this.app)) {
        const confirmed = await showConfirmModal(
          this.app,
          skipPermissionsConfirmOptions({
            name: input.name,
            cancelText: t('common.cancel', 'Cancel'),
          }),
        )
        if (!confirmed) return
        setSkipPermissionsAllowedOnThisDevice(this.app, true)
      }
      const result = await this.options.save(input)
      if (result === false) {
        this.wrong(
          t('bot.schedule.nameTaken', 'There is a schedule with this name already.'),
          name,
        )
        return
      }
      const target = this.resolveSavedTarget(result, input)
      if (target) {
        allowSkipPermissions(this.app, target.botId, {
          id: target.jobId,
          prompt: input.prompt,
          kind: input.kind ?? this.options.job?.kind ?? 'look',
          aiHost: input.aiHost ?? null,
          aiModel: input.aiModel ?? null,
          aiEffort: input.aiEffort ?? null,
          aiPermission: input.kind === 'ai-task' ? (input.aiPermission ?? 'auto') : null,
        })
      }
      this.forceClose()
    } catch (error) {
      if (error instanceof ChangedElsewhereError) {
        noticeChangedElsewhere()
        return
      }
      console.error('[Bot] Could not save the schedule', error)
      new Notice(t('bot.saveFailed', 'Could not save it.'))
    } finally {
      this.isSaving = false
      saveButton.disabled = false
    }
  }

  private resolveSavedTarget(
    result: boolean | BotJob,
    input: Omit<JobInput, 'on'>,
  ): { botId: string; jobId: string } | null {
    const bots = resolvePlugin(this.app)?.bots?.store.bots ?? []
    let botId = this.options.botId
    let jobId =
      typeof result === 'object' && result !== null
        ? result.id
        : this.options.job?.id
    if (!botId && this.options.job?.path) {
      const marker = '/schedules/'
      const at = this.options.job.path.lastIndexOf(marker)
      if (at > 0) {
        const room = this.options.job.path.slice(0, at)
        botId = bots.find((bot) => bot.room === room)?.id
      }
    }
    if (botId && !jobId) {
      const bot = bots.find((entry) => entry.id === botId)
      jobId = bot?.jobs.find((entry) => entry.name === input.name)?.id
    }
    if (!botId || !jobId) {
      const matches = bots.flatMap((bot) =>
        bot.jobs
          .filter((entry) => entry.name === input.name && entry.id !== '')
          .map((entry) => ({ botId: bot.id, jobId: entry.id })),
      )
      if (matches.length === 1) return matches[0]
    }
    return botId && jobId ? { botId, jobId } : null
  }

  private read(
    name: HTMLInputElement,
    prompt: HTMLTextAreaElement,
  ): Omit<JobInput, 'on'> | null {
    this.errorEl.empty()
    // The name of a note as it is stays, also where it could not be given here.
    const typed =
      name.value.trim() === this.options.job?.name
        ? name.value.trim()
        : safeNoteName(name.value)
    if (!typed) return this.wrong(t('bot.schedule.needsName', 'Enter a name.'), name)
    if (prompt.value.trim() === '') {
      return this.wrong(t('bot.schedule.needsWhat', 'Enter what to do.'), prompt)
    }
    const schedule = readJobSchedule({
      on: true,
      days: [...this.days],
      times: this.times,
    })
    if (!schedule) {
      return this.wrong(
        t('bot.schedule.needsTimes', 'Choose the days and enter the times.'),
      )
    }
    const base = {
      name: typed,
      prompt: prompt.value.trim(),
      days: schedule.days,
      times: schedule.times,
    }
    if (this.way === 'look') {
      return this.options.job?.kind === 'ai-task'
        ? { ...base, kind: 'look' }
        : base
    }
    const controls = this.launchControls
    const aiHost =
      controls && controls.visibleHosts.length > 0
        ? readJobHost(controls.getHost())
        : null
    if (!controls || !aiHost) {
      return this.wrong(t('bot.run.host', 'A bot needs Claude Code or Codex'))
    }
    const aiModel = controls.getModelId()
    const reasoningMode = controls.getReasoningMode()
    const aiEffort: BotJobEffort | null = !aiModel
      ? null
      : reasoningMode === 'ultra'
        ? 'ultra'
        : reasoningMode === 'specified'
          ? controls.getReasoningBudget()
          : null
    const execMode = controls.getExecModeId()
    const aiPermission: BotJobPermission =
      execMode === 'manual' ||
      execMode === 'auto' ||
      execMode === 'skip-permissions'
        ? execMode
        : DEFAULT_AI_EXEC_MODE
    return {
      ...base,
      kind: 'ai-task',
      aiHost,
      aiModel,
      aiEffort,
      aiPermission,
    }
  }

  private createWayCard(
    parent: HTMLElement,
    way: ScheduleWay,
    title: string,
    description: string,
  ): HTMLButtonElement {
    const button = parent.createEl('button', {
      cls: 'bot-job-modal__way',
      attr: { type: 'button', 'data-way': way },
    })
    button.createSpan({ cls: 'bot-job-modal__way-title', text: title })
    button.createSpan({ cls: 'bot-job-modal__way-desc', text: description })
    return button
  }

  private wrong(text: string, el?: HTMLElement): null {
    this.errorEl.setText(text)
    el?.focus()
    return null
  }

  private field(form: HTMLElement, label: string): HTMLElement {
    const group = form.createEl('label', { cls: 'form-group' })
    group.createSpan({ cls: 'form-label', text: label })
    return group
  }

  private group(form: HTMLElement, label: string): HTMLElement {
    const group = form.createDiv({
      cls: 'form-group',
      attr: { role: 'group', 'aria-label': label },
    })
    group.createSpan({ cls: 'form-label', text: label })
    return group
  }

  private drawDays(parent: HTMLElement): void {
    const row = parent.createDiv({ cls: 'bot-job-modal__days' })
    const nameOf = (weekday: 'short' | 'long', day: number): string =>
      // 2023-01-01 was a Sunday.
      new Intl.DateTimeFormat(getCurrentLocale(), { weekday }).format(
        new Date(2023, 0, 1 + day),
      )
    for (const day of WEEK) {
      const button = row.createEl('button', {
        text: nameOf('short', day),
        attr: { type: 'button', 'aria-label': nameOf('long', day) },
      })
      const draw = (): void => {
        button.toggleClass('is-on', this.days.has(day))
        button.setAttr('aria-pressed', String(this.days.has(day)))
      }
      draw()
      button.addEventListener('click', () => {
        if (!this.days.delete(day)) this.days.add(day)
        draw()
      })
    }
  }

  private drawTimes(): void {
    this.timesEl.empty()
    this.times.forEach((time, index) => {
      const box = this.timesEl.createDiv({ cls: 'bot-job-modal__time' })
      const input = box.createEl('input', {
        cls: 'form-input',
        attr: { type: 'time', 'aria-label': t('bot.schedule.times', 'Times') },
      })
      input.value = time
      input.addEventListener('input', () => (this.times[index] = input.value))
      if (this.times.length === 1) return
      iconButton(box, 'x', t('bot.schedule.removeTime', 'Remove this time'), () => {
        this.times.splice(index, 1)
        this.drawTimes()
      })
    })
    if (this.times.length >= MAX_TIMES) return
    iconButton(this.timesEl, 'plus', t('bot.schedule.addTime', 'Add a time'), () => {
      this.times.push('')
      this.drawTimes()
      const inputs = this.timesEl.querySelectorAll('input')
      inputs[inputs.length - 1]?.focus()
    })
  }
}
