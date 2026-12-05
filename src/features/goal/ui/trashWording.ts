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

/** The line a delete dialog shows about where the note goes. */
export function trashEffectText(app: Pick<App, 'vault'>, recoverable: string): string {
  if (trashIsRecoverable(app)) return recoverable
  return t(
    'goals.trashPermanent',
    "The note is deleted permanently and cannot be restored, as set in Obsidian's files and links settings.",
  )
}
