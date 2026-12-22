/** The host needs Windows, so these pin its contracts instead of running it. */
import { gunzipSync } from 'zlib'
import { TERMINAL_EXIT_SENTINEL } from '@/features/ai-task/services/NodeProcessGateway'
import { CLI_EXIT_FILE_ENV } from '@/features/ai-task/services/cliExit'
import {
  CONPTY_FRAME_INPUT,
  CONPTY_FRAME_RESIZE,
} from '@/features/ai-task/services/windows/ConPtyControlFrames'
import {
  buildConPtyHostEnv,
  CONPTY_CONSTRAINED_LANGUAGE_EXIT_CODE,
  CONPTY_HOST_CSHARP,
  CONPTY_HOST_ENV_PREFIX,
  CONPTY_HOST_EXIT_SENTINEL,
  CONPTY_HOST_FAILURE_EXIT_CODE,
  CONPTY_HOST_LOADER,
  CONPTY_HOST_POWERSHELL_ARGS,
  CONPTY_HOST_SOURCE_ENV,
  CONPTY_PROBE_INPUT,
  CONPTY_PROBE_OK_MARKER,
  getEncodedConPtyHostSource,
  getWindowsPowerShellPath,
  parseWindowsBuildNumber,
} from '@/features/ai-task/services/windows/ConPtyHostSource'

const WINDOWS_ENV_VALUE_LIMIT = 32_767

