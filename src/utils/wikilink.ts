/**
 * The link path a frontmatter value points at: `[[path]]`, `[[path|alias]]`,
 * `[[path#heading]]` or a bare `path`. Null for anything else, including an
 * empty link — a frontmatter value written by hand can be any shape.
 */
export function readWikilinkPath(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  const inner = /^\[\[(.*)\]\]$/.exec(trimmed)?.[1] ?? trimmed
  const linkpath = inner.split('|')[0].split('#')[0].trim()
  return linkpath.length > 0 ? linkpath : null
}
