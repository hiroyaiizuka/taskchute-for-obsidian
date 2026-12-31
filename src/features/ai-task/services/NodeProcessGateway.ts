/**
 * AI Task - Node process gateway
 *
 * THE ONLY Node.js boundary of the AI Task feature (and of src/). Every other
 * module depends on the ProcessGateway interface so tests and future runtimes
 * can substitute fakes. Node access is desktop-only, guarded upstream by
 * `Platform?.isDesktop`, and uses a require-based dynamic lookup; the src
 * build has no Node type definitions, so minimal ambient declarations below
 * describe just the surface this file touches.
 */

import {
  MAX_WORKSPACE_FILE_BYTES,
  WorkspaceFileVersionConflictError,
  type WorkspaceFileDocument,
  type WorkspaceFileVersion,
  WorkspaceDirectoryListing,
  WorkspaceEntry,
  WorkspaceFileGateway,
} from './WorkspaceFileService'
import { Platform } from 'obsidian'

import { stableTimeoutSource } from '@/utils/stableTimer'
import { RUN_ID_ENV, TASK_ID_ENV } from './AiRunEnv'
import { parseDescendantSnapshot } from './process/parseDescendantSnapshot'
import { CLI_EXIT_FILE_NAME_PATTERN, cliExitFileName } from './cliExit'
import { isPtyPlatformSupported } from './ptyPlatform'
import { encodeConPtyInputFrame } from './windows/ConPtyControlFrames'
import {
  buildConPtyHostEnv,
  CONPTY_HOST_POWERSHELL_ARGS,
  CONPTY_PROBE_INPUT,
  CONPTY_PROBE_OK_MARKER,
  getWindowsPowerShellPath,
  MIN_CONPTY_WINDOWS_BUILD,
  parseWindowsBuildNumber,
} from './windows/ConPtyHostSource'
import { buildWindowsCommandLine } from './windows/WindowsCommandLine'
import { resolveWindowsInteractiveShell, WINDOWS_SHELL_ARGS } from './windows/WindowsInteractiveShell'

// Ambient declarations for the Electron renderer runtime (no @types/node in
// the src build). These shadow nothing at runtime; they only inform tsc.
declare function require(moduleId: string): unknown

/** Every Node builtin below is reachable only from the desktop runtime. */
const DESKTOP_ONLY_GATEWAY = 'The AI task gateway is desktop only.'

declare const process: {
  env: Record<string, string | undefined>
  execPath?: string
  platform?: string
  kill?(pid: number, signal?: string | number): boolean
  on?(event: 'exit', listener: () => void): void
  removeListener?(event: 'exit', listener: () => void): void
}

/** Signals the AI Task feature is allowed to send */
export type NodeKillSignal = 'SIGTERM' | 'SIGKILL' | 'SIGINT'

/**
 * stdin wiring for a spawned child: 'ignore' (default) hands it /dev/null so
 * headless CLIs never wait on input; 'pipe' keeps a parent-held pipe open and
 * exposes writeStdin on the handle (terminal sessions).
 */
export type StdinMode = 'pipe' | 'ignore'

export interface SpawnProcessRequest {
  command: string
  args: string[]
  cwd?: string
  env?: Record<string, string | undefined>
  stdinMode?: StdinMode
  /** Open stdio 3 and expose writeControl (the ConPTY host's input channel). */
  controlPipe?: boolean
}

export interface ProcessLaunchError {
  /** Node/libuv or Windows error code, e.g. ENOENT, EACCES, EPERM. */
  code?: string
  message: string
}

export interface SpawnedProcessHandle {
  pid?: number
  onStdout(callback: (text: string) => void): void
  onStderr(callback: (text: string) => void): void
  onExit(callback: (code: number | null, signal: string | null) => void): void
  /** Emitted only when the requested process could not be launched. */
  onLaunchError?(callback: (error: ProcessLaunchError) => void): void
  kill(signal: NodeKillSignal): void
  /**
   * Write utf8 data to the child's stdin. Present ONLY when the process was
   * spawned with stdinMode 'pipe'; a safe no-op once the child has exited.
   */
  writeStdin?(data: string): void
  /** Present ONLY with controlPipe; a safe no-op once the child has exited. */
  writeControl?(data: Uint8Array): void
}

export interface ExecCaptureResult {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
}

/** Inputs for wrapping a binary in a platform PTY (`script`) invocation */
export interface PtyCommandRequest {
  binaryPath: string
  args: string[]
  rows: number
  cols: number
  /** File the PTY session transcript is recorded to */
  transcriptPath: string
  /**
   * Windows: once the CLI exits, PowerShell takes over the same terminal
   * (the POSIX bootstrap does this with `exec "$SHELL" -i -l`).
   */
  thenShell?: boolean
}

/** A spawnable command + argv produced by buildPtyCommand */
export interface PtyCommand {
  command: string
  args: string[]
  /** Wrapper env layered over the session env. */
  env?: Record<string, string>
}

/** `script`: keys on stdin. `conpty`: keys and resizes as frames on stdio 3. */
export type PtyTransport = 'script' | 'conpty'

/** Includes PowerShell's Add-Type compile. */
export const CONPTY_PROBE_TIMEOUT_MS = 30_000

/** Thrown by buildPtyCommand on platforms without a `script` PTY wrapper */
export class TerminalUnsupportedError extends Error {
  readonly platform: string

  constructor(platform: string) {
    super(`Terminal mode is not supported on ${platform}`)
    this.name = 'TerminalUnsupportedError'
    this.platform = platform
  }
}

/**
 * Marker the PTY wrapper prints to STDERR (followed by the child's exit
 * code) just before it force-kills its own process group. Needed because:
 * (1) `script` refuses a socketpair stdin (Node's 'pipe' stdio) with
 * "tcgetattr: Operation not supported on socket", so a `cat |` stage (`dd |`
 * on Linux) interposes a REAL pipe; (2) it never sees EOF while the plugin holds
 * stdin open, so after `script` exits the wrapper must `kill -9 0` to reap
 * the pipeline - which destroys the shell's exit status; the sentinel
 * carries the child's real code out on the (wrapper-only) stderr channel.
 * Verified on-device: macOS `script -q -F` + this wrapper propagates exit
 * codes, records the transcript, and survives SIGTERM group stops.
 */
export const TERMINAL_EXIT_SENTINEL = '__TASKCHUTE_AI_EXIT__'

/** What carries keystrokes into `script` on Linux; see buildPtyCommand. */
export const LINUX_STDIN_PUMP = 'dd bs=65536'

/**
 * Upper bound on the transcript bytes readAndDeleteFile loads into memory.
 * TUI redraws can grow a PTY transcript to hundreds of MB; only the tail is
 * ever useful (the log note is capped further downstream), so an oversized
 * file is read from the end instead of being slurped into the renderer heap.
 */
export const MAX_TRANSCRIPT_READ_BYTES = 8 * 1024 * 1024

/**
 * Runs the CLI in the background, so HUP/TERM can take its whole group down,
 * and waits for it. Its stdin goes through fd 7: a non-interactive dash
 * (/bin/sh on Debian and Ubuntu, where `script` runs its command on Linux,
 * and a possible /bin/sh on macOS) gives a background job /dev/null before
 * applying its redirections, so `<&0` alone hands the CLI /dev/null and
 * nothing typed ever reaches it (LEV-388).
 */
export const PTY_SUPERVISOR =
  'trap "trap - HUP TERM; kill -9 0" HUP TERM; ' +
  'exec 7<&0; "$0" "$@" <&7 7<&- & child=$!; exec 7<&-; wait "$child"'

/**
 * A shell starts what it runs with `&` with SIGINT ignored, and bash hands that
 * on: Ctrl+C stopped nothing in a bash terminal (LEV-579). bash and dash cannot
 * undo it themselves, so a program that can does, and becomes the shell.
 */
const MACOS_DEFAULT_SIGINT = `/bin/zsh -fc 'trap - INT; exec "$0" "$@"'`
/** Empty where env cannot do it (coreutils before 8.31, busybox). */
const LINUX_DEFAULT_SIGINT =
  '_taskchute_sigint="/usr/bin/env --default-signal=INT"; ' +
  '$_taskchute_sigint true 2>/dev/null || _taskchute_sigint='

/** Names makeTempFilePath tries before giving up on taken ones */
const MAX_TEMP_FILE_ATTEMPTS = 8

/** Line prepended when readAndDeleteFile keeps only the transcript tail */
export const TRANSCRIPT_TRUNCATED_MARKER =
  '[transcript truncated: earlier output was dropped]'

export interface ProcessGateway {
  spawnProcess(request: SpawnProcessRequest): SpawnedProcessHandle
  execCapture(
    command: string,
    args: string[],
    timeoutMs: number,
    envPatch?: Readonly<Record<string, string | undefined>>,
  ): Promise<ExecCaptureResult>
  getBaseEnv(): Record<string, string | undefined>
  getShellPath(): string
  /**
   * Capture the user's login-shell PATH once (cached; never rejects) so
   * getBaseEnv can merge it in. GUI-launched Obsidian on macOS inherits a
   * minimal PATH (/usr/bin:/bin:...), which would make `env node` shebangs
   * and in-run agent tools (git, npm, rg) unresolvable in child processes.
   */
  primeLoginShellPath(): Promise<void>
  /**
   * Capture the login-shell PATH again. Concurrent refreshes are coalesced;
   * a failed capture preserves the last successful value.
   */
  refreshLoginShellPath?(): Promise<void>
  /** On Windows, false until ensurePtyCapability() has proven ConPTY. */
  isPtySupported(): boolean
  /** Runs the Windows ConPTY probe once; a no-op elsewhere. Never rejects. */
  ensurePtyCapability?(): Promise<void>
  getPtyUnavailableReason?(): string | undefined
  /** Absent means `script`. */
  getPtyTransport?(): PtyTransport
  getWindowsBuildNumber?(): number | null
  /**
   * Wrap a binary invocation so the child gets a real TTY (interactive TUIs
   * render and accept input): `script` on macOS/Linux, the ConPTY host on
   * Windows. Throws a typed TerminalUnsupportedError where no wrapper exists.
   */
  buildPtyCommand(request: PtyCommandRequest): PtyCommand
  /** Best-effort resize of a live `script` PTY; false while its tty is unavailable */
  resizePty(transcriptPath: string, cols: number, rows: number): boolean
  /** The tty device of a live `script` PTY, or null while it is unavailable */
  readPtyTtyPath?(transcriptPath: string): Promise<string | null>
  /** Unique path in the OS temp directory, created empty and owner-only */
  makeTempFilePath(prefix: string): string
  /** Read a temp file as utf8 and delete it (best-effort delete) */
  readAndDeleteFile(path: string): Promise<string>
  /** Where a session's bootstrap writes its CLI's end (LEV-607): the OS temp folder */
  cliExitFilePath?(runId: string): string
  /** Makes that file empty and owner-only; false when it cannot be made safely */
  createCliExitFile?(path: string): boolean
  /** What that file says now: empty while the CLI runs */
  readCliExitFile?(path: string): Promise<string>
  /** Removes that file (best-effort) */
  deleteCliExitFile?(path: string): Promise<void>
}

