/**
 * Writes a task's project link the one way TaskChute does: `project:
 * "[[name]]"`, with the older `project_path` dropped. `null` removes both.
 * Call it inside processFrontMatter.
 */
export function applyProjectLink(frontmatter: Record<string, unknown>, projectName: string | null): void {
  if (projectName) frontmatter['project'] = `[[${projectName}]]`
  else delete frontmatter['project']
  delete frontmatter['project_path']
}
