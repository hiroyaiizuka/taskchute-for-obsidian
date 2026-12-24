import { Modal, Notice, SuggestModal, setIcon, type App } from 'obsidian'
import { t } from '@/i18n'
import { agentLabel } from '@/features/ai-task/chat/chatWording'
import type { AiTaskHost } from '@/features/ai-task/types'
import { createModalFooter } from '@/ui/components/modalFooter'
import { createIconSpan } from '@/ui/icons'
import { safeNoteName } from '@/utils/safeNoteName'
import type { BotProjects } from '../botTypes'

export interface BotProjectChoice {
  path: string
  name: string
}

export interface CreateBotHost {
  app: App
  projects: () => readonly BotProjectChoice[]
  createProject: (onCreated: (path: string) => void) => void
  /** The AI a Bot can work with, the usual one first. */
  hosts: readonly AiTaskHost[]
  /** Resolves to false when the name is taken. */
  create: (input: NewBot) => Promise<boolean>
  /** A name no Bot has. */
  freeName: () => string
}

export interface NewBot {
  name: string
  /** Who it is, and what it does. */
  about: string
  host: AiTaskHost | null
  projects: BotProjects
}

type Choice = { kind: 'all' } | { kind: 'project'; project: BotProjectChoice } | { kind: 'create' }

export function openCreateBot(host: CreateBotHost): void {
  new CreateBotModal(host).open()
}

/** Name, what for, and which AI. The rest is settled in the chat that begins then. */
class CreateBotModal extends Modal {
  private projects: BotProjects = []
  private linkEl!: HTMLElement
  private isCreating = false

  constructor(private readonly host: CreateBotHost) {
    super(host.app)
  }

  onOpen(): void {
    this.modalEl.addClass('taskchute-modal', 'bot-create')
    this.setTitle(t('bot.create.title', 'Create a bot'))
    const form = this.contentEl.createEl('form', { cls: 'task-form' })
    const name = field(form, t('bot.create.name', 'Name')).createEl('input', { cls: 'form-input', attr: { type: 'text' } })
    name.value = this.host.freeName()
    const about = field(form, t('bot.create.about', 'Who it is, and what it does')).createEl('textarea', { cls: 'form-input', attr: { rows: '4' } })
    const { hosts } = this.host
    let ai: HTMLSelectElement | null = null
    if (hosts.length > 0) {
      ai = field(form, t('bot.ai', 'AI to use')).createEl('select', { cls: 'form-input dropdown' })
      for (const host of hosts) ai.createEl('option', { value: host, text: agentLabel(host) })
    }
    this.linkEl = form.createDiv({ cls: 'bot-create__link' })
    this.drawLink()
    const { buttons } = createModalFooter(form, [
      { text: t('common.cancel', 'Cancel'), role: 'cancel', onClick: () => this.close() },
      { text: t('bot.create.create', 'Create'), role: 'primary', type: 'submit' },
    ])
    form.addEventListener('submit', (event) => {
      event.preventDefault()
      const input = { name: safeNoteName(name.value), about: about.value, host: hosts.find((host) => host === ai?.value) ?? null, projects: this.projects }
      if (this.isCreating) return
      if (!input.name) {
        name.focus()
        return
      }
      this.isCreating = true
      buttons[1].disabled = true
      this.host
        .create(input)
        .then(
          (isMade) => {
            if (isMade) this.close()
            else name.focus()
          },
          (error: unknown) => {
            console.error('[Bot] Could not create the Bot', error)
            new Notice(t('bot.create.failed', 'Could not create the bot.'))
          },
        )
        .finally(() => {
          this.isCreating = false
          buttons[1].disabled = false
        })
    })
    // Also from the field of several lines, where Enter alone is a new line.
    this.scope.register(['Mod'], 'Enter', () => {
      form.requestSubmit()
      return false
    })
    name.focus()
    name.select()
  }

  onClose(): void {
    this.contentEl.empty()
  }

  private drawLink(): void {
    this.linkEl.empty()
    const { projects } = this
    const names = new Map(this.host.projects().map(({ path, name }) => [path, name]))
    const chosen = projects === 'all' ? [t('bot.create.all', 'All projects')] : projects.flatMap((path) => names.get(path) ?? [])
    for (const name of chosen) {
      const chip = this.linkEl.createSpan({ cls: 'bot-create__project' })
      createIconSpan(chip, 'folder')
      chip.createSpan({ text: name })
    }
    const link = this.linkEl.createEl('button', { cls: 'clickable-icon', attr: { type: 'button' } })
    createIconSpan(link, chosen.length > 0 ? 'pencil' : 'plus')
    if (chosen.length > 0) link.setAttr('aria-label', t('bot.create.link', 'Link a project'))
    else link.createSpan({ text: t('bot.create.link', 'Link a project') })
    link.addEventListener('click', () =>
      new ProjectsModal(this.host, projects === 'all', new Set(projects === 'all' ? [] : projects), (picked) => {
        this.projects = picked
        this.drawLink()
      }).open(),
    )
  }
}

