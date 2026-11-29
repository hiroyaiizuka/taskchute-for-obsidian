import type { App } from 'obsidian'
import { t } from '@/i18n'
import { listFilesInFolder } from '@/utils/vaultFiles'
import { resolveTaskDisplayTitle } from '@/utils/taskDisplayTitle'
import { extractTaskIdFromFrontmatter } from '@/services/TaskIdManager'
import { readAiTaskConfig } from '@/features/ai-task/services/AiTaskFrontmatterReader'
import type { AiTaskAvailability } from '@/features/ai-task/availability'
import {
  isOpenableTaskActionUrl,
  readTaskActions,
  type TaskAction,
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
}

export interface TaskActionsFieldsController {
  readonly element: HTMLElement
  getValue: () => TaskAction[]
  /** The first problem to show, or null when every row is complete. */
  validate: () => string | null
}

interface Row {
  type: TaskActionType
  url: string
  taskId: string
}

interface AiTaskOption {
  taskId: string
  title: string
}

/**
 * The "⚡ Actions" editor (LEV-338), shared by the task menu's modal and the
 * routine settings modal: a list of actions to run when the task starts,
 * with add, reorder and remove.
 */
export function createTaskActionsFields(
  options: TaskActionsFieldsOptions,
): TaskActionsFieldsController {
  const rows: Row[] = readTaskActions(options.frontmatter).map((action) =>
    action.type === 'open_url'
      ? { type: 'open_url', url: action.url, taskId: '' }
      : { type: 'run_ai_task', url: '', taskId: action.taskId },
  )
  const aiTasks = collectAiTasks(options.app, options.taskFolderPath, options.excludePath)
  const aiAvailable = options.aiAvailability.available
  const aiUnavailableReason = describeUnavailable(options.aiAvailability)

  const root = options.parent.createEl('section', {
    cls: 'form-group task-actions-fields',
  })
  root.createDiv({
    cls: 'task-actions-heading',
    text: t('taskActions.heading', '⚡ Actions'),
  })
  root.createDiv({
    cls: 'task-actions-description',
    text: t(
      'taskActions.description',
      'Runs from the top when you start this task.',
    ),
  })
  const list = root.createDiv({ cls: 'task-actions-list' })
  const addButton = root.createEl('button', {
    cls: 'task-actions-add',
    text: t('taskActions.add', 'Add action'),
    attr: { type: 'button' },
  })
  const note = root.createDiv({ cls: 'task-actions-note' })

  const render = () => {
    list.replaceChildren()
    if (rows.length === 0) {
      list.createDiv({
        cls: 'task-actions-empty',
        text: t('taskActions.empty', 'No actions yet.'),
      })
    }
    rows.forEach((row, index) => renderRow(row, index))
    const showNote = !aiAvailable && aiUnavailableReason !== null
    note.classList.toggle('is-hidden', !showNote)
    note.textContent = showNote ? aiUnavailableReason : ''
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
        cls: 'task-actions-url',
        type: 'text',
        value: row.url,
        attr: {
          placeholder: t('taskActions.urlPlaceholder', 'Paste a link'),
          'aria-label': t('taskActions.url', 'URL'),
          spellcheck: 'false',
        },
      })
      input.addEventListener('input', () => {
        row.url = input.value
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
    addControl(t('taskActions.moveUp', 'Move up'), '↑', index === 0, () => {
      ;[rows[index - 1], rows[index]] = [rows[index], rows[index - 1]]
    })
    addControl(t('taskActions.moveDown', 'Move down'), '↓', index === rows.length - 1, () => {
      ;[rows[index], rows[index + 1]] = [rows[index + 1], rows[index]]
    })
    addControl(t('taskActions.remove', 'Remove'), '✕', false, () => {
      rows.splice(index, 1)
    })
  }

  addButton.addEventListener('click', (event) => {
    event.preventDefault()
    rows.push({ type: 'open_url', url: '', taskId: '' })
    render()
    const inputs = list.querySelectorAll<HTMLInputElement>('.task-actions-url')
    inputs[inputs.length - 1]?.focus()
  })

  render()

  return {
    element: root,
    getValue: () =>
      rows.map((row): TaskAction =>
        row.type === 'open_url'
          ? { type: 'open_url', url: row.url.trim() }
          : { type: 'run_ai_task', taskId: row.taskId },
      ),
    validate: () => {
      for (const row of rows) {
        if (row.type === 'open_url') {
          const url = row.url.trim()
          if (!url) return t('taskActions.errors.urlRequired', 'Enter a URL.')
          if (!isOpenableTaskActionUrl(url)) {
            return t(
              'taskActions.errors.urlInvalid',
              'This URL cannot be opened. Include the scheme at the start.',
            )
          }
        } else if (!row.taskId) {
          return t('taskActions.errors.aiTaskRequired', 'Choose an AI task.')
        }
      }
      return null
    },
  }
}

function describeUnavailable(availability: AiTaskAvailability): string | null {
  if (availability.available) return null
  switch (availability.reason) {
    case 'not-desktop':
      return t('taskActions.unavailable.desktopOnly', 'Starting an AI task works on desktop only.')
    case 'unlicensed':
      return t('taskActions.unavailable.pro', 'Starting an AI task requires a TaskChute Plus Pro license.')
    case 'disabled':
      return t(
        'taskActions.unavailable.disabled',
        'Turn on AI tasks in the settings to start an AI task.',
      )
    default:
      return null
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
