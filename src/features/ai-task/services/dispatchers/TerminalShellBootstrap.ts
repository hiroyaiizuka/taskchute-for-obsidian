import { CLI_EXIT_FILE_ENV, CLI_EXIT_MARKER } from '../cliExit'

export const TERMINAL_ARGV_BOOTSTRAP_MARKER =
  'TASKCHUTE_AI_ARGV_BOOTSTRAP_V1'
export const TERMINAL_ARGV_BOOTSTRAP_ARG_ZERO = 'taskchute-ai'

/**
 * Undoes the screen modes a CLI leaves on when it dies without cleaning up
 * (LEV-566). Sent after any exit code but 0; a CLI may also have cleaned up and
 * then failed, so on the normal screen it must leave the text and cursor alone.
 *
 * - CAN drops a control sequence that was cut off halfway.
 * - CSI s saves the cursor, so the restore in ?1049l does not move it on the
 *   normal screen; the full screen has a saved cursor of its own. (Not ESC 7:
 *   the log note would show the 7.)
 * - ?1049l is also what makes a reopened terminal forget Codex's modes
 *   (advanceCodexModes), and what ends a redraw still waiting for Codex. That
 *   one looks for this exact command (requestCodexRedraw), so send it alone.
 * - ?1003l ends every kind of mouse report.
 * - CSI ! p (soft reset) covers the rest without moving the cursor: colours,
 *   hidden cursor, scroll region, paste, focus, synchronized output, keys.
 */
export const TERMINAL_RESET = '\x18\x1b[s\x1b[?1003;1006l\x1b[?1049l\x1b[!p'

/**
 * Fixed POSIX bootstrap for shell-backed AI terminals.
 *
 * User-controlled argv is passed after the `-c` program as positional
 * parameters. It must never be concatenated into this program or written as
 * an initial terminal line: macOS canonical TTY input is limited to 1,024
 * bytes and would silently truncate a long/multibyte prompt.
 */
export const POSIX_TERMINAL_BOOTSTRAP = [
  `_taskchute_marker=${TERMINAL_ARGV_BOOTSTRAP_MARKER}`,
  '_taskchute_shell=$1',
  '_taskchute_resolved=$2',
  '_taskchute_command=$3',
  '_taskchute_fallback=$4',
  '_taskchute_prefix_count=$5',
  'shift 5',
  // A goal or project session's (LEV-607): kept here, out of the CLI's sight.
  `_taskchute_exit_file=\${${CLI_EXIT_FILE_ENV}-}`,
  `unset ${CLI_EXIT_FILE_ENV}`,
  '_taskchute_mode=',
  '_taskchute_candidate=',
  'if [ -n "$_taskchute_command" ]; then',
  '  _taskchute_candidate=$(command -v "$_taskchute_command" 2>/dev/null || :)',
  'fi',
  'if [ -n "$_taskchute_candidate" ] && [ -x "$_taskchute_candidate" ]; then',
  '  _taskchute_executable=$_taskchute_candidate',
  '  _taskchute_mode=command',
  'elif [ -x "$_taskchute_resolved" ]; then',
  '  _taskchute_executable=$_taskchute_resolved',
  '  _taskchute_mode=resolved',
  'else',
  '  _taskchute_candidate=',
  '  if [ -n "$_taskchute_fallback" ]; then',
  '    _taskchute_candidate=$(command -v "$_taskchute_fallback" 2>/dev/null || :)',
  '  fi',
  '  if [ -n "$_taskchute_candidate" ] && [ -x "$_taskchute_candidate" ]; then',
  '    _taskchute_executable=$_taskchute_candidate',
  '    _taskchute_mode=command',
  '  elif [ -e "$_taskchute_resolved" ]; then',
  '    printf "TaskChute AI CLI is not executable: %s\\n" "$_taskchute_resolved" >&2',
  '    exit 126',
  '  else',
  '    printf "TaskChute AI CLI was not found: %s\\n" "${_taskchute_command:-$_taskchute_resolved}" >&2',
  '    exit 127',
  '  fi',
  'fi',
  // The PTY can deliver Ctrl+C to both the CLI and this `-c` shell when job
  // control is unavailable. A caught trap is reset to the default disposition
  // for the external CLI, so the CLI still receives SIGINT while the parent
  // survives long enough to replace itself with the normal interactive shell.
  "trap ':' INT",
  '_taskchute_stty=$(stty -g 2>/dev/null)',
  'if [ "$_taskchute_mode" = resolved ]; then',
  '  "$_taskchute_executable" "$@"',
  'else',
  '  shift "$_taskchute_prefix_count"',
  '  "$_taskchute_executable" "$@"',
  'fi',
  '_taskchute_status=$?',
  'if [ "$_taskchute_status" -ne 0 ]; then',
  // The input settings stay raw too, which takes Ctrl+C from the programs the
  // shell starts. `stty -g` does not hold the window size.
  '  [ -n "$_taskchute_stty" ] && stty "$_taskchute_stty" 2>/dev/null',
  `  printf '${TERMINAL_RESET.replace('\x18', '\\030').replaceAll('\x1b', '\\033')}'`,
  // Its screen went away with the reset, so say it when a signal (128 + 1..64)
  // ended the CLI. Not for a closed terminal (129), Ctrl+C (130), or a CLI that
  // Ctrl+Z only suspended: 145-150 are the job control signals on macOS and Linux.
  '  if [ "$_taskchute_status" -gt 130 ] && [ "$_taskchute_status" -le 192 ] &&',
  '    { [ "$_taskchute_status" -lt 145 ] || [ "$_taskchute_status" -gt 150 ]; }; then',
  '    printf "TaskChute AI CLI ended unexpectedly (exit code %s)\\n" "$_taskchute_status" >&2',
  '  fi',
  'fi',
  // The session's AI ended, the terminal goes on as a shell: say when, and
  // leave the task's ids behind so a CLI started there later is not its run.
  // `>|` writes the file made for it even where the rc set noclobber.
  'if [ -n "$_taskchute_exit_file" ]; then',
  '  printf "%s %s\\n" "$_taskchute_status" "$(date +%s)" >| "$_taskchute_exit_file" 2>/dev/null',
  `  printf '${CLI_EXIT_MARKER.replace('\x1b', '\\033').replace('\x07', '\\007')}'`,
  '  unset TCO_TASK_ID TCO_RUN_ID',
  'fi',
  'trap - INT',
  // Keep the PTY alive after Claude/Codex exits. The replacement shell reads
  // the same login/interactive startup files and gives the user a normal
  // prompt in the existing terminal session.
  'exec "$_taskchute_shell" -i -l',
].join('\n')

