import { TFile, setIcon, type App } from 'obsidian'
import { t } from '@/i18n'
import { formatDate } from '@/utils/date'
import { readProjectTasks } from '@/features/goal/GoalTreeData'
import { readGoalSections } from '@/features/goal/GoalNoteSections'
import { readLinkedGoal } from '@/features/goal/EffectiveGoal'
import { goalFolderForUi } from '@/features/goal/GoalLinks'
import { TASK_STATUS_KEY } from '@/features/goal/taskDate'
import type { TreeTaskNode } from '@/features/goal/GoalTreeModel'
import { ExecutionLogService } from '@/features/log/services/ExecutionLogService'
import { RunningTasksService } from '@/features/core/services/RunningTasksService'
import { renderProUpgradePrompt } from '@/features/license/ui/ProUpgradePrompt'
import type { AiRunRecord } from '@/features/ai-task/types'
import type { CenterSlotContext } from './centerSlots'
import type { NavProjectInput } from './navModel'
import { runDot } from './navModel'

/**
 * LEV-424: a project's workspace in the middle of the command center — its
 * goal, its tasks as a four-column board, the notes it links to, and its AIs.
 * The board and the goal are free; the AI part needs Pro (AI tasks on).
 */

export type BoardColumn = 'unscheduled' | 'today' | 'doing' | 'done'

export const BOARD_COLUMNS: readonly BoardColumn[] = ['unscheduled', 'today', 'doing', 'done']

export interface BoardCard {
  path: string
  name: string
  isAi: boolean
  subtasks: number
  /** The task's date when it is set for another day. */
  dateLabel?: string
}

/** Which column a task goes in: its state first, then whether it is on today's list. */
export function columnFor(
  task: Pick<TreeTaskNode, 'isToday' | 'path'>,
  state: 'todo' | 'in-progress' | 'done',
): BoardColumn {
  if (state === 'done') return 'done'
  if (state === 'in-progress') return 'doing'
  return task.isToday ? 'today' : 'unscheduled'
}

/** Extra parts drawn under the AI section (LEV-423 past conversations, LEV-422 memory). */
export type WorkspaceExtra = (parent: HTMLElement, ctx: CenterSlotContext, project: NavProjectInput) => void | Promise<void>
export const projectWorkspaceExtras: WorkspaceExtra[] = []

let logService: ExecutionLogService | null = null

async function taskStates(
  ctx: CenterSlotContext,
  tasks: readonly TreeTaskNode[],
): Promise<Map<string, 'todo' | 'in-progress' | 'done'>> {
  const plugin = ctx.plugin
  logService ??= new ExecutionLogService(plugin)
  let executed = new Set<string>()
  try {
    executed = await logService.executedTaskPaths()
  } catch (error) {
    console.warn('[ProjectWorkspace] Could not read the task logs', error)
  }
  const running = new Set<string>()
  try {
    for (const record of await new RunningTasksService(plugin).loadAll()) {
      if (record.taskPath) running.add(record.taskPath)
    }
  } catch (error) {
    console.warn('[ProjectWorkspace] Could not read the running tasks', error)
  }
  const manager = plugin.aiTaskManager as { getRuns?(): AiRunRecord[] } | undefined
  for (const run of manager?.getRuns?.() ?? []) {
    if (run.status === 'running' && run.taskPath) running.add(run.taskPath)
  }
  const states = new Map<string, 'todo' | 'in-progress' | 'done'>()
  for (const task of tasks) {
    const value: unknown = frontmatterOf(ctx.app, task.path)?.[TASK_STATUS_KEY]
    const byHand = value === 'todo' || value === 'in-progress' || value === 'done' ? value : null
    states.set(task.path, byHand ?? (running.has(task.path) ? 'in-progress' : executed.has(task.path) && !task.isRoutine ? 'done' : 'todo'))
  }
  return states
}

function frontmatterOf(app: App, path: string): Record<string, unknown> | undefined {
  const file = app.vault.getAbstractFileByPath(path)
  return file instanceof TFile ? app.metadataCache.getFileCache(file)?.frontmatter : undefined
}

