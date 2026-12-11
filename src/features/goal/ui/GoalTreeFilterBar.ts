import { setIcon } from 'obsidian'
import { t } from '@/i18n'
import {
  TREE_ITEM_STATES,
  activeFilterCount,
  type GoalTreeDueFilter,
  type GoalTreeFilter,
  type GoalTreeKindFilter,
  type TreeItemState,
} from '../GoalTreeFilter'
import { goalStatusLabel } from './GoalFormModal'

/**
 * LEV-495: the goal tree's filter, one icon at the top right. It lights
 * while the tree is narrowed, and opens a panel with the three parts as
 * chips: state (several), today's list and whose task (one each, a second
 * press takes it off). A chip applies at once. The panel ends with how many
 * projects and tasks are hidden and "Clear all".
 */

const DUE_CHOICES: readonly { value: Exclude<GoalTreeDueFilter, 'all'>; label: () => string }[] = [
  { value: 'today', label: () => t('goals.filter.due.today', 'On today') },
  { value: 'not-today', label: () => t('goals.filter.due.notToday', 'Not on today') },
]

const KIND_CHOICES: readonly { value: Exclude<GoalTreeKindFilter, 'all'>; label: () => string; icon: string }[] = [
  { value: 'human', label: () => t('goals.filter.kind.human', 'Human'), icon: 'user' },
  { value: 'ai', label: () => t('goals.filter.kind.ai', 'AI'), icon: 'bot' },
]

/** No condition: every state, on today or not, anyone's task. */
const CLEARED: GoalTreeFilter = { states: [], due: 'all', kind: 'all' }

export interface FilterControlOptions {
  filter: GoalTreeFilter
  /** Projects and tasks the filter leaves out. */
  hiddenCount: number
  /** Whether the panel is open. */
  open: boolean
  /** Saves a filter (every chip, "Clear all"). */
  onChange: (filter: GoalTreeFilter) => void
  /** Opens or closes the panel. */
  onOpen: (open: boolean) => void
}

export function renderFilterControl(parent: HTMLElement, options: FilterControlOptions): void {
  const { filter, open } = options
  const active = activeFilterCount(filter) > 0
  const wrap = parent.createDiv({ cls: 'goal-tree-filter' })
  const label = t('goals.filter.button', 'Filter')
  const button = wrap.createEl('button', {
    cls: `clickable-icon goal-tree-filter__button${active ? ' is-active' : ''}${open ? ' is-open' : ''}`,
    attr: { type: 'button', 'aria-label': label, 'aria-haspopup': 'dialog', 'aria-expanded': String(open) },
  })
  setIcon(button, 'list-filter')
  if (active) button.createSpan({ cls: 'goal-tree-filter__dot', attr: { 'aria-hidden': 'true' } })
  button.addEventListener('click', (event) => {
    event.preventDefault()
    // Kept from the document, which closes the panel on a click elsewhere.
    event.stopPropagation()
    options.onOpen(!open)
  })
  if (open) renderPanel(wrap, options)
}

function renderPanel(wrap: HTMLElement, options: FilterControlOptions): void {
  const { filter, onChange } = options
  const panel = wrap.createDiv({ cls: 'goal-tree-filter__panel', attr: { role: 'dialog' } })
  // A click inside redraws the panel; it must not reach the document and close it.
  panel.addEventListener('click', (event) => event.stopPropagation())

  const states = section(panel, t('goals.filter.statesLabel', 'State'), 'states')
  for (const state of TREE_ITEM_STATES) {
    const selected = filter.states.includes(state)
    chip(states, state, goalStatusLabel(state), selected, () => onChange({ ...filter, states: toggle(filter.states, state) }))
  }

  const due = section(panel, t('goals.filter.dueLabel', "Today's list"), 'due')
  for (const choice of DUE_CHOICES) {
    const selected = filter.due === choice.value
    chip(due, choice.value, choice.label(), selected, () =>
      onChange({ ...filter, due: selected ? 'all' : choice.value }),
    )
  }

  const kind = section(panel, t('goals.filter.kindLabel', 'Whose task'), 'kind')
  for (const choice of KIND_CHOICES) {
    const selected = filter.kind === choice.value
    chip(
      kind,
      choice.value,
      choice.label(),
      selected,
      () => onChange({ ...filter, kind: selected ? 'all' : choice.value }),
      choice.icon,
    )
  }

  const footer = panel.createDiv({ cls: 'goal-tree-filter__footer' })
  footer.createSpan({
    cls: 'goal-tree-filter__hidden',
    text: options.hiddenCount > 0 ? t('goals.filter.hidden', '{count} hidden', { count: options.hiddenCount }) : '',
  })
  if (activeFilterCount(filter) > 0) {
    const clear = footer.createEl('a', { cls: 'goal-tree-filter__clear', href: '#', text: t('goals.filter.clear', 'Clear all') })
    clear.addEventListener('click', (event) => {
      event.preventDefault()
      onChange({ ...CLEARED, states: [] })
    })
  }
}

function toggle(states: readonly TreeItemState[], state: TreeItemState): TreeItemState[] {
  return TREE_ITEM_STATES.filter((s) => (s === state ? !states.includes(s) : states.includes(s)))
}

let sectionIds = 0

function section(panel: HTMLElement, heading: string, part: string): HTMLElement {
  // Named by its heading, not aria-label: Obsidian shows an aria-label as a tooltip over the whole group.
  const group = panel.createDiv({ cls: 'goal-tree-filter__section', attr: { role: 'group', 'data-part': part } })
  const title = group.createDiv({ cls: 'goal-tree-filter__heading', text: heading })
  title.id = `goal-tree-filter-${++sectionIds}`
  group.setAttr('aria-labelledby', title.id)
  return group.createDiv({ cls: 'goal-tree-filter__options' })
}

/** A choice as a chip that is on or off; a press applies at once. */
function chip(
  parent: HTMLElement,
  value: string,
  label: string,
  selected: boolean,
  onPick: () => void,
  icon?: string,
): void {
  const button = parent.createEl('button', {
    cls: `goal-tree-filter__choice${selected ? ' is-selected' : ''}`,
    attr: { type: 'button', 'aria-pressed': String(selected), 'data-value': value },
  })
  if (icon) setIcon(button.createSpan({ cls: 'goal-tree-filter__choice-icon' }), icon)
  button.createSpan({ text: label })
  button.addEventListener('click', (event) => {
    event.preventDefault()
    onPick()
  })
}
