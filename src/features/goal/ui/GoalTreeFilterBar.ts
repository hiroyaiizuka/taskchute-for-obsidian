import { Menu, setIcon } from 'obsidian'
import { t } from '@/i18n'
import {
  DEFAULT_GOAL_TREE_FILTER,
  GOAL_TREE_FILTER_PRESETS,
  TREE_ITEM_STATES,
  matchingPreset,
  sameFilter,
  type GoalTreeDueFilter,
  type GoalTreeFilter,
  type GoalTreeFilterPreset,
  type GoalTreeKindFilter,
  type TreeItemState,
} from '../GoalTreeFilter'
import { goalStatusLabel } from './GoalFormModal'

/**
 * LEV-495: the goal tree's filter, one row under the heading. It narrows by
 * three parts, state, due and kind. The row shows the conditions as tags
 * ("State: To do", "State: In progress", "Due: All", "Kind: All"); a tag
 * opens a menu to change its part at once, and its × takes it off. "Filter" opens a panel with the
 * presets and all three parts, applied with "Apply". Then how many rows are
 * hidden, with "Show all".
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
const DUE_ORDER: readonly GoalTreeDueFilter[] = ['all', 'today', 'not-today']
const KIND_ORDER: readonly GoalTreeKindFilter[] = ['all', 'human', 'ai']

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

const allLabel = (): string => t('goals.filter.due.all', 'All')
const statesPart = (): string => t('goals.filter.statesLabel', 'State')
const duePart = (): string => t('goals.filter.dueLabel', 'Due')
const kindPart = (): string => t('goals.filter.kindLabel', 'Kind')
const tagText = (label: string, value: string): string => t('goals.filter.tag', '{label}: {value}', { label, value })

const allStates = (filter: GoalTreeFilter): boolean => TREE_ITEM_STATES.every((state) => filter.states.includes(state))

/** The states with one ticked or unticked; "All" ticks every one, or none when all were ticked. */
function toggleState(filter: GoalTreeFilter, state: TreeItemState | 'all'): GoalTreeFilter {
  if (state === 'all') return { ...filter, states: allStates(filter) ? [] : [...TREE_ITEM_STATES] }
  return {
    ...filter,
    states: TREE_ITEM_STATES.filter((s) => (s === state ? !filter.states.includes(s) : filter.states.includes(s))),
  }
}

export interface FilterBarOptions {
  filter: GoalTreeFilter
  hiddenCount: number
  /** The panel's choices not yet applied, or null when the panel is closed. */
  draft: GoalTreeFilter | null
  /** Saves a filter (a tag's menu, "Apply", "Show all"). */
  onChange: (filter: GoalTreeFilter) => void
  /** Opens the panel with this draft, changes the draft, or closes it (null). */
  onDraft: (draft: GoalTreeFilter | null) => void
}

export function renderFilterBar(root: HTMLElement, options: FilterBarOptions): void {
  const { filter, onChange } = options
  const bar = root.createDiv({ cls: 'goal-tree-filter' })

  // State: one tag per state shown, or one "All" / "None".
  const stateValues = allStates(filter)
    ? [{ state: 'all' as const, text: allLabel() }]
    : filter.states.length === 0
      ? [{ state: 'none' as const, text: t('goals.filter.noState', 'None') }]
      : filter.states.map((state) => ({ state, text: goalStatusLabel(state) }))
  for (const { state, text } of stateValues) {
    renderTag(bar, {
      part: 'states',
      value: state,
      text: tagText(statesPart(), text),
      active: state !== 'all',
      // Taking off the last state shows them all again, as "State: All".
      remove:
        state === 'all'
          ? undefined
          : () => {
              const rest = state === 'none' ? [] : filter.states.filter((s) => s !== state)
              onChange({ ...filter, states: rest.length > 0 ? rest : [...TREE_ITEM_STATES] })
            },
      items: [
        { title: allLabel(), checked: allStates(filter), pick: () => onChange(toggleState(filter, 'all')) },
        ...TREE_ITEM_STATES.map((s) => ({
          title: goalStatusLabel(s),
          checked: filter.states.includes(s),
          pick: () => onChange(toggleState(filter, s)),
        })),
      ],
    })
  }
  renderTag(bar, {
    part: 'due',
    value: filter.due,
    text: tagText(duePart(), dueLabel(filter.due)),
    active: filter.due !== 'all',
    remove: filter.due === 'all' ? undefined : () => onChange({ ...filter, due: 'all' }),
    items: DUE_ORDER.map((value) => ({
      title: dueLabel(value),
      checked: filter.due === value,
      pick: () => onChange({ ...filter, due: value }),
    })),
  })
  renderTag(bar, {
    part: 'kind',
    value: filter.kind,
    text: tagText(kindPart(), kindLabel(filter.kind)),
    active: filter.kind !== 'all',
    remove: filter.kind === 'all' ? undefined : () => onChange({ ...filter, kind: 'all' }),
    items: KIND_ORDER.map((value) => ({
      title: kindLabel(value),
      checked: filter.kind === value,
      pick: () => onChange({ ...filter, kind: value }),
    })),
  })

  const open = options.draft !== null
  const button = bar.createEl('button', {
    cls: `goal-tree-filter__button${open ? ' is-open' : ''}`,
    attr: { type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': String(open) },
  })
  setIcon(button.createSpan({ cls: 'goal-tree-filter__icon' }), 'filter')
  button.createSpan({ text: t('goals.filter.button', 'Filter') })
  button.addEventListener('click', (event) => {
    event.preventDefault()
    // Kept from the document, which closes the panel on a click elsewhere.
    event.stopPropagation()
    options.onDraft(open ? null : clone(filter))
  })

  if (options.hiddenCount > 0) {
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

  if (options.draft) renderPanel(bar, options.draft, options)
}

/**
 * "State: To do ▾ | ×": the tag opens a menu of its part's choices, the
 * chosen ones ticked, and a pick applies at once; × takes the condition off.
 */
function renderTag(
  bar: HTMLElement,
  options: {
    part: string
    value: string
    text: string
    active: boolean
    remove?: () => void
    items: { title: string; checked: boolean; pick: () => void }[]
  },
): void {
  const tag = bar.createDiv({
    cls: `goal-tree-filter__tag${options.active ? ' is-active' : ''}`,
    attr: { 'data-part': options.part, 'data-value': options.value },
  })
  const open = tag.createEl('button', {
    cls: 'goal-tree-filter__tag-open',
    attr: { type: 'button', 'aria-haspopup': 'menu' },
  })
  open.createSpan({ text: options.text })
  setIcon(open.createSpan({ cls: 'goal-tree-filter__caret' }), 'chevron-down')
  open.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    const menu = new Menu()
    for (const item of options.items) {
      menu.addItem((menuItem) => menuItem.setTitle(item.title).setChecked(item.checked).onClick(item.pick))
    }
    const rect = tag.getBoundingClientRect()
    menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 }, tag.doc)
  })
  const remove = options.remove
  if (!remove) return
  const label = t('goals.filter.remove', 'Remove {condition}', { condition: options.text })
  const close = tag.createEl('button', {
    cls: 'goal-tree-filter__tag-remove',
    attr: { type: 'button', 'aria-label': label },
  })
  setIcon(close, 'x')
  close.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    remove()
  })
}