/** Moves a card: the column says what changes in the task's note. */
async function moveCard(app: App, path: string, column: BoardColumn): Promise<void> {
  const file = app.vault.getAbstractFileByPath(path)
  if (!(file instanceof TFile)) return
  const today = formatDate(new Date())
  await app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
    if (column === 'unscheduled') {
      delete fm['target_date']
      delete fm[TASK_STATUS_KEY]
    } else if (column === 'today') {
      fm['target_date'] = today
      delete fm[TASK_STATUS_KEY]
    } else if (column === 'doing') {
      fm[TASK_STATUS_KEY] = 'in-progress'
    } else {
      fm[TASK_STATUS_KEY] = 'done'
    }
  })
}

function openNote(app: App, path: string, event?: MouseEvent): void {
  void app.workspace.openLinkText(path, '', event ? event.metaKey || event.ctrlKey : false)
}

export async function renderProjectWorkspace(
  slot: HTMLElement,
  ctx: CenterSlotContext,
  input: { file: TFile; project: NavProjectInput },
): Promise<void> {
  const token = String(Date.now() + Math.random())
  slot.dataset.renderToken = token
  const { app } = ctx
  const { file, project } = input
  const content = await app.vault.cachedRead(file)
  const tasks = readProjectTasks(app, ctx.plugin.pathManager, file.path, new Date())
  const states = await taskStates(ctx, tasks)
  if (slot.dataset.renderToken !== token) return

  slot.empty()
  const root = slot.createDiv({ cls: 'tc-pw', attr: { 'data-testid': 'tc-project-workspace' } })

  // Header: the project and its note.
  const head = root.createDiv({ cls: 'tc-pw__head' })
  head.createEl('h2', { cls: 'tc-pw__title', text: `📁 ${project.name}` })
  const edit = head.createEl('button', {
    cls: 'clickable-icon tc-pw__icon',
    attr: { type: 'button', 'aria-label': t('commandCenter.workspace.openNote', 'Open the project note') },
  })
  setIcon(edit, 'pencil')
  edit.addEventListener('click', (event) => openNote(app, file.path, event))

  // Goal: the project's purpose and success line, and the goal above it.
  const sections = readGoalSections(content)
  const goalFolder = goalFolderForUi(ctx.plugin.settings)
  const above = goalFolder ? readLinkedGoal(app, file.path, app.metadataCache.getFileCache(file)?.frontmatter, goalFolder) : null
  const goal = root.createDiv({ cls: 'tc-pw__goal', attr: { 'data-testid': 'tc-pw-goal' } })
  const goalRow = (label: string, value: string, onClick?: (e: MouseEvent) => void) => {
    const row = goal.createDiv({ cls: 'tc-pw__goal-row' })
    row.createSpan({ cls: 'tc-pw__goal-label', text: label })
    const v = row.createSpan({ cls: 'tc-pw__goal-value', text: value || '—' })
    if (onClick) {
      v.addClass('is-link')
      v.addEventListener('click', onClick)
    }
  }
  goalRow(t('commandCenter.workspace.purpose', 'Purpose'), sections.purpose)
  goalRow(t('commandCenter.workspace.successLine', 'Success line'), sections.successLine)
  if (goalFolder) {
    goalRow(
      t('commandCenter.workspace.goalAbove', 'Goal above'),
      above ? `🎯 ${above.basename}` : '',
      above ? (e) => openNote(app, above.path, e) : undefined,
    )
  }

  // Board: four columns; a card moves by dragging it to another column.
  const board = root.createDiv({ cls: 'tc-pw__board', attr: { 'data-testid': 'tc-pw-board' } })
  const todayKey = formatDate(new Date())
  const byColumn = new Map<BoardColumn, BoardCard[]>(BOARD_COLUMNS.map((c) => [c, []]))
  for (const task of tasks) {
    const state = states.get(task.path) ?? 'todo'
    const fm = frontmatterOf(app, task.path)
    const date = typeof fm?.['target_date'] === 'string' ? fm['target_date'] : ''
    byColumn.get(columnFor(task, state))?.push({
      path: task.path,
      name: task.name,
      isAi: task.isAi === true,
      subtasks: task.subtasks.length,
      dateLabel: date && date !== todayKey && state === 'todo' ? date.slice(5).replace('-', '/') : undefined,
    })
  }
  for (const column of BOARD_COLUMNS) {
    const cards = byColumn.get(column) ?? []
    const col = board.createDiv({ cls: `tc-pw__col is-${column}`, attr: { 'data-column': column } })
    const colHead = col.createDiv({ cls: 'tc-pw__col-head' })
    colHead.createSpan({ text: t(`commandCenter.workspace.column.${column}`, column) })
    colHead.createSpan({ cls: 'tc-pw__count', text: String(cards.length) })
    const list = col.createDiv({ cls: 'tc-pw__cards' })
    for (const card of cards) {
      const el = list.createDiv({
        cls: 'tc-pw__card',
        attr: { draggable: 'true', 'data-path': card.path, 'data-testid': 'tc-pw-card' },
      })
      el.createSpan({ cls: 'tc-pw__card-name', text: `${card.isAi ? '🤖 ' : ''}${card.name}` })
      const meta = el.createDiv({ cls: 'tc-pw__card-meta' })
      if (card.dateLabel) meta.createSpan({ text: card.dateLabel })
      if (card.subtasks > 0) meta.createSpan({ text: `↳ ${card.subtasks}` })
      el.addEventListener('click', (event) => openNote(app, card.path, event))
      el.addEventListener('dragstart', (event) => {
        event.dataTransfer?.setData('text/plain', card.path)
        el.addClass('is-dragging')
      })
      el.addEventListener('dragend', () => el.removeClass('is-dragging'))
    }
    col.addEventListener('dragover', (event) => {
      event.preventDefault()
      col.addClass('is-over')
    })
    col.addEventListener('dragleave', () => col.removeClass('is-over'))
    col.addEventListener('drop', (event) => {
      event.preventDefault()
      col.removeClass('is-over')
      const path = event.dataTransfer?.getData('text/plain')
      if (!path) return
      void moveCard(app, path, column).then(() => ctx.view.refresh())
    })
  }

  // Materials: the notes and files the project note links to (not its tasks).
  const taskPaths = new Set(tasks.map((task) => task.path))
  const cache = app.metadataCache.getFileCache(file)
  const linked = new Map<string, TFile>()
  for (const ref of [...(cache?.links ?? []), ...(cache?.embeds ?? [])]) {
    const dest = app.metadataCache.getFirstLinkpathDest(ref.link.split('#')[0] ?? ref.link, file.path)
    if (dest && dest.path !== file.path && !taskPaths.has(dest.path) && dest.path !== above?.path) linked.set(dest.path, dest)
  }
  const materials = root.createDiv({ cls: 'tc-pw__section', attr: { 'data-testid': 'tc-pw-materials' } })
  materials.createEl('h4', { text: `📎 ${t('commandCenter.workspace.materials', 'Materials')}` })
  if (linked.size === 0) materials.createDiv({ cls: 'tc-pw__empty', text: '—' })
  for (const dest of linked.values()) {
    const row = materials.createDiv({ cls: 'tc-pw__material', text: dest.extension === 'md' ? dest.basename : dest.name })
    row.addEventListener('click', (event) => openNote(app, dest.path, event))
  }

  // AI: its AIs, and "Continue with AI" (Pro).
  const ai = root.createDiv({ cls: 'tc-pw__section tc-pw__ai', attr: { 'data-testid': 'tc-pw-ai' } })
  const aiHead = ai.createDiv({ cls: 'tc-pw__section-head' })
  aiHead.createEl('h4', { text: `🤖 ${t('commandCenter.workspace.ai', 'AI')}` })
  if (!ctx.plugin.aiTaskManager) {
    renderProUpgradePrompt(ai, {
      app,
      pluginId: ctx.plugin.manifest.id,
      message: t('commandCenter.workspace.aiPro', 'Moving a project forward with AI needs TaskChute Plus Pro.'),
    })
    return
  }
  const go = aiHead.createEl('button', {
    cls: 'mod-cta tc-pw__go',
    attr: { type: 'button', 'data-testid': 'tc-pw-ai-go' },
  })
  setIcon(go.createSpan({ cls: 'tc-pw__go-icon' }), 'sparkles')
  go.createSpan({ text: t('commandCenter.workspace.aiGo', 'Move forward with AI') })
  go.addEventListener('click', () => void ctx.startAiIn({ path: file.path, name: project.name }))
  const runs = ctx.runsFor(file.path)
  for (const run of runs) {
    const row = ai.createDiv({ cls: 'tc-pw__run', attr: { 'data-testid': 'tc-pw-run' } })
    row.createSpan({ cls: `tc-cc__dot is-${runDot(run.status)}` })
    row.createSpan({ text: run.host === 'shell' ? run.terminalLabel?.trim() || run.taskName : run.taskName })
    row.addEventListener('click', () => ctx.openRun(run.id))
  }
  for (const extra of projectWorkspaceExtras) await extra(ai, ctx, project)
}
