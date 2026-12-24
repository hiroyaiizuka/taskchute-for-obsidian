import type { App } from 'obsidian'
import { t } from '@/i18n'
import { listFilesInFolder } from '@/utils/vaultFiles'
import { resolveTaskDisplayTitle } from '@/utils/taskDisplayTitle'
import { extractTaskIdFromFrontmatter } from '@/services/TaskIdManager'
import { readAiTaskConfig } from '@/features/ai-task/services/AiTaskFrontmatterReader'
import type { AiTaskAvailability } from '@/features/ai-task/availability'
import { renderProUpgradePrompt } from '@/features/license/ui/ProUpgradePrompt'
import {
  isOpenableTaskActionUrl,
  readOpenIn,
  readTaskActions,
  type TaskAction,
  type TaskActionOpenIn,
  type TaskActionType,
} from '../TaskActionsConfig'

export interface TaskActionsFieldsOptions {
  parent: HTMLElement
  app: App
  /** The task's frontmatter; its `task_actions` are the starting rows. */
  frontmatter: Record<string, unknown> | undefined
  /** Whether `run_ai_task` can be chosen here, and why not. */
  aiAvailability: AiTaskAvailability
  taskFolderPath?: string
  /** The note being edited; it is never offered as its own AI task. */
  excludePath?: string
  /** With no actions yet, start from one empty row to fill in. */
  startWithEmptyRow?: boolean
  /** "⚡ Actions" above the list; the task menu's modal has it as its title. */
  showHeading?: boolean
  /**
   * LEV-432: without a license (on desktop), a closable note says that
   * starting an AI task needs Pro.
   */
  proUpgrade?: { app: App; pluginId: string } | null
}

export interface TaskActionsFieldsController {
  readonly element: HTMLElement
  /** The filled-in actions; empty rows are dropped. */
  getValue: () => TaskAction[]
  /**
   * Marks URLs that cannot be opened red and returns what to tell the user,
   * or null when nothing needs fixing. Empty rows are not an error.
   */
  validate: () => string | null
  /** Puts the cursor in the first row's URL (or AI task) field. */
  focus: () => void
}

interface Row {
  type: TaskActionType
  url: string
  openIn: TaskActionOpenIn
  taskId: string
  invalidUrl: boolean
}

function emptyRow(): Row {
  return { type: 'open_url', url: '', openIn: 'obsidian', taskId: '', invalidUrl: false }
}

function isEmptyRow(row: Row): boolean {
  return row.type === 'open_url' ? row.url.trim() === '' : row.taskId === ''
}

interface AiTaskOption {
  taskId: string
  title: string
}

/**
 * The "⚡ Actions" editor (LEV-338), shared by the task menu's modal and the
 * routine settings modal: a list of actions to run when the task starts,
 * with add and remove. New rows go to the bottom; the order on screen is
 * the order they run in.
 */