// --- Minimal structural types for the Node modules this file touches -------

interface NodeReadableLike {
  on(event: 'data', listener: (chunk: unknown) => void): void
  setEncoding(encoding: string): void
}

interface NodeWritableLike {
  write(data: string | Uint8Array): boolean
  on(event: 'error', listener: (error: unknown) => void): void
}

interface NodeChildProcessLike {
  pid?: number
  stdin: NodeWritableLike | null
  stdout: NodeReadableLike | null
  stderr: NodeReadableLike | null
  stdio?: ReadonlyArray<unknown>
  on(event: 'close', listener: (code: number | null, signal: string | null) => void): void
  on(event: 'exit', listener: (code: number | null, signal: string | null) => void): void
  on(event: 'error', listener: (error: unknown) => void): void
  kill(signal?: string): boolean
}

interface ChildProcessModuleLike {
  spawn(
    command: string,
    args: string[],
    options: {
      cwd?: string
      env?: Record<string, string | undefined>
      detached?: boolean
      windowsHide?: boolean
      stdio?: Array<'ignore' | 'pipe'>
    },
  ): NodeChildProcessLike
  execFileSync?(
    command: string,
    args: string[],
    options: {
      encoding: 'utf8'
      maxBuffer?: number
      windowsHide?: boolean
    },
  ): string
  execFile?(
    command: string,
    args: string[],
    options: { encoding: 'utf8'; maxBuffer?: number; windowsHide?: boolean; timeout?: number },
    callback: (error: unknown, stdout: string) => void,
  ): { stdin: { end(): void } | null }
}

interface OsModuleLike {
  tmpdir(): string
  release(): string
  homedir(): string
}

interface FsModuleLike {
  accessSync(path: string): void
  readFileSync(path: string, encoding: 'utf8'): string
  writeFileSync(path: string, data: string, options: { mode: number; flag: 'wx' }): void
  promises: {
    readFile(path: string): Promise<Uint8Array>
    readFile(path: string, encoding: string): Promise<string>
    readdir(
      path: string,
      options: { withFileTypes: true },
    ): Promise<NodeDirectoryEntryLike[]>
    realpath(path: string): Promise<string>
    stat(path: string): Promise<NodeStatsLike>
    lstat(path: string): Promise<NodeStatsLike>
    open(path: string, flags: 'r' | 'r+'): Promise<NodeFileHandleLike>
    unlink(path: string): Promise<void>
  }
}

interface NodeFileHandleLike {
  stat(): Promise<NodeStatsLike>
  read(
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number,
  ): Promise<{ bytesRead: number }>
  writeFile(data: Uint8Array): Promise<void>
  truncate(length: number): Promise<void>
  close(): Promise<void>
}

interface NodeDirectoryEntryLike {
  name: string
  isDirectory(): boolean
  isFile(): boolean
}

interface NodeStatsLike {
  mtimeMs: number
  size: number
  isDirectory(): boolean
  isFile(): boolean
}

interface PathModuleLike {
  sep: string
  isAbsolute(path: string): boolean
  join(...paths: string[]): string
  relative(from: string, to: string): string
  resolve(...paths: string[]): string
}

interface TextCodecModuleLike {
  TextDecoder: typeof TextDecoder
  TextEncoder: typeof TextEncoder
}

function loadChildProcessModule(): ChildProcessModuleLike {
  if (!Platform.isDesktop) {
    throw new Error(DESKTOP_ONLY_GATEWAY)
  }
  // eslint-disable-next-line import/no-nodejs-modules -- guarded by Platform.isDesktop above; the CLI runs as a spawned child process
  return require('child_process') as ChildProcessModuleLike
}

function loadOsModule(): OsModuleLike {
  if (!Platform.isDesktop) {
    throw new Error(DESKTOP_ONLY_GATEWAY)
  }
  // eslint-disable-next-line import/no-nodejs-modules -- guarded by Platform.isDesktop above; the working directory falls back to the OS home dir
  return require('os') as OsModuleLike
}

function loadFsModule(): FsModuleLike {
  if (!Platform.isDesktop) {
    throw new Error(DESKTOP_ONLY_GATEWAY)
  }
  // eslint-disable-next-line import/no-nodejs-modules -- guarded by Platform.isDesktop above; the gateway reads and writes real files
  return require('fs') as FsModuleLike
}

function loadPathModule(): PathModuleLike {
  if (!Platform.isDesktop) {
    throw new Error(DESKTOP_ONLY_GATEWAY)
  }
  // eslint-disable-next-line import/no-nodejs-modules -- guarded by Platform.isDesktop above; vault-relative paths are joined with Node path
  return require('path') as PathModuleLike
}

interface SqliteModuleLike {
  DatabaseSync: new (path: string, options?: { readOnly?: boolean }) => {
    prepare(sql: string): { all(...params: string[]): Array<Record<string, unknown>> }
    close(): void
  }
}

/** Node's built-in SQLite reader, or null on a runtime that does not have it. */
function loadSqliteModule(): SqliteModuleLike | null {
  if (!Platform.isDesktop) return null
  try {
    // eslint-disable-next-line import/no-nodejs-modules -- guarded by Platform.isDesktop above; reads an agent CLI's own session database, read-only
    const loaded = require('node:sqlite') as Partial<SqliteModuleLike>
    return typeof loaded.DatabaseSync === 'function' ? (loaded as SqliteModuleLike) : null
  } catch {
    return null
  }
}

const SQLITE_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/u

function loadTextCodecModule(): TextCodecModuleLike {
  if (!Platform.isDesktop) {
    throw new Error(DESKTOP_ONLY_GATEWAY)
  }
  // Jest's jsdom runtime lacks the browser globals. Electron supplies them,
  // while Node's equivalent strict codecs keep the gateway deterministic in
  // tests and any older renderer runtime.
  // eslint-disable-next-line import/no-nodejs-modules -- guarded by Platform.isDesktop above; Node's strict text codecs decode PTY chunks (see above)
  return require('util') as TextCodecModuleLike
}

function decodeChunk(chunk: unknown): string {
  if (typeof chunk === 'string') return chunk
  if (
    chunk !== null &&
    typeof chunk === 'object' &&
    typeof (chunk as { toString?: unknown }).toString === 'function'
  ) {
    return (chunk as { toString(encoding: string): string }).toString('utf8')
  }
  return String(chunk)
}

function getControlStream(child: NodeChildProcessLike | null): NodeWritableLike | null {
  const stream = child?.stdio?.[3]
  if (stream === null || typeof stream !== 'object') return null
  const candidate = stream as Partial<NodeWritableLike>
  return typeof candidate.write === 'function' && typeof candidate.on === 'function'
    ? (stream as NodeWritableLike)
    : null
}

function toProcessLaunchError(error: unknown): ProcessLaunchError {
  const code =
    error !== null &&
    typeof error === 'object' &&
    typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : undefined
  return {
    ...(code === undefined ? {} : { code }),
    message: describeSpawnError(error),
  }
}

export interface ProcessIdentitySnapshot {
  pid: number
  /** OS process start token, used to reject PID reuse. */
  birthToken?: string
}

type DescendantProcessSnapshot = number | ProcessIdentitySnapshot

function normalizeProcessIdentity(
  value: DescendantProcessSnapshot,
): ProcessIdentitySnapshot | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? { pid: value } : null
  }
  if (!Number.isSafeInteger(value.pid) || value.pid < 1) return null
  return {
    pid: value.pid,
    ...(typeof value.birthToken === 'string' && value.birthToken.length > 0
      ? { birthToken: value.birthToken }
      : {}),
  }
}

/** PowerShell, for it alone tells when a Windows process started. */
function windowsBirthTokenCommand(pid: number): { command: string; args: string[] } {
  const systemRoot =
    process.env['SystemRoot'] ??
    process.env['SYSTEMROOT'] ??
    'C:\\Windows'
  return {
    command:
      `${systemRoot.replace(/[\\/]+$/u, '')}` +
      '\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    args: [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `(Get-Process -Id ${String(pid)} -ErrorAction Stop)` +
        ".StartTime.ToUniversalTime().ToString('o')",
    ],
  }
}

const WINDOWS_BIRTH_TOKEN_TIMEOUT_MS = 30_000

/** PowerShell takes about half a second to start, so a launch does not wait for it. */
function requestWindowsProcessBirthToken(pid: number): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      const childProcess = loadChildProcessModule()
      if (childProcess.execFile === undefined) return resolve(null)
      const { command, args } = windowsBirthTokenCommand(pid)
      // Some versions of PowerShell wait for the end of an open stdin.
      childProcess.execFile(
        command,
        args,
        { encoding: 'utf8', maxBuffer: 4096, windowsHide: true, timeout: WINDOWS_BIRTH_TOKEN_TIMEOUT_MS },
        (error, stdout) => resolve(error ? null : stdout.trim() || null),
      ).stdin?.end()
    } catch {
      resolve(null)
    }
  })
}

