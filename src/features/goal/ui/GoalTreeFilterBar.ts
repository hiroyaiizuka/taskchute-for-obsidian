import { setIcon } from 'obsidian'
import { t } from '@/i18n'
import {
  DEFAULT_GOAL_TREE_FILTER,
  GOAL_TREE_FILTER_PRESETS,
  TREE_ITEM_STATES,
  activeFilterCount,
  matchingPreset,
  sameFilter,
  type GoalTreeFilter,
  type GoalTreeFilterPreset,
  type GoalTreeTodayFilter,
  type GoalTreeWhoFilter,
} from '../GoalTreeFilter'
import { goalStatusLabel } from './GoalFormModal'

/**
 * LEV-495: the goal tree's "Filter" button (in the header), the presets under
 * the header, the filter panel, and the "n hidden — Show all" line.
 */

export function presetLabel(preset: GoalTreeFilterPreset): string {
  switch (preset) {
    case 'current':
      return t('goals.filter.presets.current', 'Current')
    case 'in-progress':
      return t('goals.filter.presets.inProgress', 'In progress only')
    case 'today-candidates':
      return t('goals.filter.presets.todayCandidates', 'Candidates for today')
    default:
      return t('goals.filter.presets.all', 'All')
  }
}

const PRESET_ORDER: readonly GoalTreeFilterPreset[] = ['current', 'in-progress', 'today-candidates', 'all']

/** "Filter" with how many parts narrow the tree; it opens and closes the panel. */
export function renderFilterButton(
  parent: HTMLElement,
  options: { filter: GoalTreeFilter; open: boolean; onToggle: () => void },
): HTMLButtonElement {
  const count = activeFilterCount(options.filter)
  const label = t('goals.filter.button', 'Filter')
  const button = parent.createEl('button', {
    cls: `goal-tree-filter__button${options.open ? ' is-open' : ''}`,
    attr: {
      type: 'button',
      'aria-expanded': String(options.open),
      'aria-haspopup': 'true',
      'aria-label': count > 0 ? t('goals.filter.buttonCount', 'Filter ({count} on)', { count }) : label,
    },
  })
  setIcon(button.createSpan({ cls: 'goal-tree-filter__icon' }), 'list-filter')
  button.createSpan({ text: label })
  if (count > 0) button.createSpan({ cls: 'goal-tree-filter__count', text: String(count) })
  button.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    options.onToggle()
  })
  return button
}

/** The presets, then the "n hidden (preset) — Show all" line when anything is hidden. */
export function renderFilterPresets(
  root: HTMLElement,
  options: { filter: GoalTreeFilter; hiddenCount: number; onChange: (filter: GoalTreeFilter) => void },
): void {
  const current = matchingPreset(options.filter)
  const bar = root.createDiv({ cls: 'goal-tree-filter__presets', attr: { role: 'group' } })
  for (const preset of PRESET_ORDER) {
    const selected = preset === current
    const chip = bar.createEl('button', {
      cls: `goal-tree-filter__chip${selected ? ' is-selected' : ''}`,
      attr: { type: 'button', 'aria-pressed': String(selected), 'data-preset': preset },
      text: presetLabel(preset),
    })
    chip.addEventListener('click', (event) => {
      event.preventDefault()
      if (!selected) options.onChange(clone(GOAL_TREE_FILTER_PRESETS[preset]))
    })
  }
  if (options.hiddenCount <= 0) return
  const line = root.createDiv({ cls: 'goal-tree-filter__hidden' })
  line.createSpan({
    text: current
      ? t('goals.filter.hiddenWithPreset', '{count} hidden ({preset})', {
          count: options.hiddenCount,
          preset: presetLabel(current),
        })
      : t('goals.filter.hidden', '{count} hidden', { count: options.hiddenCount }),
  })
  const showAll = line.createEl('a', {
    cls: 'goal-tree-filter__show-all',
    href: '#',
    text: t('goals.filter.showAll', 'Show all'),
  })
  showAll.addEventListener('click', (event) => {
    event.preventDefault()
    options.onChange(clone(GOAL_TREE_FILTER_PRESETS.all))
  })
}

