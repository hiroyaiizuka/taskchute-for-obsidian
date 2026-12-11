import { setIcon } from 'obsidian'
import { t } from '@/i18n'
import type { GoalNote } from '../GoalRepository'
import type { GoalSectionKey, GoalSections } from '../GoalNoteSections'

export interface GoalDetailHandlers {
  rename: (name: string) => Promise<void>
  setParent: (parentPath: string) => Promise<void>
  setDue: (due: string | null) => Promise<void>
  setSection: (key: GoalSectionKey, value: string) => Promise<void>
  brainstorm: () => void
  openNote: () => void
  /** The tree, opened down to this goal (LEV-507). */
  openInTree: () => void
  /** On a narrow screen: back to the list. */
  back: () => void
}

/** What sits right under the goal: child goals, projects, and tasks. */
export interface GoalBelow {
  goals: number
  projects: number
  tasks: number
}

export interface GoalDetailInput {
  goal: GoalNote
  sections: GoalSections
  /** The goals above it, from the top one down. */
  ancestors: readonly GoalNote[]
  /** The goals this one may sit under (never itself or one below it), with their depth for the indent. */
  parents: readonly { goal: GoalNote; depth: number }[]
  below: GoalBelow
}

/**
 * The goal screen's right side (LEV-504), after 飯塚さん's prototype: where
 * the goal sits, its name, parent and due date, purpose, success line and
 * notes, then "Brainstorm with AI", the way to the tree, and what sits under
 * it. Each field is saved to the goal note when it is left (or, for the
 * lists, changed); a field that fails to save goes back to what the note has.
 */
export function renderGoalDetail(parent: HTMLElement, input: GoalDetailInput, handlers: GoalDetailHandlers): void {
  const { goal, sections } = input
  const root = parent.createDiv({ cls: 'goals-view__detail-body', attr: { 'data-goal-path': goal.file.path } })

  const top = root.createDiv({ cls: 'goals-view__detail-top' })
  const back = top.createEl('button', { cls: 'goals-view__back', attr: { type: 'button' } })
  setIcon(back.createSpan({ cls: 'goals-view__button-icon' }), 'chevron-left')
  back.createSpan({ text: t('goals.screen.back', 'List') })
  back.addEventListener('click', () => handlers.back())
  top.createDiv({
    cls: 'goals-view__path',
    text:
      input.ancestors.length > 0
        ? `🎯 ${input.ancestors.map((ancestor) => ancestor.name).join(' › ')}`
        : t('goals.screen.topLevel', 'Top-level goal'),
  })
  const open = top.createEl('button', {
    cls: 'clickable-icon goals-view__open-note',
    attr: { type: 'button', 'aria-label': t('goals.screen.openNote', 'Open the note'), title: t('goals.screen.openNote', 'Open the note') },
  })
  setIcon(open, 'file-text')
  open.addEventListener('click', () => handlers.openNote())

  const name = root.createEl('input', {
    cls: 'goals-view__name',
    attr: { type: 'text', 'aria-label': t('goals.screen.name', 'Name'), spellcheck: 'false' },
  })
  name.value = goal.name
  commitOnChange(name, goal.name, (value) => handlers.rename(value), { required: true })
  name.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault()
      name.blur()
    }
  })

  const row = root.createDiv({ cls: 'goals-view__field-row' })
  const parentField = field(row, t('goals.parentLabel', 'Parent goal'))
  const select = parentField.createEl('select', { cls: 'dropdown goals-view__parent' })
  select.createEl('option', { value: '', text: t('goals.screen.noParent', 'None (top level)') })
  for (const candidate of input.parents) {
    // No-break spaces: an option's leading spaces are otherwise dropped.
    select.createEl('option', {
      value: candidate.goal.file.path,
      text: `${'\u00a0\u00a0'.repeat(candidate.depth)}${candidate.goal.name}`,
    })
  }
  select.value = goal.parent?.path ?? ''
  commitOnChange(select, goal.parent?.path ?? '', (value) => handlers.setParent(value), { event: 'change' })

  const dueField = field(row, t('goals.screen.due', 'Due date'))
  const due = dueField.createEl('input', { cls: 'goals-view__due', attr: { type: 'date' } })
  due.value = goal.due ?? ''
  commitOnChange(due, goal.due ?? '', (value) => handlers.setDue(value || null), { event: 'change' })

  textField(root, 'purpose', t('goals.template.purpose', 'Purpose'), sections.purpose, handlers)
  textField(root, 'successLine', t('goals.template.successLine', 'Success line'), sections.successLine, handlers)
  textField(root, 'notes', t('goals.template.notes', 'Notes'), sections.notes, handlers)

  const actions = root.createDiv({ cls: 'goals-view__detail-actions' })
  const brainstorm = actions.createEl('button', { cls: 'goals-view__brainstorm', attr: { type: 'button' } })
  setIcon(brainstorm.createSpan({ cls: 'goals-view__button-icon' }), 'bot')
  brainstorm.createSpan({ text: t('goals.screen.brainstorm', 'Brainstorm with AI') })
  brainstorm.addEventListener('click', () => handlers.brainstorm())
  const toTree = actions.createEl('a', { cls: 'goals-view__to-tree', attr: { href: '#', role: 'button' } })
  toTree.setText(`${t('goals.screen.toTree', 'Break it down into projects and tasks in the tree')} →`)
  toTree.addEventListener('click', (event) => {
    event.preventDefault()
    handlers.openInTree()
  })

  root.createDiv({
    cls: 'goals-view__below',
    text: t('goals.screen.below', 'Under it: {goals} child goals, {projects} projects, {tasks} tasks', {
      goals: input.below.goals,
      projects: input.below.projects,
      tasks: input.below.tasks,
    }),
  })
}

function field(parent: HTMLElement, label: string): HTMLElement {
  const wrap = parent.createEl('label', { cls: 'goals-view__field' })
  wrap.createSpan({ cls: 'goals-view__label', text: label })
  return wrap
}

function textField(
  parent: HTMLElement,
  key: GoalSectionKey,
  label: string,
  value: string,
  handlers: GoalDetailHandlers,
): void {
  const wrap = field(parent, label)
  const area = wrap.createEl('textarea', {
    cls: `goals-view__text goals-view__text--${key}`,
    attr: { rows: key === 'purpose' ? '2' : key === 'notes' ? '6' : '3', 'data-section': key },
  })
  area.value = value
  commitOnChange(area, value, (next) => handlers.setSection(key, next))
}

/**
 * Saves `el`'s value when it changes: on leaving the field ('blur'), or at
 * once ('change', for lists and dates). Saves run one after another, each for
 * the value asked last, so going back to the first value while a save is on
 * its way is saved too. A failed save puts back the last value the note had,
 * so the field never shows what was not written.
 */
function commitOnChange(
  el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  initial: string,
  save: (value: string) => Promise<void>,
  options: { event?: 'blur' | 'change'; required?: boolean } = {},
): void {
  /** What the note has. */
  let saved = initial
  /** What the field last asked for. */
  let requested = initial
  let queue = Promise.resolve()
  el.addEventListener(options.event ?? 'blur', () => {
    const value = el.value
    if (value === requested) return
    if (options.required && value.trim() === '') {
      el.value = requested
      return
    }
    requested = value
    queue = queue.then(async () => {
      // A later change asked for another value: its own turn saves that.
      if (requested !== value || value === saved) return
      try {
        await save(value)
        saved = value
      } catch {
        if (requested === value) {
          requested = saved
          el.value = saved
        }
      }
    })
  })
}
