import { ChangedElsewhereError } from '@/utils/changedElsewhere'
import { hideLatestButton, showLatestButton } from '@/ui/components/unsavedText'
import { Menu, setIcon, type App } from 'obsidian'
import { t } from '@/i18n'
import { createLinkRow, type LinkCandidate } from '@/ui/task/AiTaskLinkRows'
import type { GoalNote } from '../GoalRepository'
import type { GoalSectionKey, GoalSections } from '../GoalNoteSections'

export interface GoalDetailHandlers {
  rename: (name: string) => Promise<void>
  setParent: (parentPath: string) => Promise<void>
  setDue: (due: string | null) => Promise<void>
  /** Resolves to the section as the note has it now. */
  setSection: (key: GoalSectionKey, value: string) => Promise<string>
  /** Gives up a section's unsaved text for what the note says. */
  showLatest: (key: GoalSectionKey) => void
  brainstorm: (button: HTMLElement) => void
  openNote: () => void
  /** Deletes the goal, after asking (confirmAndDeleteGoal). */
  remove: () => void
  /** The tree, opened down to this goal (LEV-507). */
  openInTree: () => void
  /** On a narrow screen: back to the list. */
  back: () => void
}

export interface GoalDetailInput {
  app: App
  goal: GoalNote
  sections: GoalSections
  /** What was typed into a section and not saved, as the note changed elsewhere. */
  unsaved: (key: GoalSectionKey) => string | undefined
  /**
   * The goals this one may sit under (never itself or one below it), each
   * with the goals above it as context, as the other goal fields offer them.
   */
  parents: readonly LinkCandidate[]
}

/**
 * The goal screen's right side (LEV-504), after 飯塚さん's prototype: where
 * the goal sits, its name, parent and due date, purpose, success line and
 * notes, then "Brainstorm with AI", the way to the tree, and what sits under
 * it. Each field is saved to the goal note when it is left (or, for the
 * lists, changed); a field that fails to save goes back to what the note has.
 */
