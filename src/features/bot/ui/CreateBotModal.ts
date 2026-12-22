import { Modal, Notice, SuggestModal, setIcon, type App } from 'obsidian'
import { t } from '@/i18n'
import { createModalFooter } from '@/ui/components/modalFooter'
import type { BotProjects } from '../botTypes'

export interface BotProjectChoice {
  path: string
  name: string
}

export interface CreateBotHost {
  app: App
  projects: () => readonly BotProjectChoice[]
  createProject: (onCreated: (path: string) => void) => void
  /** Resolves to false when the name is taken. */
  create: (name: string, projects: BotProjects) => Promise<boolean>
  /** A name no Bot has. */
  freeName: () => string
}

type Choice = { kind: 'all' } | { kind: 'project'; project: BotProjectChoice } | { kind: 'create' }

/** First the projects the Bot is to look after, then its name. */
export function openCreateBot(host: CreateBotHost): void {
  new ProjectsModal(host, false, new Set()).open()
}

/** Several projects are chosen here, with a window like Obsidian's quick switcher. */
class ProjectsModal extends SuggestModal<Choice> {
  private countEl!: HTMLElement
  private drawn: { choice: Exclude<Choice, { kind: 'create' }>; box: HTMLInputElement }[] = []

  constructor(
    private readonly host: CreateBotHost,
    private isAll: boolean,
    private readonly chosen: Set<string>,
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
      text: this.host.projects().length > 0 ? t('bot.create.next', 'Next') : t('bot.create.skip', 'Next without choosing'),
      attr: { type: 'button' },
    })
    next.addEventListener('click', () => {
      this.close()
      new NameModal(this.host, this.isAll ? 'all' : [...this.chosen]).open()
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
      this.host.createProject((path) => new ProjectsModal(this.host, false, new Set([path])).open())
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

class NameModal extends Modal {
  constructor(
    private readonly host: CreateBotHost,
    private readonly projects: BotProjects,
  ) {
    super(host.app)
  }

  onOpen(): void {
    this.modalEl.addClass('taskchute-modal', 'taskchute-modal--no-close')
    this.setTitle(t('bot.create.title', 'Create a bot'))
    const names = new Map(this.host.projects().map(({ path, name }) => [path, name]))
    const chosen = this.projects === 'all' ? [] : this.projects.flatMap((path) => names.get(path) ?? [])
    const form = this.contentEl.createEl('form', { cls: 'task-form' })
    const group = form.createDiv({ cls: 'form-group' })
    group.createEl('label', { cls: 'form-label', text: t('bot.create.name', 'Name') })
    const input = group.createEl('input', { cls: 'form-input', attr: { type: 'text', 'aria-label': t('bot.create.name', 'Name') } })
    input.value = chosen.length > 0 && chosen.length <= 2 ? safeBotName(chosen.join('・')) : this.host.freeName()
    const looked = this.projects === 'all' ? t('bot.create.all', 'All projects') : chosen.join(t('bot.create.separator', ', '))
    if (looked) form.createDiv({ cls: 'bot-create__projects', text: t('bot.create.looksAfter', 'Looks after: {projects}', { projects: looked }) })
    createModalFooter(form, [
      {
        text: t('bot.create.back', 'Back'),
        role: 'cancel',
        onClick: () => {
          this.close()
          new ProjectsModal(this.host, this.projects === 'all', new Set(this.projects === 'all' ? [] : this.projects)).open()
        },
      },
      { text: t('bot.create.create', 'Create'), role: 'primary', type: 'submit' },
    ])
    form.addEventListener('submit', (event) => {
      event.preventDefault()
      void this.submit(input)
    })
    input.focus()
    input.select()
  }

  onClose(): void {
    this.contentEl.empty()
  }

  private async submit(input: HTMLInputElement): Promise<void> {
    const name = safeBotName(input.value)
    if (!name) {
      input.focus()
      return
    }
    try {
      if (await this.host.create(name, this.projects)) this.close()
      else input.focus()
    } catch (error) {
      console.error('[Bot] Could not create the Bot', error)
      new Notice(t('bot.create.failed', 'Could not create the bot.'))
    }
  }
}

/** The name as a folder name that Obsidian and every system take. */
export function safeBotName(name: string): string {
  return name
    .replace(/[\\/:*?"<>|#^[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|[. ]+$/g, '')
    .slice(0, 80)
}
