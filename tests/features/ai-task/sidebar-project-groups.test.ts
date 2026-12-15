import { groupSidebarRows } from '@/features/ai-task/ui/SidebarProjectGroups'

const labels = { noProject: 'No project', collapse: 'Collapse', expand: 'Expand' }

function row(list: HTMLElement, id: string): HTMLElement {
  const el = document.createElement('div')
  el.className = 'ai-run-pane__run'
  el.dataset.runId = id
  list.appendChild(el)
  return el
}

describe('groupSidebarRows (LEV-434)', () => {
  test('groups rows under their project, by name, with "No project" last', () => {
    const list = document.createElement('div')
    const a = row(list, 'a')
    const b = row(list, 'b')
    const c = row(list, 'c')
    groupSidebarRows(
      list,
      [
        { row: a },
        { row: b, projectPath: 'Projects/Site.md', projectName: 'Site' },
        { row: c, projectPath: 'Projects/App.md', projectName: 'App' },
      ],
      labels,
      new Set(),
      () => {},
    )
    const groups = Array.from(list.querySelectorAll<HTMLElement>(':scope > .ai-run-pane__group'))
    expect(groups.map((g) => g.dataset.project)).toEqual(['Projects/App.md', 'Projects/Site.md', ''])
    expect(groups[2]?.querySelector('.ai-run-pane__group-name')?.textContent).toBe('📁 No project')
    expect(groups[1]?.querySelector('.ai-run-pane__group-runs')?.contains(b)).toBe(true)
  })

  test('drops a group once its last AI is gone, and folds the folded ones', () => {
    const list = document.createElement('div')
    const a = row(list, 'a')
    const b = row(list, 'b')
    const runs = [
      { row: a, projectPath: 'P/x.md', projectName: 'x' },
      { row: b, projectPath: 'P/y.md', projectName: 'y' },
    ]
    groupSidebarRows(list, runs, labels, new Set(['P/x.md']), () => {})
    expect(list.querySelector('[data-project="P/x.md"]')?.classList.contains('is-collapsed')).toBe(true)
    b.remove()
    groupSidebarRows(list, runs.slice(0, 1), labels, new Set(), () => {})
    expect(list.querySelector('[data-project="P/y.md"]')).toBeNull()
    expect(list.querySelector('[data-project="P/x.md"]')?.classList.contains('is-collapsed')).toBe(false)
  })
})