function readOsProcessBirthToken(pid: number): string | null {
  if (!Number.isSafeInteger(pid) || pid < 1) return null
  try {
    const childProcess = loadChildProcessModule()
    if (childProcess.execFileSync === undefined) return null
    if (process.platform === 'win32') {
      const { command, args } = windowsBirthTokenCommand(pid)
      const value = childProcess.execFileSync(
        command,
        args,
        {
          encoding: 'utf8',
          maxBuffer: 4096,
          windowsHide: true,
        },
      ).trim()
      return value.length > 0 ? value : null
    }
    if (process.platform !== 'darwin' && process.platform !== 'linux') {
      return null
    }
    const value = childProcess.execFileSync(
      '/bin/ps',
      ['-p', String(pid), '-o', 'lstart='],
      { encoding: 'utf8' },
    ).trim()
    return value.length > 0 ? value : null
  } catch {
    return null
  }
}

/** Snapshot descendants before stopping the wrapper can reparent them. */
function collectDescendantPids(rootPid: number): ProcessIdentitySnapshot[] {
  if (process.platform !== 'darwin' && process.platform !== 'linux') return []
  try {
    const childProcess = loadChildProcessModule()
    if (childProcess.execFileSync === undefined) return []
    const output = childProcess.execFileSync(
      '/bin/ps',
      ['-axo', 'pid=,ppid=,lstart='],
      { encoding: 'utf8' },
    )
    return parseDescendantSnapshot(output, rootPid)
  } catch {
    // Best effort: the inner PTY supervisor still covers the normal group.
    return []
  }
}

/**
 * Sentinel prefixed to the `echo` output so the PATH line can be recovered
 * from noisy login-shell stdout (nvm banners in .zprofile, .zlogout output).
 */
const LOGIN_SHELL_PATH_MARKER = '__TASKCHUTE_AI_PATH__'

export const LOGIN_SHELL_PATH_TIMEOUT_MS = 10_000

/**
 * Prefer an interactive login shell so version managers configured from
 * `.zshrc` / `.bashrc` (mise, nvm, nodenv, etc.) participate even when
 * Obsidian was launched by the OS with a minimal PATH. Some shells do not
 * support the interactive form, so callers retry the traditional login-only
 * form as a compatibility fallback.
 */
export const POSIX_INTERACTIVE_LOGIN_SHELL_FLAG = '-lic'
export const POSIX_LOGIN_SHELL_FLAG = '-lc'

/** Login-shell entries first, then any process entries not already present */
function mergePathLists(
  loginShellPath: string,
  processPath: string | undefined,
  delimiter: string,
  caseInsensitive: boolean,
): string {
  const merged: string[] = []
  const seen = new Set<string>()
  const append = (entry: string): void => {
    const key = caseInsensitive ? entry.toLowerCase() : entry
    if (entry.length === 0 || seen.has(key)) return
    seen.add(key)
    merged.push(entry)
  }
  for (const entry of loginShellPath.split(delimiter)) append(entry)
  for (const entry of (processPath ?? '').split(delimiter)) append(entry)
  return merged.join(delimiter)
}

function getEnvValueCaseInsensitive(
  env: Record<string, string | undefined>,
  name: string,
): string | undefined {
  const key = Object.keys(env).find((candidate) => candidate.toLowerCase() === name.toLowerCase())
  return key === undefined ? undefined : env[key]
}

function joinWindowsPath(root: string | undefined, ...parts: string[]): string {
  const trimmedRoot = root?.trim().replace(/[\\/]+$/u, '')
  if (trimmedRoot === undefined || !/^(?:[A-Za-z]:[\\/]|\\\\)/u.test(trimmedRoot)) {
    return ''
  }
  return [trimmedRoot, ...parts.map((part) => part.replace(/^[\\/]+|[\\/]+$/gu, ''))]
    .join('\\')
}

/** GUI-launched Windows apps often miss version-manager/global npm paths. */
function getWindowsPathAdditions(env: Record<string, string | undefined>): string[] {
  const userProfile = getEnvValueCaseInsensitive(env, 'USERPROFILE')
  const localAppData = getEnvValueCaseInsensitive(env, 'LOCALAPPDATA')
  const appData = getEnvValueCaseInsensitive(env, 'APPDATA')
  const programFiles = getEnvValueCaseInsensitive(env, 'ProgramFiles') ?? 'C:\\Program Files'
  const programFilesX86 =
    getEnvValueCaseInsensitive(env, 'ProgramFiles(x86)') ?? 'C:\\Program Files (x86)'
  const candidates = [
    getEnvValueCaseInsensitive(env, 'NVM_SYMLINK')?.trim() ?? '',
    getEnvValueCaseInsensitive(env, 'FNM_MULTISHELL_PATH')?.trim() ?? '',
    getEnvValueCaseInsensitive(env, 'FNM_DIR')?.trim() ?? '',
    getEnvValueCaseInsensitive(env, 'npm_config_prefix')?.trim() ?? '',
    joinWindowsPath(userProfile, '.local', 'bin'),
    joinWindowsPath(userProfile, '.volta', 'bin'),
    joinWindowsPath(userProfile, 'scoop', 'shims'),
    joinWindowsPath(localAppData, 'pnpm'),
    joinWindowsPath(localAppData, 'Programs', 'nodejs'),
    joinWindowsPath(appData, 'npm'),
    joinWindowsPath(programFiles, 'nodejs'),
    joinWindowsPath(programFilesX86, 'nodejs'),
    joinWindowsPath(getEnvValueCaseInsensitive(env, 'ChocolateyInstall'), 'bin'),
  ]
  return mergePathLists(candidates.join(';'), undefined, ';', true)
    .split(';')
    .filter((candidate) => /^(?:[A-Za-z]:[\\/]|\\\\)/u.test(candidate))
}

function extractMarkedPathLine(stdout: string): string | undefined {
  const markedLine = stdout
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.startsWith(LOGIN_SHELL_PATH_MARKER))
  if (markedLine === undefined) return undefined
  const value = markedLine.slice(LOGIN_SHELL_PATH_MARKER.length).trim()
  return value.length > 0 ? value : undefined
}

/** POSIX single-quote escaping: ' becomes '\'' inside a quoted region */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/** Positive integer terminal dimension, or the fallback when invalid */
function sanitizeDimension(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback
  const floored = Math.floor(value)
  if (floored < 1) return fallback
  return Math.min(floored, 999)
}

/** Valid live resize dimension, kept within the same limit as initial stty. */
function normalizeResizeDimension(value: number): number | null {
  if (!Number.isFinite(value)) return null
  const floored = Math.floor(value)
  if (floored < 1) return null
  return Math.min(floored, 999)
}

function getTtySidecarPath(transcriptPath: string): string {
  return `${transcriptPath}.tty`
}

/** The pid of the shell whose controlling terminal the tty in the sidecar is. */
function getTtyOwnerPath(transcriptPath: string): string {
  return `${getTtySidecarPath(transcriptPath)}.pid`
}

/** What runs in a ConPTY session's foreground, written by the host (ForegroundWatcher). */
function getForegroundSidecarPath(transcriptPath: string): string {
  return `${transcriptPath}.fg`
}

function isTtyDevicePath(path: string): boolean {
  return path.startsWith('/dev/') && !path.includes('\0') && !/[\r\n]/.test(path)
}

/**
 * The tty device a live `script` PTY wrote to `<transcript>.tty`, or null
 * while it is unavailable: the sidecar is written from inside `script`, so it
 * is missing for a moment after spawn.
 */
function readTtySidecar(transcriptPath: string): string | null {
  try {
    const ttyPath = loadFsModule().readFileSync(getTtySidecarPath(transcriptPath), 'utf8').trim()
    return isTtyDevicePath(ttyPath) ? ttyPath : null
  } catch {
    return null
  }
}

/** Whether the terminal ended: its tty name may belong to another one by now. */
function isTtyOwnerGone(transcriptPath: string): boolean {
  let pid: number
  try {
    pid = Number(loadFsModule().readFileSync(getTtyOwnerPath(transcriptPath), 'utf8'))
  } catch {
    return false
  }
  if (!(pid > 1)) return false
  try {
    process.kill?.(pid, 0)
    return false
  } catch {
    return true
  }
}

/**
 * Read only the trailing MAX_TRANSCRIPT_READ_BYTES of an oversized PTY
 * transcript. The read may start inside a multibyte UTF-8 character, so
 * leading continuation bytes are dropped to land on a character boundary
 * (losing that one torn character of terminal noise).
 */
async function readTranscriptTail(path: string, fileSize: number): Promise<string> {
  const handle = await loadFsModule().promises.open(path, 'r')
  try {
    const buffer = new Uint8Array(MAX_TRANSCRIPT_READ_BYTES)
    const { bytesRead } = await handle.read(
      buffer,
      0,
      MAX_TRANSCRIPT_READ_BYTES,
      fileSize - MAX_TRANSCRIPT_READ_BYTES,
    )
    let start = 0
    while (start < bytesRead && (buffer[start] & 0xc0) === 0x80) {
      start += 1
    }
    const Decoder =
      typeof TextDecoder === 'function'
        ? TextDecoder
        : loadTextCodecModule().TextDecoder
    const tail = new Decoder('utf-8').decode(buffer.subarray(start, bytesRead))
    return `${TRANSCRIPT_TRUNCATED_MARKER}\n${tail}`
  } finally {
    await handle.close()
  }
}

/** Whether `path` is a CLI exit file createCliExitFile hands out: directly in the OS temp directory. */
function isCliExitFilePath(path: string): boolean {
  const tempDir = loadOsModule().tmpdir().replace(/[\\/]+$/, '')
  if (!path.startsWith(`${tempDir}/`)) return false
  return CLI_EXIT_FILE_NAME_PATTERN.test(path.slice(tempDir.length + 1))
}

/**
 * Whether `path` is one makeTempFilePath hands out: directly in the OS temp
 * directory, a sanitized prefix, the unique suffix and .log. A transcript
 * path also comes back from the terminal broker, another process reached
 * over a local socket; no file outside this shape is read or deleted on its
 * word (LEV-387).
 */
