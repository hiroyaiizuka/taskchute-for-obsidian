import { RecipeEditorForm } from '@/features/recipe/ui/RecipeEditorForm'
import { createAddRowButton, createRemoveRowButton } from '@/ui/components/rowButtons'

afterEach(() => document.body.replaceChildren())

describe('row buttons', () => {
  test('the add button is a plus icon and its words, and submits no form', () => {
    const button = createAddRowButton(document.body, 'Add step')
    expect(button.type).toBe('button')
    expect(button.querySelector('[data-icon="plus"]')).not.toBeNull()
    expect(button.textContent).toBe('Add step')
  })

  test('the remove button is an x icon with its words for a screen reader', () => {
    const button = createRemoveRowButton(document.body, 'Remove step')
    expect(button.type).toBe('button')
    expect(button.dataset.icon).toBe('x')
    expect(button.getAttribute('aria-label')).toBe('Remove step')
    expect(button.title).toBe('Remove step')
  })
})

describe('the recipe editor', () => {
  const mount = () => {
    const form = document.body.createEl('form')
    const editor = new RecipeEditorForm(form, { title: 'Weekly review', steps: ['Look back', 'Plan'], qualityChecks: ['On the calendar'] })
    return { form, editor }
  }

  test.each([
    ['steps', 'Add step', '.recipe-step-input'],
    ['quality', 'Add quality check', '.recipe-quality-check-input'],
  ])('adds an empty row to the %s and puts the cursor in it', (group, label, field) => {
    const { form } = mount()
    const add = form.querySelector<HTMLButtonElement>(`.recipe-${group}-group > .taskchute-add-row`)!
    expect(add.textContent).toBe(label)
    const before = form.querySelectorAll(field).length
    add.click()
    const inputs = form.querySelectorAll<HTMLInputElement>(field)
    expect(inputs).toHaveLength(before + 1)
    expect(document.activeElement).toBe(inputs[before])
    expect(inputs[before].value).toBe('')
  })

  test('removes the row whose × is pressed, and keeps one empty row', () => {
    const { form, editor } = mount()
    const remove = (group: string) => form.querySelector<HTMLButtonElement>(`.recipe-${group}-group .taskchute-remove-row`)!
    expect(remove('steps').getAttribute('aria-label')).toBe('Remove step')
    expect(remove('quality').getAttribute('aria-label')).toBe('Remove quality check')
    remove('steps').click()
    expect(editor.getValue().steps).toEqual(['Plan'])
    remove('steps').click()
    expect(editor.getValue().steps).toEqual([])
    expect(form.querySelectorAll('.recipe-step-input')).toHaveLength(1)
  })
})
