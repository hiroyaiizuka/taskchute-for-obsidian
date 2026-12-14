import { createScreenMenuButton } from '@/ui/navigation/screenMenu'
import type { TaskChutePluginLike } from '@/types'

jest.mock('@/features/goal/registerGoalCommands', () => ({
  openGoalScreen: jest.fn(async () => undefined),
  openGoalTree: jest.fn(async () => undefined),
}))

import { openGoalTree } from '@/features/goal/registerGoalCommands'

describe('the ☰ beside a screen heading', () => {
  const plugin = {
    app: { workspace: {} },
    settings: { goalFeatureEnabled: true, recipeFeatureEnabled: false },
  } as unknown as Pick<TaskChutePluginLike, 'app' | 'settings'>

  function screen(): { content: HTMLElement; head: HTMLElement } {
    const content = document.body.createDiv({ cls: 'view-content' })
    const head = content.createDiv({ cls: 'head' })
    return { content, head }
  }

  afterEach(() => {
    document.body.empty()
    jest.clearAllMocks()
  })

  test('its places are reached by Tab and taken with Enter or Space, and Escape closes it', () => {
    const { content, head } = screen()
    const button = createScreenMenuButton(head, plugin, 'goals')
    button.click()
    const items = Array.from(content.querySelectorAll<HTMLElement>('.taskchute-screen-menu__panel .navigation-nav-item'))
    expect(items.length).toBeGreaterThan(1)
    for (const item of items) expect(item.getAttribute('tabindex')).toBe('0')
    expect(document.activeElement).toBe(items[0])

    const tree = items.find((item) => item.textContent?.includes('🌳'))
    expect(tree).toBeDefined()
    tree?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(openGoalTree).toHaveBeenCalled()
    expect(content.querySelector('.taskchute-screen-menu__panel')).toBeNull()

    button.click()
    content.querySelector('.taskchute-screen-menu__panel')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(content.querySelector('.taskchute-screen-menu__panel')).toBeNull()
    expect(document.activeElement).toBe(button)
  })

  test('a heading drawn again takes the old ☰ panel and overlay away', () => {
    const { content, head } = screen()
    createScreenMenuButton(head, plugin, 'goals').click()
    expect(content.querySelectorAll('.taskchute-screen-menu__panel')).toHaveLength(1)
    head.empty()
    createScreenMenuButton(head, plugin, 'goals')
    expect(content.querySelectorAll('.taskchute-screen-menu__panel')).toHaveLength(0)
    expect(content.querySelectorAll('.navigation-overlay')).toHaveLength(0)
  })
})
