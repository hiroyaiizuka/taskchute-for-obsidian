import { Menu, Notice, normalizePath, type App, type TFile } from 'obsidian'
import { isAiTaskLicensed } from '@/features/ai-task/availability'
import type { BotView } from '@/features/bot/ui/BotView'
import { t } from '@/i18n'
import { VIEW_TYPE_BOT, type TaskChutePluginLike } from '@/types'
import { viewIconId } from '@/ui/viewIcons'
import { showLeaf } from '@/utils/showLeaf'
import { isFileInFolder } from '@/utils/vaultFiles'
import { isProjectInstructionsFrontmatter } from './instructions/ProjectInstructionsConfig'
import { listOpenProjects, normalizePinnedProjects, pruneMissingPinnedProjects, togglePinnedProject } from './openProjects'
import type { ProjectShowOptions } from './ui/ProjectView'
import { notifyProjectOrderChanged, onProjectOrderChanged, projectOrder } from './projectOrder'

export function onProjectPinsChanged(app: App, redraw: () => void): () => void {
  return onProjectOrderChanged(app, redraw)
}

function isPathInProjectFolder(path: string, folder: string | null): boolean {
  if (!folder) return false
  const cleanFolder = normalizePath(folder).replace(/\/+$/u, '')
  if (!cleanFolder) return false
  if (cleanFolder === '/') return true
  return normalizePath(path).startsWith(`${cleanFolder}/`)
}

function isLiveProjectFile(plugin: TaskChutePluginLike, path: string): boolean {
  const file = plugin.app.vault.getFileByPath(path)
  return !!file && isFileInFolder(file, plugin.pathManager.getProjectFolderPath(), { markdownOnly: true })
}

export function orderedProjects(plugin: TaskChutePluginLike, extra: readonly string[] = []) {
  const folder = plugin.pathManager.getProjectFolderPath()
  const inFolder = folder ? extra.filter((path) => isLiveProjectFile(plugin, path)) : []
  return projectOrder(plugin.app).arrange(
    listOpenProjects(plugin.app, plugin.pathManager),
    new Set(normalizePinnedProjects(plugin.settings.pinnedProjects)),
    inFolder,
  )
}

const dragging = new WeakMap<
  HTMLElement,
  { path: string; file: TFile; canDrag: () => boolean; clear: () => void }
>()

export function bindProjectMove(
  plugin: TaskChutePluginLike, list: HTMLElement, row: HTMLElement, handle: HTMLElement, path: string, enabled: () => boolean,
): void {
  const order = projectOrder(plugin.app)
  const file = plugin.app.vault.getFileByPath(path)
  if (!file) return
  row.dataset.orderPath = path
  handle.draggable = true
  handle.setAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown')
  const rows = () => Array.from(list.querySelectorAll<HTMLElement>('[data-order-path]:not(.is-hidden)'))
  const canDrag = () =>
    enabled() &&
    list.isConnected &&
    plugin.aiTaskLifecycleActive !== false &&
    plugin.app.vault.getFileByPath(path) === file &&
    isLiveProjectFile(plugin, path) &&
    order.movable(path) &&
    rows().some((el) => el.dataset.orderPath === path)
  const active = () => list.contains(handle) && canDrag()
  const hasMoveType = (event: DragEvent): boolean =>
    !event.dataTransfer || Array.from(event.dataTransfer.types).includes('application/x-taskchute-project')
  function move(sourcePath: string, step?: number): void {
    if (!active()) return
    const { pins } = orderedProjects(plugin)
    const paths = rows()
      .map((el) => el.dataset.orderPath!)
      .filter((p) => isLiveProjectFile(plugin, p) && order.movable(p) && pins.has(p) === pins.has(path))
    const from = paths.indexOf(sourcePath)
    const to = step === undefined ? paths.indexOf(path) : from + step
    if (!order.move(paths, from, to)) return
    notifyProjectOrderChanged(plugin.app)
    if (step !== undefined) {
      const moved = rows().find((el) => el.dataset.orderPath === path)
      moved?.querySelector<HTMLElement>('[aria-keyshortcuts]')?.focus()
    }
  }
  handle.addEventListener('keydown', (event) => {
    if (event.target !== handle || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
      !['ArrowUp', 'ArrowDown'].includes(event.key) || !active()) return
    event.preventDefault()
    event.stopPropagation()
    move(path, event.key === 'ArrowUp' ? -1 : 1)
  })
  handle.addEventListener('dragstart', (event) => {
    if (!active()) return event.preventDefault()
    dragging.get(list)?.clear()
    const doc = list.ownerDocument
    const clear = (): void => {
      doc.removeEventListener('dragend', clear)
      if (dragging.get(list) === entry) dragging.delete(list)
    }
    const entry = { path, file, canDrag, clear }
    dragging.set(list, entry)
    doc.addEventListener('dragend', clear, { once: true })
    event.dataTransfer?.setData('application/x-taskchute-project', 'move')
  })
  handle.addEventListener('dragend', () => dragging.get(list)?.clear())
  handle.addEventListener('dragover', (event) => {
    if (!hasMoveType(event)) return
    const source = dragging.get(list)
    if (!source?.canDrag() || !active()) return
    const { pins } = orderedProjects(plugin)
    if (pins.has(source.path) === pins.has(path)) event.preventDefault()
  })
  handle.addEventListener('drop', (event) => {
    if (!hasMoveType(event)) return
    const source = dragging.get(list)
    source?.clear()
    if (!source?.canDrag()) return
    event.preventDefault()
    event.stopPropagation()
    move(source.path)
  })
}

