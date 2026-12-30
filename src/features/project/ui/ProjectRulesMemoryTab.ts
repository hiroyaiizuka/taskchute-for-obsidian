import { Component, MarkdownRenderer, TFile } from 'obsidian'
import { t } from '@/i18n'
import type { TaskChutePluginLike } from '@/types'
import { stripFrontmatter } from '../instructions/ProjectInstructionsConfig'
import { ProjectInstructionsStore, aiRoomsRoot, projectsFolderOf } from '../instructions/ProjectInstructionsStore'
import { openProjectInstructionsEditor } from '../instructions/openProjectInstructionsEditor'

export type RulesMemorySection = 'rules' | 'memory'

export interface ProjectRulesMemoryHost {
  plugin: TaskChutePluginLike
  getProject: () => TFile | null
  openFile: (file: TFile) => void
  onChanged: () => void
}

export class ProjectRulesMemoryTab {
  private readonly rendered = new Component()
  private targetSection: RulesMemorySection | null = null
  private rulesPath: string | null = null
  private memoryPath: string | null = null
  private drawn = ''
  private renders = 0
  private disposed = false

  constructor(
    private readonly root: HTMLElement,
    private readonly host: ProjectRulesMemoryHost,
  ) {
    this.rendered.load()
    this.root.addEventListener('click', (event) => {
      const target = event.target as Node | null
      const link = target?.instanceOf(HTMLElement) ? target.closest<HTMLElement>('a.internal-link') : null
      const section = link?.closest<HTMLElement>('[data-source-path]')
      const href = link?.dataset.href ?? link?.getAttribute('href')
      const sourcePath = section?.dataset.sourcePath
      if (!href || !sourcePath) return
      event.preventDefault()
      void this.host.plugin.app.workspace.openLinkText(href, sourcePath, 'tab')
    })
  }

  destroy(): void {
    this.disposed = true
    this.renders += 1
    this.rendered.unload()
  }

  shows(path: string): boolean {
    return path === this.rulesPath || path === this.memoryPath || path.endsWith('/AGENTS.md') || path.endsWith('/MEMORY.md')
  }

  setTargetSection(section: RulesMemorySection | null): void {
    this.targetSection = section
    this.applyTargetClass()
  }

  focusSection(section: RulesMemorySection): void {
    if (this.targetSection !== section || this.disposed) return
    const el = this.root.querySelector<HTMLElement>(`[data-section="${section}"]`)
    if (!el) return
    el.scrollIntoView?.({ block: 'start' })
    el.focus?.({ preventScroll: true })
  }

