import { VIEW_EMOJI } from '@/ui/viewIcons'
import { isGoalFeatureEnabled } from '@/features/goal/GoalConfig'
import type { TaskChuteSettings } from '@/types'
import type { ScopedKey } from '@/i18n'
import type { NavigationSection } from './NavigationSectionController'

export interface NavigationItem {
  key: NavigationSection
  label: string
  icon: string
}

type Label = (key: ScopedKey<'taskChuteView'>, fallback: string) => string

/** The ☰ menu's places, in its order: shared by the today list's drawer and the other screens' ☰. */
export function navigationItems(
  settings: Pick<TaskChuteSettings, 'goalFeatureEnabled' | 'recipeFeatureEnabled'>,
  label: Label,
  /** Whether there are Bots to go to (hasBots). */
  withBots = false,
): NavigationItem[] {
  return [
    ...(withBots ? [{ key: 'bots' as const, label: label('navigation.bots', 'Bot'), icon: VIEW_EMOJI.bots }] : []),
    { key: 'routine', label: label('navigation.routine', 'Routine'), icon: '🔄' },
    { key: 'review', label: label('navigation.review', 'Review'), icon: '📋' },
    { key: 'log', label: label('navigation.log', 'Log'), icon: '📊' },
    // LEV-426: Goals, then Projects, then Recipes. LEV-507: the tree sits right under Goals.
    ...(isGoalFeatureEnabled(settings)
      ? [
          { key: 'goals' as const, label: label('navigation.goals', 'Goals'), icon: VIEW_EMOJI.goals },
          { key: 'tree' as const, label: label('navigation.tree', 'Tree'), icon: VIEW_EMOJI.tree },
        ]
      : []),
    { key: 'projects', label: label('navigation.projects', 'Projects'), icon: VIEW_EMOJI.projects },
    ...(settings.recipeFeatureEnabled === true
      ? [{ key: 'recipes' as const, label: label('navigation.recipes', 'Recipes'), icon: '🍽' }]
      : []),
    { key: 'settings', label: label('navigation.settings', 'Settings'), icon: '⚙️' },
  ]
}
