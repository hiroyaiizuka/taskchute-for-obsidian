/**
 * The name people see for a project: its `title`, else its note name,
 * without the configured title prefix ("Project - ").
 */
export function projectName(basename: string, frontmatter: Record<string, unknown> | undefined, prefix: string): string {
  const raw = frontmatter?.title
  const title = typeof raw === 'string' && raw.trim() ? raw.trim() : basename
  return prefix && title.startsWith(prefix) ? title.slice(prefix.length).trimStart() : title
}