function toggleProjectPin(plugin: TaskChutePluginLike, path: string, pinned: boolean): void {
  const current = pruneMissingPinnedProjects(plugin.app, plugin.settings.pinnedProjects)
  projectOrder(plugin.app).confirmPin(path)
  plugin.settings.pinnedProjects = togglePinnedProject(pinned ? current : current.filter(p => p !== path), path)
  saveProjectList(plugin)
}

function saveProjectList(plugin: TaskChutePluginLike): void {
  void plugin.saveSettings().catch((error: unknown) => {
    console.error('[Project] Could not save the list of projects', error)
    new Notice(t('bot.saveFailed', 'Could not save it.'))
  })
  notifyProjectOrderChanged(plugin.app)
}

/** The projects taken off the list of the command center. */
export function hiddenProjects(plugin: TaskChutePluginLike): Set<string> {
  const order = projectOrder(plugin.app)
  return new Set(normalizePinnedProjects(plugin.settings.hiddenProjects).filter((path) => !order.isReplaced(path)))
}

/** Takes a project off that list, or puts it back where it was. Only the settings change: no note is touched. */
export function setProjectHidden(plugin: TaskChutePluginLike, path: string, hidden: boolean): void {
  const others = pruneMissingPinnedProjects(plugin.app, plugin.settings.hiddenProjects).filter((p) => p !== path)
  plugin.settings.hiddenProjects = hidden ? [...others, path] : others
  saveProjectList(plugin)
}

type ShowProject = (options: ProjectShowOptions, allowed: () => boolean) => void

function projectNavigationMenu(
  plugin: TaskChutePluginLike,
  file: TFile,
  show: ShowProject,
  active: () => boolean,
  detailsLabel = t('projectScreen.menu.viewDetails', 'View details'),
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
  add(detailsLabel, viewIconId('projects'), { tab: 'tasks' })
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
  detailsLabel?: string,
): Menu {
  const { menu, current, path } = projectNavigationMenu(plugin, file, show, active, detailsLabel)
  const order = projectOrder(plugin.app)
  const pinned = orderedProjects(plugin).pins.has(path)
  if (!order.pinnable(path, file)) return menu
  menu.addSeparator()
  menu.addItem((item) =>
    item
      .setTitle(pinned ? t('projectScreen.menu.unpin', 'Unpin') : t('projectScreen.menu.pin', 'Pin'))
      .setIcon(pinned ? 'pin-off' : 'pin')
      .onClick(() => {
        if (current() && order.pinnable(path, file) && orderedProjects(plugin).pins.has(path) === pinned) {
          toggleProjectPin(plugin, path, pinned)
        }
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
    order: (paths: string[]) => {
      const folder = plugin.pathManager.getProjectFolderPath()
      if (!folder) return () => 0
      const compare = orderedProjects(plugin, paths).compare
      return (a: string, b: string) => {
        const aIn = isPathInProjectFolder(a, folder)
        const bIn = isPathInProjectFolder(b, folder)
        if (aIn !== bIn) return aIn ? -1 : 1
        return aIn ? compare(a, b) : 0
      }
    },
    bindMove: (list: HTMLElement, row: HTMLElement, handle: HTMLElement, path: string, enabled: () => boolean) =>
      bindProjectMove(plugin, list, row, handle, path, enabled),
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
