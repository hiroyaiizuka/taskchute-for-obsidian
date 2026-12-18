import type { AiRunRecord } from '../types'

/**
 * How a goal or project session's terminal tells the plugin that its AI CLI
 * ended while the terminal goes on as a shell (LEV-607). The bootstrap (the
 * ConPTY host on Windows) writes the CLI's exit code and the time into a file
 * the plugin made, then prints CLI_EXIT_MARKER. The marker only says "look
 * now"; the file is what counts, and it is still there after a reload.
 */

/** Names the file for the bootstrap. Read and cleared before the CLI starts, so the CLI never sees it. */
export const CLI_EXIT_FILE_ENV = 'TASKCHUTE_AI_CLI_EXIT_FILE'

/**
 * The AiRunRecord key holding when the CLI ended: epoch ms inside the plugin
 * (and in the run state it saves). Outside it (tco), ai-status gives the same
 * time under this key as an ISO 8601 UTC string.
 */
export const CLI_ENDED_AT = 'cliEndedAt' satisfies keyof AiRunRecord

/** An OSC the terminal does not draw. */
export const CLI_EXIT_MARKER = '\x1b]6973;taskchute-cli-exit\x07'

/** The file's name in the OS temp folder. */
export function cliExitFileName(runId: string): string {
  return `taskchute-${runId}.cli-exit`
}

export const CLI_EXIT_FILE_NAME_PATTERN = /^taskchute-[A-Za-z0-9_-]+\.cli-exit$/

export interface CliExit {
  exitCode: number
  endedAt: number
}

/** What the file says: "<exit code> <epoch seconds>". Null while the CLI runs (empty) or for anything else. */
export function parseCliExit(text: string): CliExit | null {
  const match = /^(\d{1,10}) (\d{1,12})\s*$/.exec(text)
  if (!match) return null
  return { exitCode: Number(match[1]), endedAt: Number(match[2]) * 1000 }
}