function isGatewayTempFilePath(path: string): boolean {
  const tempDir = loadOsModule().tmpdir().replace(/[\\/]+$/, '')
  if (!path.startsWith(`${tempDir}/`)) return false
  return /^[A-Za-z0-9._-]+-[0-9a-z]+-[0-9]+-[0-9a-z]{0,6}\.log$/.test(
    path.slice(tempDir.length + 1),
  )
}

/** Temp-file-name-safe prefix (path separators and shell metachars removed) */
function sanitizeTempPrefix(prefix: string): string {
  const cleaned = prefix.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
  return cleaned.length > 0 ? cleaned : 'taskchute-ai'
}

function describeSpawnError(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message
  if (
    error !== null &&
    typeof error === 'object' &&
    typeof (error as { message?: unknown }).message === 'string'
  ) {
    return (error as { message: string }).message
  }
  return 'Process error'
}

export function buildWindowsTaskkillArgs(pid: number, force: boolean): string[] {
  if (!Number.isSafeInteger(pid) || pid < 1) return []
  return force
    ? ['/PID', String(pid), '/T', '/F']
    : ['/PID', String(pid), '/T']
}

type WindowsTreeTerminator = (
  pid: number,
  force: boolean,
  onFailure: () => void,
) => boolean

type WindowsTreeSyncTerminator = (pid: number) => boolean