function field(form: HTMLElement, label: string): HTMLElement {
  const group = form.createEl('label', { cls: 'form-group' })
  group.createSpan({ cls: 'form-label', text: label })
  return group
}

/** Several projects are chosen here, with a window like Obsidian's quick switcher. */
class ProjectsModal extends SuggestModal<Choice> {
  private countEl!: HTMLElement
  private drawn: { choice: Exclude<Choice, { kind: 'create' }>; box: HTMLInputElement }[] = []

  constructor(
    private readonly host: CreateBotHost,
    private isAll: boolean,
    private readonly chosen: Set<string>,
    private readonly onDone: (projects: BotProjects) => void,
  ) {
    super(host.app)
    this.modalEl.addClass('bot-projects')
    this.setPlaceholder(t('bot.create.projects', 'Choose the projects the bot looks after'))
    this.emptyStateText = t('bot.create.noMatch', 'No such project.')
  }

  onOpen(): void {
    void super.onOpen()
    const footer = this.modalEl.createDiv({ cls: 'bot-projects__footer' })
    this.countEl = footer.createSpan({ cls: 'bot-projects__count' })
    const next = footer.createEl('button', {
      cls: 'mod-cta',
      text: t('bot.create.done', 'Done'),
      attr: { type: 'button' },
    })
    next.addEventListener('click', () => {
      this.close()
      this.onDone(this.isAll ? 'all' : [...this.chosen])
    })
    this.drawCount()
  }

  getSuggestions(query: string): Choice[] {
    this.drawn = []
    const projects = this.host.projects()
    if (projects.length === 0) return [{ kind: 'create' }]
    const wanted = query.trim().toLowerCase()
    const found = projects.filter(({ name }) => name.toLowerCase().includes(wanted))
    return [...(wanted === '' ? [{ kind: 'all' as const }] : []), ...found.map((project) => ({ kind: 'project' as const, project }))]
  }

  renderSuggestion(choice: Choice, el: HTMLElement): void {
    el.addClass('bot-projects__choice')
    if (choice.kind === 'create') {
      el.createDiv({ cls: 'bot-projects__none', text: t('bot.create.noProjects', 'No projects yet.') })
      const create = el.createDiv({ cls: 'bot-projects__create' })
      setIcon(create.createSpan(), 'plus')
      create.createSpan({ text: t('bot.create.createProject', 'Create a project') })
      return
    }
    const box = el.createEl('input', { attr: { type: 'checkbox', tabindex: '-1' } })
    box.checked = this.isOn(choice)
    this.drawn.push({ choice, box })
    setIcon(el.createSpan({ cls: 'bot-projects__icon' }), choice.kind === 'all' ? 'folders' : 'folder')
    el.createSpan({ text: choice.kind === 'all' ? t('bot.create.all', 'All projects') : choice.project.name })
  }

  /** The window stays open: more than one can be chosen. */
  selectSuggestion(choice: Choice): void {
    if (choice.kind === 'create') {
      this.close()
      this.host.createProject((path) => this.onDone([path]))
      return
    }
    if (choice.kind === 'all') {
      this.isAll = !this.isAll
      this.chosen.clear()
    } else {
      const { path } = choice.project
      if (this.isAll) {
        this.isAll = false
        this.host.projects().forEach((project) => this.chosen.add(project.path))
      }
      if (!this.chosen.delete(path)) this.chosen.add(path)
    }
    this.drawCount()
    // Drawn again by Obsidian, the list would jump back to its first row.
    for (const { choice: shown, box } of this.drawn) box.checked = this.isOn(shown)
  }

  private isOn(choice: Exclude<Choice, { kind: 'create' }>): boolean {
    return this.isAll || (choice.kind === 'project' && this.chosen.has(choice.project.path))
  }

  onChooseSuggestion(): void {
    // Taken in selectSuggestion.
  }

  private drawCount(): void {
    const count = this.isAll ? this.host.projects().length : this.chosen.size
    this.countEl.setText(count > 0 ? t('bot.create.count', '{count} chosen', { count }) : '')
  }
}