/** The panel: states, today's list, whose tasks, and "Back to the usual". */
export function renderFilterPanel(
  parent: HTMLElement,
  options: { filter: GoalTreeFilter; onChange: (filter: GoalTreeFilter) => void },
): HTMLElement {
  const { filter } = options
  const panel = parent.createDiv({ cls: 'goal-tree-filter__panel' })

  const states = section(panel, t('goals.filter.statesHeading', 'State (projects and tasks)'))
  for (const state of TREE_ITEM_STATES) {
    const label = states.createEl('label', { cls: 'goal-tree-filter__option goal-tree-filter__check' })
    const input = label.createEl('input', { attr: { type: 'checkbox', 'data-state': state } })
    input.checked = filter.states.includes(state)
    label.createSpan({ text: goalStatusLabel(state) })
    input.addEventListener('change', () => {
      const chosen = TREE_ITEM_STATES.filter((s) => (s === state ? input.checked : filter.states.includes(s)))
      options.onChange({ ...filter, states: chosen })
    })
  }

  const today = section(panel, t('goals.filter.todayHeading', "Today's list"))
  choices<GoalTreeTodayFilter>(today, filter.today, 'today', [
    { value: 'all', label: t('goals.filter.today.all', 'All') },
    { value: 'not-today', label: t('goals.filter.today.notToday', 'Not on today') },
    { value: 'today', label: t('goals.filter.today.today', "Today's only") },
  ], (value) => options.onChange({ ...filter, today: value }))

  const who = section(panel, t('goals.filter.whoHeading', 'Whose tasks'))
  choices<GoalTreeWhoFilter>(who, filter.who, 'who', [
    { value: 'all', label: t('goals.filter.who.all', 'All') },
    { value: 'human', label: t('goals.filter.who.human', 'Human'), icon: 'user' },
    { value: 'ai', label: t('goals.filter.who.ai', 'AI'), icon: 'bot' },
  ], (value) => options.onChange({ ...filter, who: value }))

  const reset = panel.createEl('button', {
    cls: 'goal-tree-filter__reset',
    attr: { type: 'button' },
  })
  setIcon(reset.createSpan({ cls: 'goal-tree-filter__icon' }), 'rotate-ccw')
  reset.createSpan({ text: t('goals.filter.reset', 'Back to the usual') })
  reset.disabled = sameFilter(filter, DEFAULT_GOAL_TREE_FILTER)
  reset.addEventListener('click', (event) => {
    event.preventDefault()
    options.onChange(clone(DEFAULT_GOAL_TREE_FILTER))
  })
  return panel
}

let sectionIds = 0

function section(panel: HTMLElement, heading: string): HTMLElement {
  // Named by its heading, not aria-label: Obsidian shows an aria-label as a tooltip over the whole group.
  const group = panel.createDiv({ cls: 'goal-tree-filter__section', attr: { role: 'group' } })
  const title = group.createDiv({ cls: 'goal-tree-filter__heading', text: heading })
  title.id = `goal-tree-filter-${++sectionIds}`
  group.setAttr('aria-labelledby', title.id)
  return group.createDiv({ cls: 'goal-tree-filter__options' })
}

function choices<T extends string>(
  parent: HTMLElement,
  selected: T,
  name: string,
  items: { value: T; label: string; icon?: string }[],
  onPick: (value: T) => void,
): void {
  for (const item of items) {
    const isSelected = item.value === selected
    const button = parent.createEl('button', {
      cls: `goal-tree-filter__option${isSelected ? ' is-selected' : ''}`,
      attr: { type: 'button', 'aria-pressed': String(isSelected), [`data-${name}`]: item.value },
    })
    if (item.icon) setIcon(button.createSpan({ cls: 'goal-tree-filter__icon' }), item.icon)
    button.createSpan({ text: item.label })
    button.addEventListener('click', (event) => {
      event.preventDefault()
      if (!isSelected) onPick(item.value)
    })
  }
}

function clone(filter: GoalTreeFilter): GoalTreeFilter {
  return { ...filter, states: [...filter.states] }
}