describe('ConPTY host PowerShell invocation', () => {
  test('is a fixed loader with no double quotes for Node to re-escape', () => {
    expect(CONPTY_HOST_LOADER).not.toContain('"')
    expect(CONPTY_HOST_LOADER).not.toContain('\\')
    expect(CONPTY_HOST_POWERSHELL_ARGS).toEqual([
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      CONPTY_HOST_LOADER,
    ])
  })

  test('refuses Constrained Language Mode before compiling anything', () => {
    const languageCheck = CONPTY_HOST_LOADER.indexOf('FullLanguage')
    expect(languageCheck).toBeGreaterThanOrEqual(0)
    expect(languageCheck).toBeLessThan(CONPTY_HOST_LOADER.indexOf('Add-Type'))
    expect(CONPTY_HOST_LOADER).toContain(`exit ${CONPTY_CONSTRAINED_LANGUAGE_EXIT_CODE}`)
  })

  test('reads the source from the environment and exits with the host result', () => {
    expect(CONPTY_HOST_LOADER).toContain(`$env:${CONPTY_HOST_SOURCE_ENV}`)
    expect(CONPTY_HOST_LOADER).toContain('[Environment]::Exit([TaskChute.ConPtyHost]::Run())')
  })

  test('uses the absolute Windows PowerShell path', () => {
    expect(getWindowsPowerShellPath({ SystemRoot: 'D:\\WINDOWS\\' })).toBe(
      'D:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    )
    expect(getWindowsPowerShellPath({})).toBe(
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    )
  })
})

describe('ConPTY host environment', () => {
  test('carries the session parameters under the prefix the host clears', () => {
    const env = buildConPtyHostEnv({
      commandLine: '"C:\\claude.exe" "--" "hi"',
      cols: 120,
      rows: 40,
      transcriptPath: 'C:\\Temp/taskchute-run.log',
    })

    expect(env).toEqual({
      [CONPTY_HOST_SOURCE_ENV]: getEncodedConPtyHostSource(),
      TASKCHUTE_CONPTY_MODE: 'session',
      TASKCHUTE_CONPTY_COMMAND_LINE: '"C:\\claude.exe" "--" "hi"',
      TASKCHUTE_CONPTY_COLS: '120',
      TASKCHUTE_CONPTY_ROWS: '40',
      TASKCHUTE_CONPTY_TRANSCRIPT: 'C:\\Temp/taskchute-run.log',
    })
    for (const key of Object.keys(env)) {
      expect(key.startsWith(CONPTY_HOST_ENV_PREFIX)).toBe(true)
    }
    expect(CONPTY_HOST_CSHARP).toContain('ClearHostEnvironment();')
  })

  test('names the shell that takes over after the CLI, read before the CLI starts', () => {
    const env = buildConPtyHostEnv({
      commandLine: '"C:\\claude.exe"',
      cols: 80,
      rows: 24,
      transcriptPath: 'C:\\Temp/taskchute-run.log',
      thenShellCommandLine: '"C:\\pwsh.exe" "-NoLogo"',
    })

    expect(env.TASKCHUTE_CONPTY_THEN_SHELL).toBe('"C:\\pwsh.exe" "-NoLogo"')
    // Taken (and cleared) with the rest, so the CLI never sees it.
    const source = CONPTY_HOST_CSHARP
    expect(source.indexOf('TakeEnvironment("THEN_SHELL")')).toBeLessThan(source.indexOf('ClearHostEnvironment();'))
  })

  test('starts no shell once the terminal was closed, and reports a shell that cannot start as a host failure', () => {
    const source = CONPTY_HOST_CSHARP
    // Terminate() marks the console under the same lock Spawn() starts a process in.
    expect(source).toMatch(/public void Terminate\(\)\s*\{\s*lock \(sync\)\s*\{\s*terminated = true;/)
    expect(source).toMatch(/public bool Spawn\(string commandLine\)\s*\{\s*lock \(sync\)\s*\{\s*if \(terminated\)\s*\{\s*return false;/)
    expect(source).toContain('if (handoffFailed || !GetExitCodeProcess(console.Process, out exitCode))')
    // The tab-name watcher follows the shell that took over, and stops after it.
    expect(source).toMatch(/Process = process\.hProcess;\s*ProcessId = process\.dwProcessId;/)
    expect(source).toMatch(/int current = console\.ProcessId;\s*if \(current != shellPid\)/)
    expect(source.indexOf('foreground.Stop();')).toBeGreaterThan(source.indexOf('console.Spawn(thenShell)'))
  })

  test('resets the screen between a CLI that failed and the shell, inside the pseudo console', () => {
    const source = CONPTY_HOST_CSHARP
    // Only after a failure: a clean exit hands over exactly as before.
    expect(source).toMatch(
      /if \(!GetExitCodeProcess\(console\.Process, out cliExitCode\) \|\| cliExitCode != 0\)\s*\{\s*ResetScreen\(console\);\s*\}\s*try\s*\{\s*if \(console\.Spawn\(thenShell\)\)/,
    )
    expect(source).toContain(
      String.raw`private const string ScreenReset = "\u0018\u001b[s\u001b[?1003;1006l\u001b[?1049l\u001b[!p";`,
    )

    const reset = source.slice(source.indexOf('private static void ResetScreen('), source.indexOf('private static int Probe('))
    // The system's own cmd.exe, never one from PATH or the working folder.
    expect(reset).toContain('Path.Combine(Environment.SystemDirectory, "cmd.exe")')
    // Spawn() refuses once the terminal was closed, and a reset that hangs is ended.
    expect(reset).toMatch(
      /if \(console\.Spawn\(.*\/d \/q \/c.*ScreenReset.*\)\s*&& WaitForSingleObject\(console\.Process, ScreenResetLimitMs\) != WAIT_OBJECT_0\)\s*\{\s*TerminateProcess\(console\.Process, 1\);/,
    )
    expect(source).toContain('private const int ScreenResetLimitMs = 3000;')
    // A reset that cannot start does not keep the shell from starting.
    expect(reset).toContain('catch (Exception)')
  })

  test('in a goal or project session, says when the CLI ended before the shell takes over (LEV-607)', () => {
    const source = CONPTY_HOST_CSHARP
    expect(source).toContain(`private const string CliExitFileEnv = "${CLI_EXIT_FILE_ENV}";`)
    expect(source).toContain(String.raw`private const string CliExitMarker = "\u001b]6973;taskchute-cli-exit\u0007";`)
    // Read and cleared before the CLI starts, so the CLI never sees it.
    const read = source.indexOf('Environment.GetEnvironmentVariable(CliExitFileEnv)')
    expect(read).toBeGreaterThan(0)
    const cleared = source.indexOf('Environment.SetEnvironmentVariable(CliExitFileEnv, null);')
    expect(cleared).toBeGreaterThan(read)
    expect(cleared).toBeLessThan(source.indexOf('ClearHostEnvironment();'))
    // Only a session's, after its CLI, before the shell.
    expect(source).toMatch(
      /WaitForSingleObject\(console\.Process, INFINITE\);[\s\S]*?if \(!string\.IsNullOrEmpty\(thenShell\)\)\s*\{\s*if \(!string\.IsNullOrEmpty\(cliExitFile\)\)\s*\{\s*ReportCliExit\(console, output, cliExitFile\);\s*\}/,
    )

    const report = source.slice(source.indexOf('private static void ReportCliExit('), source.indexOf('private static void WriteExitSentinel('))
    expect(report).toContain('File.WriteAllText(path, code.ToString() + " " + seconds.ToString() + "\\n");')
    // The marker comes after the CLI's last output, through the pump, between two of its writes.
    // The file is written first: the plugin reads it on the marker.
    expect(report).toMatch(/File\.WriteAllText\(path, [^\n]*\);\s*(\/\/[^\n]*\s*)*output\.WaitForQuiet\(ExitQuietMs, ExitQuietLimitMs\);\s*output\.Write\(CliExitMarker\);/)
    expect(source).toMatch(/lock \(writeLock\)\s*\{\s*WriteAll\(destination, buffer, read\);/)
    expect(source).toMatch(/public void Write\(string text\)[\s\S]*?lock \(writeLock\)\s*\{\s*WriteAll\(destination, bytes, bytes\.Length\);/)
    // The shell after it is no run of the task.
    expect(report).toContain('Environment.SetEnvironmentVariable("TCO_TASK_ID", null);')
    expect(report).toContain('Environment.SetEnvironmentVariable("TCO_RUN_ID", null);')
  })

  test('lets Ctrl+C reach the CLI even when the host was started with it ignored', () => {
    const source = CONPTY_HOST_CSHARP
    const restore = source.indexOf('SetConsoleCtrlHandler(IntPtr.Zero, false);')
    expect(restore).toBeGreaterThan(source.indexOf('private static int RunSession('))
    expect(restore).toBeLessThan(source.indexOf('PseudoConsole.Start(commandLine, cols, rows)'))
  })

  test('probe mode carries no session', () => {
    expect(buildConPtyHostEnv({ probe: true })).toEqual({
      [CONPTY_HOST_SOURCE_ENV]: getEncodedConPtyHostSource(),
      TASKCHUTE_CONPTY_MODE: 'probe',
    })
  })

  test('the compressed source round-trips and fits one environment variable', () => {
    const encoded = getEncodedConPtyHostSource()

    expect(gunzipSync(Buffer.from(encoded, 'base64')).toString('utf8')).toBe(
      CONPTY_HOST_CSHARP,
    )
    // Keep headroom under the per-variable limit.
    expect(encoded.length).toBeLessThan(WINDOWS_ENV_VALUE_LIMIT / 2)
  })
})

describe('ConPTY host C# source', () => {
  test('shares the exit sentinel with TerminalDispatcher', () => {
    expect(CONPTY_HOST_EXIT_SENTINEL).toBe(TERMINAL_EXIT_SENTINEL)
    expect(CONPTY_HOST_CSHARP).toContain(
      `private const string ExitSentinel = "${TERMINAL_EXIT_SENTINEL}";`,
    )
  })

  test('embeds the protocol constants the TypeScript side encodes', () => {
    expect(CONPTY_HOST_CSHARP).toContain(`private const int FrameInput = ${CONPTY_FRAME_INPUT};`)
    expect(CONPTY_HOST_CSHARP).toContain(`private const int FrameResize = ${CONPTY_FRAME_RESIZE};`)
    expect(CONPTY_HOST_CSHARP).toContain(`private const string ProbeInput = "${CONPTY_PROBE_INPUT}";`)
    expect(CONPTY_HOST_CSHARP).toContain(`private const string ProbeOk = "${CONPTY_PROBE_OK_MARKER}";`)
    expect(CONPTY_HOST_CSHARP).toContain(
      `private const int HostFailureExitCode = ${CONPTY_HOST_FAILURE_EXIT_CODE};`,
    )
  })

  test('keeps the CLI off the host handles and inside a kill-on-close job', () => {
    expect(CONPTY_HOST_CSHARP).toContain('startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;')
    expect(CONPTY_HOST_CSHARP).toMatch(/CreateProcessW\(null, mutableCommandLine, IntPtr\.Zero, IntPtr\.Zero, false,/)
    expect(CONPTY_HOST_CSHARP).toContain('JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE')
    expect(CONPTY_HOST_CSHARP).toContain('CREATE_SUSPENDED')
  })

  test('uses no syntax newer than the C# 5 compiler behind Add-Type', () => {
    const code = CONPTY_HOST_CSHARP.replace(/\/\/.*$/gmu, '')
    expect(code).not.toMatch(/\$"/u) // string interpolation
    expect(code).not.toMatch(/\?\./u) // null-conditional
    expect(code).not.toMatch(/\bnameof\s*\(/u)
    expect(code).not.toMatch(/\bout\s+var\b/u)
    expect(code).not.toMatch(/\)\s*=>/u) // expression-bodied members and lambdas
    expect(code).not.toMatch(/\?\?=/u)
    expect(code).not.toContain('${')
  })
})

describe('parseWindowsBuildNumber', () => {
  test('reads the build from os.release()', () => {
    expect(parseWindowsBuildNumber('10.0.22631')).toBe(22631)
    expect(parseWindowsBuildNumber('10.0.17763 ')).toBe(17763)
  })

  test('returns null for anything else', () => {
    expect(parseWindowsBuildNumber('')).toBeNull()
    expect(parseWindowsBuildNumber('Windows 11')).toBeNull()
  })
})
