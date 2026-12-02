/**
 * Whether `error` says a path is not there (ENOENT). The delta inbox, for
 * one, does not exist until the first log is written, and since LEV-458 the
 * log folder itself is made only once the layout is ready: listing it before
 * that is expected, not worth a warning.
 */
export function isMissingPathError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const { code, message } = error as { code?: unknown; message?: unknown }
  if (code === 'ENOENT') return true
  return typeof message === 'string' && /ENOENT|no such file or directory/i.test(message)
}
