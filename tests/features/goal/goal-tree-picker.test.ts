import { GoalTreePicker, type GoalTreePickerItem } from '@/features/goal/ui/GoalTreePicker'

const GOALS: GoalTreePickerItem[] = [
  { path: 'Goals/Launch.md', name: 'Launch the course', parentPath: null },
  { path: 'Goals/Students.md', name: 'Get students', parentPath: 'Goals/Launch.md' },
  { path: 'Goals/Ads.md', name: 'Run ads', parentPath: 'Goals/Students.md' },
  { path: 'Goals/Health.md', name: 'Stay healthy', parentPath: null },
]

function mount(value: string | null, goals = GOALS) {
  const parent = document.createElement('div')
  document.body.appendChild(parent)
  const onChange = jest.fn()
  const picker = new GoalTreePicker(parent, { goals, value, noneLabel: 'No goal', onChange })
  const names = () =>
    Array.from(parent.querySelectorAll('.goal-tree-picker__option')).map((el) => el.textContent?.replace('✓', '').trim())
  const option = (name: string) =>
    Array.from(parent.querySelectorAll<HTMLElement>('.goal-tree-picker__option')).find((el) =>
      el.querySelector('.goal-tree-picker__name')?.textContent === name,
    )!
  const search = (text: string) => {
    const input = parent.querySelector<HTMLInputElement>('.goal-tree-picker__search')!
    input.value = text
    input.dispatchEvent(new Event('input'))
  }
  return { parent, picker, onChange, names, option, search }
}

describe('GoalTreePicker', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  test('without a search, shows the top goals folded', () => {
    const { names } = mount(null)
    expect(names()).toEqual(['No goal', 'Launch the course', 'Stay healthy'])
  })

  test('opens the way to the chosen goal, and says which one is chosen', () => {
    const { names, parent, picker } = mount('Goals/Ads.md')
    expect(names()).toEqual(['No goal', 'Launch the course', 'Get students', 'Run ads', 'Stay healthy'])
    expect(parent.querySelector('.goal-tree-picker__option.is-selected')?.textContent).toContain('Run ads')
    expect(parent.querySelector('.goal-tree-picker__current-value')?.textContent).toBe(
      'Launch the course › Get students › Run ads',
    )
    expect(picker.getValue()).toBe('Goals/Ads.md')
  })

  test('the toggle opens and folds a goal', () => {
    const { names, parent } = mount(null)
    parent.querySelector<HTMLElement>('.goal-tree-picker__toggle')!.click()
    expect(names()).toEqual(['No goal', 'Launch the course', 'Get students', 'Stay healthy'])
    parent.querySelector<HTMLElement>('.goal-tree-picker__toggle')!.click()
    expect(names()).toEqual(['No goal', 'Launch the course', 'Stay healthy'])
  })

  test('with a search, lists the matching goals with the goals above them', () => {
    const { names, search, parent } = mount(null)
    search('ads')
    expect(names()).toEqual(['Launch the course › Get students ›Run ads'])
    search('nothing like this')
    expect(names()).toEqual([])
    expect(parent.querySelector('.goal-tree-picker__empty')).not.toBeNull()
  })

  test('choosing from the results opens its place in the tree once the search is cleared', () => {
    const { option, search, picker, onChange, names } = mount(null)
    search('ads')
    option('Run ads').click()
    expect(picker.getValue()).toBe('Goals/Ads.md')
    expect(onChange).toHaveBeenCalledWith('Goals/Ads.md')
    search('')
    expect(names()).toContain('Run ads')
  })

  test('Escape clears the search when there is text in it, and only then', () => {
    const { parent, search, names, picker } = mount(null)
    const input = parent.querySelector<HTMLInputElement>('.goal-tree-picker__search')!
    input.focus()
    expect(picker.clearSearchOnEscape()).toBe(false)
    search('ads')
    expect(picker.clearSearchOnEscape()).toBe(true)
    expect(input.value).toBe('')
    expect(names()).toEqual(['No goal', 'Launch the course', 'Stay healthy'])
  })

  test('"No goal" clears the choice', () => {
    const { option, picker } = mount('Goals/Health.md')
    option('No goal').click()
    expect(picker.getValue()).toBeNull()
  })

  test('a loop written by hand still shows its goals', () => {
    const loop: GoalTreePickerItem[] = [
      { path: 'Goals/A.md', name: 'A', parentPath: 'Goals/B.md' },
      { path: 'Goals/B.md', name: 'B', parentPath: 'Goals/A.md' },
    ]
    const { names, parent } = mount(null, loop)
    expect(names()).toEqual(['No goal', 'A'])
    parent.querySelector<HTMLElement>('.goal-tree-picker__toggle')!.click()
    expect(names()).toEqual(['No goal', 'A', 'B'])
  })
})