  async render(): Promise<void> {
    const token = ++this.renders
    const project = this.host.getProject()
    if (!project) {
      this.rulesPath = null
      this.memoryPath = null
      this.drawn = ''
      this.root.empty()
      return
    }
    const { plugin } = this.host
    const { app } = plugin
    const store = new ProjectInstructionsStore(app, aiRoomsRoot(plugin.pathManager), projectsFolderOf(plugin.pathManager))
    const rulesNote = store.findNote(project)
    const memoryNote = store.findMemoryNote(project)
    const canHaveMemory = store.canHaveMemory(project)
    const [rawRules, rawMemory] = await Promise.all([
      rulesNote ? app.vault.cachedRead(rulesNote) : Promise.resolve(''),
      memoryNote ? app.vault.cachedRead(memoryNote) : Promise.resolve(''),
    ])
    if (token !== this.renders || this.disposed) return

    const rulesText = rulesNote ? stripFrontmatter(rawRules).trim() : ''
    const memoryText = memoryNote ? stripFrontmatter(rawMemory).trim() : ''
    this.rulesPath = rulesNote?.path ?? null
    this.memoryPath = memoryNote?.path ?? null

    const drawn = JSON.stringify([
      project.path,
      this.rulesPath,
      rulesText,
      this.memoryPath,
      memoryText,
      canHaveMemory,
      t('projectScreen.rulesMemory.rulesTitle', 'Rules'),
    ])
    if (drawn === this.drawn) {
      this.applyTargetClass()
      return
    }
    this.drawn = drawn
    const scrollTop = this.root.scrollTop
    this.root.empty()

    const rulesSection = this.renderSectionShell(
      'rules',
      t('projectScreen.rulesMemory.rulesTitle', 'Rules'),
      t('projectScreen.rulesMemory.rulesAbout', 'Standing instructions given to every AI task and chat of this project (AGENTS.md).'),
      rulesNote?.path ?? project.path,
    )
    if (rulesNote) {
      const openBtn = rulesSection.actions.createEl('button', {
        text: t('projectScreen.openNote', 'Open note'),
        attr: { type: 'button', 'data-action': 'open-rules-note' },
      })
      openBtn.addEventListener('click', () => this.host.openFile(rulesNote))
    }
    const editRulesBtn = rulesSection.actions.createEl('button', {
      cls: 'mod-cta',
      text: t('projectScreen.rulesMemory.editRules', 'Edit rules'),
      attr: { type: 'button', 'data-action': 'edit-rules' },
    })
    editRulesBtn.addEventListener('click', () => {
      void openProjectInstructionsEditor(plugin, project, { onSaved: () => this.host.onChanged() })
    })
    const pending: Promise<void>[] = []
    if (rulesText) {
      const md = rulesSection.el.createDiv({ cls: 'tc-project-section__markdown markdown-rendered' })
      pending.push(MarkdownRenderer.render(app, rulesText, md, rulesNote?.path ?? project.path, this.rendered))
    } else {
      rulesSection.el.createEl('p', {
        cls: 'tc-project-section__empty',
        text: t('projectScreen.rulesMemory.rulesEmpty', 'No rules written yet.'),
      })
    }

    const memorySection = this.renderSectionShell(
      'memory',
      t('projectScreen.rulesMemory.memoryTitle', 'Memory'),
      t('projectScreen.rulesMemory.memoryAbout', 'What AI learned while working on this project (MEMORY.md).'),
      memoryNote?.path ?? project.path,
    )
    if (memoryNote) {
      const openMemoryBtn = memorySection.actions.createEl('button', {
        text: t('projectScreen.openNote', 'Open note'),
        attr: { type: 'button', 'data-action': 'open-memory-note' },
      })
      openMemoryBtn.addEventListener('click', () => this.host.openFile(memoryNote))
    } else if (canHaveMemory) {
      const editMemoryBtn = memorySection.actions.createEl('button', {
        text: t('projectScreen.rulesMemory.editMemory', 'Edit in note'),
        attr: { type: 'button', 'data-action': 'edit-memory' },
      })
      editMemoryBtn.addEventListener('click', () => {
        void this.ensureAndOpenMemory(store, project)
      })
    }
    if (memoryText) {
      const md = memorySection.el.createDiv({ cls: 'tc-project-section__markdown markdown-rendered' })
      pending.push(MarkdownRenderer.render(app, memoryText, md, memoryNote?.path ?? project.path, this.rendered))
    } else {
      memorySection.el.createEl('p', {
        cls: 'tc-project-section__empty',
        text: t('projectScreen.rulesMemory.memoryEmpty', 'No memory recorded yet.'),
      })
    }

    this.applyTargetClass()
    await Promise.all(pending)
    if (!this.disposed && this.drawn === drawn && scrollTop > 0) this.root.scrollTop = scrollTop
  }

  private renderSectionShell(
    section: RulesMemorySection,
    title: string,
    about: string,
    sourcePath: string,
  ): { el: HTMLElement; actions: HTMLElement } {
    const el = this.root.createEl('section', {
      cls: 'tc-project-section',
      attr: { 'data-section': section, 'data-source-path': sourcePath, tabindex: '-1' },
    })
    const header = el.createDiv({ cls: 'tc-project-section__header' })
    const titles = header.createDiv({ cls: 'tc-project-section__titles' })
    titles.createEl('h3', { cls: 'tc-project-section__title', text: title })
    titles.createSpan({ cls: 'tc-project-section__about', text: about })
    const actions = header.createDiv({ cls: 'tc-project-section__actions' })
    return { el, actions }
  }

  private applyTargetClass(): void {
    this.root.querySelectorAll<HTMLElement>('[data-section]').forEach((el) => {
      el.classList.toggle('is-targeted', el.dataset.section === this.targetSection)
    })
  }

  private async ensureAndOpenMemory(store: ProjectInstructionsStore, project: TFile): Promise<void> {
    const room = await store.ensureRoom(project)
    this.host.onChanged()
    if (!room.memory) return
    const file = this.host.plugin.app.vault.getAbstractFileByPath(room.memory)
    if (file instanceof TFile) this.host.openFile(file)
  }
}
