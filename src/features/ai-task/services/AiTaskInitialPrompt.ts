/**
 * The first prompt an AI task gets, assembled in one place (LEV-419):
 *
 *   1. the project's AI instructions (when the task's project has them)
 *   2. the task's own request (its Prompt section)
 *   3. the recipe's execution contract (when a recipe is attached)
 *
 * Later additions (the goal path, LEV-425; project memory, LEV-422) slot in
 * here too. The prompt is the same for Claude Code, Codex and Cursor. A task
 * without project instructions gets exactly the prompt it got before.
 */

/** Longest instructions text passed inline; the rest is left in the note. */
export const PROJECT_INSTRUCTIONS_LIMIT = 4000

export interface ProjectInstructionsForPrompt {
  projectName: string
  text: string
  /** Absolute path of the instructions note, named when the text is cut. */
  notePath?: string
}

export function buildProjectInstructionsBlock(
  instructions: ProjectInstructionsForPrompt,
): string | null {
  const text = instructions.text.trim()
  if (!text) return null
  const chars = Array.from(text)
  const truncated = chars.length > PROJECT_INSTRUCTIONS_LIMIT
  const shown = truncated ? chars.slice(0, PROJECT_INSTRUCTIONS_LIMIT).join('') : text
  const lines = [
    '# Project instructions',
    '',
    `Standing instructions for the project "${instructions.projectName}". Follow them throughout this task.`,
    '',
    shown,
  ]
  if (truncated) {
    lines.push(
      '',
      instructions.notePath
        ? `[The instructions were cut at ${PROJECT_INSTRUCTIONS_LIMIT} characters. Read the rest in: ${instructions.notePath}]`
        : `[The instructions were cut at ${PROJECT_INSTRUCTIONS_LIMIT} characters.]`,
    )
  }
  return lines.join('\n')
}

/**
 * `taskPrompt` is the task request with the execution contract already
 * appended (buildRecipeDelegationPrompt).
 */
export function composeAiTaskInitialPrompt(input: {
  projectInstructions: ProjectInstructionsForPrompt | null
  taskPrompt: string
}): string {
  const block = input.projectInstructions
    ? buildProjectInstructionsBlock(input.projectInstructions)
    : null
  if (!block) return input.taskPrompt
  return input.taskPrompt.length > 0 ? `${block}\n\n---\n\n${input.taskPrompt}` : block
}