/**
 * fish exposes every token after `-c PROGRAM` through `$argv` (there is no
 * POSIX-style `$0`). Let fish load the user's startup environment, then hand
 * the unchanged argv to the audited POSIX bootstrap.
 */
export const FISH_TERMINAL_BOOTSTRAP = [
  `set -l _taskchute_marker ${TERMINAL_ARGV_BOOTSTRAP_MARKER}`,
  `exec /bin/sh -c "$argv[1]" ${TERMINAL_ARGV_BOOTSTRAP_ARG_ZERO} $argv[2..-1]`,
].join('\n')

const LOGIN_SHELL_ARGS: readonly string[] = ['-i', '-l']
const POSIX_SHELL_NAMES = new Set([
  'ash',
  'bash',
  'dash',
  'ksh',
  'mksh',
  'sh',
  'zsh',
])

export interface TerminalShellLaunch {
  binaryPath: string
  args: string[]
}

function assertNoNul(value: string): void {
  if (value.includes('\0')) {
    throw new Error('Terminal launch tokens must not contain NUL bytes')
  }
}

function shellName(shellPath: string): string {
  const normalized = shellPath.replace(/\\/gu, '/')
  return normalized.slice(normalized.lastIndexOf('/') + 1).toLowerCase()
}

/**
 * Build an argv-only login-shell launch.
 *
 * The validated absolute executable may require `binaryArgsPrefix` (for
 * example `node` + a package entrypoint). A fresh login-shell command or the
 * fixed host fallback does not, so the bootstrap drops exactly that prefix
 * only for command-name launches.
 */
export function buildTerminalShellLaunch(
  shellPath: string,
  resolvedPath: string,
  binaryArgsPrefix: readonly string[],
  args: readonly string[],
  terminalCommand?: string,
  fallbackCommand?: string,
): TerminalShellLaunch {
  const dataTokens = [
    shellPath,
    resolvedPath,
    terminalCommand ?? '',
    fallbackCommand ?? '',
    ...binaryArgsPrefix,
    ...args,
  ]
  for (const token of dataTokens) assertNoNul(token)

  const name = shellName(shellPath)
  if (name === 'fish') {
    return {
      binaryPath: shellPath,
      args: [
        ...LOGIN_SHELL_ARGS,
        '-c',
        FISH_TERMINAL_BOOTSTRAP,
        POSIX_TERMINAL_BOOTSTRAP,
        shellPath,
        resolvedPath,
        terminalCommand ?? '',
        fallbackCommand ?? '',
        String(binaryArgsPrefix.length),
        ...binaryArgsPrefix,
        ...args,
      ],
    }
  }

  // Unknown shells may not understand POSIX syntax. Use /bin/sh for the fixed
  // bootstrap while still returning to the user's configured shell after the
  // CLI exits. PATH was already captured from that login shell by the gateway.
  const bootstrapShell = POSIX_SHELL_NAMES.has(name) ? shellPath : '/bin/sh'
  return {
    binaryPath: bootstrapShell,
    args: [
      ...LOGIN_SHELL_ARGS,
      '-c',
      POSIX_TERMINAL_BOOTSTRAP,
      TERMINAL_ARGV_BOOTSTRAP_ARG_ZERO,
      shellPath,
      resolvedPath,
      terminalCommand ?? '',
      fallbackCommand ?? '',
      String(binaryArgsPrefix.length),
      ...binaryArgsPrefix,
      ...args,
    ],
  }
}