function terminateWindowsProcessTree(
  pid: number,
  force: boolean,
  onFailure: () => void,
): boolean {
  const args = buildWindowsTaskkillArgs(pid, force)
  if (args.length === 0) return false
  try {
    const systemRoot = process.env['SystemRoot'] ?? process.env['SYSTEMROOT'] ?? 'C:\\Windows'
    const command = `${systemRoot.replace(/[\\/]+$/u, '')}\\System32\\taskkill.exe`
    const child = loadChildProcessModule().spawn(command, args, {
      detached: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    // taskkill output is diagnostic only; drain it and prevent a missing
    // executable from becoming an unhandled renderer error.
    child.stdout?.on('data', () => undefined)
    child.stderr?.on('data', () => undefined)
    let failureReported = false
    const reportFailure = (): void => {
      if (failureReported) return
      failureReported = true
      onFailure()
    }
    child.on('error', reportFailure)
    child.on('close', (code) => {
      if (code !== 0) reportFailure()
    })
    return true
  } catch {
    return false
  }
}

function terminateWindowsProcessTreeSync(pid: number): boolean {
  const args = buildWindowsTaskkillArgs(pid, true)
  if (args.length === 0) return false
  const childProcess = loadChildProcessModule()
  if (typeof childProcess.execFileSync !== 'function') return false
  try {
    const systemRoot =
      process.env['SystemRoot'] ??
      process.env['SYSTEMROOT'] ??
      'C:\\Windows'
    const command =
      `${systemRoot.replace(/[\\/]+$/u, '')}\\System32\\taskkill.exe`
    childProcess.execFileSync(command, args, { encoding: 'utf8' })
    return true
  } catch {
    return false
  }
}

const WORKSPACE_EXCLUDED_NAMES: ReadonlySet<string> = new Set([
  '.git',
  'node_modules',
])

function isPathInside(
  pathModule: PathModuleLike,
  rootPath: string,
  targetPath: string,
): boolean {
  const relative = pathModule.relative(rootPath, targetPath)
  return (
    relative === '' ||
    (relative !== '..' &&
      !relative.startsWith(`..${pathModule.sep}`) &&
      !pathModule.isAbsolute(relative))
  )
}

function assertWorkspacePath(path: string, label: string): void {
  if (path.includes('\0')) throw new Error(`${label} must not contain NUL`)
  if (path.trim().length === 0) throw new Error(`${label} must not be empty`)
}

function workspaceBoundaryError(path: string): Error {
  return new Error(`Path is outside the workspace root: ${path}`)
}

interface ValidatedWorkspaceFile {
  realRoot: string
  realTarget: string
  stats: NodeStatsLike
}

async function validateWorkspaceFile(
  rootPath: string,
  filePath: string,
): Promise<ValidatedWorkspaceFile> {
  assertWorkspacePath(rootPath, 'Workspace root')
  assertWorkspacePath(filePath, 'Workspace file')

  const fs = loadFsModule().promises
  const path = loadPathModule()
  const resolvedRoot = path.resolve(rootPath)
  const realRoot = await fs.realpath(resolvedRoot)
  const rootStats = await fs.stat(realRoot)
  if (!rootStats.isDirectory()) {
    throw new Error(`Workspace root is not a directory: ${rootPath}`)
  }

  const resolvedTarget = path.isAbsolute(filePath)
    ? path.resolve(filePath)
    : path.resolve(resolvedRoot, filePath)
  // An absolute path may use either the lexical root passed by the caller
  // (including a symlink alias) or the canonical root returned by realpath.
  if (
    !isPathInside(path, resolvedRoot, resolvedTarget) &&
    !isPathInside(path, realRoot, resolvedTarget)
  ) {
    throw workspaceBoundaryError(filePath)
  }

  const realTarget = await fs.realpath(resolvedTarget)
  if (!isPathInside(path, realRoot, realTarget)) {
    throw workspaceBoundaryError(filePath)
  }
  const stats = await fs.stat(realTarget)
  if (!stats.isFile()) {
    throw new Error(`Workspace path is not a file: ${filePath}`)
  }
  return { realRoot, realTarget, stats }
}

function toWorkspaceFileVersion(stats: NodeStatsLike): WorkspaceFileVersion {
  return { mtimeMs: stats.mtimeMs, size: stats.size }
}

function versionsMatch(
  left: WorkspaceFileVersion,
  right: WorkspaceFileVersion,
): boolean {
  return left.mtimeMs === right.mtimeMs && left.size === right.size
}

function assertWorkspaceFileSize(size: number): void {
  if (size > MAX_WORKSPACE_FILE_BYTES) {
    throw new Error('Workspace file exceeds the 2 MiB editor limit')
  }
}

const UNPAIRED_UTF16_SURROGATE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/u

function hasBinaryControlCharacter(content: string): boolean {
  for (let index = 0; index < content.length; index += 1) {
    const code = content.charCodeAt(index)
    if (code <= 8 || code === 11 || code === 12 || (code >= 14 && code <= 31) || code === 127) {
      return true
    }
  }
  return false
}

function decodeWorkspaceText(bytes: Uint8Array): string {
  let content: string
  try {
    const Decoder =
      typeof TextDecoder === 'function'
        ? TextDecoder
        : loadTextCodecModule().TextDecoder
    content = new Decoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new Error('Workspace file is not valid UTF-8 text')
  }
  if (hasBinaryControlCharacter(content)) {
    throw new Error('Workspace file is binary, not editable text')
  }
  return content
}

function encodeWorkspaceText(content: string): Uint8Array {
  if (hasBinaryControlCharacter(content)) {
    throw new Error('Workspace file content must be editable text without control bytes')
  }
  if (UNPAIRED_UTF16_SURROGATE.test(content)) {
    throw new Error('Workspace file content is not valid Unicode text')
  }
  const Encoder =
    typeof TextEncoder === 'function'
      ? TextEncoder
      : loadTextCodecModule().TextEncoder
  const bytes = new Encoder().encode(content)
  assertWorkspaceFileSize(bytes.byteLength)
  return bytes
}

export class NodeProcessGateway implements ProcessGateway, WorkspaceFileGateway {
  private loginShellPath: string | null = null
  private loginShellPathPrimed: Promise<void> | null = null
  private loginShellPathRefresh: Promise<void> | null = null
  private tempFileSequence = 0
  /** The ConPTY probe runs once; its verdict is final for the session. */
  private conPtyProbe: Promise<void> | null = null
  private conPtyVerdict: { supported: boolean; reason?: string } | null = null
  /**
   * Only processes spawned directly by this renderer gateway are registered.
   * Broker-owned PTYs are spawned inside TerminalSessionBrokerSource and
   * never enter this map, so a renderer exit cannot destroy reload-persistent
   * sessions.
   */
  private readonly rendererOwnedProcesses =
    new Map<
      number,
      {
        child: NodeChildProcessLike
        /** Undefined until Windows has told it. */
        birthToken: string | null | undefined
      }
    >()
  private rendererExitReaperInstalled = false
  private readonly rendererExitReaper = (): void => {
    this.reapRendererOwnedProcessesForExit()
  }

  constructor(
    private readonly snapshotDescendantPids: (
      rootPid: number,
    ) => DescendantProcessSnapshot[] =
      collectDescendantPids,
    private readonly platformOverride?: string,
    private readonly terminateWindowsTree: WindowsTreeTerminator =
      terminateWindowsProcessTree,
    private readonly readProcessBirthToken: (pid: number) => string | null =
      readOsProcessBirthToken,
    private readonly terminateWindowsTreeSync: WindowsTreeSyncTerminator =
      terminateWindowsProcessTreeSync,
    private readonly requestProcessBirthToken: (pid: number) => Promise<string | null> =
      requestWindowsProcessBirthToken,
  ) {}

  /**
   * Synchronous last-resort cleanup for renderer-owned children. pagehide
   * normally starts the graceful/bounded stop first; Node's exit event covers
   * Electron teardown paths where pagehide never fires or its timer cannot
   * finish. This must stay synchronous because no async work is guaranteed
   * once the renderer process begins exiting.
   */
  reapRendererOwnedProcessesForExit(): void {
    const active = Array.from(this.rendererOwnedProcesses.entries())
    this.rendererOwnedProcesses.clear()
    this.removeRendererExitReaper()
    for (const [pid, tracked] of active) {
      const { child, birthToken } = tracked
      if (this.getPlatform() === 'win32') {
        // The map snapshot and synchronous taskkill are not atomic. The root
        // can exit and Windows can reuse its numeric PID while renderer exit
        // cleanup is iterating, so prove process birth identity immediately
        // before every numeric-PID signal.
        if (birthToken === undefined) {
          // Not known yet. Windows gives the number to no other process while
          // Node holds the child's handle, which it does until `exit`.
          if (this.terminateWindowsTreeSync(pid)) continue
          try {
            child.kill('SIGKILL')
          } catch {
            // The child already exited while renderer teardown was beginning.
          }
          continue
        }
        if (
          birthToken === null ||
          this.readProcessBirthToken(pid) !== birthToken
        ) {
          continue
        }
        if (this.terminateWindowsTreeSync(pid)) continue
        if (this.readProcessBirthToken(pid) !== birthToken) continue
        try {
          child.kill('SIGKILL')
        } catch {
          // The child already exited while renderer teardown was beginning.
        }
        continue
      }
      let groupKilled = false
      if (typeof process.kill === 'function') {
        try {
          process.kill(-pid, 'SIGKILL')
          groupKilled = true
        } catch {
          // Fall back to the still-owned direct ChildProcess handle.
        }
      }
      if (groupKilled) continue
      try {
        child.kill('SIGKILL')
      } catch {
        // The process already exited.
      }
    }
  }

  private trackRendererOwnedProcess(child: NodeChildProcessLike): void {
    const pid = child.pid
    if (!Number.isSafeInteger(pid) || (pid ?? 0) < 1) return
    const isWindows = this.getPlatform() === 'win32'
    const tracked: { child: NodeChildProcessLike; birthToken: string | null | undefined } = {
      child,
      birthToken: isWindows ? undefined : null,
    }
    this.rendererOwnedProcesses.set(pid as number, tracked)
    if (isWindows) {
      // An answer that comes after the child's exit reaches only this dropped record.
      void this.requestProcessBirthToken(pid as number).then((birthToken) => {
        tracked.birthToken = birthToken
      })
    }
    if (this.rendererExitReaperInstalled) return
    process.on?.('exit', this.rendererExitReaper)
    this.rendererExitReaperInstalled = true
  }

  private untrackRendererOwnedProcess(pid: number | undefined): void {
    if (typeof pid !== 'number') return
    this.rendererOwnedProcesses.delete(pid)
    if (this.rendererOwnedProcesses.size === 0) {
      this.removeRendererExitReaper()
    }
  }

  private removeRendererExitReaper(): void {
    if (!this.rendererExitReaperInstalled) return
    process.removeListener?.('exit', this.rendererExitReaper)
    this.rendererExitReaperInstalled = false
  }

  spawnProcess(request: SpawnProcessRequest): SpawnedProcessHandle {
    const stdoutCallbacks: Array<(text: string) => void> = []
    const stderrCallbacks: Array<(text: string) => void> = []
    const exitCallbacks: Array<(code: number | null, signal: string | null) => void> = []
    const launchErrorCallbacks: Array<(error: ProcessLaunchError) => void> = []
    let exited = false
    let rootExited = false
    let launchError: ProcessLaunchError | null = null

    const notifyLaunchError = (error: ProcessLaunchError): void => {
      if (launchError !== null) return
      launchError = error
      for (const callback of launchErrorCallbacks) callback(error)
    }

    const notifyExit = (code: number | null, signal: string | null): void => {
      if (exited) return
      exited = true
      this.untrackRendererOwnedProcess(child?.pid)
      for (const callback of exitCallbacks) callback(code, signal)
    }

    let child: NodeChildProcessLike | null = null
    const stdinMode: StdinMode = request.stdinMode ?? 'ignore'
    try {
      // detached:true makes the child a process-group leader (POSIX) so
      // kill() below can signal the WHOLE group: if a headless CLI ignores
      // SIGTERM and spawned its own tool subprocesses, the SIGKILL
      // escalation still reaps the grandchildren instead of leaving orphans.
      // PTY (terminal) runs differ: /usr/bin/script gives the CLI its OWN
      // session on the pty, so group signals reach only the wrapper pipeline
      // (cat | sh | script). buildPtyCommand therefore runs the CLI under an
      // inner shell supervisor. The real CLI runs as its background child so
      // the shell is not stuck deferring its HUP/TERM trap while waiting on a
      // hostile foreground CLI; the trap can immediately SIGKILL the PTY
      // group when script closes the master side.
      // The default stdio[0]='ignore' gives the child /dev/null as stdin so
      // headless CLIs never wait on (or announce reading from) a parent-held
      // stdin pipe, e.g. codex's "Reading additional input from stdin..."
      // message. Terminal sessions opt into stdinMode 'pipe' so keystrokes
      // can be relayed via writeStdin.
      child = loadChildProcessModule().spawn(request.command, request.args, {
        cwd: request.cwd,
        env: request.env,
        // POSIX uses a process group for descendant cleanup. A detached
        // Windows child creates an independent console and is harder to reap;
        // keep it attached and use the Windows tree-stop path instead.
        detached: this.getPlatform() !== 'win32',
        windowsHide: true,
        stdio: request.controlPipe
          ? [stdinMode, 'pipe', 'pipe', 'pipe']
          : [stdinMode, 'pipe', 'pipe'],
      })
    } catch (error) {
      launchError = toProcessLaunchError(error)
    }

    if (child) {
      // `exit` precedes `close` when descendants still hold inherited stdio.
      // Stop tracking immediately: after OS exit the numeric Windows PID can
      // be reused before close drains, and taskkill /PID would then target an
      // unrelated process.
      child.on('exit', () => {
        rootExited = true
        this.untrackRendererOwnedProcess(child?.pid)
      })
      // Install the exit fence before the Windows StartTime lookup used by
      // tracking: a short-lived child can exit while that lookup is in progress.
      this.trackRendererOwnedProcess(child)
      // Decode via Node's StringDecoder so a multibyte UTF-8 character split
      // across pipe chunks is buffered instead of degrading to U+FFFD.
      child.stdout?.setEncoding('utf8')
      child.stderr?.setEncoding('utf8')
      child.stdout?.on('data', (chunk) => {
        const text = decodeChunk(chunk)
        for (const callback of stdoutCallbacks) callback(text)
      })
      child.stderr?.on('data', (chunk) => {
        const text = decodeChunk(chunk)
        for (const callback of stderrCallbacks) callback(text)
      })
      child.on('close', (code, signal) => {
        notifyExit(code ?? null, signal ?? null)
      })
      child.on('error', (error) => {
        const launchFailure = toProcessLaunchError(error)
        notifyLaunchError(launchFailure)
        for (const callback of stderrCallbacks) {
          callback(`${launchFailure.message}\n`)
        }
        notifyExit(null, null)
      })
      if (stdinMode === 'pipe') {
        // Keystrokes can race pipeline teardown: a write still pending in
        // libuv when the child dies (e.g. the PTY wrapper's `kill -9 0`)
        // completes with EPIPE as an ASYNC 'error' event on the stdin
        // stream — the try/catch in writeStdin only covers the synchronous
        // call. Without a listener the event escalates to an unhandled
        // "write EPIPE" exception in the renderer, so swallow it here.
        child.stdin?.on('error', () => undefined)
      }
      // Same async EPIPE race as stdin.
      getControlStream(child)?.on('error', () => undefined)
    }

    const failedChild = child === null
    const controlStream = request.controlPipe ? getControlStream(child) : null
    const writeControl = request.controlPipe
      ? (data: Uint8Array): void => {
          if (controlStream === null || exited) return
          try {
            controlStream.write(data)
          } catch {
            // The pipe already closed; drop the frame.
          }
        }
      : undefined
    const knownDescendantPids = new Map<number, string | null>()
    const writeStdin =
      stdinMode === 'pipe'
        ? (data: string): void => {
            if (child === null || exited) return
            try {
              child.stdin?.write(data)
            } catch {
              // The pipe already closed (child exiting); drop the write.
            }
          }
        : undefined

    return {
      pid: child?.pid,
      writeStdin,
      ...(writeControl === undefined ? {} : { writeControl }),
      onStdout: (callback) => {
        stdoutCallbacks.push(callback)
      },
      onStderr: (callback) => {
        stderrCallbacks.push(callback)
        if (failedChild && launchError !== null) {
          callback(`${launchError.message}\n`)
        }
      },
      onLaunchError: (callback) => {
        launchErrorCallbacks.push(callback)
        if (launchError !== null) callback(launchError)
      },
      onExit: (callback) => {
        exitCallbacks.push(callback)
        if (failedChild) {
          // Report the synchronous spawn failure asynchronously so callers
          // finish registering their callbacks first.
          stableTimeoutSource.setTimeout(() => {
            notifyExit(null, null)
          }, 0)
        }
      },
      kill: (signal) => {
        if (child === null) return
        // Prefer signalling the process group (negative pid) so grandchild
        // tool subprocesses die with the CLI. Fall back to a direct child
        // kill where group signalling is unsupported (Windows) or the group
        // is already gone.
        const pid = child.pid
        if (this.getPlatform() === 'win32') {
          // `exit` precedes `close` while descendants keep inherited stdio.
          // The numeric root PID is reusable as soon as exit fires, so neither
          // the regular handle nor a delayed taskkill failure callback may
          // target it during that gap.
          if (rootExited || exited) return
          const killChildDirectly = (): void => {
            if (rootExited || exited) return
            try {
              child?.kill(signal)
            } catch {
              // The child disappeared between taskkill failure and fallback.
            }
          }
          const forceTreeOrKillChild = (): void => {
            if (rootExited || exited) return
            // A graceful /T can fail before it reaches descendants (missing
            // executable, access error, unsupported termination). Retry the
            // same still-live PID with /T /F before falling back to the root
            // handle; otherwise an agent subprocess could outlive the UI run.
            if (
              signal !== 'SIGKILL' &&
              typeof pid === 'number' &&
              pid > 0 &&
              this.terminateWindowsTree(pid, true, killChildDirectly)
            ) {
              return
            }
            killChildDirectly()
          }
          if (
            typeof pid === 'number' &&
            pid > 0 &&
            this.terminateWindowsTree(
              pid,
              signal === 'SIGKILL',
              forceTreeOrKillChild,
            )
          ) {
            return
          }
          forceTreeOrKillChild()
          return
        }
        if (typeof pid === 'number' && pid > 0 && typeof process.kill === 'function') {
          if (!exited) {
            for (const rawIdentity of this.snapshotDescendantPids(pid)) {
              const identity = normalizeProcessIdentity(rawIdentity)
              if (!identity || identity.pid === pid) continue
              knownDescendantPids.set(
                identity.pid,
                identity.birthToken ??
                  this.readProcessBirthToken(identity.pid),
              )
            }
          }
          let groupSignalled = false
          if (!exited) {
            try {
              process.kill(-pid, signal)
              groupSignalled = true
            } catch {
              // Fall through to the direct child kill below.
            }
          }
          for (const [descendantPid, birthToken] of knownDescendantPids) {
            if (
              birthToken !== null &&
              this.readProcessBirthToken(descendantPid) !== birthToken
            ) {
              // The original descendant exited and the numeric PID has been
              // reused. Never signal the unrelated replacement process.
              knownDescendantPids.delete(descendantPid)
              continue
            }
            try {
              process.kill(descendantPid, signal)
            } catch {
              // The snapshotted descendant has already exited.
            }
          }
          if (groupSignalled) return
        }
        if (exited) return
        try {
          child.kill(signal)
        } catch {
          // The process is already gone; treat the kill as a no-op.
        }
      },
    }
  }

  execCapture(
    command: string,
    args: string[],
    timeoutMs: number,
    envPatch?: Readonly<Record<string, string | undefined>>,
  ): Promise<ExecCaptureResult> {
    return new Promise((resolve) => {
      const env = { ...this.getBaseEnv(), ...(envPatch ?? {}) }
      const handle = this.spawnProcess({ command, args, env })
      let stdout = ''
      let stderr = ''
      let timedOut = false
      const timerId = stableTimeoutSource.setTimeout(() => {
        timedOut = true
        handle.kill('SIGKILL')
      }, timeoutMs)

      handle.onStdout((text) => {
        stdout += text
      })
      handle.onStderr((text) => {
        stderr += text
      })
      handle.onExit((code) => {
        stableTimeoutSource.clearTimeout(timerId)
        resolve({ code: timedOut ? null : code, stdout, stderr, timedOut })
      })
    })
  }

  getBaseEnv(): Record<string, string | undefined> {
    const env: Record<string, string | undefined> = { ...process.env }
    delete env['CLAUDECODE']
    delete env['CLAUDE_CODE_ENTRYPOINT']
    // In any case: Windows reads tco_run_id as TCO_RUN_ID.
    for (const key of Object.keys(env)) {
      if ([TASK_ID_ENV, RUN_ID_ENV].includes(key.toUpperCase())) delete env[key]
    }
    env['NO_COLOR'] = '1'
    const isWindows = this.getPlatform() === 'win32'
    const pathKey = isWindows
      ? Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
      : 'PATH'
    if (isWindows) {
      env[pathKey] = mergePathLists(
        getWindowsPathAdditions(env).join(';'),
        env[pathKey],
        ';',
        true,
      )
    }
    if (this.loginShellPath !== null) {
      env[pathKey] = mergePathLists(
        this.loginShellPath,
        env[pathKey],
        isWindows ? ';' : ':',
        isWindows,
      )
    }
    return env
  }

  getShellPath(): string {
    if (this.getPlatform() === 'win32') {
      const comspec = process.env['COMSPEC']
      if (typeof comspec === 'string' && comspec.trim().length > 0) return comspec
      const systemRoot = process.env['SystemRoot'] ?? process.env['SYSTEMROOT'] ?? 'C:\\Windows'
      return `${systemRoot.replace(/[\\/]+$/u, '')}\\System32\\cmd.exe`
    }
    const shell = process.env['SHELL']
    if (typeof shell === 'string' && shell.trim().length > 0) return shell
    // POSIX-guaranteed fallback: /bin/zsh is not present on all Linux
    // desktops, and a missing fallback shell would make every shell-session
    // spawn fail when $SHELL is unset.
    return '/bin/sh'
  }

  /**
   * The shell a + terminal opens on Windows: PowerShell 7 when installed,
   * otherwise Windows PowerShell (see WindowsInteractiveShell).
   */
  getWindowsInteractiveShellPath(): string {
    return resolveWindowsInteractiveShell(process.env, (path) => {
      // Not existsSync: a Microsoft Store pwsh.exe is an app execution alias,
      // which stat (and so existsSync) cannot read, but access can.
      try {
        loadFsModule().accessSync(path)
        return true
      } catch {
        return false
      }
    })
  }

  /** Runtime platform seam used by the cross-platform CLI locator tests. */
  getPlatform(): string {
    return this.platformOverride ?? process.platform ?? 'unknown'
  }

  /** Cross-platform file probe kept inside the sole Node.js boundary. */
  async isFile(path: string): Promise<boolean> {
    try {
      return (await loadFsModule().promises.stat(path)).isFile()
    } catch {
      return false
    }
  }

  /** Names of the folders directly inside `path`; empty when it cannot be read. */
  async listDirectoryNames(path: string): Promise<string[]> {
    try {
      const entries = await loadFsModule().promises.readdir(path, { withFileTypes: true })
      return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
    } catch {
      return []
    }
  }

  /** A folder with nothing of the user's in it. */
  getTempDirectory(): string {
    return loadOsModule().tmpdir()
  }

  /** The user's home folder (where the AI CLIs keep their sessions). */
  getHomeDirectory(): string | undefined {
    try {
      return loadOsModule().homedir() || undefined
    } catch {
      return undefined
    }
  }

  /** Files and folders directly inside `path`; empty when it is not there. Fails when it cannot be read. */
  async listEntries(path: string): Promise<Array<{ name: string; isFile: boolean; isDirectory: boolean }>> {
    try {
      const entries = await loadFsModule().promises.readdir(path, { withFileTypes: true })
      return entries.map((entry) => ({ name: entry.name, isFile: entry.isFile(), isDirectory: entry.isDirectory() }))
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === 'ENOENT') return []
      throw error
    }
  }

  /** Size and last change of a path, or null when it does not exist. */
  async statPath(path: string): Promise<{ size: number; mtimeMs: number; isDirectory: boolean } | null> {
    try {
      const stats = await loadFsModule().promises.stat(path)
      return { size: stats.size, mtimeMs: stats.mtimeMs, isDirectory: stats.isDirectory() }
    } catch {
      return null
    }
  }

  /** Up to `length` bytes of a file from `position`, as UTF-8 (a cut character becomes U+FFFD). */
  async readFileRange(path: string, position: number, length: number): Promise<string> {
    const handle = await loadFsModule().promises.open(path, 'r')
    try {
      const buffer = new Uint8Array(Math.max(0, length))
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, Math.max(0, position))
      return new TextDecoder('utf-8').decode(buffer.subarray(0, bytesRead))
    } finally {
      await handle.close()
    }
  }

  /**
   * The rows of a key/value table of a SQLite file, opened read-only: every
   * row, or only those whose key is in `keys`. null when the file cannot be
   * read that way (no SQLite in this runtime, not a database, no such table).
   */
  readSqliteTable(
    path: string,
    table: { name: string; key: string; value: string },
    keys?: readonly string[],
  ): Promise<Map<string, string | Uint8Array> | null> {
    return Promise.resolve(this.readSqliteTableSync(path, table, keys))
  }

  private readSqliteTableSync(
    path: string,
    table: { name: string; key: string; value: string },
    keys?: readonly string[],
  ): Map<string, string | Uint8Array> | null {
    const sqlite = loadSqliteModule()
    if (!sqlite || ![table.name, table.key, table.value].every((name) => SQLITE_IDENTIFIER.test(name))) return null
    if (keys && keys.length === 0) return new Map()
    try {
      const database = new sqlite.DatabaseSync(path, { readOnly: true })
      try {
        const where = keys ? ` WHERE ${table.key} IN (${keys.map(() => '?').join(', ')})` : ''
        const rows = database
          .prepare(`SELECT ${table.key} AS k, ${table.value} AS v FROM ${table.name}${where}`)
          .all(...(keys ?? []))
        const result = new Map<string, string | Uint8Array>()
        for (const row of rows) {
          const key = row['k']
          const value = row['v']
          if (typeof key !== 'string') continue
          if (typeof value === 'string') {
            result.set(key, value)
          } else if (ArrayBuffer.isView(value)) {
            // A copy in this realm's Uint8Array, whichever one SQLite handed over.
            const bytes = new Uint8Array(value.byteLength)
            bytes.set(new Uint8Array(value.buffer, value.byteOffset, value.byteLength))
            result.set(key, bytes)
          }
        }
        return result
      } finally {
        database.close()
      }
    } catch {
      return null
    }
  }

  /**
   * List one directory below a workspace root for lazy Files-tree expansion.
   *
   * The root, requested directory, and every returned child are checked by
   * realpath. A symlink may remain visible when it resolves inside the root;
   * escape links are rejected as a target or omitted as children. Per-entry
   * failures are isolated so one broken/inaccessible link does not blank the
   * whole folder.
   */
  async listWorkspaceDirectory(
    rootPath: string,
    directoryPath = '',
  ): Promise<WorkspaceDirectoryListing> {
    assertWorkspacePath(rootPath, 'Workspace root')
    if (directoryPath.includes('\0')) {
      throw new Error('Workspace directory must not contain NUL')
    }

    const fs = loadFsModule().promises
    const path = loadPathModule()
    const resolvedRoot = path.resolve(rootPath)
    const realRoot = await fs.realpath(resolvedRoot)
    const rootStats = await fs.stat(realRoot)
    if (!rootStats.isDirectory()) {
      throw new Error(`Workspace root is not a directory: ${rootPath}`)
    }

    const resolvedTarget = directoryPath
      ? path.isAbsolute(directoryPath)
        ? path.resolve(directoryPath)
        : path.resolve(realRoot, directoryPath)
      : realRoot
    if (!isPathInside(path, realRoot, resolvedTarget)) {
      throw workspaceBoundaryError(directoryPath)
    }

    const realTarget = await fs.realpath(resolvedTarget)
    if (!isPathInside(path, realRoot, realTarget)) {
      throw workspaceBoundaryError(directoryPath)
    }
    const targetStats = await fs.stat(realTarget)
    if (!targetStats.isDirectory()) {
      throw new Error(`Workspace path is not a directory: ${directoryPath}`)
    }

    const directoryEntries = await fs.readdir(realTarget, {
      withFileTypes: true,
    })
    const entries: WorkspaceEntry[] = []
    for (const directoryEntry of directoryEntries) {
      if (WORKSPACE_EXCLUDED_NAMES.has(directoryEntry.name)) continue
      const absolutePath = path.join(realTarget, directoryEntry.name)
      try {
        const realChild = await fs.realpath(absolutePath)
        if (!isPathInside(path, realRoot, realChild)) continue
        const childStats = await fs.stat(realChild)
        const type = childStats.isDirectory()
          ? 'folder'
          : childStats.isFile()
            ? 'file'
            : null
        if (type === null) continue
        entries.push({
          name: directoryEntry.name,
          type,
          relativePath: path.relative(realRoot, absolutePath),
          absolutePath,
        })
      } catch {
        // Broken/inaccessible children do not make the whole tree unusable.
      }
    }

    entries.sort((left, right) => {
      if (left.type !== right.type) return left.type === 'folder' ? -1 : 1
      return left.name.localeCompare(right.name)
    })

    return {
      rootPath: realRoot,
      directoryPath: path.relative(realRoot, realTarget),
      entries,
    }
  }

  /** Read one existing, canonical UTF-8 text file within a workspace. */
  async readWorkspaceFile(
    rootPath: string,
    filePath: string,
  ): Promise<WorkspaceFileDocument> {
    const fs = loadFsModule().promises
    const path = loadPathModule()
    const validated = await validateWorkspaceFile(rootPath, filePath)
    assertWorkspaceFileSize(validated.stats.size)

    const bytes = await fs.readFile(validated.realTarget)
    assertWorkspaceFileSize(bytes.byteLength)
    const content = decodeWorkspaceText(bytes)

    // Bind the returned token to the bytes just read. If another process
    // changed the file during the read, the caller must retry instead of
    // editing content under a version that describes different bytes.
    const finalStats = await fs.stat(validated.realTarget)
    if (!finalStats.isFile()) {
      throw new Error(`Workspace path is not a file: ${filePath}`)
    }
    if (!versionsMatch(toWorkspaceFileVersion(validated.stats), toWorkspaceFileVersion(finalStats))) {
      throw new WorkspaceFileVersionConflictError()
    }

    return {
      rootPath: validated.realRoot,
      relativePath: path.relative(validated.realRoot, validated.realTarget),
      absolutePath: validated.realTarget,
      content,
      version: toWorkspaceFileVersion(finalStats),
    }
  }

  /**
   * Save one existing workspace text file under an optimistic version lock.
   * The opened handle is checked again before its first write; creation is
   * impossible because `r+` requires the target to already exist.
   */
  async writeWorkspaceFile(
    rootPath: string,
    filePath: string,
    content: string,
    expectedVersion: WorkspaceFileVersion,
  ): Promise<WorkspaceFileDocument> {
    if (
      !Number.isFinite(expectedVersion.mtimeMs) ||
      !Number.isFinite(expectedVersion.size) ||
      expectedVersion.mtimeMs < 0 ||
      expectedVersion.size < 0
    ) {
      throw new Error('Workspace file version is invalid')
    }
    const bytes = encodeWorkspaceText(content)
    const validated = await validateWorkspaceFile(rootPath, filePath)
    const fs = loadFsModule().promises
    const handle = await fs.open(validated.realTarget, 'r+')
    try {
      const openedStats = await handle.stat()
      if (!openedStats.isFile()) {
        throw new Error(`Workspace path is not a file: ${filePath}`)
      }
      if (!versionsMatch(expectedVersion, toWorkspaceFileVersion(openedStats))) {
        throw new WorkspaceFileVersionConflictError()
      }
      await handle.writeFile(bytes)
      await handle.truncate(bytes.byteLength)
    } finally {
      await handle.close()
    }

    // Revalidate root, lexical path, real target, type, size and UTF-8 after
    // the write. The returned content/version therefore becomes the editor's
    // next authoritative original snapshot.
    return await this.readWorkspaceFile(rootPath, filePath)
  }

  isPtySupported(): boolean {
    const platform = this.getPlatform()
    if (!isPtyPlatformSupported(platform)) return false
    if (platform !== 'win32') return true
    return this.conPtyVerdict?.supported === true
  }

  getPtyTransport(): PtyTransport {
    return this.getPlatform() === 'win32' ? 'conpty' : 'script'
  }

  getWindowsBuildNumber(): number | null {
    if (this.getPlatform() !== 'win32') return null
    try {
      return parseWindowsBuildNumber(loadOsModule().release())
    } catch {
      return null
    }
  }

  ensurePtyCapability(): Promise<void> {
    if (this.getPlatform() !== 'win32') return Promise.resolve()
    this.conPtyProbe ??= this.probeConPty().then((verdict) => {
      this.conPtyVerdict = verdict
    })
    return this.conPtyProbe
  }

  getPtyUnavailableReason(): string | undefined {
    return this.conPtyVerdict?.supported === false
      ? this.conPtyVerdict.reason
      : undefined
  }

  /**
   * Run the host in probe mode: checks the build, PowerShell language mode,
   * Add-Type, the control pipe, and output relayed through a pseudo console.
   */
  private probeConPty(): Promise<{ supported: boolean; reason?: string }> {
    const build = this.getWindowsBuildNumber()
    if (build === null || build < MIN_CONPTY_WINDOWS_BUILD) {
      return Promise.resolve({
        supported: false,
        reason: `Windows build ${build ?? 'unknown'} has no ConPTY (needs ${MIN_CONPTY_WINDOWS_BUILD} or later)`,
      })
    }
    return new Promise((resolve) => {
      let settled = false
      let stdout = ''
      let stderr = ''
      const settle = (verdict: { supported: boolean; reason?: string }): void => {
        if (settled) return
        settled = true
        resolve(verdict)
      }
      try {
        const env = { ...this.getBaseEnv(), ...buildConPtyHostEnv({ probe: true }) }
        const handle = this.spawnProcess({
          command: getWindowsPowerShellPath(env),
          args: [...CONPTY_HOST_POWERSHELL_ARGS],
          env,
          controlPipe: true,
        })
        const timerId = stableTimeoutSource.setTimeout(() => {
          settle({ supported: false, reason: 'the ConPTY probe timed out' })
          handle.kill('SIGKILL')
        }, CONPTY_PROBE_TIMEOUT_MS)
        handle.onStdout((text) => {
          if (stdout.length < 4096) stdout += text
        })
        handle.onStderr((text) => {
          if (stderr.length < 4096) stderr += text
        })
        handle.onExit((code) => {
          stableTimeoutSource.clearTimeout(timerId)
          if (code === 0 && stdout.includes(CONPTY_PROBE_OK_MARKER)) {
            settle({ supported: true })
            return
          }
          const detail = stderr.trim().split(/\r?\n/u)[0] ?? ''
          settle({
            supported: false,
            reason:
              `the ConPTY probe exited with code ${code ?? 'unknown'}` +
              (detail.length > 0 ? `: ${detail}` : ''),
          })
        })
        handle.writeControl?.(encodeConPtyInputFrame(CONPTY_PROBE_INPUT))
      } catch (error) {
        settle({
          supported: false,
          reason: error instanceof Error ? error.message : String(error),
        })
      }
    })
  }

  buildPtyCommand(request: PtyCommandRequest): PtyCommand {
    const rows = sanitizeDimension(request.rows, 24)
    const cols = sanitizeDimension(request.cols, 80)
    const platform = this.getPlatform()

    if (platform === 'win32') {
      // Batch files would need cmd.exe; BinaryLocator resolves shims to node.exe.
      if (/\.(?:bat|cmd)$/iu.test(request.binaryPath)) {
        throw new Error(
          `Terminal mode cannot launch a batch file directly: ${request.binaryPath}`,
        )
      }
      return {
        command: getWindowsPowerShellPath(process.env),
        args: [...CONPTY_HOST_POWERSHELL_ARGS],
        env: buildConPtyHostEnv({
          commandLine: buildWindowsCommandLine(request.binaryPath, request.args),
          cols,
          rows,
          transcriptPath: request.transcriptPath,
          ...(request.thenShell
            ? {
                thenShellCommandLine: buildWindowsCommandLine(
                  this.getWindowsInteractiveShellPath(),
                  [...WINDOWS_SHELL_ARGS],
                ),
              }
            : {}),
        }),
      }
    }
    const sttyPreamble = `stty rows ${rows} cols ${cols} 2>/dev/null`
    // The sidecar comes last: whoever resizes through it must not be undone
    // by this first stty, and needs the owner's pid (LEV-575).
    const ptyPreamble =
      `echo $$ > "$TASKCHUTE_AI_TTY_PATH.pid" 2>/dev/null; ` +
      `${sttyPreamble}; tty > "$TASKCHUTE_AI_TTY_PATH" 2>/dev/null`
    const ptySupervisor = PTY_SUPERVISOR
    const brokerWatchdog =
      'if [ "${TASKCHUTE_BROKER_WATCH_FD:-}" = "3" ]; then ' +
      '(IFS= read -r _ <&3; kill -9 0 2>/dev/null) & fi; '
    // See TERMINAL_EXIT_SENTINEL for why the wrapper looks like this.
    const wrap = (scriptInvocation: string, stdinPump: string): string =>
      `${brokerWatchdog}${stdinPump} 2>/dev/null | { ${scriptInvocation}; st=$?; ` +
      `printf '${TERMINAL_EXIT_SENTINEL}%s\\n' "$st" >&2; kill -9 0 2>/dev/null; }`

    if (platform === 'darwin') {
      // BSD script(1): `script -q -F <file> <command> [args...]` (-F flushes
      // the transcript per write, so a SIGTERM stop cannot truncate it).
      // The /bin/sh trampoline sets the PTY size, supervises the real binary,
      // and kills the whole PTY group if script closes the master side. Every
      // user-influenced value stays OUT of the shell
      // text: the transcript is "$0" and binary+args travel as "$@"
      // positionals, so no quoting or injection concerns arise.
      return {
        command: '/bin/sh',
        args: [
          '-c',
          wrap(
            `TASKCHUTE_AI_TTY_PATH="$0.tty" /usr/bin/script -q -F "$0" ` +
              `/bin/sh -c '${ptyPreamble}; ${ptySupervisor}' ${MACOS_DEFAULT_SIGINT} "$@"`,
            'cat',
          ),
          request.transcriptPath,
          request.binaryPath,
          ...request.args,
        ],
      }
    }

    if (platform === 'linux') {
      // util-linux script(1): `script -qefc <command> <file>` (-e propagates
      // the child's exit code, -f flushes per write). -c takes one shell
      // string, so the binary and every argument are single-quote escaped.
      const execCommand = [request.binaryPath, ...request.args]
        .map(shellQuote)
        .join(' ')
      // script runs that string through `$SHELL -c`, but the quoting is
      // POSIX: fish reads \' and \\ inside single quotes as escapes, so a
      // quote in a prompt could end the string early (LEV-388). script is
      // started with SHELL=/bin/sh, and the user's shell is put back before
      // the CLI starts (an empty one means there was none).
      const restoreShell =
        'if [ -n "${TASKCHUTE_ORIGINAL_SHELL:-}" ]; then SHELL=$TASKCHUTE_ORIGINAL_SHELL; ' +
        'export SHELL; else unset SHELL; fi; unset TASKCHUTE_ORIGINAL_SHELL'
      // The stdin pump is `dd`, not `cat`: a `cat` that copies with splice(2)
      // (uutils coreutils, the default on Ubuntu 25.10 and later) keeps the
      // pipe locked while it waits for the next keystroke, and `script` then
      // hangs in read() on that pipe — with the CLI's output stuck behind it.
      // A CLI that queries the terminal at startup (Claude Code, Cursor)
      // triggers it at once: the terminal's replies arrive back to back.
      // `dd` reads and writes each chunk as it comes.
      return {
        command: '/bin/sh',
        args: [
          '-c',
          wrap(
            'TASKCHUTE_ORIGINAL_SHELL=${SHELL-}; export TASKCHUTE_ORIGINAL_SHELL; ' +
              'TASKCHUTE_AI_TTY_PATH="$0.tty" SHELL=/bin/sh /usr/bin/script -qefc ' +
              `${shellQuote(
                `${restoreShell}; ${ptyPreamble}; ${LINUX_DEFAULT_SIGINT}; ` +
                  ptySupervisor.replace('"$0" "$@"', `$_taskchute_sigint ${execCommand}`),
              )} "$0"`,
            LINUX_STDIN_PUMP,
          ),
          request.transcriptPath,
          // Unused outer-shell positionals: the broker validates the real
          // executable/argv before spawn without attempting to re-parse the
          // nested quoted util-linux script program.
          request.binaryPath,
          ...request.args,
        ],
      }
    }

    throw new TerminalUnsupportedError(platform)
  }

  resizePty(transcriptPath: string, cols: number, rows: number): boolean {
    const normalizedCols = normalizeResizeDimension(cols)
    const normalizedRows = normalizeResizeDimension(rows)
    if (normalizedCols === null || normalizedRows === null) return false

    const platform = this.getPlatform()
    const ttyFlag = platform === 'darwin' ? '-f' : platform === 'linux' ? '-F' : null
    if (ttyFlag === null) return false

    const ttyPath = readTtySidecar(transcriptPath)
    // An early resize is expected to miss the sidecar; TerminalDispatcher
    // retries the latest request.
    if (ttyPath === null || isTtyOwnerGone(transcriptPath)) return false
    try {
      const childProcess = loadChildProcessModule()
      if (childProcess.execFileSync === undefined) return false
      childProcess.execFileSync(
        '/bin/stty',
        [
          ttyFlag,
          ttyPath,
          'rows',
          String(normalizedRows),
          'cols',
          String(normalizedCols),
        ],
        { encoding: 'utf8' },
      )
      return true
    } catch {
      return false
    }
  }

  readPtyTtyPath(transcriptPath: string): Promise<string | null> {
    if (!isGatewayTempFilePath(transcriptPath)) return Promise.resolve(null)
    return Promise.resolve(readTtySidecar(transcriptPath))
  }

  /** The ConPTY host's `<transcript>.fg`, or null while it is unavailable. */
  async readConPtyForeground(transcriptPath: string): Promise<string | null> {
    if (!isGatewayTempFilePath(transcriptPath)) return null
    try {
      return await loadFsModule().promises.readFile(getForegroundSidecarPath(transcriptPath), 'utf8')
    } catch {
      return null
    }
  }

  /**
   * The file is created here, empty, owner-only and exclusively (LEV-388):
   * `script` would create a missing transcript with the umask (often 0644)
   * in a temp directory other users share on Linux, and it keeps the mode of
   * a file it truncates. Exclusive creation also never reuses a name someone
   * else got to first. If the directory cannot be written at all, the path
   * is handed out uncreated, as before, and the PTY reports the failure.
   */
  makeTempFilePath(prefix: string): string {
    const tempDir = loadOsModule().tmpdir().replace(/[\\/]+$/, '')
    const fs = loadFsModule()
    for (let attempt = 1; ; attempt += 1) {
      this.tempFileSequence += 1
      const unique = `${Date.now().toString(36)}-${this.tempFileSequence}-${Math.random()
        .toString(36)
        .slice(2, 8)}`
      const path = `${tempDir}/${sanitizeTempPrefix(prefix)}-${unique}.log`
      try {
        fs.writeFileSync(path, '', { mode: 0o600, flag: 'wx' })
        return path
      } catch (error) {
        if ((error as { code?: unknown } | null)?.code !== 'EEXIST') return path
        if (attempt >= MAX_TEMP_FILE_ATTEMPTS) {
          throw new Error('Could not create a temp file of this plugin')
        }
      }
    }
  }

  async readAndDeleteFile(path: string): Promise<string> {
    if (!isGatewayTempFilePath(path)) {
      throw new Error('Not a temp file of this plugin; left untouched')
    }
    const fs = loadFsModule().promises
    try {
      // A link planted under the name (a shared /tmp) is never followed.
      const stats = await fs.lstat(path)
      if (!stats.isFile()) throw new Error('Not a regular file; not read')
      const size = stats.size
      if (size <= MAX_TRANSCRIPT_READ_BYTES) {
        return await fs.readFile(path, 'utf8')
      }
      return await readTranscriptTail(path, size)
    } finally {
      const foreground = getForegroundSidecarPath(path)
      for (const cleanupPath of [
        path, getTtySidecarPath(path), getTtyOwnerPath(path), foreground, `${foreground}.tmp`,
      ]) {
        try {
          await fs.unlink(cleanupPath)
        } catch {
          // Best-effort cleanup: a missing/locked temp file is not fatal.
        }
      }
    }
  }

  cliExitFilePath(runId: string): string {
    const tempDir = loadOsModule().tmpdir().replace(/[\\/]+$/, '')
    return `${tempDir}/${cliExitFileName(runId)}`
  }

  createCliExitFile(path: string): boolean {
    if (!isCliExitFilePath(path)) return false
    try {
      // Exclusive and owner-only, as makeTempFilePath: a name someone else
      // made first (a link in a shared /tmp) is never written through.
      loadFsModule().writeFileSync(path, '', { mode: 0o600, flag: 'wx' })
      return true
    } catch {
      return false
    }
  }

  async readCliExitFile(path: string): Promise<string> {
    if (!isCliExitFilePath(path)) throw new Error('Not a CLI exit file of this plugin; left untouched')
    const fs = loadFsModule().promises
    const stats = await fs.lstat(path)
    if (!stats.isFile() || stats.size > 1024) throw new Error('Not a CLI exit file; not read')
    return await fs.readFile(path, 'utf8')
  }

  async deleteCliExitFile(path: string): Promise<void> {
    if (!isCliExitFilePath(path)) return
    await loadFsModule().promises.unlink(path).catch(() => undefined)
  }

  primeLoginShellPath(): Promise<void> {
    if (this.getPlatform() === 'win32') {
      this.loginShellPathPrimed ??= Promise.resolve()
      return this.loginShellPathPrimed
    }
    // Defer the capture to a microtask so the promise field is assigned
    // before any inner execCapture -> getBaseEnv call runs; the second call
    // then reuses the pending promise instead of spawning another shell.
    this.loginShellPathPrimed ??= Promise.resolve().then(() => this.captureLoginShellPath())
    return this.loginShellPathPrimed
  }

  refreshLoginShellPath(): Promise<void> {
    if (this.getPlatform() === 'win32') return this.primeLoginShellPath()
    if (this.loginShellPathRefresh !== null) return this.loginShellPathRefresh
    const operation = Promise.resolve()
      .then(() => this.captureLoginShellPath())
      .finally(() => {
        if (this.loginShellPathRefresh === operation) {
          this.loginShellPathRefresh = null
        }
      })
    this.loginShellPathRefresh = operation
    // A refresh also satisfies future one-time priming callers, but unlike
    // the old permanent promise it does not prevent the next explicit refresh.
    this.loginShellPathPrimed ??= operation
    return operation
  }

  private async captureLoginShellPath(): Promise<void> {
    const command = `echo "${LOGIN_SHELL_PATH_MARKER}$PATH"`
    for (const flag of [
      POSIX_INTERACTIVE_LOGIN_SHELL_FLAG,
      POSIX_LOGIN_SHELL_FLAG,
    ]) {
      try {
        const result = await this.execCapture(
          this.getShellPath(),
          [flag, command],
          LOGIN_SHELL_PATH_TIMEOUT_MS,
        )
        if (result.code !== 0 || result.timedOut) continue
        const captured = extractMarkedPathLine(result.stdout)
        if (captured !== undefined) {
          this.loginShellPath = captured
          return
        }
      } catch {
        // Try the less demanding login-only invocation next.
      }
    }
    // Capture failures are non-fatal: getBaseEnv keeps the process PATH.
  }
}
