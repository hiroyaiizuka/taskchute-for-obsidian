import { renderTreeView, type TreeViewNode } from '@/ui/components/tree/TreeView'

const node = (id: string, children: TreeViewNode<string>[] = []): TreeViewNode<string> => ({ id, data: id, children })

const NODES = [node('launch', [node('students', [node('ads')]), node('materials')]), node('health')]

function rows(root: HTMLElement): string[] {
  return Array.from(root.querySelectorAll('.taskchute-tree__row')).map((row) => row.querySelector('.label')?.textContent ?? '')
}

function render(options: Partial<Parameters<typeof renderTreeView<string>>[1]> = {}) {
  const parent = document.createElement('div')
  return renderTreeView<string>(parent, {
    nodes: NODES,
    renderRow: (row, n) => row.createSpan({ cls: 'label', text: n.data }),
    ...options,
  })
}

describe('renderTreeView', () => {
  test('a fixed tree shows every node, nested, without toggles', () => {
    const root = render()
    expect(root.classList.contains('is-fixed')).toBe(true)
    expect(rows(root)).toEqual(['launch', 'students', 'ads', 'materials', 'health'])
    expect(root.querySelector('.taskchute-tree__toggle')).toBeNull()
    const ads = root.querySelector('[data-tree-id="ads"]')!
    expect(ads.parentElement?.closest('[data-tree-id="students"]')).not.toBeNull()
    expect(ads.classList.contains('is-leaf')).toBe(true)
    expect(root.querySelector('[data-tree-id="students"]')!.classList.contains('is-leaf')).toBe(false)
  })

  test('a folding tree opens only what isExpanded says, and the toggle reports the node', () => {
    const onToggle = jest.fn()
    const root = render({ isExpanded: (id) => id === 'launch', onToggle, toggleClass: 'my-toggle' })
    expect(rows(root)).toEqual(['launch', 'students', 'materials', 'health'])
    const toggles = root.querySelectorAll<HTMLElement>('.taskchute-tree__toggle.my-toggle')
    expect(Array.from(toggles).map((el) => el.dataset.icon)).toEqual(['chevron-down', 'chevron-right'])
    toggles[1].click()
    expect(onToggle).toHaveBeenCalledWith('students')
    // A node with no children gets a space where the toggle would be.
    expect(root.querySelector('[data-tree-id="health"] .taskchute-tree__spacer')).not.toBeNull()
  })

  test('callers add their own classes and attributes', () => {
    const root = render({
      itemClass: (n) => `item-${n.id}`,
      rowClass: () => 'my-row',
      itemAttrs: (n) => ({ 'data-goal-path': `Goals/${n.id}.md` }),
    })
    const item = root.querySelector('.item-ads')!
    expect(item.getAttribute('data-goal-path')).toBe('Goals/ads.md')
    expect(item.querySelector(':scope > .taskchute-tree__row.my-row')).not.toBeNull()
  })

  test('a node never appears inside itself', () => {
    const loopChildren: TreeViewNode<string>[] = []
    const loop: TreeViewNode<string> = { id: 'a', data: 'a', children: loopChildren }
    loopChildren.push({ id: 'b', data: 'b', children: [loop] })
    const parent = document.createElement('div')
    const root = renderTreeView<string>(parent, { nodes: [loop], renderRow: (row, n) => row.createSpan({ cls: 'label', text: n.data }) })
    expect(rows(root)).toEqual(['a', 'b'])
  })
})
