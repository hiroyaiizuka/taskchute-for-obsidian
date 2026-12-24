/**
 * AI Task - CLI binary locator
 *
 * Resolution is platform aware. POSIX primes the interactive login-shell
 * PATH (so GUI-launched apps inherit mise/nvm/nodenv) and probes executables
 * without launching them. Windows never invokes a POSIX shell: it checks
 * `where.exe`, native installers, and the actual npm package payload behind
 * `.cmd` shims. Package JavaScript is launched through node.exe with
 * shell:false so prompts remain argv data, never cmd.exe text.
 */

import { AI_TASK_HOSTS, type AiTaskHost } from '../types'
import { ACP_PROGRAMS, type AcpProgramId } from '../acp/acpPrograms'
import { getAiAgent, type AiCliPathSettingKey } from '../agents'
import type { LocatableProgram, WindowsInstallDirs } from '../agents/AiAgentDefinition'
import { windowsJoin } from '../agents/windowsPaths'
import {
  POSIX_INTERACTIVE_LOGIN_SHELL_FLAG,
  POSIX_LOGIN_SHELL_FLAG,
  type ExecCaptureResult,
  type ProcessGateway,
} from './NodeProcessGateway'
import {
  asdfShimDirectories,
  KNOWN_BIN_DIRS,
  miseShimDirectories,
  voltaBinDirectories,
} from './ToolInstallLocations'

/** What can be looked for: an agent's CLI, or a program it needs to speak ACP. */
export type LocatableId = AiTaskHost | AcpProgramId

function isAiHost(id: LocatableId): id is AiTaskHost {
  return (AI_TASK_HOSTS as readonly string[]).includes(id)
}

function programOf(id: LocatableId): LocatableProgram {
  return isAiHost(id) ? getAiAgent(id) : ACP_PROGRAMS[id]
}

export const WHICH_TIMEOUT_MS = 10_000
export const PROBE_TIMEOUT_MS = 2_000
export const POSIX_BINARY_PATH_MARKER = '__TASKCHUTE_AI_BIN__'

const PROBE_COMMAND = '/bin/test'
const WINDOWS_PLATFORM = 'win32'

/** Manually chosen CLI paths, keyed by each agent's setting. */
export type AiBinaryPathOverrides = Partial<Record<AiCliPathSettingKey, string>>

/** Legacy package-backed shape accepted by AiTaskManager test doubles. */
export interface AiBinaryLaunchSpec {
  binaryPath: string
  argsPrefix: string[]
}

export type AiCliLaunchSource =
  | 'manual-override'
  | 'path'
  | 'login-shell'
  | 'known-location'
  | 'package-payload'

export type AiCliPackageManager =
  | 'native'
  | 'npm'
  | 'pnpm'
  | 'homebrew'
  | 'mise'
  | 'asdf'
  | 'nvm'
  | 'volta'
  | 'scoop'
  | 'winget'
  | 'apt'
  | 'dnf'
  | 'apk'
  | 'unknown'

/**
 * A validated, diagnostics-friendly launch plan. Production resolution
 * always returns this shape. The executable path is deliberately lexical:
 * stable shims/symlinks must not be realpath-resolved to a version directory.
 */
export interface AiCliLaunchSpec {
  executable: string
  argvPrefix: readonly string[]
  envPatch: Readonly<Record<string, string | undefined>>
  source: AiCliLaunchSource
  packageManager: AiCliPackageManager
  resolvedAt: number
  pathFingerprint: string
  requiredFiles: readonly string[]
  /**
   * Fixed allowlisted command name used by a fresh POSIX login shell for the
   * final terminal lookup. It is never derived from task/prompt text.
   */
  terminalCommand?: AiTaskHost
}

/** Legacy shapes remain accepted at the manager boundary during migration. */
export type AiBinaryResolution =
  | string
  | AiBinaryLaunchSpec
  | AiCliLaunchSpec

export interface AiBinaryResolveOptions {
  forceRefresh?: boolean
}

export interface BinaryLocatorGateway extends Pick<
  ProcessGateway,
  | 'execCapture'
  | 'getShellPath'
  | 'getBaseEnv'
  | 'primeLoginShellPath'
  | 'refreshLoginShellPath'
