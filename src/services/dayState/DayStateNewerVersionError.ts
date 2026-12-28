import { DayStateUnreadableError } from './DayStateUnreadableError'

/**
 * A write to a month's day state file was skipped because a newer version of
 * the plugin wrote that file. Writing would drop what this version doesn't
 * know. Callers handle it as they do any other skipped write.
 */
export class DayStateNewerVersionError extends DayStateUnreadableError {
  constructor(monthKey: string) {
    super(monthKey)
    this.message = `Day state file for ${monthKey} was written by a newer version; write skipped`
    this.name = 'DayStateNewerVersionError'
  }
}