/** The "Filter" panel: presets, then the three parts; nothing changes until "Apply". */
function renderPanel(bar: HTMLElement, draft: GoalTreeFilter, options: FilterBarOptions): void {
  const panel = bar.createDiv({ cls: 'goal-tree-filter__panel', attr: { role: 'dialog' } })
  // A click inside redraws the panel; it must not reach the document and close it.
  panel.addEventListener('click', (event) => event.stopPropagation())
  const set = (next: GoalTreeFilter): void => options.onDraft(next)

  const presets = section(panel, t('goals.filter.presetsHeading', 'Presets'), 'presets')
  const chosen = matchingPreset(draft)
  for (const preset of PRESET_ORDER) {
    const selected = preset === chosen
    const chip = presets.createEl('button', {
      cls: `goal-tree-filter__preset${selected ? ' is-selected' : ''}`,
      attr: { type: 'button', 'aria-pressed': String(selected), 'data-preset': preset },
      text: presetLabel(preset),
    })
    chip.addEventListener('click', (event) => {
      event.preventDefault()
      set(clone(GOAL_TREE_FILTER_PRESETS[preset]))
    })
  }

  const states = section(panel, statesPart(), 'states')
  checkbox(states, 'all', allLabel(), allStates(draft), () => set(toggleState(draft, 'all')))
  for (const state of TREE_ITEM_STATES) {
    checkbox(states, state, goalStatusLabel(state), draft.states.includes(state), () => set(toggleState(draft, state)))
  }

  const due = section(panel, duePart(), 'due')
  for (const value of DUE_ORDER) {
    checkbox(due, value, dueLabel(value), draft.due === value, () => set({ ...draft, due: value }), 'radio')
  }

  const kind = section(panel, kindPart(), 'kind')
  for (const value of KIND_ORDER) {
    checkbox(kind, value, kindLabel(value), draft.kind === value, () => set({ ...draft, kind: value }), 'radio')
  }

  const footer = panel.createDiv({ cls: 'goal-tree-filter__footer' })
  const reset = footer.createEl('button', {
    cls: 'goal-tree-filter__reset',
    attr: { type: 'button' },
  })
  setIcon(reset.createSpan({ cls: 'goal-tree-filter__icon' }), 'rotate-ccw')
  reset.createSpan({ text: t('goals.filter.reset', 'Back to the usual') })
  reset.disabled = sameFilter(draft, DEFAULT_GOAL_TREE_FILTER)
  reset.addEventListener('click', (event) => {
    event.preventDefault()
    set(clone(DEFAULT_GOAL_TREE_FILTER))
  })
  const apply = footer.createEl('button', {
    cls: 'mod-cta goal-tree-filter__apply',
    attr: { type: 'button' },
    text: t('goals.filter.apply', 'Apply'),
  })
  apply.addEventListener('click', (event) => {
    event.preventDefault()
    options.onChange(clone(draft))
    options.onDraft(null)
  })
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

function checkbox(
  parent: HTMLElement,
  value: string,
  label: string,
  checked: boolean,
  onToggle: () => void,
  type: 'checkbox' | 'radio' = 'checkbox',
): void {
  const row = parent.createEl('label', { cls: 'goal-tree-filter__option' })
  const input = row.createEl('input', { attr: { type, 'data-value': value } })
  input.checked = checked
  row.createSpan({ text: label })
  input.addEventListener('change', () => onToggle())
}

function clone(filter: GoalTreeFilter): GoalTreeFilter {
  return { ...filter, states: [...filter.states] }
}