> {
  getPlatform(): string
  isFile(path: string): Promise<boolean>
  /** Folder names inside `path`; only versioned installs need it. */
  listDirectoryNames?(path: string): Promise<string[]>
}

export class AiBinaryNotFoundError extends Error {
  readonly host: LocatableId

  constructor(host: LocatableId) {
    super(`Could not locate the ${host} CLI binary`)
    this.name = 'AiBinaryNotFoundError'
    this.host = host
  }
}

function getEnvValue(
  env: Record<string, string | undefined>,
  name: string,
): string | undefined {
  const direct = env[name]
  if (direct !== undefined) return direct
  const normalized = name.toLowerCase()
  const key = Object.keys(env).find((candidate) => candidate.toLowerCase() === normalized)
  return key === undefined ? undefined : env[key]
}

function windowsDirname(path: string): string {
  const lastSeparator = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'))
  return lastSeparator > 0 ? path.slice(0, lastSeparator) : ''
}

function isWindowsAbsolutePath(path: string): boolean {
  return /^[A-Za-z]:[\\/]/u.test(path) || path.startsWith('\\\\')
}

function parseWindowsWhereOutput(result: ExecCaptureResult): string[] {
  if (result.code !== 0 || result.timedOut) return []
  const seen = new Set<string>()
  const paths: string[] = []
  for (const line of result.stdout.split(/\r?\n/u)) {
    const candidate = line.trim()
    if (!isWindowsAbsolutePath(candidate)) continue
    const key = candidate.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    paths.push(candidate)
  }
  return paths.sort((left, right) => {
    const leftExe = /\.exe$/iu.test(left)
    const rightExe = /\.exe$/iu.test(right)
    return leftExe === rightExe ? 0 : leftExe ? -1 : 1
  })
}

