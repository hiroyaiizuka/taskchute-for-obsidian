import { Menu, Notice, type App, type TFile } from 'obsidian'
import { isAiTaskLicensed } from '@/features/ai-task/availability'
import type { BotView } from '@/features/bot/ui/BotView'
import { t } from '@/i18n'
import { VIEW_TYPE_BOT, type TaskChutePluginLike } from '@/types'
import { viewIconId } from '@/ui/viewIcons'
import { showLeaf } from '@/utils/showLeaf'
import { isProjectPinned, listOpenProjects, normalizePinnedProjects, pruneMissingPinnedProjects, togglePinnedProject } from './openProjects'
import type { ProjectShowOptions } from './ui/ProjectView'

const pinListeners = new WeakMap<App, Set<() => void>>()

export function onProjectPinsChanged(app: App, redraw: () => void): () => void {
  const listeners = pinListeners.get(app) ?? new Set<() => void>()
  pinListeners.set(app, listeners)
  listeners.add(redraw)
  return () => listeners.delete(redraw)
}

function toggleProjectPin(plugin: TaskChutePluginLike, path: string): void {
  const current = pruneMissingPinnedProjects(plugin.app, plugin.settings.pinnedProjects)
  plugin.settings.pinnedProjects = togglePinnedProject(current, path)
  void plugin.saveSettings().catch((error: unknown) => {
    console.error('[Project] Could not save pin', error)
    new Notice(t('projectScreen.materials.pinFailed', 'Could not change the pin.'))
  })
  pinListeners.get(plugin.app)?.forEach((redraw) => redraw())
}

export function projectMenu(
  plugin: TaskChutePluginLike,
  file: TFile,
  show: (options: ProjectShowOptions, allowed: () => boolean) => void,
  active: () => boolean,
): Menu {
  const { path } = file
  const current = () => active() && file.path === path && plugin.app.vault.getFileByPath(path) === file &&
    listOpenProjects(plugin.app, plugin.pathManager).includes(file)
  const menu = new Menu()
  const add = (label: string, icon: string, options: ProjectShowOptions): void => {
    const allowed = () => current() && (options.tab !== 'rules-memory' || isAiTaskLicensed(plugin))
    menu.addItem((item) => item.setTitle(label).setIcon(icon).onClick(() => {
      if (allowed()) show(options, allowed)
    }))
  }
  add(t('projectScreen.menu.viewDetails', 'View details'), viewIconId('projects'), { tab: 'tasks' })
  if (isAiTaskLicensed(plugin)) {
    add(t('projectScreen.menu.openRules', 'Open rules'), 'scroll-text', { tab: 'rules-memory', section: 'rules' })
    add(t('projectScreen.menu.openMemory', 'Open memory'), 'brain', { tab: 'rules-memory', section: 'memory' })
  }
  menu.addSeparator()
  const pinned = isProjectPinned(plugin.settings.pinnedProjects, path)
  menu.addItem((item) =>
    item
      .setTitle(pinned ? t('projectScreen.menu.unpin', 'Unpin') : t('projectScreen.menu.pin', 'Pin'))
      .setIcon(pinned ? 'pin-off' : 'pin')
      .onClick(() => {
        if (current() && isProjectPinned(plugin.settings.pinnedProjects, path) === pinned) toggleProjectPin(plugin, path)
      }),
  )
  return menu
}

async function showInCenter(app: App, doc: Document, path: string, options: ProjectShowOptions, allowed: () => boolean): Promise<void> {
  const { workspace } = app
  let leaf = workspace.getLeavesOfType(VIEW_TYPE_BOT).find((candidate) => candidate.getContainer().doc === doc)
  if (!leaf) {
    leaf = workspace.getLeaf('tab')
    if (leaf.getContainer().doc !== doc) throw new Error('No command center in this window')
    await leaf.setViewState({ type: VIEW_TYPE_BOT, active: true })
  }
  if (!allowed()) return
  await showLeaf(workspace, leaf)
  if (!allowed()) return
  const view = leaf.view as Partial<Pick<BotView, 'app' | 'containerEl' | 'showProject'>>
  if (view.app !== app || view.containerEl?.ownerDocument !== doc || !view.containerEl.isConnected || !view.showProject) {
    throw new Error('Command center unavailable')
  }
  view.showProject(path, options)
}

export function projectMenuActions(plugin: TaskChutePluginLike) {
  const { app } = plugin
  return {
    pinned: () => new Set(normalizePinnedProjects(plugin.settings.pinnedProjects)),
    watch: (redraw: () => void) => onProjectPinsChanged(app, redraw),
    forHeading(path: string, heading: HTMLElement) {
      const file = app.vault.getFileByPath(path)
      const doc = heading.ownerDocument
      const active = () => plugin.aiTaskLifecycleActive !== false && heading.isConnected && heading.ownerDocument === doc
      return () => {
        if (!file || !active() || file.path !== path || app.vault.getFileByPath(path) !== file ||
            !listOpenProjects(app, plugin.pathManager).includes(file)) return
        return projectMenu(plugin, file, (options, allowed) => {
          void showInCenter(app, doc, path, options, allowed).catch((error: unknown) => {
            console.error('[Project] Could not open command center', error)
            new Notice(t('taskChuteView.notices.projectOpenFailed', 'Failed to open project file'))
          })
        }, active)
      }
    },
  }
}
