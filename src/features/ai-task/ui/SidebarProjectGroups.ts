import { setIcon } from 'obsidian'

export interface SidebarGroupRun {
  row: HTMLElement
  projectPath?: string
  projectName?: string
}

export interface SidebarGroupLabels {
  noProject: string
  collapse: string
  expand: string
}

/**
 * LEV-434: the AI pane's left list as a tree — the rows of each project under
 * a foldable 📁 heading, and the AIs of no project under "No project" at the
 * bottom. The rows themselves are the pane's own (selection, close, keyboard
 * all stay as they were); this only moves them into their project's group.
 * Which groups are folded is kept by the caller (per device).
 */
export function groupSidebarRows(
  list: HTMLElement,
  runs: readonly SidebarGroupRun[],
  labels: SidebarGroupLabels,
  collapsed: ReadonlySet<string>,
  onToggle: (key: string) => void,
): void {
  const existing = new Map<string, HTMLElement>()
  list.querySelectorAll<HTMLElement>(':scope > .ai-run-pane__group').forEach((group) => {
    existing.set(group.dataset.project ?? '', group)
  })

  const names = new Map<string, string>()
  const byKey = new Map<string, HTMLElement[]>()
  for (const run of runs) {
    const key = run.projectPath ?? ''
    if (run.projectPath) names.set(key, run.projectName ?? run.projectPath)
    const rows = byKey.get(key) ?? []
    rows.push(run.row)
    byKey.set(key, rows)
  }

  const order = [...byKey.keys()].sort((a, b) => {
    if (a === '') return 1
    if (b === '') return -1
    return (names.get(a) ?? a).localeCompare(names.get(b) ?? b)
  })

  for (const key of order) {
    let group = existing.get(key)
    existing.delete(key)
    if (!group) group = createGroup(list, key, names.get(key) ?? labels.noProject, onToggle)
    const isCollapsed = collapsed.has(key)
    group.classList.toggle('is-collapsed', isCollapsed)
    const chevron = group.querySelector<HTMLElement>('.ai-run-pane__group-chevron')
    if (chevron) {
      setIcon(chevron, isCollapsed ? 'chevron-right' : 'chevron-down')
      chevron.setAttribute('aria-label', isCollapsed ? labels.expand : labels.collapse)
    }
    const body = group.querySelector<HTMLElement>('.ai-run-pane__group-runs')
    if (!body) continue
    for (const row of byKey.get(key) ?? []) {
      if (row.parentElement !== body) body.appendChild(row)
    }
    list.appendChild(group)
  }
  // Groups whose AIs are all gone go with them.
  for (const group of existing.values()) group.remove()
}

function createGroup(list: HTMLElement, key: string, name: string, onToggle: (key: string) => void): HTMLElement {
  const group = list.createDiv({ cls: 'ai-run-pane__group', attr: { 'data-project': key, role: 'presentation' } })
  const head = group.createDiv({ cls: 'ai-run-pane__group-head', attr: { 'data-testid': 'ai-run-pane-group-head' } })
  const chevron = head.createSpan({ cls: 'ai-run-pane__group-chevron clickable-icon', attr: { role: 'button', tabindex: '0' } })
  head.createSpan({ cls: 'ai-run-pane__group-name', text: `📁 ${name}` })
  group.createDiv({ cls: 'ai-run-pane__group-runs', attr: { role: 'presentation' } })
  const toggle = (event: Event) => {
    event.preventDefault()
    event.stopPropagation()
    onToggle(key)
  }
  head.addEventListener('click', toggle)
  chevron.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key === 'Enter' || event.key === ' ') toggle(event)
  })
  return group
}
