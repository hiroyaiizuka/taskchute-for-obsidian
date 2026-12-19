/**
 * A write to a month's day state file was skipped because the plugin could not
 * read that file (an outside writer may be half way through it). Writing would
 * replace the other days with the empty month the plugin read.
 */
export class DayStateUnreadableError extends Error {
  constructor(readonly monthKey: string) {
    super(`Day state file for ${monthKey} is unreadable; write skipped`);
    this.name = 'DayStateUnreadableError';
  }
}
