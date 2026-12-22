/**
 * The frontmatter key that marks a goal or project session's task note
 * (LEV-607). Its prompt is only the session's name, so starting it as an
 * ordinary AI task would run the name without the session's instructions;
 * ▶ and ☑️ on its row reopen its conversation instead.
 */
export const AI_TASK_SESSION_KEY = 'ai_task_session'

/** Whether the note is a goal or project session's task. */
export function isSessionTaskNote(frontmatter: Record<string, unknown> | null | undefined): boolean {
  return frontmatter?.[AI_TASK_SESSION_KEY] === true
}