export function createTaskActionsFields(
  options: TaskActionsFieldsOptions,
): TaskActionsFieldsController {
  const rows: Row[] = readTaskActions(options.frontmatter).map((action): Row =>
    action.type === 'open_url'
      ? { ...emptyRow(), url: action.url, openIn: action.openIn }
      : { ...emptyRow(), type: 'run_ai_task', taskId: action.taskId },
  )
  if (rows.length === 0 && options.startWithEmptyRow) rows.push(emptyRow())
  const aiTasks = collectAiTasks(options.app, options.taskFolderPath, options.excludePath)
  const aiAvailable = options.aiAvailability.available

  const root = options.parent.createEl('section', {
    cls: 'form-group task-actions-fields',
  })
  if (options.showHeading) {
    root.createDiv({
      cls: 'task-actions-heading',
      text: t('taskActions.heading', '⚡ Actions'),
    })
  }
  if (options.proUpgrade) {
    renderProUpgradePrompt(root, {
      ...options.proUpgrade,
      message: t(
        'taskActions.proUpgrade',
        'To start an AI task from an action, upgrade to TaskChute Plus Pro.',
      ),
      dismissKey: 'task-actions',
    })
  }
  const list = root.createDiv({ cls: 'task-actions-list' })
  const addButton = root.createEl('button', {
    cls: 'task-actions-add',
    text: t('taskActions.add', 'Add action'),
    attr: { type: 'button' },
  })

  const render = () => {
    list.replaceChildren()
    if (rows.length === 0) {
      list.createDiv({
        cls: 'task-actions-empty',
        text: t('taskActions.empty', 'No actions yet.'),
      })
    }
    rows.forEach((row, index) => renderRow(row, index))
  }

  const renderRow = (row: Row, index: number) => {
    const rowEl = list.createDiv({ cls: 'task-actions-row' })
    rowEl.dataset.index = String(index)
    const typeSelect = rowEl.createEl('select', {
      cls: 'dropdown task-actions-type',
      attr: { 'aria-label': t('taskActions.type', 'Action type') },
    })
    typeSelect.createEl('option', {
      value: 'open_url',
      text: t('taskActions.types.openUrl', 'Open URL'),
    })
    const aiOption = typeSelect.createEl('option', {
      value: 'run_ai_task',
      text: aiAvailable
        ? t('taskActions.types.runAiTask', 'Start AI task')
        : t('taskActions.types.runAiTaskUnavailable', 'Start AI task (unavailable)'),
    })
    // Shown but not selectable while AI tasks cannot run here, except for a
    // row that already holds one, so opening the editor never rewrites it.
    aiOption.disabled = !aiAvailable && row.type !== 'run_ai_task'
    typeSelect.value = row.type
    typeSelect.addEventListener('change', () => {
      row.type = typeSelect.value === 'run_ai_task' ? 'run_ai_task' : 'open_url'
      render()
    })

    if (row.type === 'open_url') {
      const input = rowEl.createEl('input', {
        cls: `task-actions-url${row.invalidUrl ? ' is-invalid' : ''}`,
        type: 'text',
        value: row.url,
        attr: {
          placeholder: t('taskActions.urlPlaceholder', 'Paste a link'),
          'aria-label': t('taskActions.url', 'URL'),
          spellcheck: 'false',
        },
      })
      if (row.invalidUrl) input.setAttribute('aria-invalid', 'true')
      input.addEventListener('input', () => {
        row.url = input.value
        if (!row.invalidUrl) return
        row.invalidUrl = false
        input.classList.remove('is-invalid')
        input.removeAttribute('aria-invalid')
      })
      const openInSelect = rowEl.createEl('select', {
        cls: 'dropdown task-actions-open-in',
        attr: { 'aria-label': t('taskActions.openIn.label', 'Open in') },
      })
      openInSelect.createEl('option', {
        value: 'obsidian',
        text: t('taskActions.openIn.obsidian', 'Open in Obsidian'),
      })
      openInSelect.createEl('option', {
        value: 'right',
        text: t('taskActions.openIn.right', 'Open in Obsidian (split right)'),
      })
      openInSelect.createEl('option', {
        value: 'browser',
        text: t('taskActions.openIn.browser', 'Open in default browser'),
      })
      openInSelect.value = row.openIn
      openInSelect.title = t(
        'taskActions.openIn.hint',
        'While the web viewer is on, web links stay inside Obsidian. Choose the default browser to open meeting links in their own apps.',
      )
      openInSelect.addEventListener('change', () => {
        row.openIn = readOpenIn(openInSelect.value)
      })
    } else {
      const select = rowEl.createEl('select', {
        cls: 'dropdown task-actions-ai-task',
        attr: { 'aria-label': t('taskActions.aiTask', 'AI task') },
      })
      select.createEl('option', {
        value: '',
        text: t('taskActions.chooseAiTask', 'Choose an AI task'),
      })
      const known = aiTasks.some((task) => task.taskId === row.taskId)
      if (row.taskId && !known) {
        select.createEl('option', {
          value: row.taskId,
          text: t('taskActions.missingAiTask', 'Missing AI task'),
        })
      }
      for (const task of aiTasks) {
        select.createEl('option', { value: task.taskId, text: task.title })
      }
      select.value = row.taskId
      select.disabled = !aiAvailable
      select.addEventListener('change', () => {
        row.taskId = select.value
      })
    }

    const controls = rowEl.createDiv({ cls: 'task-actions-row-controls' })
    const addControl = (label: string, text: string, disabled: boolean, onClick: () => void) => {
      const button = controls.createEl('button', {
        cls: 'clickable-icon task-actions-row-button',
        text,
        attr: { type: 'button', 'aria-label': label, title: label },
      })
      button.disabled = disabled
      button.addEventListener('click', (event) => {
        event.preventDefault()
        onClick()
        render()
      })
    }
    addControl(t('taskActions.remove', 'Remove'), '✕', false, () => {
      rows.splice(index, 1)
    })
  }

  addButton.addEventListener('click', (event) => {
    event.preventDefault()
    rows.push(emptyRow())
    render()
    const inputs = list.querySelectorAll<HTMLInputElement>('.task-actions-url')
    inputs[inputs.length - 1]?.focus()
  })

  render()

  return {
    element: root,
    getValue: () =>
      rows
        .filter((row) => !isEmptyRow(row))
        .map((row): TaskAction =>
          row.type === 'open_url'
            ? { type: 'open_url', url: row.url.trim(), openIn: row.openIn }
            : { type: 'run_ai_task', taskId: row.taskId },
        ),
    validate: () => {
      for (const row of rows) {
        row.invalidUrl =
          row.type === 'open_url' &&
          !isEmptyRow(row) &&
          !isOpenableTaskActionUrl(row.url.trim())
      }
      render()
      const invalid = list.querySelector<HTMLInputElement>('input.is-invalid')
      if (!invalid) return null
      invalid.focus()
      return t(
        'taskActions.errors.urlInvalid',
        'This URL cannot be opened. Include the scheme at the start.',
      )
    },
    focus: () => {
      list.querySelector<HTMLElement>('.task-actions-url, .task-actions-ai-task')?.focus()
    },
  }
}

function collectAiTasks(
  app: App,
  taskFolderPath: string | undefined,
  excludePath: string | undefined,
): AiTaskOption[] {
  const options: AiTaskOption[] = []
  for (const file of listFilesInFolder(app, taskFolderPath, { markdownOnly: true })) {
    if (file.path === excludePath) continue
    const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter
    if (!readAiTaskConfig(frontmatter)) continue
    const taskId = extractTaskIdFromFrontmatter(frontmatter)
    if (!taskId) continue
    const title = resolveTaskDisplayTitle(frontmatter, file.basename) ?? file.basename
    options.push({ taskId, title })
  }
  return options.sort((left, right) => left.title.localeCompare(right.title, 'ja'))
}
