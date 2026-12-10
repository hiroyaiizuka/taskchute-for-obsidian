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
  type GoalTreeDueFilter,
  type GoalTreeKindFilter,
} from '../GoalTreeFilter'
import { goalStatusLabel } from './GoalFormModal'

/**
 * LEV-495: the goal tree's filter, one row under the heading. It narrows by
 * three parts, state, due and kind; a preset is a named set of the three
 * (picking one sets them, and its title lists them). Then the three parts
 * "State", "Due" and "Kind" (each opens a menu to choose from), "Back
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

function dueLabel(value: GoalTreeDueFilter): string {
  if (value === 'not-today') return t('goals.filter.due.notToday', 'Not today')
  if (value === 'today') return t('goals.filter.due.today', 'Today')
  return t('goals.filter.due.all', 'All')
}

function kindLabel(value: GoalTreeKindFilter): string {
  if (value === 'human') return t('goals.filter.kind.human', 'Human tasks')
  if (value === 'ai') return t('goals.filter.kind.ai', 'AI tasks')
  return t('goals.filter.kind.all', 'All')
}

function statesLabel(filter: GoalTreeFilter): string {
  if (TREE_ITEM_STATES.every((state) => filter.states.includes(state))) return t('goals.filter.due.all', 'All')
  if (filter.states.length === 0) return t('goals.filter.noState', 'None')
  return filter.states.map((state) => goalStatusLabel(state)).join('・')
}

/** A preset's conditions on the three parts: "State: To do・In progress / Due: All / Kind: All". */
export function describeFilter(filter: GoalTreeFilter): string {
  return [
    `${t('goals.filter.statesLabel', 'State')}: ${statesLabel(filter)}`,
    `${t('goals.filter.dueLabel', 'Due')}: ${dueLabel(filter.due)}`,
    `${t('goals.filter.kindLabel', 'Kind')}: ${kindLabel(filter.kind)}`,
  ].join(' / ')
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
      attr: {
        type: 'button',
        'aria-pressed': String(selected),
        'data-preset': preset,
        title: describeFilter(GOAL_TREE_FILTER_PRESETS[preset]),
      },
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
    part: 'due',
    label: t('goals.filter.dueLabel', 'Due'),
    value: dueLabel(filter.due),
    active: filter.due !== 'all',
    items: (['all', 'today', 'not-today'] as const).map((value) => ({
      title: dueLabel(value),
      checked: filter.due === value,
      pick: () => onChange({ ...filter, due: value }),
    })),
  })
  renderPill(bar, {
    part: 'kind',
    label: t('goals.filter.kindLabel', 'Kind'),
    value: kindLabel(filter.kind),
    active: filter.kind !== 'all',
    items: (['all', 'human', 'ai'] as const).map((value) => ({
      title: kindLabel(value),
      checked: filter.kind === value,
      pick: () => onChange({ ...filter, kind: value }),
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
