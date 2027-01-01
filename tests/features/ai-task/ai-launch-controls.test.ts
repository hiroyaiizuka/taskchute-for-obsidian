import type { App } from 'obsidian'
import { createAiLaunchControls } from '@/features/ai-task/ui/AiLaunchControls'

function makeApp(): App {
  return {
    loadLocalStorage: jest.fn(() => null),
    saveLocalStorage: jest.fn(),
  } as unknown as App
}

afterEach(() => {
  document.body.replaceChildren()
})

describe('createAiLaunchControls', () => {
  test('filters selectable agents to allowedHosts while respecting disabled settings', () => {
    const controls = createAiLaunchControls({
      app: makeApp(),
      doc: document,
      settings: {
        aiTaskEnabledHosts: ['codex', 'cursor', 'antigravity'],
        aiTaskDefaultHost: 'antigravity',
      },
      allowedHosts: ['claude', 'codex'],
    })

    const container = document.body.createDiv()
    container.append(
      controls.agentField,
      controls.modelField,
      controls.reasoningModeField,
      controls.reasoningBudgetField,
      controls.execModeField,
    )

    const cards = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.ai-task-agent-card'),
    )
    expect(cards.map((card) => card.dataset.aiHost)).toEqual(['codex'])
    expect(controls.visibleHosts).toEqual(['codex'])
    expect(controls.getHost()).toBe('codex')
    expect(controls.getExecModeId()).toBe('auto')
    expect(controls.getArgs()).toEqual(['--approve-for-me'])
    controls.destroy()
  })

  test('preserves a disabled host when editing an existing item within allowedHosts', () => {
    const controls = createAiLaunchControls({
      app: makeApp(),
      doc: document,
      settings: {
        aiTaskEnabledHosts: ['claude', 'antigravity'],
        aiTaskDefaultHost: 'claude',
      },
      allowedHosts: ['claude', 'codex'],
      initialValue: {
        host: 'codex',
        args: [
          '--dangerously-bypass-approvals-and-sandbox',
          '--model=gpt-5.6-sol',
          '--config',
          'model_reasoning_effort="high"',
        ],
      },
    })

    const container = document.body.createDiv()
    container.append(
      controls.agentField,
      controls.modelField,
      controls.reasoningModeField,
      controls.reasoningBudgetField,
      controls.execModeField,
    )

    const cards = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.ai-task-agent-card'),
    )
    expect(cards.map((card) => card.dataset.aiHost)).toEqual(['claude', 'codex'])
    expect(controls.getHost()).toBe('codex')
    expect(controls.getExecModeId()).toBe('skip-permissions')
    expect(controls.getModelId()).toBe('gpt-5.6-sol')
    expect(controls.getReasoningMode()).toBe('specified')
    expect(controls.getReasoningBudget()).toBe('high')
    expect(controls.getArgs()).toEqual([
      '--dangerously-bypass-approvals-and-sandbox',
      '--model=gpt-5.6-sol',
      '--config',
      'model_reasoning_effort="high"',
    ])
    controls.destroy()
  })

  test('notifies onChange when switching host or execution mode', () => {
    const onChange = jest.fn()
    const controls = createAiLaunchControls({
      app: makeApp(),
      doc: document,
      settings: {},
      allowedHosts: ['claude', 'codex'],
      onChange,
    })

    const container = document.body.createDiv()
    container.append(
      controls.agentField,
      controls.modelField,
      controls.reasoningModeField,
      controls.reasoningBudgetField,
      controls.execModeField,
    )

    expect(controls.getHost()).toBe('claude')
    container
      .querySelector<HTMLButtonElement>('.ai-task-agent-card[data-ai-host="codex"]')!
      .click()
    expect(controls.getHost()).toBe('codex')
    expect(onChange).toHaveBeenCalledTimes(1)

    const execSelect = container.querySelector<HTMLSelectElement>('.ai-task-exec-mode')!
    execSelect.value = 'manual'
    execSelect.dispatchEvent(new Event('change'))
    expect(controls.getExecModeId()).toBe('manual')
    expect(controls.getArgs()).toEqual([])
    expect(onChange).toHaveBeenCalledTimes(2)

    const grid = container.querySelector<HTMLElement>('.ai-task-agent-grid')!
    expect(grid.getAttribute('role')).toBe('group')
    expect(
      container.querySelector(`#${grid.getAttribute('aria-labelledby')}`)?.textContent,
    ).toBe('Main agent')
    expect(
      container.querySelector(`#${execSelect.getAttribute('aria-labelledby')}`)?.textContent,
    ).toContain('Execution mode')
    const reasoningMode = container.querySelector<HTMLSelectElement>('.ai-task-reasoning-mode')!
    expect(
      container.querySelector(`#${reasoningMode.getAttribute('aria-labelledby')}`)?.textContent,
    ).toContain('Reasoning mode')
    const reasoningBudget = container.querySelector<HTMLSelectElement>('.ai-task-reasoning-budget')!
    expect(
      container.querySelector(`#${reasoningBudget.getAttribute('aria-labelledby')}`)?.textContent,
    ).toContain('Reasoning budget')
    controls.destroy()
  })
})
