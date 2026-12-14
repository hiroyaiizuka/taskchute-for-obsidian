import type { App } from 'obsidian'
import { t } from '@/i18n'

/**
 * Whether `fileManager.trashFile` keeps a deleted note somewhere it can be
 * restored from. It follows Obsidian's "Deleted files" setting, and "Permanently
 * delete" (`trashOption: 'none'`) removes the note for good.
 */
export function trashIsRecoverable(app: Pick<App, 'vault'>): boolean {
  const vault = app.vault as unknown as { getConfig?: (key: string) => unknown }
  try {
    return vault.getConfig?.('trashOption') !== 'none'
  } catch {
    return true
  }
}

/**
 * What a delete dialog says about where the note goes: nothing while it goes
 * to a trash it can be restored from (飯塚さん 12/12: keep the dialog quiet),
 * a warning when Obsidian is set to delete for good.
 */
export function permanentDeleteWarning(app: Pick<App, 'vault'>): string | null {
  if (trashIsRecoverable(app)) return null
  return t(
    'goals.trashPermanent',
    "The note is deleted permanently and cannot be restored, as set in Obsidian's files and links settings.",
  )
}
