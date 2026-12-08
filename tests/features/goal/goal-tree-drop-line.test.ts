import { GoalTreePointerDrag } from '@/features/goal/ui/GoalTreePointerDrag'

function rect(top: number, bottom: number): DOMRect {
  return { top, bottom, left: 0, right: 200, width: 200, height: bottom - top, x: 0, y: top, toJSON: () => ({}) } as DOMRect
}

describe('GoalTreePointerDrag: the drop line', () => {
  function setup(itemBottom: number) {
    const tree = document.body.createDiv({ cls: 'goal-tree-view__tree' })
    const item = tree.createDiv({ cls: 'taskchute-tree__item' })
    const row = item.createDiv({ cls: 'goal-tree__row--goal' })
    tree.getBoundingClientRect = () => rect(0, 300)
    item.getBoundingClientRect = () => rect(100, itemBottom)
    row.getBoundingClientRect = () => rect(100, 130)
    const line = document.body.createDiv({ cls: 'goal-tree__drop-line' })
    const drag = new GoalTreePointerDrag({ canDrop: () => true, onDrop: () => undefined })
    const session = { line, scroller: null, target: { row, path: 'Goals/A.md', position: 'after' } }
    ;(drag as unknown as { placeLine: (s: unknown) => void }).placeLine(session)
    return line
  }

  afterEach(() => {
    document.body.innerHTML = ''
  })

  test('shows where an open row\'s subtree ends inside the list', () => {
    expect(setup(250).hidden).toBe(false)
  })

  test('shows nothing when that edge is scrolled out of the list (over the terminal below)', () => {
    expect(setup(420).hidden).toBe(true)
  })
})
