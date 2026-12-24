import { GoalTreeView } from '@/features/goal/ui/GoalTreeView'
import { GoalsView } from '@/features/goal/ui/GoalsView'
import { t, type TranslationKey } from '@/i18n'
import type { TaskChutePluginLike } from '@/types'
import { setObsidianLanguage } from '@tests/utils/locale'

afterEach(() => setObsidianLanguage('en'))

describe('the words on the buttons that add or create', () => {
  test.each<[TranslationKey, string, string]>([
    ['taskActions.add', 'アクションを追加', 'Add action'],
    ['recipes.manager.addStep', '手順を追加', 'Add step'],
    ['recipes.manager.addQualityCheck', '品質基準を追加', 'Add quality check'],
    ['projectBoard.newProject', 'プロジェクトを追加', 'Add project'],
    ['recipes.manager.createButton', 'レシピを作成', 'Create recipe'],
    ['projectBoard.create', 'プロジェクトを作成', 'Create project'],
  ])('%s', (key, japanese, english) => {
    setObsidianLanguage('ja')
    expect(t(key)).toBe(japanese)
    setObsidianLanguage('en')
    expect(t(key)).toBe(english)
  })

  test('the goals screen says ゴールを作成, and the tree keeps ゴールを作る', () => {
    setObsidianLanguage('ja')
    const plugin = { settings: {} } as unknown as TaskChutePluginLike
    const words = (view: { prototype: unknown }, cls: string) => {
      const root = document.body.createDiv()
      const { renderHeader } = view.prototype as { renderHeader: (root: HTMLElement, canCreate: boolean) => void }
      renderHeader.call({ plugin, showingDetail: false, stopBotButton: () => undefined, stopScreenButtons: () => undefined }, root, true)
      return root.querySelector(cls)?.textContent
    }
    expect(words(GoalsView, '.goals-view__create')).toBe('ゴールを作成')
    expect(words(GoalTreeView, '.goal-tree-view__create')).toBe('ゴールを作る')
  })
})
