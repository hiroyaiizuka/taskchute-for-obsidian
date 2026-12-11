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
}

export interface GoalDetailInput {
  goal: GoalNote
  sections: GoalSections
  /** The goals this one may sit under: never itself or one below it. */
  parents: readonly GoalNote[]
}

/**
 * The goal screen's right side (LEV-504): the goal's name, purpose, success
 * line, due date, parent and notes. Each field is saved to the goal note when
 * it is left (or, for the lists, changed); a field that fails to save goes
 * back to what the note has.
 */
export function renderGoalDetail(parent: HTMLElement, input: GoalDetailInput, handlers: GoalDetailHandlers): void {
  const { goal, sections } = input
  const root = parent.createDiv({ cls: 'goals-view__detail-body', attr: { 'data-goal-path': goal.file.path } })

  const top = root.createDiv({ cls: 'goals-view__detail-top' })
  const name = top.createEl('input', {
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
  const actions = top.createDiv({ cls: 'goals-view__detail-actions' })
  const brainstorm = actions.createEl('button', {
    cls: 'goals-view__brainstorm',
    attr: { type: 'button' },
  })
  setIcon(brainstorm.createSpan({ cls: 'goals-view__button-icon' }), 'messages-square')
  brainstorm.createSpan({ text: t('goals.screen.brainstorm', 'Brainstorm with AI') })
  brainstorm.addEventListener('click', () => handlers.brainstorm())
  const open = actions.createEl('button', {
    cls: 'clickable-icon goals-view__open-note',
    attr: { type: 'button', 'aria-label': t('goals.screen.openNote', 'Open the note'), title: t('goals.screen.openNote', 'Open the note') },
  })
  setIcon(open, 'file-text')
  open.addEventListener('click', () => handlers.openNote())

  textField(root, 'purpose', t('goals.template.purpose', 'Purpose'), sections.purpose, handlers)
  textField(root, 'successLine', t('goals.template.successLine', 'Success line'), sections.successLine, handlers)

  const row = root.createDiv({ cls: 'goals-view__field-row' })
  const dueField = field(row, t('goals.screen.due', 'Due date'))
  const due = dueField.createEl('input', { cls: 'goals-view__due', attr: { type: 'date' } })
  due.value = goal.due ?? ''
  commitOnChange(due, goal.due ?? '', (value) => handlers.setDue(value || null), { event: 'change' })

  const parentField = field(row, t('goals.parentLabel', 'Parent goal'))
  const select = parentField.createEl('select', { cls: 'dropdown goals-view__parent' })
  select.createEl('option', { value: '', text: t('goals.noParent', 'None') })
  for (const candidate of input.parents) {
    select.createEl('option', { value: candidate.file.path, text: candidate.name })
  }
  select.value = goal.parent?.path ?? ''
  commitOnChange(select, goal.parent?.path ?? '', (value) => handlers.setParent(value), { event: 'change' })

  textField(root, 'notes', t('goals.template.notes', 'Notes'), sections.notes, handlers)

  const toTree = root.createEl('button', { cls: 'goals-view__to-tree', attr: { type: 'button' } })
  toTree.createSpan({ text: t('goals.screen.toTree', 'Break it down into projects and tasks in the tree') })
  setIcon(toTree.createSpan({ cls: 'goals-view__button-icon' }), 'arrow-right')
  toTree.addEventListener('click', () => handlers.openInTree())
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
    attr: { rows: key === 'notes' ? '6' : '3', 'data-section': key },
  })
  area.value = value
  commitOnChange(area, value, (next) => handlers.setSection(key, next))
}

/**
 * Saves `el`'s value when it changes: on leaving the field ('blur'), or at
 * once ('change', for lists and dates). A failed save puts back the last value
 * the note had, so the field never shows what was not written.
 */
function commitOnChange(
  el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  initial: string,
  save: (value: string) => Promise<void>,
  options: { event?: 'blur' | 'change'; required?: boolean } = {},
): void {
  let saved = initial
  el.addEventListener(options.event ?? 'blur', () => {
    const value = el.value
    if (value === saved) return
    if (options.required && value.trim() === '') {
      el.value = saved
      return
    }
    save(value).then(
      () => {
        saved = value
      },
      () => {
        el.value = saved
      },
    )
  })
}
