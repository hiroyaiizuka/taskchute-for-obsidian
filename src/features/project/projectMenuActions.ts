import { Menu, Notice, type App, type TFile } from 'obsidian'
import { isAiTaskLicensed } from '@/features/ai-task/availability'
import type { BotView } from '@/features/bot/ui/BotView'
import { t } from '@/i18n'
import { VIEW_TYPE_BOT, type TaskChutePluginLike } from '@/types'
import { viewIconId } from '@/ui/viewIcons'
import { showLeaf } from '@/utils/showLeaf'
import { isFileInFolder } from '@/utils/vaultFiles'
import { isProjectInstructionsFrontmatter } from './instructions/ProjectInstructionsConfig'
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
    new Notice(t('bot.saveFailed', 'Could not save it.'))
  })
  pinListeners.get(plugin.app)?.forEach((redraw) => redraw())
}

type ShowProject = (options: ProjectShowOptions, allowed: () => boolean) => void

function projectNavigationMenu(
  plugin: TaskChutePluginLike,
  file: TFile,
  show: ShowProject,
  active: () => boolean,
) {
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
  return { menu, current, path }
}

export function projectMenu(
  plugin: TaskChutePluginLike,
  file: TFile,
  show: ShowProject,
  active: () => boolean,
): Menu {
  const { menu, current, path } = projectNavigationMenu(plugin, file, show, active)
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
    watch(redraw: () => void, updateHeading: (path: string) => void) {
      const unwatch = onProjectPinsChanged(app, redraw)
      const ref = app.metadataCache.on('changed', file => updateHeading(file.path))
      return () => {
        unwatch()
        app.metadataCache.offref(ref)
      }
    },
    forHeading(path: string, list: HTMLElement, lifetime: AbortSignal) {
      const file = app.vault.getFileByPath(path)
      const state = (): 'available' | 'unavailable' | 'replaced' => {
        const current = app.vault.getFileByPath(path)
        if (!current || current.path !== path ||
            !isFileInFolder(current, plugin.pathManager.getProjectFolderPath(), { markdownOnly: true })) return 'unavailable'
        const cache = app.metadataCache.getFileCache(current)
        const frontmatter = cache?.frontmatter
        const status: unknown = frontmatter?.status
        if (isProjectInstructionsFrontmatter(frontmatter) ||
            (typeof status === 'string' && ['done', 'completed'].includes(status.trim().toLowerCase()))) return 'unavailable'
        if (current === file) return 'available'
        return cache && listOpenProjects(app, plugin.pathManager).includes(current) ? 'replaced' : 'unavailable'
      }
      const open = () => {
        const doc = list.ownerDocument
        const active = () => !lifetime.aborted && plugin.aiTaskLifecycleActive !== false && list.isConnected && list.ownerDocument === doc
        if (!file || !active() || state() !== 'available' || !listOpenProjects(app, plugin.pathManager).includes(file)) return
        return projectNavigationMenu(plugin, file, (options, allowed) => {
          void showInCenter(app, doc, path, options, allowed).catch((error: unknown) => {
            console.error('[Project] Could not open command center', error)
            new Notice(t('taskChuteView.notices.projectOpenFailed', 'Failed to open project file'))
          })
        }, active).menu
      }
      return { state, open }
    },
  }
}
