import type { App } from 'obsidian'
import { applyTaskActionsToFrontmatter } from '@/features/task-actions/TaskActionsConfig'
import { createTaskActionsFields } from '@/features/task-actions/ui/TaskActionsFields'

function createApp(): App {
  return {
    vault: { getAbstractFileByPath: () => null },
    metadataCache: { getFileCache: () => null },
  } as unknown as App
}

function mount(frontmatter?: Record<string, unknown>) {
  const parent = document.createElement('div')
  document.body.appendChild(parent)
  const fields = createTaskActionsFields({
    parent,
    app: createApp(),
    frontmatter,
    aiAvailability: { available: false, reason: 'unlicensed' },
    startWithEmptyRow: true,
  })
  return { parent, fields }
}

describe('TaskActionsFields', () => {
  afterEach(() => {
    document.body.replaceChildren()
  })

  test('opens on one empty URL row and focuses it', () => {
    const { parent, fields } = mount()
    expect(parent.querySelectorAll('.task-actions-row')).toHaveLength(1)
    fields.focus()
    expect(document.activeElement).toBe(parent.querySelector('.task-actions-url'))
  })

  test('starts from the saved actions instead of an empty row', () => {
    const { parent } = mount({ task_actions: [{ type: 'open_url', url: 'https://a.example' }] })
    const inputs = parent.querySelectorAll<HTMLInputElement>('.task-actions-url')
    expect(inputs).toHaveLength(1)
    expect(inputs[0].value).toBe('https://a.example')
  })

  test('ignores empty rows when saving', () => {
    const { fields } = mount()
    expect(fields.validate()).toBeNull()
    expect(fields.getValue()).toEqual([])
  })

  test('marks a URL that cannot be opened red, and clears it once edited', () => {
    const { parent, fields } = mount()
    const input = parent.querySelector<HTMLInputElement>('.task-actions-url')!
    input.value = 'zoom.us/j/1'
    input.dispatchEvent(new Event('input'))
    expect(fields.validate()).not.toBeNull()
    const marked = parent.querySelector<HTMLInputElement>('.task-actions-url')!
    expect(marked.classList.contains('is-invalid')).toBe(true)
    marked.value = 'https://zoom.us/j/1'
    marked.dispatchEvent(new Event('input'))
    expect(marked.classList.contains('is-invalid')).toBe(false)
    expect(fields.validate()).toBeNull()
    expect(fields.getValue()).toEqual([
      { type: 'open_url', url: 'https://zoom.us/j/1', openIn: 'obsidian' },
    ])
  })

  test('keeps where a URL opens, and lets it be changed', () => {
    const { parent, fields } = mount({
      task_actions: [{ type: 'open_url', url: 'https://zoom.us/j/1', open_in: 'browser' }],
    })
    const select = parent.querySelector<HTMLSelectElement>('.task-actions-open-in')!
    expect(select.value).toBe('browser')
    expect(fields.getValue()).toEqual([
      { type: 'open_url', url: 'https://zoom.us/j/1', openIn: 'browser' },
    ])
    select.value = 'obsidian'
    select.dispatchEvent(new Event('change'))
    expect(fields.getValue()).toEqual([
      { type: 'open_url', url: 'https://zoom.us/j/1', openIn: 'obsidian' },
    ])
  })

  test('offers the split to the right between the two, and keeps it once saved', () => {
    const { parent, fields } = mount({ task_actions: [{ type: 'open_url', url: 'https://a.example' }] })
    const select = parent.querySelector<HTMLSelectElement>('.task-actions-open-in')!
    expect(Array.from(select.options, (option) => option.text)).toEqual([
      'Open in Obsidian',
      'Open in Obsidian (split right)',
      'Open in default browser',
    ])
    select.selectedIndex = 1
    select.dispatchEvent(new Event('change'))
    const frontmatter: Record<string, unknown> = {}
    applyTaskActionsToFrontmatter(frontmatter, fields.getValue())
    expect(frontmatter).toEqual({
      task_actions: [{ type: 'open_url', url: 'https://a.example', open_in: 'right' }],
    })
    const reopened = mount(frontmatter).parent.querySelector<HTMLSelectElement>('.task-actions-open-in')!
    expect(reopened.selectedOptions[0].text).toBe('Open in Obsidian (split right)')
  })

  test('adds an empty URL row at the bottom and puts the cursor in it', () => {
    const { parent, fields } = mount({ task_actions: [{ type: 'open_url', url: 'https://a.example' }] })
    const add = parent.querySelector<HTMLButtonElement>('.taskchute-add-row')!
    expect(add.textContent).toBe('Add action')
    add.click()
    const inputs = parent.querySelectorAll<HTMLInputElement>('.task-actions-url')
    expect(Array.from(inputs).map((input) => input.value)).toEqual(['https://a.example', ''])
    expect(document.activeElement).toBe(inputs[1])
    expect(fields.getValue()).toHaveLength(1)
  })

  test('removes only the row whose × is pressed, down to none', () => {
    const { parent, fields } = mount({
      task_actions: ['a', 'b'].map((name) => ({ type: 'open_url', url: `https://${name}.example` })),
    })
    const remove = () => parent.querySelector<HTMLButtonElement>('.task-actions-row > .taskchute-remove-row')!
    expect(remove().getAttribute('aria-label')).toBe('Remove')
    remove().click()
    expect(fields.getValue()).toEqual([{ type: 'open_url', url: 'https://b.example', openIn: 'obsidian' }])
    remove().click()
    expect(fields.getValue()).toEqual([])
    expect(parent.querySelector('.task-actions-empty')).not.toBeNull()
  })

  test('shows no upgrade notice when AI tasks are unavailable', () => {
    const { parent } = mount()
    expect(parent.textContent).not.toContain('Pro')
  })
})