function dedupeWindowsPaths(paths: readonly string[]): string[] {
  const seen = new Set<string>()
  return paths.filter((path) => {
    if (path.length === 0) return false
    const key = path.toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export class BinaryLocator {
  private readonly cache = new Map<LocatableId, AiCliLaunchSpec>()
  private readonly inFlight = new Map<
    LocatableId,
    { operation: Promise<AiCliLaunchSpec>; forceRefresh: boolean }
  >()
  /** Bumped by an invalidation: what a lookup from before it finds is not kept. */
  private generation = 0
  private windowsNodePath: string | null | undefined

  constructor(
    private readonly gateway: BinaryLocatorGateway,
    private readonly getOverrides: () => AiBinaryPathOverrides,
  ) {}

  resolve(
    host: LocatableId,
    options: AiBinaryResolveOptions = {},
  ): Promise<AiCliLaunchSpec> {
    const current = this.inFlight.get(host)
    if (current !== undefined) {
      if (!options.forceRefresh || current.forceRefresh) {
        return current.operation
      }
      // A recovery refresh must not inherit a stale result from a normal
      // lookup already in flight. Wait for it to settle, then perform one
      // forced pass; subsequent forced callers coalesce with that pass.
      return current.operation
        .catch(() => undefined)
        .then(() => this.resolve(host, { forceRefresh: true }))
    }
    const operation = this.resolveSingle(host, options).finally(() => {
      if (this.inFlight.get(host)?.operation === operation) {
        this.inFlight.delete(host)
      }
    })
    this.inFlight.set(host, {
      operation,
      forceRefresh: options.forceRefresh === true,
    })
    return operation
  }

  private async resolveSingle(
    host: LocatableId,
    options: AiBinaryResolveOptions,
  ): Promise<AiCliLaunchSpec> {
    const { generation } = this
    const platform = this.gateway.getPlatform()
    // Refresh for every new launch. GUI apps otherwise keep the PATH captured
    // before a package-manager update for their whole renderer lifetime.
    try {
      if (platform === WINDOWS_PLATFORM) {
        await this.gateway.primeLoginShellPath()
      } else {
        await (
          this.gateway.refreshLoginShellPath?.() ??
          this.gateway.primeLoginShellPath()
        )
      }
    } catch {
      // The gateway keeps the last successful login PATH. Detection can still
      // use it (or the process PATH) when a shell is temporarily unavailable.
    }

    const pathFingerprint = this.makePathFingerprint(platform)
    const override = this.readOverride(host)
    if (override !== undefined) {
      if (platform !== WINDOWS_PLATFORM) {
        if (
          !isWindowsAbsolutePath(override) &&
          (await this.isExecutablePath(override, platform))
        ) {
          return this.makeLaunchSpec(
            host,
            override,
            'manual-override',
            pathFingerprint,
          )
        }
      } else {
        if (await this.isExistingFile(override)) {
          const normalizedOverride = await this.normalizeWindowsCandidate(host, override)
          if (normalizedOverride !== undefined) {
            return this.makeLaunchSpec(
              host,
              normalizedOverride,
              'manual-override',
              pathFingerprint,
            )
          }
        }
      }
      // A stale path (or one synced from another OS) must not disable this
      // machine's auto-detection. The setting is only an advanced fallback.
    }

    const cached = this.cache.get(host)
    if (
      !options.forceRefresh &&
      cached !== undefined &&
      (await this.isCachedSpecValid(cached, pathFingerprint, platform))
    ) {
      return cached
    }
    this.cache.delete(host)

    let detected: AiBinaryResolution | undefined
    let source: AiCliLaunchSource
    if (platform === WINDOWS_PLATFORM) {
      detected = await this.detectWindows(host)
      source = 'package-payload'
    } else {
      detected = await this.detectViaPath(host)
      source = 'path'
      if (detected === undefined) {
        detected = await this.detectViaShell(host)
        source = 'login-shell'
      }
      if (detected === undefined) {
        detected = await this.probeKnownPaths(host)
        source = 'known-location'
      }
    }
    if (detected === undefined) {
      throw new AiBinaryNotFoundError(host)
    }
    const stableDetected =
      // A version manager's shim picks its node by the folder it runs in: the one checked may not be the one run.
      platform === WINDOWS_PLATFORM || host === 'node'
        ? detected
        : await this.preferStableFacade(host, detected)
    const spec = this.makeLaunchSpec(
      host,
      stableDetected,
      source,
      pathFingerprint,
    )
    if (generation === this.generation) this.cache.set(host, spec)
    return spec
  }

  /** Also of lookups still running: the next one starts anew, with the paths of then. */
  invalidateCache(host?: LocatableId): void {
    this.generation += 1
    if (host === undefined) {
      this.cache.clear()
      this.inFlight.clear()
      this.windowsNodePath = undefined
      return
    }
    this.cache.delete(host)
    this.inFlight.delete(host)
    // node.exe is shared, but validating it on the next Windows resolution
    // is inexpensive and avoids retaining a replaced version-manager image.
    this.windowsNodePath = undefined
  }

  private makePathFingerprint(platform: string): string {
    const env = this.gateway.getBaseEnv()
    const path =
      platform === WINDOWS_PLATFORM
        ? getEnvValue(env, 'PATH') ?? ''
        : env['PATH'] ?? ''
    return `${platform}\0${path}`
  }

  private makeLaunchSpec(
    host: LocatableId,
    resolution: AiBinaryResolution,
    source: AiCliLaunchSource,
    pathFingerprint: string,
  ): AiCliLaunchSpec {
    if (this.isLaunchSpec(resolution)) return resolution
    const executable =
      typeof resolution === 'string' ? resolution : resolution.binaryPath
    const argvPrefix =
      typeof resolution === 'string' ? [] : [...resolution.argsPrefix]
    const requiredFiles = [executable, ...argvPrefix.filter((value) =>
      value.startsWith('/') || isWindowsAbsolutePath(value),
    )]
    return Object.freeze({
      executable,
      argvPrefix: Object.freeze(argvPrefix),
      envPatch: Object.freeze({}),
      source,
      packageManager: this.classifyPackageManager(host, executable, argvPrefix),
      resolvedAt: Date.now(),
      pathFingerprint,
      requiredFiles: Object.freeze(requiredFiles),
      ...((source === 'path' || source === 'login-shell') && isAiHost(host)
        ? { terminalCommand: host }
        : {}),
    })
  }

  private isLaunchSpec(value: AiBinaryResolution): value is AiCliLaunchSpec {
    return typeof value === 'object' && value !== null && 'executable' in value
  }

  private async isCachedSpecValid(
    spec: AiCliLaunchSpec,
    pathFingerprint: string,
    platform: string,
  ): Promise<boolean> {
    if (spec.pathFingerprint !== pathFingerprint) return false
    for (let index = 0; index < spec.requiredFiles.length; index += 1) {
      const candidate = spec.requiredFiles[index]
      const valid =
        index === 0
          ? await this.isExecutablePath(candidate, platform)
          : await this.isExistingFile(candidate)
      if (!valid) return false
    }
    return true
  }

  private async isExecutablePath(
    candidate: string,
    platform: string,
  ): Promise<boolean> {
    if (platform === WINDOWS_PLATFORM) return this.isExistingFile(candidate)
    if (!candidate.startsWith('/') || candidate.includes('\0')) return false
    if (!(await this.isExistingFile(candidate))) return false
    try {
      const result = await this.gateway.execCapture(
        PROBE_COMMAND,
        ['-x', candidate],
        PROBE_TIMEOUT_MS,
      )
      return result.code === 0 && !result.timedOut
    } catch {
      return false
    }
  }

  private async preferStableFacade(
    host: LocatableId,
    resolution: AiBinaryResolution,
  ): Promise<AiBinaryResolution> {
    const command = programOf(host).command
    if (typeof resolution !== 'string') return resolution
    const env = this.gateway.getBaseEnv()
    const directories: string[] = []
    if (resolution.includes('/mise/installs/')) directories.push(...miseShimDirectories(env))
    if (resolution.includes('/.asdf/installs/')) directories.push(...asdfShimDirectories(env))
    if (resolution.includes('/.volta/tools/')) directories.push(...voltaBinDirectories(env))
    if (resolution.includes('/Cellar/') || resolution.includes('/homebrew/Cellar/')) {
      directories.push(...KNOWN_BIN_DIRS)
    }
    const candidates = directories.map((directory) => `${directory}/${command}`)
    return (await this.probeExecutablePaths(candidates)) ?? resolution
  }

  private classifyPackageManager(
    host: LocatableId,
    executable: string,
    argvPrefix: readonly string[],
  ): AiCliPackageManager {
    const joined = [executable, ...argvPrefix].join('\n').toLowerCase()
    if (joined.includes('/mise/') || joined.includes('\\mise\\')) return 'mise'
    if (joined.includes('/.asdf/') || joined.includes('\\.asdf\\')) return 'asdf'
    if (joined.includes('/.nvm/') || joined.includes('\\nvm\\')) return 'nvm'
    if (joined.includes('/.volta/') || joined.includes('\\.volta\\')) return 'volta'
    if (joined.includes('/cellar/') || joined.includes('/homebrew/')) return 'homebrew'
    if (joined.includes('\\scoop\\')) return 'scoop'
    if (joined.includes('\\winget\\') || joined.includes('\\windowsapps\\')) return 'winget'
    if (joined.includes('/pnpm/') || joined.includes('\\pnpm\\')) return 'pnpm'
    if (joined.includes('node_modules') || /[\\/]npm[\\/]/u.test(joined)) return 'npm'
    if (/^\/(?:usr|opt)\/bin\//u.test(executable)) return 'native'
    const nativeDirs = ['.local/bin', ...(programOf(host).homeBinDirs ?? [])]
    if (
      nativeDirs.some(
        (dir) => executable.includes(`/${dir}/`) || executable.includes(`\\${dir.replace(/\//gu, '\\')}\\`),
      )
    ) {
      return 'native'
    }
    return 'unknown'
  }

  private readOverride(host: LocatableId): string | undefined {
    const key = programOf(host).pathSetting?.key
    const value = key === undefined ? undefined : this.getOverrides()[key]
    const trimmed = value?.trim()
    return trimmed !== undefined && trimmed.length > 0 ? trimmed : undefined
  }

  private async detectViaShell(host: LocatableId): Promise<string | undefined> {
    const binaryName = programOf(host).command
    const command =
      `resolved="$(command -v ${binaryName} 2>/dev/null)" && ` +
      `printf '${POSIX_BINARY_PATH_MARKER}%s\\n' "$resolved"`
    for (const flag of [
      POSIX_INTERACTIVE_LOGIN_SHELL_FLAG,
      POSIX_LOGIN_SHELL_FLAG,
    ]) {
      try {
        const result = await this.gateway.execCapture(
          this.gateway.getShellPath(),
          [flag, command],
          WHICH_TIMEOUT_MS,
        )
        if (result.code !== 0 || result.timedOut) continue
        // Interactive rc files often print prompts/version-manager banners,
        // including absolute paths. Only our marked lookup result is trusted.
        const markedLine = result.stdout
          .split('\n')
          .map((line) => line.trim())
          .find((line) => line.startsWith(POSIX_BINARY_PATH_MARKER))
        const detected = markedLine?.slice(POSIX_BINARY_PATH_MARKER.length).trim()
        if (detected?.startsWith('/')) return detected
      } catch {
        // Retry with the login-only form, then fall through to path probes.
      }
    }
    return undefined
  }

  /**
   * `primeLoginShellPath()` has already merged the interactive shell PATH
   * into the child environment. Probe those entries directly instead of
   * sourcing user rc files a second time. This is what finds mise/nvm CLIs
   * from an OS-launched Obsidian process whose original PATH is minimal.
   */
  private async detectViaPath(host: LocatableId): Promise<string | undefined> {
    const command = programOf(host).command
    const pathValue = this.gateway.getBaseEnv()['PATH']
    if (pathValue === undefined || pathValue.length === 0) return undefined
    const seen = new Set<string>()
    const candidates: string[] = []
    for (const rawDirectory of pathValue.split(':')) {
      const directory = rawDirectory.trim().replace(/\/+$/u, '')
      if (!directory.startsWith('/') || seen.has(directory)) continue
      seen.add(directory)
      candidates.push(`${directory}/${command}`)
    }
    return await this.probeExecutablePaths(candidates)
  }

  private candidatePaths(host: LocatableId): string[] {
    const agent = programOf(host)
    const command = agent.command
    const home = this.gateway.getBaseEnv()['HOME']?.trim()
    const extraDirs =
      home !== undefined && home.length > 0
        ? (agent.homeBinDirs ?? []).map((dir) => `${home}/${dir}`)
        : []
    const dirs =
      home !== undefined && home.length > 0
        ? [`${home}/.local/bin`, ...extraDirs, ...KNOWN_BIN_DIRS]
        : [...KNOWN_BIN_DIRS]
    const seen = new Set<string>()
    const paths: string[] = []
    for (const dir of dirs) {
      const normalized = dir.replace(/\/+$/u, '')
      if (normalized.length === 0 || seen.has(normalized)) continue
      seen.add(normalized)
      paths.push(`${normalized}/${command}`)
    }
    return paths
  }

  private async probeKnownPaths(host: LocatableId): Promise<string | undefined> {
    return await this.probeExecutablePaths(this.candidatePaths(host))
  }

  private async probeExecutablePaths(
    candidates: readonly string[],
  ): Promise<string | undefined> {
    for (const candidate of candidates) {
      try {
        const result = await this.gateway.execCapture(
          PROBE_COMMAND,
          ['-x', candidate],
          PROBE_TIMEOUT_MS,
        )
        if (result.code === 0) return candidate
      } catch {
        // Probe errors mean "not here"; keep trying the next candidate.
      }
    }
    return undefined
  }

  private async detectWindows(host: LocatableId): Promise<AiBinaryResolution | undefined> {
    try {
      const result = await this.gateway.execCapture(
        'where.exe',
        [programOf(host).command],
        WHICH_TIMEOUT_MS,
      )
      for (const candidate of parseWindowsWhereOutput(result)) {
        const normalized = await this.normalizeWindowsCandidate(host, candidate)
        if (normalized !== undefined) return normalized
      }
    } catch {
      // Explorer-launched Obsidian can have a stale PATH; known paths follow.
    }
    return await this.probeKnownWindowsPaths(host)
  }

  private async normalizeWindowsCandidate(
    host: LocatableId,
    candidate: string,
  ): Promise<AiBinaryResolution | undefined> {
    if (!isWindowsAbsolutePath(candidate)) return undefined
    if (/\.exe$/iu.test(candidate)) return candidate
    if (/\.(?:cjs|js)$/iu.test(candidate)) {
      return await this.wrapWindowsNodeEntrypoint(candidate)
    }
    if (/\.(?:cmd|bat)$/iu.test(candidate)) {
      const shimDirectory = windowsDirname(candidate)
      return (
        (await this.resolveVersionedInstall(host, shimDirectory)) ??
        (await this.resolvePackageFromDirectory(host, shimDirectory))
      )
    }
    if (/\.ps1$/iu.test(candidate)) return undefined
    // npm also installs extensionless POSIX shims on Windows. CreateProcess
    // cannot safely execute those as a CLI, so only known native/Node-backed
    // forms are accepted.
    return undefined
  }

  private windowsInstallDirs(): WindowsInstallDirs {
    const env = this.gateway.getBaseEnv()
    return {
      userProfile: getEnvValue(env, 'USERPROFILE')?.trim() ?? '',
      localAppData: getEnvValue(env, 'LOCALAPPDATA')?.trim() ?? '',
      appData: getEnvValue(env, 'APPDATA')?.trim() ?? '',
      programFiles: getEnvValue(env, 'ProgramFiles')?.trim() ?? 'C:\\Program Files',
      programFilesX86:
        getEnvValue(env, 'ProgramFiles(x86)')?.trim() ?? 'C:\\Program Files (x86)',
      architecture: (
        getEnvValue(env, 'PROCESSOR_ARCHITEW6432') ??
        getEnvValue(env, 'PROCESSOR_ARCHITECTURE') ??
        ''
      ).toLowerCase(),
    }
  }

  private async probeKnownWindowsPaths(
    host: LocatableId,
  ): Promise<AiBinaryResolution | undefined> {
    const agent = programOf(host)
    const env = this.gateway.getBaseEnv()
    const dirs = this.windowsInstallDirs()

    const native = await this.firstExistingWindowsPath(agent.windows.nativeExecutables(dirs))
    if (native !== undefined) return native
    for (const root of agent.windows.versionedInstall?.roots(dirs) ?? []) {
      const versioned = await this.resolveVersionedInstall(host, root)
      if (versioned !== undefined) return versioned
    }

    const npmDirectories = dedupeWindowsPaths([
      windowsJoin(dirs.appData, 'npm'),
      windowsJoin(dirs.userProfile, 'AppData', 'Roaming', 'npm'),
      getEnvValue(env, 'npm_config_prefix')?.trim() ?? '',
      windowsJoin(dirs.programFiles, 'nodejs', 'node_global'),
      windowsJoin(dirs.programFilesX86, 'nodejs', 'node_global'),
      windowsJoin(dirs.userProfile, '.volta', 'tools', 'image', 'packages', agent.command, 'lib'),
      ...this.pnpmGlobalDirectories(dirs.localAppData, dirs.appData),
    ])
    for (const directory of npmDirectories) {
      const packaged = await this.resolvePackageFromDirectory(host, directory)
      if (packaged !== undefined) return packaged
    }
    return undefined
  }

  /** The newest complete version inside an install that carries its own runtime. */
  private async resolveVersionedInstall(
    host: LocatableId,
    root: string,
  ): Promise<AiBinaryLaunchSpec | undefined> {
    const install = programOf(host).windows.versionedInstall
    if (install === undefined || root.length === 0) return undefined
    if (this.gateway.listDirectoryNames === undefined) return undefined
    const versionsFolder = install.versionsFolder(root)
    const names = await this.gateway.listDirectoryNames(versionsFolder)
    for (const name of install.newestFirst(names)) {
      const { executable, entrypoint } = install.launch(windowsJoin(versionsFolder, name))
      if (
        (await this.firstExistingWindowsPath([executable])) !== undefined &&
        (await this.firstExistingWindowsPath([entrypoint])) !== undefined
      ) {
        return { binaryPath: executable, argsPrefix: [entrypoint] }
      }
    }
    return undefined
  }

  /** The agent's package payload under an npm-style folder: a native .exe, or a JS entrypoint run by node. */
  private async resolvePackageFromDirectory(
    host: LocatableId,
    npmDirectory: string,
  ): Promise<AiBinaryResolution | undefined> {
    if (npmDirectory.length === 0) return undefined
    const entrypoint = await this.firstExistingWindowsPath(
      programOf(host).windows.packageEntrypoints(npmDirectory, this.windowsInstallDirs()),
    )
    if (entrypoint === undefined) return undefined
    if (/\.exe$/iu.test(entrypoint)) return entrypoint
    return await this.wrapWindowsNodeEntrypoint(entrypoint)
  }

  private async wrapWindowsNodeEntrypoint(
    entrypoint: string,
  ): Promise<AiBinaryLaunchSpec | undefined> {
    const nodePath = await this.resolveWindowsNodePath()
    return nodePath === undefined
      ? undefined
      : { binaryPath: nodePath, argsPrefix: [entrypoint] }
  }

  private async resolveWindowsNodePath(): Promise<string | undefined> {
    if (typeof this.windowsNodePath === 'string') {
      if (await this.isExistingFile(this.windowsNodePath)) {
        return this.windowsNodePath
      }
      this.windowsNodePath = undefined
    }
    // Negative results are deliberately not retained. A user can install or
    // update Node while Obsidian stays open, and the next task must recover.
    if (this.windowsNodePath === null) this.windowsNodePath = undefined
    try {
      const result = await this.gateway.execCapture(
        'where.exe',
        ['node.exe'],
        WHICH_TIMEOUT_MS,
      )
      const detected = parseWindowsWhereOutput(result).find((path) => /\.exe$/iu.test(path))
      if (detected !== undefined) {
        this.windowsNodePath = detected
        return detected
      }
    } catch {
      // Known paths below cover stale GUI PATH values.
    }

    const env = this.gateway.getBaseEnv()
    const nodePath = await this.firstExistingWindowsPath([
      windowsJoin(getEnvValue(env, 'NVM_SYMLINK')?.trim(), 'node.exe'),
      windowsJoin(getEnvValue(env, 'ProgramFiles')?.trim() ?? 'C:\\Program Files', 'nodejs', 'node.exe'),
      windowsJoin(getEnvValue(env, 'LOCALAPPDATA')?.trim(), 'Programs', 'nodejs', 'node.exe'),
      windowsJoin(getEnvValue(env, 'USERPROFILE')?.trim(), '.volta', 'bin', 'node.exe'),
      windowsJoin(getEnvValue(env, 'USERPROFILE')?.trim(), 'scoop', 'apps', 'nodejs', 'current', 'node.exe'),
    ])
    this.windowsNodePath = nodePath
    return nodePath
  }

  private async firstExistingWindowsPath(
    candidates: readonly string[],
  ): Promise<string | undefined> {
    for (const candidate of dedupeWindowsPaths(candidates)) {
      try {
        if (await this.gateway.isFile(candidate)) return candidate
      } catch {
        // Inaccessible candidates are ordinary misses.
      }
    }
    return undefined
  }

  private async isExistingFile(candidate: string): Promise<boolean> {
    try {
      return await this.gateway.isFile(candidate)
    } catch {
      return false
    }
  }

  private pnpmGlobalDirectories(
    localAppData: string | undefined,
    appData: string | undefined,
  ): string[] {
    const directories: string[] = []
    // pnpm's global-dir generation is numeric and normally 5 today. Probe a
    // small bounded range so upgrades and older installations still resolve
    // through their linked node_modules directory without executing a .cmd
    // shim (which would reparse prompt text through cmd.exe).
    for (let generation = 1; generation <= 10; generation += 1) {
      directories.push(
        windowsJoin(localAppData, 'pnpm', 'global', String(generation)),
        windowsJoin(appData, 'pnpm', 'global', String(generation)),
      )
    }
    return directories
  }
}
