import { t, type ScopedTranslator } from '@/i18n'
import type { ConfirmModalOptions } from '@/ui/modals/ConfirmModal'

export interface SkipPermissionsConfirmInput {
  name: string
  tv?: ScopedTranslator<'taskChuteView'>
  cancelText?: string
}

/**
 * Confirmation dialog options asked before allowing skip-permissions on this
 * device, shared between starting an AI task and saving a Bot schedule.
 */
export function skipPermissionsConfirmOptions(
  input: SkipPermissionsConfirmInput,
): ConfirmModalOptions {
  const tv: ScopedTranslator<'taskChuteView'> =
    input.tv ?? ((key, fallback, vars) => t(`taskChuteView.${key}`, fallback, vars))
  return {
    title: tv(
      'aiTask.skipPermissions.title',
      'Run "{name}" with skip permissions?',
      { name: input.name },
    ),
    message: tv(
      'aiTask.skipPermissions.message',
      'This task is set to skip permissions: the AI runs anything without asking.',
    ),
    description: tv(
      'aiTask.skipPermissions.description',
      'Allowing it turns skip permissions on for every AI task on this device, including ones that start automatically. It is kept on this device only (not synced); turn it off any time in the AI task settings.',
    ),
    confirmText: tv('aiTask.skipPermissions.allow', 'Allow on this device'),
    cancelText:
      input.cancelText ??
      tv('aiTask.skipPermissions.useAuto', 'Run in auto mode this time'),
    destructive: true,
  }
}