export function renderGoalDetail(parent: HTMLElement, input: GoalDetailInput, handlers: GoalDetailHandlers): void {
  const { goal } = input
  const root = parent.createDiv({ cls: 'goals-view__detail-body', attr: { 'data-goal-path': goal.file.path } })

  const top = root.createDiv({ cls: 'goals-view__detail-top' })
  const back = top.createEl('button', { cls: 'goals-view__back', attr: { type: 'button' } })
  setIcon(back.createSpan({ cls: 'goals-view__button-icon' }), 'chevron-left')
  back.createSpan({ text: t('goals.screen.back', 'List') })
  back.addEventListener('click', () => handlers.back())
  // The name, and "⋯" beside it with what is done to the goal as a whole:
  // open its note, delete it (as the tree's "⋯").
  const head = root.createDiv({ cls: 'goals-view__head' })
  const name = head.createEl('input', {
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

  const moreLabel = t('goals.tree.moreButton', 'More for "{name}"', { name: goal.name })
  const more = head.createEl('button', {
    cls: 'clickable-icon goals-view__more',
    attr: { type: 'button', 'aria-label': moreLabel, 'aria-haspopup': 'menu' },
  })
  setIcon(more, 'more-horizontal')
  more.addEventListener('click', () => {
    const menu = new Menu()
    menu.addItem((item) =>
      item
        .setTitle(t('goals.screen.openNote', 'Open the note'))
        .setIcon('file-text')
        .onClick(() => handlers.openNote()),
    )
    menu.addItem((item) =>
      item
        .setTitle(t('goals.tree.delete', 'Delete'))
        .setIcon('trash-2')
        .setWarning(true)
        .onClick(() => handlers.remove()),
    )
    const rect = more.getBoundingClientRect()
    menu.showAtPosition({ x: rect.right, y: rect.bottom + 4, left: true }, more.doc)
  })

  renderParentField(root, input, handlers)

  const dueField = field(root, t('goals.screen.due', 'Due date'))
  const due = dueField.createEl('input', { cls: 'goals-view__due', attr: { type: 'date' } })
  due.value = goal.due ?? ''
  commitOnChange(due, goal.due ?? '', (value) => handlers.setDue(value || null), { event: 'change' })

  textField(root, 'purpose', t('goals.template.purpose', 'Purpose'), input, handlers)
  textField(root, 'successLine', t('goals.template.successLine', 'Success line'), input, handlers)
  textField(root, 'notes', t('goals.template.notes', 'Notes'), input, handlers)

  const actions = root.createDiv({ cls: 'goals-view__detail-actions' })
  const brainstorm = actions.createEl('button', { cls: 'goals-view__brainstorm', attr: { type: 'button', 'aria-haspopup': 'menu' } })
  setIcon(brainstorm.createSpan({ cls: 'goals-view__button-icon' }), 'bot')
  brainstorm.createSpan({ text: t('goals.screen.brainstorm', 'Brainstorm with AI') })
  brainstorm.addEventListener('click', () => handlers.brainstorm(brainstorm))
  const toTree = actions.createEl('button', { cls: 'goals-view__to-tree', attr: { type: 'button' } })
  setIcon(toTree.createSpan({ cls: 'goals-view__button-icon' }), 'list-tree')
  toTree.createSpan({ text: t('goals.screen.toTree', 'Show the tree') })
  toTree.addEventListener('click', () => handlers.openInTree())
}

/**
 * The parent goal: the same search row as every other goal field (the
 * add-task and project dialogs), the goals above each one shown beside it.
 * Empty means a top-level goal. A pick is saved at once; one that fails to
 * save goes back to what the note has.
 */
function renderParentField(root: HTMLElement, input: GoalDetailInput, handlers: GoalDetailHandlers): void {
  const links = root.createDiv({ cls: 'ai-task-links goals-view__parent' })
  let saved = input.parents.find((candidate) => candidate.id === input.goal.parent?.path) ?? null
  let latest = saved
  let queue = Promise.resolve()
  const row = createLinkRow(links, {
    app: input.app,
    kind: 'parent-goal',
    icon: '🎯',
    label: t('goals.parentLabel', 'Parent goal'),
    unsetText: t('goals.screen.noParent', 'None (top level)'),
    clearLabel: t('taskChuteView.addTask.links.clear', 'Remove'),
    searchPlaceholder: t('goals.screen.noParent', 'None (top level)'),
    emptyText: t('taskChuteView.addTask.links.noGoals', 'No goals yet'),
    noMatchText: t('taskChuteView.addTask.links.noMatch', 'Nothing by that name'),
    candidates: () => input.parents,
    onChange: (picked) => {
      latest = picked
      queue = queue.then(async () => {
        if ((picked?.id ?? null) === (saved?.id ?? null)) return
        try {
          await handlers.setParent(picked?.id ?? '')
          saved = picked
        } catch {
          // Put back what the note has only if nothing newer was picked meanwhile.
          if (latest === picked) row.set(saved)
        }
      })
    },
  })
  row.set(saved)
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
  input: GoalDetailInput,
  handlers: GoalDetailHandlers,
): void {
  const value = input.sections[key]
  const wrap = field(parent, label)
  const area = wrap.createEl('textarea', {
    cls: `goals-view__text goals-view__text--${key}`,
    attr: { rows: key === 'purpose' ? '3' : key === 'notes' ? '8' : '4', 'data-section': key },
  })
  const unsaved = input.unsaved(key)
  const showLatest = () => showLatestButton(area, () => handlers.showLatest(key))
  area.value = unsaved ?? value
  if (unsaved !== undefined) showLatest()
  commitOnChange(area, area.value, (next) => handlers.setSection(key, next), {
    immediate: true,
    onChangedElsewhere: showLatest,
    onSaved: () => hideLatestButton(area),
  })
}

/**
 * Saves `el`'s value when it changes: on leaving the field ('blur'), or at
 * once ('change', for lists and dates). Saves run one after another, each for
 * the value asked last, so going back to the first value while a save is on
 * its way is saved too. A failed save puts back the last value the note had,
 * so the field never shows what was not written, except one that stopped
 * because the note changed elsewhere: what was typed stays (`onChangedElsewhere`).
 * `save` may resolve to what the note has instead of the value, and it is shown.
 */
function commitOnChange(
  el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  initial: string,
  save: (value: string) => Promise<string | void>,
  options: { event?: 'blur' | 'change'; immediate?: boolean; required?: boolean; onChangedElsewhere?: () => void; onSaved?: () => void } = {},
): void {
  /** What the note has. */
  let saved = initial
  /** What the field last asked for. */
  let requested = initial
  let revision = 0
  let queue = Promise.resolve()
  el.addEventListener(options.event ?? 'blur', () => {
    const value = el.value
    if (value === requested) return
    if (options.required && value.trim() === '') {
      el.value = requested
      return
    }
    requested = value
    const current = ++revision
    const commit = async () => {
      // A later change asked for another value: its own turn saves that.
      if (!options.immediate && (requested !== value || value === saved)) return
      try {
        const result = await save(value)
        if (options.immediate && current !== revision) return
        saved = result ?? value
        if (requested === value && el.value === value) {
          requested = saved
          if (saved !== value) el.value = saved
        }
        options.onSaved?.()
      } catch (error) {
        if (options.immediate && current !== revision) return
        if (options.onChangedElsewhere && error instanceof ChangedElsewhereError) {
          options.onChangedElsewhere()
          return
        }
        if (requested === value) {
          requested = saved
          el.value = saved
        }
      }
    }
    // Section edits register at blur and queue across panels in GoalsView.
    if (options.immediate) void commit()
    else queue = queue.then(commit)
  })
}
