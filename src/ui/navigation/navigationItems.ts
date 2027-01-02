import { VIEW_EMOJI } from '@/ui/viewIcons'
import { isGoalFeatureEnabled } from '@/features/goal/GoalConfig'
import { isIssueFeatureEnabled } from '@/features/issue/IssueConfig'
import type { TaskChuteSettings } from '@/types'
import type { ScopedKey } from '@/i18n'
import type { NavigationSection } from './NavigationSectionController'

export interface NavigationItem {
  key: NavigationSection
  label: string
  icon: string
  /** Set apart from the places above it. */
  apart?: true
}

type Label = (key: ScopedKey<'taskChuteView'>, fallback: string) => string

/**
 * The ☰ menu's places, in its order: shared by the today list's drawer and the
 * other screens' ☰. The Bots and the tree are reached from the top right (screenButtons).
 */
export function navigationItems(
  settings: Pick<TaskChuteSettings, 'goalFeatureEnabled' | 'issueFeatureEnabled' | 'recipeFeatureEnabled'>,
  label: Label,
): NavigationItem[] {
  return [
    { key: 'today', label: label('navigation.today', 'Today'), icon: VIEW_EMOJI.today },
    { key: 'routine', label: label('navigation.routine', 'Routine'), icon: '🔄' },
    { key: 'review', label: label('navigation.review', 'Review'), icon: '📋' },
    { key: 'log', label: label('navigation.log', 'Log'), icon: '📊' },
    // LEV-426: Goals, then Projects, then Recipes.
    ...(isGoalFeatureEnabled(settings)
      ? [{ key: 'goals' as const, label: label('navigation.goals', 'Goals'), icon: VIEW_EMOJI.goals }]
      : []),
    ...(isIssueFeatureEnabled(settings)
      ? [{ key: 'issues' as const, label: label('navigation.issues', 'Issues'), icon: VIEW_EMOJI.issues }]
      : []),
    { key: 'projects', label: label('navigation.projects', 'Projects'), icon: VIEW_EMOJI.projects },
    ...(settings.recipeFeatureEnabled === true
      ? [{ key: 'recipes' as const, label: label('navigation.recipes', 'Recipes'), icon: '🍽' }]
      : []),
    { key: 'settings', label: label('navigation.settings', 'Settings'), icon: '⚙️', apart: true },
  ]
}
