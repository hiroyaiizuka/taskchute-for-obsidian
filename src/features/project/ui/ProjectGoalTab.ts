import { Component, MarkdownRenderer, type App, type TFile } from 'obsidian'
import { t } from '@/i18n'
import type { TaskChutePluginLike } from '@/types'
import { readLinkedGoal } from '@/features/goal/EffectiveGoal'
import { getGoalFolderPath, goalName, isGoalFeatureEnabled } from '@/features/goal/GoalConfig'
import { goalFolderForUi } from '@/features/goal/GoalLinks'
import { readGoalSections } from '@/features/goal/GoalNoteSections'
import { openGoalScreen } from '@/features/goal/registerGoalCommands'
import { openProjectInstructionsEditor } from '../instructions/openProjectInstructionsEditor'

export interface ProjectGoalHost {
  plugin: TaskChutePluginLike
  getProject: () => TFile | null
  onChanged: () => void
}

export class ProjectGoalTab {
  private readonly rendered = new Component()
  private drawn = ''
  private renders = 0
  private disposed = false

  constructor(
    private readonly root: HTMLElement,
    private readonly host: ProjectGoalHost,
  ) {
    this.rendered.load()
    this.root.addEventListener('click', (event) => {
      const target = event.target as Node | null
      const link = target?.instanceOf(HTMLElement) ? target.closest<HTMLElement>('a.internal-link') : null
      const card = link?.closest<HTMLElement>('[data-goal-path]')
      const href = link?.dataset.href ?? link?.getAttribute('href')
      const sourcePath = card?.dataset.goalPath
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

  async render(): Promise<void> {
    const token = ++this.renders
    const project = this.host.getProject()
    if (!project) {
      this.drawn = ''
      this.root.empty()
      return
    }
    const { plugin } = this.host
    const { app, settings } = plugin
    const featureReady = isGoalFeatureEnabled(settings) && getGoalFolderPath(settings) !== null
    const folder = goalFolderForUi(settings)
    const goal = folder
      ? readLinkedGoal(app, project.path, app.metadataCache.getFileCache(project)?.frontmatter, folder)
      : null
    const raw = goal ? await app.vault.cachedRead(goal) : null
    if (token !== this.renders || this.disposed) return

    const sections = raw !== null ? readGoalSections(raw) : null
    const drawn = JSON.stringify([
      project.path,
      featureReady,
      goal?.path ?? null,
      goal?.basename ?? null,
      sections?.purpose ?? '',
      sections?.successLine ?? '',
      t('projectScreen.goalTab.openScreen', 'Open goal screen'),
    ])
    if (drawn === this.drawn) return
    this.drawn = drawn
    this.root.empty()

    if (!goal || !sections) {
      const empty = this.root.createDiv({ cls: 'tc-project-goal__empty' })
      empty.createEl('p', {
        cls: 'tc-project-section__empty',
        text: featureReady
          ? t('projectScreen.goalTab.empty', 'No goal is linked to this project yet.')
          : t('projectScreen.goalTab.featureOff', 'Turn on goals in settings to link this project to a goal.'),
      })
      if (featureReady) {
        const choose = empty.createEl('button', {
          text: t('projectScreen.goalTab.chooseGoal', 'Set goal'),
          attr: { type: 'button', 'data-action': 'choose-goal' },
        })
        choose.addEventListener('click', () => {
          void openProjectInstructionsEditor(plugin, project, { onSaved: () => this.host.onChanged() })
        })
      }
      return
    }

    const name = goalName(goal.basename)
    const card = this.root.createEl('section', {
      cls: 'tc-project-section tc-project-goal__card',
      attr: { 'data-goal-path': goal.path },
    })
    const header = card.createDiv({ cls: 'tc-project-section__header' })
    const titles = header.createDiv({ cls: 'tc-project-section__titles' })
    titles.createEl('h3', { cls: 'tc-project-section__title', text: `🎯 ${name}` })
    const actions = header.createDiv({ cls: 'tc-project-section__actions' })
    const openBtn = actions.createEl('button', {
      text: t('projectScreen.goalTab.openScreen', 'Open goal screen'),
      attr: {
        type: 'button',
        'data-action': 'open-goal-screen',
        'aria-label': t('projectScreen.openGoal', 'Open the goal "{name}"', { name }),
      },
    })
    openBtn.addEventListener('click', () => void openGoalScreen(plugin, goal.path))

    const parts = card.createDiv({ cls: 'tc-project-goal__parts' })
    await Promise.all([
      this.renderPart(app, parts, 'purpose', t('projectScreen.purpose', 'Purpose'), sections.purpose, goal.path),
      this.renderPart(app, parts, 'success-line', t('projectScreen.successLine', 'Success line'), sections.successLine, goal.path),
    ])
  }

  private async renderPart(
    app: App,
    parent: HTMLElement,
    partId: string,
    label: string,
    content: string,
    sourcePath: string,
  ): Promise<void> {
    const part = parent.createDiv({ cls: 'tc-project-goal__part', attr: { 'data-goal-part': partId } })
    part.createDiv({ cls: 'tc-project-goal__label', text: label })
    const trimmed = content.trim()
    if (!trimmed) {
      part.createEl('p', {
        cls: 'tc-project-section__empty',
        text: t('projectScreen.goalTab.notSet', 'Not set yet.'),
      })
      return
    }
    const md = part.createDiv({ cls: 'tc-project-section__markdown markdown-rendered' })
    await MarkdownRenderer.render(app, trimmed, md, sourcePath, this.rendered)
  }
}
