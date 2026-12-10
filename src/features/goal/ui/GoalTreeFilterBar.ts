import { Menu, setIcon } from 'obsidian'
import { t } from '@/i18n'
import {
  DEFAULT_GOAL_TREE_FILTER,
  GOAL_TREE_FILTER_PRESETS,
  TREE_ITEM_STATES,
  matchingPreset,
  sameFilter,
  type GoalTreeFilter,
  type GoalTreeFilterPreset,
  type GoalTreeTodayFilter,
  type GoalTreeWhoFilter,
} from '../GoalTreeFilter'
import { goalStatusLabel } from './GoalFormModal'

/**
 * LEV-495: the goal tree's filter, one row under the heading: the presets,
 * then "State", "Today" and "Who" (each opens a menu to choose from), "Back
 * to the usual", and how many rows are hidden with "Show all".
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

function todayLabel(value: GoalTreeTodayFilter): string {
  if (value === 'not-today') return t('goals.filter.today.notToday', 'Not on today')
  if (value === 'today') return t('goals.filter.today.today', "Today's only")
  return t('goals.filter.today.all', 'All')
}

function whoLabel(value: GoalTreeWhoFilter): string {
  if (value === 'human') return t('goals.filter.who.human', 'Human')
  if (value === 'ai') return t('goals.filter.who.ai', 'AI')
  return t('goals.filter.who.all', 'All')
}

function statesLabel(filter: GoalTreeFilter): string {
  if (TREE_ITEM_STATES.every((state) => filter.states.includes(state))) return t('goals.filter.today.all', 'All')
  if (filter.states.length === 0) return t('goals.filter.noState', 'None')
  return filter.states.map((state) => goalStatusLabel(state)).join('・')
}

export function renderFilterBar(
  root: HTMLElement,
  options: { filter: GoalTreeFilter; hiddenCount: number; onChange: (filter: GoalTreeFilter) => void },
): void {
  const { filter, onChange } = options
  const current = matchingPreset(filter)
  const bar = root.createDiv({ cls: 'goal-tree-filter' })

  for (const preset of PRESET_ORDER) {
    const selected = preset === current
    const chip = bar.createEl('button', {
      cls: `goal-tree-filter__chip${selected ? ' is-selected' : ''}`,
      attr: { type: 'button', 'aria-pressed': String(selected), 'data-preset': preset },
      text: presetLabel(preset),
    })
    chip.addEventListener('click', (event) => {
      event.preventDefault()
      if (!selected) onChange(clone(GOAL_TREE_FILTER_PRESETS[preset]))
    })
  }

  bar.createSpan({ cls: 'goal-tree-filter__divider', attr: { 'aria-hidden': 'true' } })

  renderPill(bar, {
    part: 'states',
    label: t('goals.filter.statesLabel', 'State'),
    value: statesLabel(filter),
    active: TREE_ITEM_STATES.some((state) => !filter.states.includes(state)),
    items: TREE_ITEM_STATES.map((state) => ({
      title: goalStatusLabel(state),
      checked: filter.states.includes(state),
      pick: () =>
        onChange({
          ...filter,
          states: TREE_ITEM_STATES.filter((s) => (s === state ? !filter.states.includes(s) : filter.states.includes(s))),
        }),
    })),
  })
  renderPill(bar, {
    part: 'today',
    label: t('goals.filter.todayLabel', 'Today'),
    value: todayLabel(filter.today),
    active: filter.today !== 'all',
    items: (['all', 'not-today', 'today'] as const).map((value) => ({
      title: todayLabel(value),
      checked: filter.today === value,
      pick: () => onChange({ ...filter, today: value }),
    })),
  })
  renderPill(bar, {
    part: 'who',
    label: t('goals.filter.whoLabel', 'Who'),
    value: whoLabel(filter.who),
    active: filter.who !== 'all',
    items: (['all', 'human', 'ai'] as const).map((value) => ({
      title: whoLabel(value),
      checked: filter.who === value,
      pick: () => onChange({ ...filter, who: value }),
    })),
  })

  if (!sameFilter(filter, DEFAULT_GOAL_TREE_FILTER)) {
    const label = t('goals.filter.reset', 'Back to the usual')
    const reset = bar.createEl('button', {
      cls: 'clickable-icon goal-tree-filter__reset',
      attr: { type: 'button', 'aria-label': label, title: label },
    })
    setIcon(reset, 'rotate-ccw')
    reset.addEventListener('click', (event) => {
      event.preventDefault()
      onChange(clone(DEFAULT_GOAL_TREE_FILTER))
    })
  }

  if (options.hiddenCount <= 0) return
  const hidden = bar.createDiv({ cls: 'goal-tree-filter__hidden' })
  hidden.createSpan({ text: t('goals.filter.hidden', '{count} hidden', { count: options.hiddenCount }) })
  const showAll = hidden.createEl('a', {
    cls: 'goal-tree-filter__show-all',
    href: '#',
    text: t('goals.filter.showAll', 'Show all'),
  })
  showAll.addEventListener('click', (event) => {
    event.preventDefault()
    onChange(clone(GOAL_TREE_FILTER_PRESETS.all))
  })
}

/** "State: To do・In progress ▾": opens a menu of its choices, the chosen ones ticked. */
function renderPill(
  bar: HTMLElement,
  options: {
    part: string
    label: string
    value: string
    active: boolean
    items: { title: string; checked: boolean; pick: () => void }[]
  },
): void {
  const pill = bar.createEl('button', {
    cls: `goal-tree-filter__pill${options.active ? ' is-active' : ''}`,
    attr: { type: 'button', 'aria-haspopup': 'menu', 'data-part': options.part },
  })
  pill.createSpan({ cls: 'goal-tree-filter__pill-label', text: options.label })
  pill.createSpan({ cls: 'goal-tree-filter__pill-value', text: options.value })
  setIcon(pill.createSpan({ cls: 'goal-tree-filter__caret' }), 'chevron-down')
  pill.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    const menu = new Menu()
    for (const item of options.items) {
      menu.addItem((menuItem) => menuItem.setTitle(item.title).setChecked(item.checked).onClick(item.pick))
    }
    const rect = pill.getBoundingClientRect()
    menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 }, pill.doc)
  })
}

function clone(filter: GoalTreeFilter): GoalTreeFilter {
  return { ...filter, states: [...filter.states] }
}
