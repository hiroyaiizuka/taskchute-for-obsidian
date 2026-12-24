var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __commonJS = (cb, mod) => function __require() {
  return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// ../../../../Library/Application Support/orca/chat-scratch/ed3ec43db4dad513c298795619c67b5e/tc-ready.x7ixIkwo/opus-proof/slow-p1/bench/src/obsidian-stub.cjs
var require_obsidian_stub = __commonJS({
  "../../../../Library/Application Support/orca/chat-scratch/ed3ec43db4dad513c298795619c67b5e/tc-ready.x7ixIkwo/opus-proof/slow-p1/bench/src/obsidian-stub.cjs"(exports2, module2) {
    var isMacOS = process.platform === "darwin";
    module2.exports = { Platform: { isDesktop: true, isDesktopApp: true, isMobile: false, isMacOS, isLinux: !isMacOS, isWin: false }, getLanguage: () => "ja" };
  }
});

// src/features/ai-task/services/WorkspaceFileService.ts
var MAX_WORKSPACE_FILE_BYTES = 2 * 1024 * 1024;
var WorkspaceFileVersionConflictError = class extends Error {
  constructor() {
    super("Workspace file changed on disk; reload it before saving");
    this.name = "WorkspaceFileVersionConflictError";
  }
};

// src/features/ai-task/services/NodeProcessGateway.ts
var import_obsidian3 = __toESM(require_obsidian_stub());

// src/utils/stableTimer.ts
var timeoutRecords = /* @__PURE__ */ new Map();
var nextStableTimeoutId = -1e9;
function getStableTimerWindow() {
  return window;
}
function createStableTimeoutId() {
  const timeoutId = nextStableTimeoutId;
  nextStableTimeoutId -= 1;
  return timeoutId;
}
var stableTimeoutSource = {
  setTimeout: (callback, timeoutMs) => {
    const timerWindow = getStableTimerWindow();
    const stableTimeoutId = createStableTimeoutId();
    const nativeTimeoutId = timerWindow.setTimeout(() => {
      timeoutRecords.delete(stableTimeoutId);
      callback();
    }, timeoutMs);
    timeoutRecords.set(stableTimeoutId, { timerWindow, nativeTimeoutId });
    return stableTimeoutId;
  },
  clearTimeout: (timeoutId) => {
    const record = timeoutRecords.get(timeoutId);
    if (!record) {
      getStableTimerWindow().clearTimeout(timeoutId);
      return;
    }
    timeoutRecords.delete(timeoutId);
    record.timerWindow.clearTimeout(record.nativeTimeoutId);
  }
};

// src/features/ai-task/services/AiRunEnv.ts
var TASK_ID_ENV = "TCO_TASK_ID";
var RUN_ID_ENV = "TCO_RUN_ID";

// src/features/ai-task/services/process/parseDescendantSnapshot.ts
function parseDescendantSnapshot(output, rootPid) {
  const childrenByParent = /* @__PURE__ */ new Map();
  for (const line of output.split("\n")) {
    const match = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/u);
    if (!match) continue;
    const pid = Number(match[1]);
    const parentPid = Number(match[2]);
    const children = childrenByParent.get(parentPid) ?? [];
    children.push({ pid, birthToken: match[3].trim() });
    childrenByParent.set(parentPid, children);
  }
  const descendants = [];
  const pending = [...childrenByParent.get(rootPid) ?? []];
  const seen = /* @__PURE__ */ new Set([rootPid]);
  while (pending.length > 0) {
    const identity = pending.pop();
    if (identity === void 0 || identity.pid < 1 || seen.has(identity.pid)) {
      continue;
    }
    seen.add(identity.pid);
    descendants.push(identity);
    pending.push(...childrenByParent.get(identity.pid) ?? []);
  }
  return descendants;
}

// src/features/ai-task/services/cliExit.ts
var CLI_EXIT_FILE_ENV = "TASKCHUTE_AI_CLI_EXIT_FILE";
var CLI_EXIT_MARKER = "\x1B]6973;taskchute-cli-exit\x07";
function cliExitFileName(runId) {
  return `taskchute-${runId}.cli-exit`;
}
var CLI_EXIT_FILE_NAME_PATTERN = /^taskchute-[A-Za-z0-9_-]+\.cli-exit$/;

// src/features/ai-task/services/ptyPlatform.ts
var import_obsidian = __toESM(require_obsidian_stub());
function isPtyPlatformSupported(platform) {
  return platform === "darwin" || platform === "linux" || platform === "win32";
}

// src/features/ai-task/services/windows/ConPtyControlFrames.ts
var CONPTY_FRAME_INPUT = 1;
var CONPTY_FRAME_RESIZE = 2;
var CONPTY_FRAME_HEADER_BYTES = 5;
function encodeConPtyInputFrame(text) {
  const payload = encodeUtf8(text);
  const frame = new Uint8Array(CONPTY_FRAME_HEADER_BYTES + payload.length);
  frame[0] = CONPTY_FRAME_INPUT;
  writeUint32BigEndian(frame, 1, payload.length);
  frame.set(payload, CONPTY_FRAME_HEADER_BYTES);
  return frame;
}
function writeUint32BigEndian(target, offset, value) {
  target[offset] = value >>> 24 & 255;
  target[offset + 1] = value >>> 16 & 255;
  target[offset + 2] = value >>> 8 & 255;
  target[offset + 3] = value & 255;
}
function encodeUtf8(text) {
  const bytes = [];
  for (let index = 0; index < text.length; index += 1) {
    let codePoint = text.charCodeAt(index);
    if (codePoint >= 55296 && codePoint <= 56319) {
      const next = index + 1 < text.length ? text.charCodeAt(index + 1) : 0;
      if (next >= 56320 && next <= 57343) {
        codePoint = 65536 + (codePoint - 55296 << 10) + (next - 56320);
        index += 1;
      } else {
        codePoint = 65533;
      }
    } else if (codePoint >= 56320 && codePoint <= 57343) {
      codePoint = 65533;
    }
    if (codePoint < 128) {
      bytes.push(codePoint);
    } else if (codePoint < 2048) {
      bytes.push(192 | codePoint >> 6, 128 | codePoint & 63);
    } else if (codePoint < 65536) {
      bytes.push(
        224 | codePoint >> 12,
        128 | codePoint >> 6 & 63,
        128 | codePoint & 63
      );
    } else {
      bytes.push(
        240 | codePoint >> 18,
        128 | codePoint >> 12 & 63,
        128 | codePoint >> 6 & 63,
        128 | codePoint & 63
      );
    }
  }
  return Uint8Array.from(bytes);
}

// src/features/ai-task/services/broker-source/EmbeddedProgramSource.ts
var import_obsidian2 = __toESM(require_obsidian_stub());
function zlibModule() {
  if (!import_obsidian2.Platform.isDesktop) {
    throw new Error("The AI terminal broker is desktop only; zlib is unavailable here.");
  }
  return require("zlib");
}
function gzipBase64(source) {
  return zlibModule().gzipSync(source, { level: 9 }).toString("base64");
}
var INFLATE_PROGRAM_SOURCE = String.raw`function inflateProgram(encoded) {
  return require('zlib').gunzipSync(Buffer.from(encoded, 'base64')).toString('utf8');
}`;

// src/features/ai-task/services/dispatchers/TerminalShellBootstrap.ts
var TERMINAL_ARGV_BOOTSTRAP_MARKER = "TASKCHUTE_AI_ARGV_BOOTSTRAP_V1";
var TERMINAL_ARGV_BOOTSTRAP_ARG_ZERO = "taskchute-ai";
var TERMINAL_RESET = "\x1B[s\x1B[?1003;1006l\x1B[?1049l\x1B[!p";
var POSIX_TERMINAL_BOOTSTRAP = [
  `_taskchute_marker=${TERMINAL_ARGV_BOOTSTRAP_MARKER}`,
  "_taskchute_shell=$1",
  "_taskchute_resolved=$2",
  "_taskchute_command=$3",
  "_taskchute_fallback=$4",
  "_taskchute_prefix_count=$5",
  "shift 5",
  // A goal or project session's (LEV-607): kept here, out of the CLI's sight.
  `_taskchute_exit_file=\${${CLI_EXIT_FILE_ENV}-}`,
  `unset ${CLI_EXIT_FILE_ENV}`,
  "_taskchute_mode=",
  "_taskchute_candidate=",
  'if [ -n "$_taskchute_command" ]; then',
  '  _taskchute_candidate=$(command -v "$_taskchute_command" 2>/dev/null || :)',
  "fi",
  'if [ -n "$_taskchute_candidate" ] && [ -x "$_taskchute_candidate" ]; then',
  "  _taskchute_executable=$_taskchute_candidate",
  "  _taskchute_mode=command",
  'elif [ -x "$_taskchute_resolved" ]; then',
  "  _taskchute_executable=$_taskchute_resolved",
  "  _taskchute_mode=resolved",
  "else",
  "  _taskchute_candidate=",
  '  if [ -n "$_taskchute_fallback" ]; then',
  '    _taskchute_candidate=$(command -v "$_taskchute_fallback" 2>/dev/null || :)',
  "  fi",
  '  if [ -n "$_taskchute_candidate" ] && [ -x "$_taskchute_candidate" ]; then',
  "    _taskchute_executable=$_taskchute_candidate",
  "    _taskchute_mode=command",
  '  elif [ -e "$_taskchute_resolved" ]; then',
  '    printf "TaskChute AI CLI is not executable: %s\\n" "$_taskchute_resolved" >&2',
  "    exit 126",
  "  else",
  '    printf "TaskChute AI CLI was not found: %s\\n" "${_taskchute_command:-$_taskchute_resolved}" >&2',
  "    exit 127",
  "  fi",
  "fi",
  // The PTY can deliver Ctrl+C to both the CLI and this `-c` shell when job
  // control is unavailable. A caught trap is reset to the default disposition
  // for the external CLI, so the CLI still receives SIGINT while the parent
  // survives long enough to replace itself with the normal interactive shell.
  "trap ':' INT",
  "_taskchute_stty=$(stty -g 2>/dev/null)",
  'if [ "$_taskchute_mode" = resolved ]; then',
  '  "$_taskchute_executable" "$@"',
  "else",
  '  shift "$_taskchute_prefix_count"',
  '  "$_taskchute_executable" "$@"',
  "fi",
  "_taskchute_status=$?",
  'if [ "$_taskchute_status" -ne 0 ]; then',
  // The input settings stay raw too, which takes Ctrl+C from the programs the
  // shell starts. `stty -g` does not hold the window size.
  '  [ -n "$_taskchute_stty" ] && stty "$_taskchute_stty" 2>/dev/null',
  `  printf '${TERMINAL_RESET.replace("", "\\030").replaceAll("\x1B", "\\033")}'`,
  // Its screen went away with the reset, so say it when a signal (128 + 1..64)
  // ended the CLI. Not for a closed terminal (129), Ctrl+C (130), or a CLI that
  // Ctrl+Z only suspended: 145-150 are the job control signals on macOS and Linux.
  '  if [ "$_taskchute_status" -gt 130 ] && [ "$_taskchute_status" -le 192 ] &&',
  '    { [ "$_taskchute_status" -lt 145 ] || [ "$_taskchute_status" -gt 150 ]; }; then',
  '    printf "TaskChute AI CLI ended unexpectedly (exit code %s)\\n" "$_taskchute_status" >&2',
  "  fi",
  "fi",
  // The session's AI ended, the terminal goes on as a shell: say when, and
  // leave the task's ids behind so a CLI started there later is not its run.
  // `>|` writes the file made for it even where the rc set noclobber.
  'if [ -n "$_taskchute_exit_file" ]; then',
  '  printf "%s %s\\n" "$_taskchute_status" "$(date +%s)" >| "$_taskchute_exit_file" 2>/dev/null',
  `  printf '${CLI_EXIT_MARKER.replace("\x1B", "\\033").replace("\x07", "\\007")}'`,
  "  unset TCO_TASK_ID TCO_RUN_ID",
  "fi",
  "trap - INT",
  // Keep the PTY alive after Claude/Codex exits. The replacement shell reads
  // the same login/interactive startup files and gives the user a normal
  // prompt in the existing terminal session.
  'exec "$_taskchute_shell" -i -l'
].join("\n");
var FISH_TERMINAL_BOOTSTRAP = [
  `set -l _taskchute_marker ${TERMINAL_ARGV_BOOTSTRAP_MARKER}`,
  `exec /bin/sh -c "$argv[1]" ${TERMINAL_ARGV_BOOTSTRAP_ARG_ZERO} $argv[2..-1]`
].join("\n");

// src/features/ai-task/services/windows/ConPtyHostSource.ts
var MIN_CONPTY_WINDOWS_BUILD = 17763;
var CONPTY_HOST_ENV_PREFIX = "TASKCHUTE_CONPTY_";
var CONPTY_HOST_SOURCE_ENV = `${CONPTY_HOST_ENV_PREFIX}HOST`;
var CONPTY_PROBE_INPUT = "TASKCHUTE_CONPTY_PROBE_INPUT";
var CONPTY_PROBE_OK_MARKER = "TASKCHUTE_CONPTY_OK";
var CONPTY_HOST_EXIT_SENTINEL = "__TASKCHUTE_AI_EXIT__";
var CONPTY_HOST_FAILURE_EXIT_CODE = 70;
var CONPTY_CONSTRAINED_LANGUAGE_EXIT_CODE = 65;
var CONPTY_HOST_CSHARP = String.raw`
using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace TaskChute
{
    public static class ConPtyHost
    {
        private const string EnvPrefix = "${CONPTY_HOST_ENV_PREFIX}";
        private const string ExitSentinel = "${CONPTY_HOST_EXIT_SENTINEL}";
        private const string ProbeInput = "${CONPTY_PROBE_INPUT}";
        private const string ProbeOk = "${CONPTY_PROBE_OK_MARKER}";
        private const string ProbeOutput = "TASKCHUTE_CONPTY_PROBE_OUTPUT";
        private const int HostFailureExitCode = ${CONPTY_HOST_FAILURE_EXIT_CODE};
        private const int FrameInput = ${CONPTY_FRAME_INPUT};
        private const int FrameResize = ${CONPTY_FRAME_RESIZE};
        private const int ControlDescriptor = 3;
        private const int MaxFramePayload = 16 * 1024 * 1024;
        private const int MaxDimension = 999;
        // Let conhost render its last frame before closing the pseudo console.
        private const int ExitQuietMs = 150;
        private const int ExitQuietLimitMs = 1000;
        private const int OutputDrainLimitMs = 3000;
        private const int ScreenResetLimitMs = 3000;
        private const string ScreenReset = "${TERMINAL_RESET.replace("", "\\u0018").replaceAll("\x1B", "\\u001b")}";
        private const string CliExitFileEnv = "${CLI_EXIT_FILE_ENV}";
        private const string CliExitMarker = "${CLI_EXIT_MARKER.replace("\x1B", "\\u001b").replace("\x07", "\\u0007")}";

        private const uint EXTENDED_STARTUPINFO_PRESENT = 0x00080000;
        private const uint CREATE_SUSPENDED = 0x00000004;
        private const int STARTF_USESTDHANDLES = 0x00000100;
        private const int PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE = 0x00020016;
        private const int STD_OUTPUT_HANDLE = -11;
        private const int STD_ERROR_HANDLE = -12;
        private const uint INFINITE = 0xFFFFFFFF;
        private const uint WAIT_OBJECT_0 = 0;
        private const int JobObjectExtendedLimitInformation = 9;
        private const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
        private const byte CRT_FOPEN = 0x01;
        // How often the foreground sidecar is refreshed (macOS asks ps every 2 s).
        private const int ForegroundPollMs = 1000;
        private const uint TH32CS_SNAPPROCESS = 0x00000002;
        private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
        private const int ProcessCommandLineInformation = 60;

        [StructLayout(LayoutKind.Sequential)]
        private struct COORD
        {
            public short X;
            public short Y;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct STARTUPINFO
        {
            public int cb;
            public IntPtr lpReserved;
            public IntPtr lpDesktop;
            public IntPtr lpTitle;
            public int dwX;
            public int dwY;
            public int dwXSize;
            public int dwYSize;
            public int dwXCountChars;
            public int dwYCountChars;
            public int dwFillAttribute;
            public int dwFlags;
            public ushort wShowWindow;
            public ushort cbReserved2;
            public IntPtr lpReserved2;
            public IntPtr hStdInput;
            public IntPtr hStdOutput;
            public IntPtr hStdError;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct STARTUPINFOEX
        {
            public STARTUPINFO StartupInfo;
            public IntPtr lpAttributeList;
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct PROCESSENTRY32W
        {
            public int dwSize;
            public int cntUsage;
            public int th32ProcessID;
            public IntPtr th32DefaultHeapID;
            public int th32ModuleID;
            public int cntThreads;
            public int th32ParentProcessID;
            public int pcPriClassBase;
            public int dwFlags;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
            public string szExeFile;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct PROCESS_INFORMATION
        {
            public IntPtr hProcess;
            public IntPtr hThread;
            public int dwProcessId;
            public int dwThreadId;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct IO_COUNTERS
        {
            public ulong ReadOperationCount;
            public ulong WriteOperationCount;
            public ulong OtherOperationCount;
            public ulong ReadTransferCount;
            public ulong WriteTransferCount;
            public ulong OtherTransferCount;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
        {
            public long PerProcessUserTimeLimit;
            public long PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize;
            public UIntPtr MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass;
            public uint SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        {
            public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
            public IO_COUNTERS IoInfo;
            public UIntPtr ProcessMemoryLimit;
            public UIntPtr JobMemoryLimit;
            public UIntPtr PeakProcessMemoryUsed;
            public UIntPtr PeakJobMemoryUsed;
        }

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CreatePipe(out IntPtr hReadPipe, out IntPtr hWritePipe, IntPtr lpPipeAttributes, int nSize);

        [DllImport("kernel32.dll")]
        private static extern int CreatePseudoConsole(COORD size, IntPtr hInput, IntPtr hOutput, uint dwFlags, out IntPtr phPC);

        [DllImport("kernel32.dll")]
        private static extern int ResizePseudoConsole(IntPtr hPC, COORD size);

        [DllImport("kernel32.dll")]
        private static extern void ClosePseudoConsole(IntPtr hPC);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool InitializeProcThreadAttributeList(IntPtr lpAttributeList, int dwAttributeCount, int dwFlags, ref IntPtr lpSize);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool UpdateProcThreadAttribute(IntPtr lpAttributeList, uint dwFlags, IntPtr attribute, IntPtr lpValue, IntPtr cbSize, IntPtr lpPreviousValue, IntPtr lpReturnSize);

        [DllImport("kernel32.dll")]
        private static extern void DeleteProcThreadAttributeList(IntPtr lpAttributeList);

        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern bool CreateProcessW(string lpApplicationName, StringBuilder lpCommandLine, IntPtr lpProcessAttributes, IntPtr lpThreadAttributes, bool bInheritHandles, uint dwCreationFlags, IntPtr lpEnvironment, string lpCurrentDirectory, ref STARTUPINFOEX lpStartupInfo, out PROCESS_INFORMATION lpProcessInformation);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool ReadFile(IntPtr hFile, [Out] byte[] lpBuffer, int nNumberOfBytesToRead, out int lpNumberOfBytesRead, IntPtr lpOverlapped);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool WriteFile(IntPtr hFile, byte[] lpBuffer, int nNumberOfBytesToWrite, out int lpNumberOfBytesWritten, IntPtr lpOverlapped);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CloseHandle(IntPtr hObject);

        [DllImport("kernel32.dll")]
        private static extern uint WaitForSingleObject(IntPtr hObject, uint dwMilliseconds);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetConsoleCtrlHandler(IntPtr handlerRoutine, bool add);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr CreateToolhelp32Snapshot(uint dwFlags, int th32ProcessID);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool Process32FirstW(IntPtr hSnapshot, ref PROCESSENTRY32W lppe);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool Process32NextW(IntPtr hSnapshot, ref PROCESSENTRY32W lppe);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, int dwProcessId);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool GetProcessTimes(IntPtr hProcess, out long lpCreationTime, out long lpExitTime, out long lpKernelTime, out long lpUserTime);

        [DllImport("ntdll.dll")]
        private static extern int NtQueryInformationProcess(IntPtr processHandle, int processInformationClass, IntPtr processInformation, int processInformationLength, out int returnLength);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool TerminateProcess(IntPtr hProcess, uint uExitCode);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern int ResumeThread(IntPtr hThread);

        [DllImport("kernel32.dll")]
        private static extern IntPtr GetStdHandle(int nStdHandle);

        [DllImport("kernel32.dll")]
        private static extern void GetStartupInfoW(out STARTUPINFO lpStartupInfo);

        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern IntPtr CreateJobObjectW(IntPtr lpJobAttributes, string lpName);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetInformationJobObject(IntPtr hJob, int jobObjectInfoClass, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION lpJobObjectInfo, int cbJobObjectInfoLength);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool TerminateJobObject(IntPtr hJob, uint uExitCode);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
        private static extern IntPtr GetModuleHandleW(string lpModuleName);

        [DllImport("kernel32.dll", CharSet = CharSet.Ansi, BestFitMapping = false)]
        private static extern IntPtr GetProcAddress(IntPtr hModule, string lpProcName);

        public static int Run()
        {
            string mode = TakeEnvironment("MODE");
            string commandLine = TakeEnvironment("COMMAND_LINE");
            string cols = TakeEnvironment("COLS");
            string rows = TakeEnvironment("ROWS");
            string transcriptPath = TakeEnvironment("TRANSCRIPT");
            string thenShell = TakeEnvironment("THEN_SHELL");
            // A goal or project session's (LEV-607), kept out of the CLI's sight.
            string cliExitFile = Environment.GetEnvironmentVariable(CliExitFileEnv);
            Environment.SetEnvironmentVariable(CliExitFileEnv, null);
            ClearHostEnvironment();
            try
            {
                if (!HasPseudoConsoleApi())
                {
                    return Fail("this Windows build has no pseudo console (ConPTY) API");
                }
                IntPtr control = FindInheritedControlPipe();
                if (control == IntPtr.Zero)
                {
                    return Fail("the control pipe was not inherited");
                }
                if (mode == "probe")
                {
                    return Probe(control);
                }
                if (string.IsNullOrEmpty(commandLine))
                {
                    return Fail("no command line was provided");
                }
                return RunSession(
                    control,
                    commandLine,
                    ParseDimension(cols, 80),
                    ParseDimension(rows, 24),
                    transcriptPath,
                    thenShell,
                    cliExitFile);
            }
            catch (Exception error)
            {
                return Fail(error.Message);
            }
        }

        private static int RunSession(IntPtr control, string commandLine, short cols, short rows, string transcriptPath, string thenShell, string cliExitFile)
        {
            // Ctrl+C in the terminal must reach the CLI (and the shell after
            // it). A process started in a new process group ignores Ctrl+C and
            // hands that on to its children; this restores normal handling
            // for the processes started below, which inherit it.
            SetConsoleCtrlHandler(IntPtr.Zero, false);
            FileStream transcript = OpenTranscript(transcriptPath);
            PseudoConsole console;
            try
            {
                console = PseudoConsole.Start(commandLine, cols, rows);
            }
            catch (Exception error)
            {
                CloseQuietly(transcript);
                return Fail(error.Message);
            }

            OutputPump output = new OutputPump(console.OutputRead, GetStdHandle(STD_OUTPUT_HANDLE), transcript, null);
            StartBackground(output.Run);
            ControlPump controlPump = new ControlPump(control, console);
            StartBackground(controlPump.Run);
            ForegroundWatcher foreground = null;
            if (!string.IsNullOrEmpty(transcriptPath))
            {
                foreground = new ForegroundWatcher(console, transcriptPath + ".fg");
                StartBackground(foreground.Run);
            }

            WaitForSingleObject(console.Process, INFINITE);
            // Like the POSIX bootstrap's exec "$SHELL" -i -l: once the CLI
            // exits, a shell takes over the same terminal, and the session
            // ends with it. Not after the plugin closed the terminal (the
            // CLI exited because it was stopped), and a shell that cannot
            // start ends the session as a host failure, not as the CLI's.
            bool handoffFailed = false;
            if (!string.IsNullOrEmpty(thenShell))
            {
                if (!string.IsNullOrEmpty(cliExitFile))
                {
                    ReportCliExit(console, output, cliExitFile);
                }
                uint cliExitCode;
                if (!GetExitCodeProcess(console.Process, out cliExitCode) || cliExitCode != 0)
                {
                    ResetScreen(console);
                }
                try
                {
                    if (console.Spawn(thenShell))
                    {
                        WaitForSingleObject(console.Process, INFINITE);
                    }
                }
                catch (Exception error)
                {
                    handoffFailed = true;
                    WriteText(GetStdHandle(STD_ERROR_HANDLE), "TaskChute ConPTY host: " + error.Message + "\r\n");
                }
            }
            if (foreground != null)
            {
                foreground.Stop();
            }
            uint exitCode;
            if (handoffFailed || !GetExitCodeProcess(console.Process, out exitCode))
            {
                exitCode = (uint)HostFailureExitCode;
            }
            output.WaitForQuiet(ExitQuietMs, ExitQuietLimitMs);
            console.Close();
            output.Finished.WaitOne(OutputDrainLimitMs);
            output.DetachTranscript();
            CloseQuietly(transcript);
            // Closing the job ends anything the CLI left running.
            console.ReleaseJob();
            WriteExitSentinel(exitCode);
            return unchecked((int)exitCode);
        }

        // A CLI that died without cleaning up leaves its full screen and mouse
        // reports on (LEV-566). The pseudo console keeps those modes too, so a
        // process inside it has to print the reset: written straight to our
        // stdout, it would leave the two disagreeing about the screen.
        private static void ResetScreen(PseudoConsole console)
        {
            string cmd = Path.Combine(Environment.SystemDirectory, "cmd.exe");
            try
            {
                if (console.Spawn("\"" + cmd + "\" /d /q /c \"<nul set /p \"=" + ScreenReset + "\"\"")
                    && WaitForSingleObject(console.Process, ScreenResetLimitMs) != WAIT_OBJECT_0)
                {
                    TerminateProcess(console.Process, 1);
                }
            }
            catch (Exception)
            {
                // The shell still starts, on the screen as the CLI left it.
            }
        }

        private static int Probe(IntPtr control)
        {
            ControlReader reader = new ControlReader(control);
            byte[] expected = Encoding.UTF8.GetBytes(ProbeInput);
            byte[] header = new byte[5];
            if (!reader.ReadExact(header, header.Length) || header[0] != FrameInput || ReadLength(header) != expected.Length)
            {
                return Fail("the control pipe carried no probe frame");
            }
            byte[] payload = new byte[expected.Length];
            if (!reader.ReadExact(payload, payload.Length) || Encoding.UTF8.GetString(payload) != ProbeInput)
            {
                return Fail("the control pipe carried an unexpected probe frame");
            }

            string shell = Environment.GetEnvironmentVariable("ComSpec");
            if (string.IsNullOrEmpty(shell) || shell.IndexOf('"') >= 0)
            {
                shell = Path.Combine(Environment.SystemDirectory, "cmd.exe");
            }
            PseudoConsole console = PseudoConsole.Start("\"" + shell + "\" /d /c echo " + ProbeOutput, 80, 24);
            ProbeSink sink = new ProbeSink(ProbeOutput);
            OutputPump output = new OutputPump(console.OutputRead, IntPtr.Zero, null, sink.Append);
            StartBackground(output.Run);
            bool exited = WaitForSingleObject(console.Process, 10000) == WAIT_OBJECT_0;
            bool seen = sink.Seen.WaitOne(exited ? 3000 : 0);
            if (!exited)
            {
                console.Terminate();
            }
            console.Close();
            output.Finished.WaitOne(2000);
            console.ReleaseJob();
            if (!exited)
            {
                return Fail("the probe shell did not exit");
            }
            // The marker must arrive via the pseudo console, not an inherited stdout.
            if (!seen)
            {
                return Fail("the pseudo console did not relay the probe output");
            }
            WriteText(GetStdHandle(STD_OUTPUT_HANDLE), ProbeOk + "\n");
            return 0;
        }

        private sealed class PseudoConsole
        {
            public IntPtr Handle;
            public IntPtr InputWrite;
            public IntPtr OutputRead;
            public IntPtr Process;
            public volatile int ProcessId;
            private IntPtr job;
            private readonly object sync = new object();
            private bool closed;
            private bool terminated;

            public static PseudoConsole Start(string commandLine, short cols, short rows)
            {
                IntPtr inputRead;
                IntPtr inputWrite;
                IntPtr outputRead;
                IntPtr outputWrite;
                if (!CreatePipe(out inputRead, out inputWrite, IntPtr.Zero, 0))
                {
                    throw LastError("CreatePipe");
                }
                if (!CreatePipe(out outputRead, out outputWrite, IntPtr.Zero, 0))
                {
                    int code = Marshal.GetLastWin32Error();
                    CloseHandle(inputRead);
                    CloseHandle(inputWrite);
                    throw Win32Error("CreatePipe", code);
                }
                COORD size = new COORD();
                size.X = cols;
                size.Y = rows;
                IntPtr handle;
                int result = CreatePseudoConsole(size, inputRead, outputWrite, 0, out handle);
                // The pseudo console holds its own duplicates of these ends.
                CloseHandle(inputRead);
                CloseHandle(outputWrite);
                if (result != 0)
                {
                    CloseHandle(inputWrite);
                    CloseHandle(outputRead);
                    throw new InvalidOperationException("CreatePseudoConsole failed (0x" + result.ToString("X8") + ")");
                }

                PseudoConsole console = new PseudoConsole();
                console.Handle = handle;
                console.InputWrite = inputWrite;
                console.OutputRead = outputRead;
                console.job = CreateKillOnCloseJob();

                try
                {
                    console.Spawn(commandLine);
                    return console;
                }
                catch
                {
                    // Close our ends first: undrained output blocks ClosePseudoConsole on older builds.
                    CloseHandle(inputWrite);
                    CloseHandle(outputRead);
                    console.Close();
                    console.ReleaseJob();
                    throw;
                }
            }

            /**
             * Start a process attached to this pseudo console. The first one is
             * the CLI; a terminal that keeps going after it starts the shell
             * here once it exits (RunSession). False, with nothing started,
             * once Terminate() has run. Terminate() waits for a start in
             * progress, so the process it starts is ended with the rest.
             */
            public bool Spawn(string commandLine)
            {
                lock (sync)
                {
                    if (terminated)
                    {
                        return false;
                    }
                    SpawnLocked(commandLine);
                    return true;
                }
            }

            private void SpawnLocked(string commandLine)
            {
                IntPtr attributes = IntPtr.Zero;
                try
                {
                    IntPtr attributesSize = IntPtr.Zero;
                    InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref attributesSize);
                    attributes = Marshal.AllocHGlobal(attributesSize);
                    if (!InitializeProcThreadAttributeList(attributes, 1, 0, ref attributesSize))
                    {
                        Marshal.FreeHGlobal(attributes);
                        attributes = IntPtr.Zero;
                        throw LastError("InitializeProcThreadAttributeList");
                    }
                    if (!UpdateProcThreadAttribute(attributes, 0, new IntPtr(PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE), Handle, new IntPtr(IntPtr.Size), IntPtr.Zero, IntPtr.Zero))
                    {
                        throw LastError("UpdateProcThreadAttribute");
                    }

                    STARTUPINFOEX startup = new STARTUPINFOEX();
                    startup.StartupInfo.cb = Marshal.SizeOf(typeof(STARTUPINFOEX));
                    // Keep the CLI off this host's redirected stdio.
                    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
                    startup.lpAttributeList = attributes;

                    PROCESS_INFORMATION process;
                    StringBuilder mutableCommandLine = new StringBuilder(commandLine, commandLine.Length + 1);
                    if (!CreateProcessW(null, mutableCommandLine, IntPtr.Zero, IntPtr.Zero, false, EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED, IntPtr.Zero, Environment.CurrentDirectory, ref startup, out process))
                    {
                        throw LastError("CreateProcess");
                    }
                    // Assign while suspended so every descendant starts in the job.
                    if (job != IntPtr.Zero && !AssignProcessToJobObject(job, process.hProcess))
                    {
                        CloseHandle(job);
                        job = IntPtr.Zero;
                    }
                    ResumeThread(process.hThread);
                    CloseHandle(process.hThread);
                    IntPtr previous = Process;
                    Process = process.hProcess;
                    ProcessId = process.dwProcessId;
                    if (previous != IntPtr.Zero)
                    {
                        CloseHandle(previous);
                    }
                }
                finally
                {
                    if (attributes != IntPtr.Zero)
                    {
                        DeleteProcThreadAttributeList(attributes);
                        Marshal.FreeHGlobal(attributes);
                    }
                }
            }

            public void Resize(int cols, int rows)
            {
                COORD size = new COORD();
                size.X = (short)Math.Min(cols, MaxDimension);
                size.Y = (short)Math.Min(rows, MaxDimension);
                lock (sync)
                {
                    if (!closed)
                    {
                        ResizePseudoConsole(Handle, size);
                    }
                }
            }

            public void Close()
            {
                lock (sync)
                {
                    if (closed)
                    {
                        return;
                    }
                    closed = true;
                }
                // May block on older builds until the output pump drains the pipe.
                ClosePseudoConsole(Handle);
            }

            public void Terminate()
            {
                lock (sync)
                {
                    terminated = true;
                }
                if (job != IntPtr.Zero && TerminateJobObject(job, 1))
                {
                    return;
                }
                if (Process != IntPtr.Zero)
                {
                    TerminateProcess(Process, 1);
                }
            }

            public void ReleaseJob()
            {
                IntPtr current = Interlocked.Exchange(ref job, IntPtr.Zero);
                if (current != IntPtr.Zero)
                {
                    CloseHandle(current);
                }
            }
        }

        private sealed class OutputPump
        {
            private readonly IntPtr source;
            private readonly IntPtr destination;
            private readonly Action<byte[], int> observer;
            private FileStream transcript;
            private long lastOutputTicks = DateTime.UtcNow.Ticks;
            private readonly object writeLock = new object();
            public readonly ManualResetEvent Finished = new ManualResetEvent(false);

            public OutputPump(IntPtr source, IntPtr destination, FileStream transcript, Action<byte[], int> observer)
            {
                this.source = source;
                this.destination = destination;
                this.transcript = transcript;
                this.observer = observer;
            }

            public void Run()
            {
                byte[] buffer = new byte[65536];
                try
                {
                    while (true)
                    {
                        int read;
                        if (!ReadFile(source, buffer, buffer.Length, out read, IntPtr.Zero) || read <= 0)
                        {
                            break;
                        }
                        Interlocked.Exchange(ref lastOutputTicks, DateTime.UtcNow.Ticks);
                        if (destination != IntPtr.Zero)
                        {
                            lock (writeLock)
                            {
                                WriteAll(destination, buffer, read);
                            }
                        }
                        FileStream file = transcript;
                        if (file != null)
                        {
                            try
                            {
                                file.Write(buffer, 0, read);
                                file.Flush();
                            }
                            catch (Exception)
                            {
                                transcript = null;
                            }
                        }
                        if (observer != null)
                        {
                            observer(buffer, read);
                        }
                    }
                }
                finally
                {
                    Finished.Set();
                }
            }

            public void WaitForQuiet(int quietMs, int limitMs)
            {
                DateTime deadline = DateTime.UtcNow.AddMilliseconds(limitMs);
                while (DateTime.UtcNow < deadline && !Finished.WaitOne(0))
                {
                    long last = Interlocked.Read(ref lastOutputTicks);
                    if ((DateTime.UtcNow.Ticks - last) / TimeSpan.TicksPerMillisecond >= quietMs)
                    {
                        return;
                    }
                    Thread.Sleep(25);
                }
            }

            public void DetachTranscript()
            {
                transcript = null;
            }

            // Between two pieces of the console's output, never inside one.
            public void Write(string text)
            {
                if (destination == IntPtr.Zero)
                {
                    return;
                }
                byte[] bytes = Encoding.UTF8.GetBytes(text);
                lock (writeLock)
                {
                    WriteAll(destination, bytes, bytes.Length);
                }
            }
        }

        /**
         * Writes what runs in the foreground of the session to a sidecar file
         * (<transcript>.fg), for the tab name of a + terminal: an empty line
         * while the shell is at its prompt, else "<pid>\t<started>\t<command
         * line>" (started: ms since the Unix epoch) of
         * the newest process the shell started. Windows has no foreground
         * process group, so the shell's newest child stands for it, as the
         * job leader does in ps on macOS. The file is rewritten only when the
         * answer changes, and removed when the session ends.
         */
        private sealed class ForegroundWatcher
        {
            private readonly PseudoConsole console;
            private int shellPid;
            private long shellCreated;
            private readonly string path;
            private readonly ManualResetEvent stopped = new ManualResetEvent(false);
            private string written;

            public ForegroundWatcher(PseudoConsole console, string path)
            {
                this.console = console;
                this.path = path;
            }

            public void Run()
            {
                do
                {
                    try
                    {
                        Update();
                    }
                    catch
                    {
                        // A missed sample only delays the tab name.
                    }
                }
                while (!stopped.WaitOne(ForegroundPollMs));
            }

            public void Stop()
            {
                stopped.Set();
                lock (this)
                {
                    DeleteQuietly(path);
                    DeleteQuietly(path + ".tmp");
                    written = null;
                }
            }

            private void Update()
            {
                // The process on the console changes when the shell takes
                // over from the CLI (RunSession); follow the current one.
                int current = console.ProcessId;
                if (current != shellPid)
                {
                    shellPid = current;
                    shellCreated = CreationTime(current);
                }
                if (shellCreated == 0)
                {
                    return;
                }
                int foreground = 0;
                long newest = 0;
                IntPtr snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
                if (snapshot == IntPtr.Zero || snapshot == new IntPtr(-1))
                {
                    return;
                }
                try
                {
                    PROCESSENTRY32W entry = new PROCESSENTRY32W();
                    entry.dwSize = Marshal.SizeOf(typeof(PROCESSENTRY32W));
                    for (bool more = Process32FirstW(snapshot, ref entry); more; more = Process32NextW(snapshot, ref entry))
                    {
                        if (entry.th32ParentProcessID != shellPid || entry.th32ProcessID == shellPid)
                        {
                            continue;
                        }
                        if (string.Equals(entry.szExeFile, "conhost.exe", StringComparison.OrdinalIgnoreCase))
                        {
                            continue;
                        }
                        long created = CreationTime(entry.th32ProcessID);
                        // Older than the shell: its parent was an earlier owner of the pid.
                        if (created == 0 || created < shellCreated)
                        {
                            continue;
                        }
                        if (created > newest)
                        {
                            newest = created;
                            foreground = entry.th32ProcessID;
                        }
                    }
                }
                finally
                {
                    CloseHandle(snapshot);
                }

                string text = foreground == 0
                    ? ""
                    : foreground.ToString() + "\t" + UnixMilliseconds(newest).ToString() + "\t" + OneLine(CommandLine(foreground));
                lock (this)
                {
                    if (stopped.WaitOne(0) || text == written)
                    {
                        return;
                    }
                    string temporary = path + ".tmp";
                    File.WriteAllText(temporary, text + "\n", new UTF8Encoding(false));
                    if (File.Exists(path))
                    {
                        File.Replace(temporary, path, null);
                    }
                    else
                    {
                        File.Move(temporary, path);
                    }
                    written = text;
                }
            }

            // FILETIME (100 ns since 1601) to ms since 1970, the plugin's clock.
            private static long UnixMilliseconds(long fileTime)
            {
                return (fileTime - 116444736000000000L) / 10000L;
            }

            private static string OneLine(string text)
            {
                return text.Replace('\r', ' ').Replace('\n', ' ');
            }
        }

        private static long CreationTime(int pid)
        {
            IntPtr process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
            if (process == IntPtr.Zero)
            {
                return 0;
            }
            try
            {
                long created;
                long exited;
                long kernel;
                long user;
                return GetProcessTimes(process, out created, out exited, out kernel, out user) ? created : 0;
            }
            finally
            {
                CloseHandle(process);
            }
        }

        // The command line as the process was started, or "" when it cannot be read.
        private static string CommandLine(int pid)
        {
            IntPtr process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
            if (process == IntPtr.Zero)
            {
                return "";
            }
            IntPtr buffer = IntPtr.Zero;
            try
            {
                int length = 4096;
                for (int attempt = 0; attempt < 3; attempt++)
                {
                    buffer = Marshal.AllocHGlobal(length);
                    int needed;
                    int status = NtQueryInformationProcess(process, ProcessCommandLineInformation, buffer, length, out needed);
                    if (status == 0)
                    {
                        // UNICODE_STRING: Length (bytes), MaximumLength, then the pointer.
                        int bytes = (ushort)Marshal.ReadInt16(buffer);
                        IntPtr text = Marshal.ReadIntPtr(buffer, IntPtr.Size);
                        return text == IntPtr.Zero ? "" : Marshal.PtrToStringUni(text, bytes / 2);
                    }
                    Marshal.FreeHGlobal(buffer);
                    buffer = IntPtr.Zero;
                    if (needed <= length)
                    {
                        return "";
                    }
                    length = needed;
                }
                return "";
            }
            finally
            {
                if (buffer != IntPtr.Zero)
                {
                    Marshal.FreeHGlobal(buffer);
                }
                CloseHandle(process);
            }
        }

        private static void DeleteQuietly(string file)
        {
            try
            {
                File.Delete(file);
            }
            catch
            {
                // Left for the plugin's own temp-file cleanup.
            }
        }

        private sealed class ControlPump
        {
            private readonly ControlReader reader;
            private readonly PseudoConsole console;

            public ControlPump(IntPtr control, PseudoConsole console)
            {
                reader = new ControlReader(control);
                this.console = console;
            }

            public void Run()
            {
                byte[] header = new byte[5];
                while (reader.ReadExact(header, header.Length))
                {
                    long length = ReadLength(header);
                    if (length > MaxFramePayload)
                    {
                        break;
                    }
                    byte[] payload = new byte[length];
                    if (length > 0 && !reader.ReadExact(payload, payload.Length))
                    {
                        break;
                    }
                    if (header[0] == FrameInput)
                    {
                        if (payload.Length > 0)
                        {
                            WriteAll(console.InputWrite, payload, payload.Length);
                        }
                    }
                    else if (header[0] == FrameResize && payload.Length == 4)
                    {
                        int cols = (payload[0] << 8) | payload[1];
                        int rows = (payload[2] << 8) | payload[3];
                        if (cols > 0 && rows > 0)
                        {
                            console.Resize(cols, rows);
                        }
                    }
                }
                // The plugin closed the pipe, so nobody can drive this CLI.
                console.Terminate();
            }
        }

        private sealed class ControlReader
        {
            private readonly IntPtr handle;
            private readonly byte[] buffer = new byte[65536];
            private int offset;
            private int count;

            public ControlReader(IntPtr handle)
            {
                this.handle = handle;
            }

            public bool ReadExact(byte[] target, int length)
            {
                int filled = 0;
                while (filled < length)
                {
                    if (offset == count)
                    {
                        int read;
                        if (!ReadFile(handle, buffer, buffer.Length, out read, IntPtr.Zero) || read <= 0)
                        {
                            return false;
                        }
                        offset = 0;
                        count = read;
                    }
                    int take = Math.Min(length - filled, count - offset);
                    Buffer.BlockCopy(buffer, offset, target, filled, take);
                    filled += take;
                    offset += take;
                }
                return true;
            }
        }

        private sealed class ProbeSink
        {
            private readonly string marker;
            private readonly StringBuilder text = new StringBuilder();
            public readonly ManualResetEvent Seen = new ManualResetEvent(false);

            public ProbeSink(string marker)
            {
                this.marker = marker;
            }

            public void Append(byte[] buffer, int length)
            {
                if (text.Length > 65536)
                {
                    return;
                }
                text.Append(Encoding.UTF8.GetString(buffer, 0, length));
                if (text.ToString().IndexOf(marker, StringComparison.Ordinal) >= 0)
                {
                    Seen.Set();
                }
            }
        }

        private static long ReadLength(byte[] header)
        {
            return ((long)header[1] << 24) | ((long)header[2] << 16) | ((long)header[3] << 8) | header[4];
        }

        private static bool HasPseudoConsoleApi()
        {
            IntPtr kernel32 = GetModuleHandleW("kernel32.dll");
            return kernel32 != IntPtr.Zero && GetProcAddress(kernel32, "CreatePseudoConsole") != IntPtr.Zero;
        }

        // Node's extra stdio in STARTUPINFO.lpReserved2 (MSVC CRT layout):
        // int count, one flag byte and one unaligned HANDLE per descriptor.
        private static IntPtr FindInheritedControlPipe()
        {
            STARTUPINFO info;
            GetStartupInfoW(out info);
            int size = info.cbReserved2;
            if (info.lpReserved2 == IntPtr.Zero || size < 4)
            {
                return IntPtr.Zero;
            }
            int descriptors = Marshal.ReadInt32(info.lpReserved2);
            if (descriptors <= ControlDescriptor || descriptors > 255)
            {
                return IntPtr.Zero;
            }
            if (4L + descriptors + (long)descriptors * IntPtr.Size > size)
            {
                return IntPtr.Zero;
            }
            byte flags = Marshal.ReadByte(info.lpReserved2, 4 + ControlDescriptor);
            if ((flags & CRT_FOPEN) == 0)
            {
                return IntPtr.Zero;
            }
            IntPtr handle = Marshal.ReadIntPtr(info.lpReserved2, 4 + descriptors + ControlDescriptor * IntPtr.Size);
            if (handle == IntPtr.Zero || handle == new IntPtr(-1))
            {
                return IntPtr.Zero;
            }
            return handle;
        }

        private static IntPtr CreateKillOnCloseJob()
        {
            IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
            if (job == IntPtr.Zero)
            {
                return IntPtr.Zero;
            }
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, ref info, Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION))))
            {
                CloseHandle(job);
                return IntPtr.Zero;
            }
            return job;
        }

        private static FileStream OpenTranscript(string path)
        {
            if (string.IsNullOrEmpty(path))
            {
                return null;
            }
            try
            {
                return new FileStream(path, FileMode.Create, FileAccess.Write, FileShare.ReadWrite | FileShare.Delete);
            }
            catch (Exception)
            {
                return null;
            }
        }

        private static void CloseQuietly(FileStream stream)
        {
            if (stream == null)
            {
                return;
            }
            try
            {
                stream.Dispose();
            }
            catch (Exception)
            {
            }
        }

        private static string TakeEnvironment(string name)
        {
            string value = Environment.GetEnvironmentVariable(EnvPrefix + name);
            Environment.SetEnvironmentVariable(EnvPrefix + name, null);
            return value;
        }

        private static void ClearHostEnvironment()
        {
            List<string> names = new List<string>();
            foreach (DictionaryEntry entry in Environment.GetEnvironmentVariables())
            {
                string name = entry.Key as string;
                if (name != null && name.StartsWith(EnvPrefix, StringComparison.OrdinalIgnoreCase))
                {
                    names.Add(name);
                }
            }
            foreach (string name in names)
            {
                Environment.SetEnvironmentVariable(name, null);
            }
        }

        private static short ParseDimension(string value, short fallback)
        {
            int parsed;
            if (!int.TryParse(value, out parsed) || parsed < 1)
            {
                return fallback;
            }
            return (short)Math.Min(parsed, MaxDimension);
        }

        private static void StartBackground(ThreadStart body)
        {
            Thread thread = new Thread(body);
            thread.IsBackground = true;
            thread.Start();
        }

        // A failed write means the reader is gone; drop the bytes.
        private static void WriteAll(IntPtr handle, byte[] data, int length)
        {
            byte[] pending = data;
            int remaining = length;
            while (remaining > 0)
            {
                int written;
                if (!WriteFile(handle, pending, remaining, out written, IntPtr.Zero) || written <= 0)
                {
                    return;
                }
                remaining -= written;
                if (remaining > 0)
                {
                    byte[] rest = new byte[remaining];
                    Buffer.BlockCopy(pending, written, rest, 0, remaining);
                    pending = rest;
                }
            }
        }

        private static void WriteText(IntPtr handle, string text)
        {
            byte[] bytes = new UTF8Encoding(false).GetBytes(text);
            WriteAll(handle, bytes, bytes.Length);
        }

        // The session's AI ended and the shell takes over: say when, as the
        // POSIX bootstrap does, and leave the task's ids out of the shell.
        private static void ReportCliExit(PseudoConsole console, OutputPump output, string path)
        {
            uint code;
            if (!GetExitCodeProcess(console.Process, out code))
            {
                return;
            }
            try
            {
                long seconds = (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalSeconds;
                File.WriteAllText(path, code.ToString() + " " + seconds.ToString() + "\n");
                // After the CLI's last output has come through.
                output.WaitForQuiet(ExitQuietMs, ExitQuietLimitMs);
                output.Write(CliExitMarker);
            }
            catch (Exception)
            {
                // The session then ends with its shell, as before.
            }
            Environment.SetEnvironmentVariable("TCO_TASK_ID", null);
            Environment.SetEnvironmentVariable("TCO_RUN_ID", null);
        }

        private static void WriteExitSentinel(uint exitCode)
        {
            WriteText(GetStdHandle(STD_ERROR_HANDLE), ExitSentinel + exitCode.ToString() + "\n");
        }

        private static int Fail(string message)
        {
            IntPtr stderr = GetStdHandle(STD_ERROR_HANDLE);
            WriteText(stderr, "TaskChute ConPTY host: " + message + "\r\n");
            WriteExitSentinel((uint)HostFailureExitCode);
            return HostFailureExitCode;
        }

        private static Exception LastError(string operation)
        {
            return Win32Error(operation, Marshal.GetLastWin32Error());
        }

        private static Exception Win32Error(string operation, int code)
        {
            return new InvalidOperationException(operation + " failed: " + new System.ComponentModel.Win32Exception(code).Message + " (" + code + ")");
        }
    }
}
`;
var CONPTY_HOST_LOADER = [
  "$ErrorActionPreference='Stop'",
  "$ProgressPreference='SilentlyContinue'",
  `if($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage'){exit ${CONPTY_CONSTRAINED_LANGUAGE_EXIT_CODE}}`,
  `$b=[Convert]::FromBase64String($env:${CONPTY_HOST_SOURCE_ENV})`,
  "$m=New-Object System.IO.MemoryStream(,$b)",
  "$g=New-Object System.IO.Compression.GZipStream($m,[System.IO.Compression.CompressionMode]::Decompress)",
  "$s=(New-Object System.IO.StreamReader($g)).ReadToEnd()",
  "Add-Type -TypeDefinition $s -Language CSharp",
  "[Environment]::Exit([TaskChute.ConPtyHost]::Run())"
].join(";");
var CONPTY_HOST_POWERSHELL_ARGS = [
  "-NoLogo",
  "-NoProfile",
  "-NonInteractive",
  "-Command",
  CONPTY_HOST_LOADER
];
var cachedEncodedSource;
function getEncodedConPtyHostSource() {
  cachedEncodedSource ??= gzipBase64(CONPTY_HOST_CSHARP);
  return cachedEncodedSource;
}
function buildConPtyHostEnv(options) {
  const env = {
    [CONPTY_HOST_SOURCE_ENV]: getEncodedConPtyHostSource()
  };
  if ("probe" in options) {
    env[`${CONPTY_HOST_ENV_PREFIX}MODE`] = "probe";
    return env;
  }
  env[`${CONPTY_HOST_ENV_PREFIX}MODE`] = "session";
  env[`${CONPTY_HOST_ENV_PREFIX}COMMAND_LINE`] = options.commandLine;
  env[`${CONPTY_HOST_ENV_PREFIX}COLS`] = String(options.cols);
  env[`${CONPTY_HOST_ENV_PREFIX}ROWS`] = String(options.rows);
  env[`${CONPTY_HOST_ENV_PREFIX}TRANSCRIPT`] = options.transcriptPath;
  if (options.thenShellCommandLine !== void 0) {
    env[`${CONPTY_HOST_ENV_PREFIX}THEN_SHELL`] = options.thenShellCommandLine;
  }
  return env;
}
function getWindowsPowerShellPath(env) {
  const systemRoot = env["SystemRoot"] ?? env["SYSTEMROOT"] ?? "C:\\Windows";
  return `${systemRoot.replace(/[\\/]+$/u, "")}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
}
function parseWindowsBuildNumber(release) {
  const match = /^\d+\.\d+\.(\d+)/u.exec(release.trim());
  if (!match) return null;
  const build = Number(match[1]);
  return Number.isSafeInteger(build) ? build : null;
}

// src/features/ai-task/services/windows/WindowsCommandLine.ts
function quoteWindowsArgument(value) {
  assertNoNul(value);
  let quoted = '"';
  let backslashes = 0;
  for (const character of value) {
    if (character === "\\") {
      backslashes += 1;
      continue;
    }
    if (character === '"') {
      quoted += "\\".repeat(backslashes * 2 + 1) + '"';
    } else {
      quoted += "\\".repeat(backslashes) + character;
    }
    backslashes = 0;
  }
  return `${quoted}${"\\".repeat(backslashes * 2)}"`;
}
function quoteWindowsProgram(executable) {
  assertNoNul(executable);
  if (executable.length === 0) {
    throw new Error("Windows executable path must not be empty");
  }
  if (executable.includes('"')) {
    throw new Error("Windows executable path must not contain a double quote");
  }
  return `"${executable}"`;
}
function buildWindowsCommandLine(executable, args) {
  return [quoteWindowsProgram(executable), ...args.map(quoteWindowsArgument)].join(" ");
}
function assertNoNul(value) {
  if (value.includes("\0")) {
    throw new Error("Windows command-line tokens must not contain NUL");
  }
}

// src/features/ai-task/services/windows/WindowsInteractiveShell.ts
var WINDOWS_SHELL_ARGS = ["-NoLogo"];
function pwshCandidates(env) {
  const candidates = [];
  for (const programFiles of [env["ProgramW6432"], env["ProgramFiles"]]) {
    const root = programFiles?.trim();
    if (root) candidates.push(`${root.replace(/[\\/]+$/u, "")}\\PowerShell\\7\\pwsh.exe`);
  }
  const localAppData = env["LOCALAPPDATA"]?.trim();
  if (localAppData) {
    candidates.push(`${localAppData.replace(/[\\/]+$/u, "")}\\Microsoft\\WindowsApps\\pwsh.exe`);
  }
  return candidates;
}
function resolveWindowsInteractiveShell(env, exists) {
  return pwshCandidates(env).find((path2) => exists(path2)) ?? getWindowsPowerShellPath(env);
}

// src/features/ai-task/services/NodeProcessGateway.ts
var DESKTOP_ONLY_GATEWAY = "The AI task gateway is desktop only.";
var CONPTY_PROBE_TIMEOUT_MS = 3e4;
var TerminalUnsupportedError = class extends Error {
  platform;
  constructor(platform) {
    super(`Terminal mode is not supported on ${platform}`);
    this.name = "TerminalUnsupportedError";
    this.platform = platform;
  }
};
var TERMINAL_EXIT_SENTINEL = "__TASKCHUTE_AI_EXIT__";
var LINUX_STDIN_PUMP = "dd bs=65536";
var MAX_TRANSCRIPT_READ_BYTES = 8 * 1024 * 1024;
var PTY_SUPERVISOR = 'trap "trap - HUP TERM; kill -9 0" HUP TERM; exec 7<&0; "$0" "$@" <&7 7<&- & child=$!; exec 7<&-; wait "$child"';
var MAX_TEMP_FILE_ATTEMPTS = 8;
var TRANSCRIPT_TRUNCATED_MARKER = "[transcript truncated: earlier output was dropped]";
function loadChildProcessModule() {
  if (!import_obsidian3.Platform.isDesktop) {
    throw new Error(DESKTOP_ONLY_GATEWAY);
  }
  return require("child_process");
}
function loadOsModule() {
  if (!import_obsidian3.Platform.isDesktop) {
    throw new Error(DESKTOP_ONLY_GATEWAY);
  }
  return require("os");
}
function loadFsModule() {
  if (!import_obsidian3.Platform.isDesktop) {
    throw new Error(DESKTOP_ONLY_GATEWAY);
  }
  return require("fs");
}
function loadPathModule() {
  if (!import_obsidian3.Platform.isDesktop) {
    throw new Error(DESKTOP_ONLY_GATEWAY);
  }
  return require("path");
}
function loadSqliteModule() {
  if (!import_obsidian3.Platform.isDesktop) return null;
  try {
    const loaded = require("node:sqlite");
    return typeof loaded.DatabaseSync === "function" ? loaded : null;
  } catch {
    return null;
  }
}
var SQLITE_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/u;
function loadTextCodecModule() {
  if (!import_obsidian3.Platform.isDesktop) {
    throw new Error(DESKTOP_ONLY_GATEWAY);
  }
  return require("util");
}
function decodeChunk(chunk) {
  if (typeof chunk === "string") return chunk;
  if (chunk !== null && typeof chunk === "object" && typeof chunk.toString === "function") {
    return chunk.toString("utf8");
  }
  return String(chunk);
}
function getControlStream(child) {
  const stream = child?.stdio?.[3];
  if (stream === null || typeof stream !== "object") return null;
  const candidate = stream;
  return typeof candidate.write === "function" && typeof candidate.on === "function" ? stream : null;
}
function toProcessLaunchError(error) {
  const code = error !== null && typeof error === "object" && typeof error.code === "string" ? error.code : void 0;
  return {
    ...code === void 0 ? {} : { code },
    message: describeSpawnError(error)
  };
}
function normalizeProcessIdentity(value) {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value > 0 ? { pid: value } : null;
  }
  if (!Number.isSafeInteger(value.pid) || value.pid < 1) return null;
  return {
    pid: value.pid,
    ...typeof value.birthToken === "string" && value.birthToken.length > 0 ? { birthToken: value.birthToken } : {}
  };
}
function windowsBirthTokenCommand(pid) {
  const systemRoot = process.env["SystemRoot"] ?? process.env["SYSTEMROOT"] ?? "C:\\Windows";
  return {
    command: `${systemRoot.replace(/[\\/]+$/u, "")}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`,
    args: [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `(Get-Process -Id ${String(pid)} -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')`
    ]
  };
}
var WINDOWS_BIRTH_TOKEN_TIMEOUT_MS = 3e4;
function requestWindowsProcessBirthToken(pid) {
  return new Promise((resolve) => {
    try {
      const childProcess = loadChildProcessModule();
      if (childProcess.execFile === void 0) return resolve(null);
      const { command, args } = windowsBirthTokenCommand(pid);
      childProcess.execFile(
        command,
        args,
        { encoding: "utf8", maxBuffer: 4096, windowsHide: true, timeout: WINDOWS_BIRTH_TOKEN_TIMEOUT_MS },
        (error, stdout) => resolve(error ? null : stdout.trim() || null)
      ).stdin?.end();
    } catch {
      resolve(null);
    }
  });
}
function readOsProcessBirthToken(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return null;
  try {
    const childProcess = loadChildProcessModule();
    if (childProcess.execFileSync === void 0) return null;
    if (process.platform === "win32") {
      const { command, args } = windowsBirthTokenCommand(pid);
      const value2 = childProcess.execFileSync(
        command,
        args,
        {
          encoding: "utf8",
          maxBuffer: 4096,
          windowsHide: true
        }
      ).trim();
      return value2.length > 0 ? value2 : null;
    }
    if (process.platform !== "darwin" && process.platform !== "linux") {
      return null;
    }
    const value = childProcess.execFileSync(
      "/bin/ps",
      ["-p", String(pid), "-o", "lstart="],
      { encoding: "utf8" }
    ).trim();
    return value.length > 0 ? value : null;
  } catch {
    return null;
  }
}
function collectDescendantPids(rootPid) {
  if (process.platform !== "darwin" && process.platform !== "linux") return [];
  try {
    const childProcess = loadChildProcessModule();
    if (childProcess.execFileSync === void 0) return [];
    const output = childProcess.execFileSync(
      "/bin/ps",
      ["-axo", "pid=,ppid=,lstart="],
      { encoding: "utf8" }
    );
    return parseDescendantSnapshot(output, rootPid);
  } catch {
    return [];
  }
}
var LOGIN_SHELL_PATH_MARKER = "__TASKCHUTE_AI_PATH__";
var LOGIN_SHELL_PATH_TIMEOUT_MS = 1e4;
var POSIX_INTERACTIVE_LOGIN_SHELL_FLAG = "-lic";
var POSIX_LOGIN_SHELL_FLAG = "-lc";
function mergePathLists(loginShellPath, processPath, delimiter, caseInsensitive) {
  const merged = [];
  const seen = /* @__PURE__ */ new Set();
  const append = (entry) => {
    const key = caseInsensitive ? entry.toLowerCase() : entry;
    if (entry.length === 0 || seen.has(key)) return;
    seen.add(key);
    merged.push(entry);
  };
  for (const entry of loginShellPath.split(delimiter)) append(entry);
  for (const entry of (processPath ?? "").split(delimiter)) append(entry);
  return merged.join(delimiter);
}
function getEnvValueCaseInsensitive(env, name) {
  const key = Object.keys(env).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
  return key === void 0 ? void 0 : env[key];
}
function joinWindowsPath(root, ...parts) {
  const trimmedRoot = root?.trim().replace(/[\\/]+$/u, "");
  if (trimmedRoot === void 0 || !/^(?:[A-Za-z]:[\\/]|\\\\)/u.test(trimmedRoot)) {
    return "";
  }
  return [trimmedRoot, ...parts.map((part) => part.replace(/^[\\/]+|[\\/]+$/gu, ""))].join("\\");
}
function getWindowsPathAdditions(env) {
  const userProfile = getEnvValueCaseInsensitive(env, "USERPROFILE");
  const localAppData = getEnvValueCaseInsensitive(env, "LOCALAPPDATA");
  const appData = getEnvValueCaseInsensitive(env, "APPDATA");
  const programFiles = getEnvValueCaseInsensitive(env, "ProgramFiles") ?? "C:\\Program Files";
  const programFilesX86 = getEnvValueCaseInsensitive(env, "ProgramFiles(x86)") ?? "C:\\Program Files (x86)";
  const candidates = [
    getEnvValueCaseInsensitive(env, "NVM_SYMLINK")?.trim() ?? "",
    getEnvValueCaseInsensitive(env, "FNM_MULTISHELL_PATH")?.trim() ?? "",
    getEnvValueCaseInsensitive(env, "FNM_DIR")?.trim() ?? "",
    getEnvValueCaseInsensitive(env, "npm_config_prefix")?.trim() ?? "",
    joinWindowsPath(userProfile, ".local", "bin"),
    joinWindowsPath(userProfile, ".volta", "bin"),
    joinWindowsPath(userProfile, "scoop", "shims"),
    joinWindowsPath(localAppData, "pnpm"),
    joinWindowsPath(localAppData, "Programs", "nodejs"),
    joinWindowsPath(appData, "npm"),
    joinWindowsPath(programFiles, "nodejs"),
    joinWindowsPath(programFilesX86, "nodejs"),
    joinWindowsPath(getEnvValueCaseInsensitive(env, "ChocolateyInstall"), "bin")
  ];
  return mergePathLists(candidates.join(";"), void 0, ";", true).split(";").filter((candidate) => /^(?:[A-Za-z]:[\\/]|\\\\)/u.test(candidate));
}
function extractMarkedPathLine(stdout) {
  const markedLine = stdout.split("\n").map((line) => line.trim()).find((line) => line.startsWith(LOGIN_SHELL_PATH_MARKER));
  if (markedLine === void 0) return void 0;
  const value = markedLine.slice(LOGIN_SHELL_PATH_MARKER.length).trim();
  return value.length > 0 ? value : void 0;
}
function shellQuote(value) {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
function sanitizeDimension(value, fallback) {
  if (!Number.isFinite(value)) return fallback;
  const floored = Math.floor(value);
  if (floored < 1) return fallback;
  return Math.min(floored, 999);
}
function normalizeResizeDimension(value) {
  if (!Number.isFinite(value)) return null;
  const floored = Math.floor(value);
  if (floored < 1) return null;
  return Math.min(floored, 999);
}
function getTtySidecarPath(transcriptPath) {
  return `${transcriptPath}.tty`;
}
function getTtyOwnerPath(transcriptPath) {
  return `${getTtySidecarPath(transcriptPath)}.pid`;
}
function getForegroundSidecarPath(transcriptPath) {
  return `${transcriptPath}.fg`;
}
function isTtyDevicePath(path2) {
  return path2.startsWith("/dev/") && !path2.includes("\0") && !/[\r\n]/.test(path2);
}
function readTtySidecar(transcriptPath) {
  try {
    const ttyPath = loadFsModule().readFileSync(getTtySidecarPath(transcriptPath), "utf8").trim();
    return isTtyDevicePath(ttyPath) ? ttyPath : null;
  } catch {
    return null;
  }
}
function isTtyOwnerGone(transcriptPath) {
  let pid;
  try {
    pid = Number(loadFsModule().readFileSync(getTtyOwnerPath(transcriptPath), "utf8"));
  } catch {
    return false;
  }
  if (!(pid > 1)) return false;
  try {
    process.kill?.(pid, 0);
    return false;
  } catch {
    return true;
  }
}
async function readTranscriptTail(path2, fileSize) {
  const handle = await loadFsModule().promises.open(path2, "r");
  try {
    const buffer = new Uint8Array(MAX_TRANSCRIPT_READ_BYTES);
    const { bytesRead } = await handle.read(
      buffer,
      0,
      MAX_TRANSCRIPT_READ_BYTES,
      fileSize - MAX_TRANSCRIPT_READ_BYTES
    );
    let start = 0;
    while (start < bytesRead && (buffer[start] & 192) === 128) {
      start += 1;
    }
    const Decoder = typeof TextDecoder === "function" ? TextDecoder : loadTextCodecModule().TextDecoder;
    const tail = new Decoder("utf-8").decode(buffer.subarray(start, bytesRead));
    return `${TRANSCRIPT_TRUNCATED_MARKER}
${tail}`;
  } finally {
    await handle.close();
  }
}
function isCliExitFilePath(path2) {
  const tempDir = loadOsModule().tmpdir().replace(/[\\/]+$/, "");
  if (!path2.startsWith(`${tempDir}/`)) return false;
  return CLI_EXIT_FILE_NAME_PATTERN.test(path2.slice(tempDir.length + 1));
}
function isGatewayTempFilePath(path2) {
  const tempDir = loadOsModule().tmpdir().replace(/[\\/]+$/, "");
  if (!path2.startsWith(`${tempDir}/`)) return false;
  return /^[A-Za-z0-9._-]+-[0-9a-z]+-[0-9]+-[0-9a-z]{0,6}\.log$/.test(
    path2.slice(tempDir.length + 1)
  );
}
function sanitizeTempPrefix(prefix) {
  const cleaned = prefix.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned.length > 0 ? cleaned : "taskchute-ai";
}
function describeSpawnError(error) {
  if (error instanceof Error && error.message.length > 0) return error.message;
  if (error !== null && typeof error === "object" && typeof error.message === "string") {
    return error.message;
  }
  return "Process error";
}
function buildWindowsTaskkillArgs(pid, force) {
  if (!Number.isSafeInteger(pid) || pid < 1) return [];
  return force ? ["/PID", String(pid), "/T", "/F"] : ["/PID", String(pid), "/T"];
}
function terminateWindowsProcessTree(pid, force, onFailure) {
  const args = buildWindowsTaskkillArgs(pid, force);
  if (args.length === 0) return false;
  try {
    const systemRoot = process.env["SystemRoot"] ?? process.env["SYSTEMROOT"] ?? "C:\\Windows";
    const command = `${systemRoot.replace(/[\\/]+$/u, "")}\\System32\\taskkill.exe`;
    const child = loadChildProcessModule().spawn(command, args, {
      detached: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    child.stdout?.on("data", () => void 0);
    child.stderr?.on("data", () => void 0);
    let failureReported = false;
    const reportFailure = () => {
      if (failureReported) return;
      failureReported = true;
      onFailure();
    };
    child.on("error", reportFailure);
    child.on("close", (code) => {
      if (code !== 0) reportFailure();
    });
    return true;
  } catch {
    return false;
  }
}
function terminateWindowsProcessTreeSync(pid) {
  const args = buildWindowsTaskkillArgs(pid, true);
  if (args.length === 0) return false;
  const childProcess = loadChildProcessModule();
  if (typeof childProcess.execFileSync !== "function") return false;
  try {
    const systemRoot = process.env["SystemRoot"] ?? process.env["SYSTEMROOT"] ?? "C:\\Windows";
    const command = `${systemRoot.replace(/[\\/]+$/u, "")}\\System32\\taskkill.exe`;
    childProcess.execFileSync(command, args, { encoding: "utf8" });
    return true;
  } catch {
    return false;
  }
}
var WORKSPACE_EXCLUDED_NAMES = /* @__PURE__ */ new Set([
  ".git",
  "node_modules"
]);
function isPathInside(pathModule, rootPath, targetPath) {
  const relative = pathModule.relative(rootPath, targetPath);
  return relative === "" || relative !== ".." && !relative.startsWith(`..${pathModule.sep}`) && !pathModule.isAbsolute(relative);
}
function assertWorkspacePath(path2, label) {
  if (path2.includes("\0")) throw new Error(`${label} must not contain NUL`);
  if (path2.trim().length === 0) throw new Error(`${label} must not be empty`);
}
function workspaceBoundaryError(path2) {
  return new Error(`Path is outside the workspace root: ${path2}`);
}
async function validateWorkspaceFile(rootPath, filePath) {
  assertWorkspacePath(rootPath, "Workspace root");
  assertWorkspacePath(filePath, "Workspace file");
  const fs2 = loadFsModule().promises;
  const path2 = loadPathModule();
  const resolvedRoot = path2.resolve(rootPath);
  const realRoot = await fs2.realpath(resolvedRoot);
  const rootStats = await fs2.stat(realRoot);
  if (!rootStats.isDirectory()) {
    throw new Error(`Workspace root is not a directory: ${rootPath}`);
  }
  const resolvedTarget = path2.isAbsolute(filePath) ? path2.resolve(filePath) : path2.resolve(resolvedRoot, filePath);
  if (!isPathInside(path2, resolvedRoot, resolvedTarget) && !isPathInside(path2, realRoot, resolvedTarget)) {
    throw workspaceBoundaryError(filePath);
  }
  const realTarget = await fs2.realpath(resolvedTarget);
  if (!isPathInside(path2, realRoot, realTarget)) {
    throw workspaceBoundaryError(filePath);
  }
  const stats = await fs2.stat(realTarget);
  if (!stats.isFile()) {
    throw new Error(`Workspace path is not a file: ${filePath}`);
  }
  return { realRoot, realTarget, stats };
}
function toWorkspaceFileVersion(stats) {
  return { mtimeMs: stats.mtimeMs, size: stats.size };
}
function versionsMatch(left, right) {
  return left.mtimeMs === right.mtimeMs && left.size === right.size;
}
function assertWorkspaceFileSize(size) {
  if (size > MAX_WORKSPACE_FILE_BYTES) {
    throw new Error("Workspace file exceeds the 2 MiB editor limit");
  }
}
var UNPAIRED_UTF16_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/u;
function hasBinaryControlCharacter(content) {
  for (let index = 0; index < content.length; index += 1) {
    const code = content.charCodeAt(index);
    if (code <= 8 || code === 11 || code === 12 || code >= 14 && code <= 31 || code === 127) {
      return true;
    }
  }
  return false;
}
function decodeWorkspaceText(bytes) {
  let content;
  try {
    const Decoder = typeof TextDecoder === "function" ? TextDecoder : loadTextCodecModule().TextDecoder;
    content = new Decoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("Workspace file is not valid UTF-8 text");
  }
  if (hasBinaryControlCharacter(content)) {
    throw new Error("Workspace file is binary, not editable text");
  }
  return content;
}
function encodeWorkspaceText(content) {
  if (hasBinaryControlCharacter(content)) {
    throw new Error("Workspace file content must be editable text without control bytes");
  }
  if (UNPAIRED_UTF16_SURROGATE.test(content)) {
    throw new Error("Workspace file content is not valid Unicode text");
  }
  const Encoder = typeof TextEncoder === "function" ? TextEncoder : loadTextCodecModule().TextEncoder;
  const bytes = new Encoder().encode(content);
  assertWorkspaceFileSize(bytes.byteLength);
  return bytes;
}
var NodeProcessGateway = class {
  constructor(snapshotDescendantPids = collectDescendantPids, platformOverride, terminateWindowsTree = terminateWindowsProcessTree, readProcessBirthToken = readOsProcessBirthToken, terminateWindowsTreeSync = terminateWindowsProcessTreeSync, requestProcessBirthToken = requestWindowsProcessBirthToken) {
    this.snapshotDescendantPids = snapshotDescendantPids;
    this.platformOverride = platformOverride;
    this.terminateWindowsTree = terminateWindowsTree;
    this.readProcessBirthToken = readProcessBirthToken;
    this.terminateWindowsTreeSync = terminateWindowsTreeSync;
    this.requestProcessBirthToken = requestProcessBirthToken;
  }
  loginShellPath = null;
  loginShellPathPrimed = null;
  loginShellPathRefresh = null;
  tempFileSequence = 0;
  /** The ConPTY probe runs once; its verdict is final for the session. */
  conPtyProbe = null;
  conPtyVerdict = null;
  /**
   * Only processes spawned directly by this renderer gateway are registered.
   * Broker-owned PTYs are spawned inside TerminalSessionBrokerSource and
   * never enter this map, so a renderer exit cannot destroy reload-persistent
   * sessions.
   */
  rendererOwnedProcesses = /* @__PURE__ */ new Map();
  rendererExitReaperInstalled = false;
  rendererExitReaper = () => {
    this.reapRendererOwnedProcessesForExit();
  };
  /**
   * Synchronous last-resort cleanup for renderer-owned children. pagehide
   * normally starts the graceful/bounded stop first; Node's exit event covers
   * Electron teardown paths where pagehide never fires or its timer cannot
   * finish. This must stay synchronous because no async work is guaranteed
   * once the renderer process begins exiting.
   */
  reapRendererOwnedProcessesForExit() {
    const active = Array.from(this.rendererOwnedProcesses.entries());
    this.rendererOwnedProcesses.clear();
    this.removeRendererExitReaper();
    for (const [pid, tracked] of active) {
      const { child, birthToken } = tracked;
      if (this.getPlatform() === "win32") {
        if (birthToken === void 0) {
          if (this.terminateWindowsTreeSync(pid)) continue;
          try {
            child.kill("SIGKILL");
          } catch {
          }
          continue;
        }
        if (birthToken === null || this.readProcessBirthToken(pid) !== birthToken) {
          continue;
        }
        if (this.terminateWindowsTreeSync(pid)) continue;
        if (this.readProcessBirthToken(pid) !== birthToken) continue;
        try {
          child.kill("SIGKILL");
        } catch {
        }
        continue;
      }
      let groupKilled = false;
      if (typeof process.kill === "function") {
        try {
          process.kill(-pid, "SIGKILL");
          groupKilled = true;
        } catch {
        }
      }
      if (groupKilled) continue;
      try {
        child.kill("SIGKILL");
      } catch {
      }
    }
  }
  trackRendererOwnedProcess(child) {
    const pid = child.pid;
    if (!Number.isSafeInteger(pid) || (pid ?? 0) < 1) return;
    const isWindows = this.getPlatform() === "win32";
    const tracked = {
      child,
      birthToken: isWindows ? void 0 : null
    };
    this.rendererOwnedProcesses.set(pid, tracked);
    if (isWindows) {
      void this.requestProcessBirthToken(pid).then((birthToken) => {
        tracked.birthToken = birthToken;
      });
    }
    if (this.rendererExitReaperInstalled) return;
    process.on?.("exit", this.rendererExitReaper);
    this.rendererExitReaperInstalled = true;
  }
  untrackRendererOwnedProcess(pid) {
    if (typeof pid !== "number") return;
    this.rendererOwnedProcesses.delete(pid);
    if (this.rendererOwnedProcesses.size === 0) {
      this.removeRendererExitReaper();
    }
  }
  removeRendererExitReaper() {
    if (!this.rendererExitReaperInstalled) return;
    process.removeListener?.("exit", this.rendererExitReaper);
    this.rendererExitReaperInstalled = false;
  }
  spawnProcess(request) {
    const stdoutCallbacks = [];
    const stderrCallbacks = [];
    const exitCallbacks = [];
    const launchErrorCallbacks = [];
    let exited = false;
    let rootExited = false;
    let launchError = null;
    const notifyLaunchError = (error) => {
      if (launchError !== null) return;
      launchError = error;
      for (const callback of launchErrorCallbacks) callback(error);
    };
    const notifyExit = (code, signal) => {
      if (exited) return;
      exited = true;
      this.untrackRendererOwnedProcess(child?.pid);
      for (const callback of exitCallbacks) callback(code, signal);
    };
    let child = null;
    const stdinMode = request.stdinMode ?? "ignore";
    try {
      child = loadChildProcessModule().spawn(request.command, request.args, {
        cwd: request.cwd,
        env: request.env,
        // POSIX uses a process group for descendant cleanup. A detached
        // Windows child creates an independent console and is harder to reap;
        // keep it attached and use the Windows tree-stop path instead.
        detached: this.getPlatform() !== "win32",
        windowsHide: true,
        stdio: request.controlPipe ? [stdinMode, "pipe", "pipe", "pipe"] : [stdinMode, "pipe", "pipe"]
      });
    } catch (error) {
      launchError = toProcessLaunchError(error);
    }
    if (child) {
      child.on("exit", () => {
        rootExited = true;
        this.untrackRendererOwnedProcess(child?.pid);
      });
      this.trackRendererOwnedProcess(child);
      child.stdout?.setEncoding("utf8");
      child.stderr?.setEncoding("utf8");
      child.stdout?.on("data", (chunk) => {
        const text = decodeChunk(chunk);
        for (const callback of stdoutCallbacks) callback(text);
      });
      child.stderr?.on("data", (chunk) => {
        const text = decodeChunk(chunk);
        for (const callback of stderrCallbacks) callback(text);
      });
      child.on("close", (code, signal) => {
        notifyExit(code ?? null, signal ?? null);
      });
      child.on("error", (error) => {
        const launchFailure = toProcessLaunchError(error);
        notifyLaunchError(launchFailure);
        for (const callback of stderrCallbacks) {
          callback(`${launchFailure.message}
`);
        }
        notifyExit(null, null);
      });
      if (stdinMode === "pipe") {
        child.stdin?.on("error", () => void 0);
      }
      getControlStream(child)?.on("error", () => void 0);
    }
    const failedChild = child === null;
    const controlStream = request.controlPipe ? getControlStream(child) : null;
    const writeControl = request.controlPipe ? (data) => {
      if (controlStream === null || exited) return;
      try {
        controlStream.write(data);
      } catch {
      }
    } : void 0;
    const knownDescendantPids = /* @__PURE__ */ new Map();
    const writeStdin = stdinMode === "pipe" ? (data) => {
      if (child === null || exited) return;
      try {
        child.stdin?.write(data);
      } catch {
      }
    } : void 0;
    return {
      pid: child?.pid,
      writeStdin,
      ...writeControl === void 0 ? {} : { writeControl },
      onStdout: (callback) => {
        stdoutCallbacks.push(callback);
      },
      onStderr: (callback) => {
        stderrCallbacks.push(callback);
        if (failedChild && launchError !== null) {
          callback(`${launchError.message}
`);
        }
      },
      onLaunchError: (callback) => {
        launchErrorCallbacks.push(callback);
        if (launchError !== null) callback(launchError);
      },
      onExit: (callback) => {
        exitCallbacks.push(callback);
        if (failedChild) {
          stableTimeoutSource.setTimeout(() => {
            notifyExit(null, null);
          }, 0);
        }
      },
      kill: (signal) => {
        if (child === null) return;
        const pid = child.pid;
        if (this.getPlatform() === "win32") {
          if (rootExited || exited) return;
          const killChildDirectly = () => {
            if (rootExited || exited) return;
            try {
              child?.kill(signal);
            } catch {
            }
          };
          const forceTreeOrKillChild = () => {
            if (rootExited || exited) return;
            if (signal !== "SIGKILL" && typeof pid === "number" && pid > 0 && this.terminateWindowsTree(pid, true, killChildDirectly)) {
              return;
            }
            killChildDirectly();
          };
          if (typeof pid === "number" && pid > 0 && this.terminateWindowsTree(
            pid,
            signal === "SIGKILL",
            forceTreeOrKillChild
          )) {
            return;
          }
          forceTreeOrKillChild();
          return;
        }
        if (typeof pid === "number" && pid > 0 && typeof process.kill === "function") {
          if (!exited) {
            for (const rawIdentity of this.snapshotDescendantPids(pid)) {
              const identity = normalizeProcessIdentity(rawIdentity);
              if (!identity || identity.pid === pid) continue;
              knownDescendantPids.set(
                identity.pid,
                identity.birthToken ?? this.readProcessBirthToken(identity.pid)
              );
            }
          }
          let groupSignalled = false;
          if (!exited) {
            try {
              process.kill(-pid, signal);
              groupSignalled = true;
            } catch {
            }
          }
          for (const [descendantPid, birthToken] of knownDescendantPids) {
            if (birthToken !== null && this.readProcessBirthToken(descendantPid) !== birthToken) {
              knownDescendantPids.delete(descendantPid);
              continue;
            }
            try {
              process.kill(descendantPid, signal);
            } catch {
            }
          }
          if (groupSignalled) return;
        }
        if (exited) return;
        try {
          child.kill(signal);
        } catch {
        }
      }
    };
  }
  execCapture(command, args, timeoutMs, envPatch) {
    return new Promise((resolve) => {
      const env = { ...this.getBaseEnv(), ...envPatch ?? {} };
      const handle = this.spawnProcess({ command, args, env });
      let stdout = "";
      let stderr = "";
      let timedOut = false;
      const timerId = stableTimeoutSource.setTimeout(() => {
        timedOut = true;
        handle.kill("SIGKILL");
      }, timeoutMs);
      handle.onStdout((text) => {
        stdout += text;
      });
      handle.onStderr((text) => {
        stderr += text;
      });
      handle.onExit((code) => {
        stableTimeoutSource.clearTimeout(timerId);
        resolve({ code: timedOut ? null : code, stdout, stderr, timedOut });
      });
    });
  }
  getBaseEnv() {
    const env = { ...process.env };
    delete env["CLAUDECODE"];
    delete env["CLAUDE_CODE_ENTRYPOINT"];
    for (const key of Object.keys(env)) {
      if ([TASK_ID_ENV, RUN_ID_ENV].includes(key.toUpperCase())) delete env[key];
    }
    env["NO_COLOR"] = "1";
    const isWindows = this.getPlatform() === "win32";
    const pathKey = isWindows ? Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "PATH" : "PATH";
    if (isWindows) {
      env[pathKey] = mergePathLists(
        getWindowsPathAdditions(env).join(";"),
        env[pathKey],
        ";",
        true
      );
    }
    if (this.loginShellPath !== null) {
      env[pathKey] = mergePathLists(
        this.loginShellPath,
        env[pathKey],
        isWindows ? ";" : ":",
        isWindows
      );
    }
    return env;
  }
  getShellPath() {
    if (this.getPlatform() === "win32") {
      const comspec = process.env["COMSPEC"];
      if (typeof comspec === "string" && comspec.trim().length > 0) return comspec;
      const systemRoot = process.env["SystemRoot"] ?? process.env["SYSTEMROOT"] ?? "C:\\Windows";
      return `${systemRoot.replace(/[\\/]+$/u, "")}\\System32\\cmd.exe`;
    }
    const shell = process.env["SHELL"];
    if (typeof shell === "string" && shell.trim().length > 0) return shell;
    return "/bin/sh";
  }
  /**
   * The shell a + terminal opens on Windows: PowerShell 7 when installed,
   * otherwise Windows PowerShell (see WindowsInteractiveShell).
   */
  getWindowsInteractiveShellPath() {
    return resolveWindowsInteractiveShell(process.env, (path2) => {
      try {
        loadFsModule().accessSync(path2);
        return true;
      } catch {
        return false;
      }
    });
  }
  /** Runtime platform seam used by the cross-platform CLI locator tests. */
  getPlatform() {
    return this.platformOverride ?? process.platform ?? "unknown";
  }
  /** Cross-platform file probe kept inside the sole Node.js boundary. */
  async isFile(path2) {
    try {
      return (await loadFsModule().promises.stat(path2)).isFile();
    } catch {
      return false;
    }
  }
  /** Names of the folders directly inside `path`; empty when it cannot be read. */
  async listDirectoryNames(path2) {
    try {
      const entries = await loadFsModule().promises.readdir(path2, { withFileTypes: true });
      return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    } catch {
      return [];
    }
  }
  /** A folder with nothing of the user's in it. */
  getTempDirectory() {
    return loadOsModule().tmpdir();
  }
  /** The user's home folder (where the AI CLIs keep their sessions). */
  getHomeDirectory() {
    try {
      return loadOsModule().homedir() || void 0;
    } catch {
      return void 0;
    }
  }
  /** Files and folders directly inside `path`; empty when it cannot be read. */
  async listEntries(path2) {
    try {
      const entries = await loadFsModule().promises.readdir(path2, { withFileTypes: true });
      return entries.map((entry) => ({ name: entry.name, isFile: entry.isFile(), isDirectory: entry.isDirectory() }));
    } catch {
      return [];
    }
  }
  /** Size and last change of a path, or null when it does not exist. */
  async statPath(path2) {
    try {
      const stats = await loadFsModule().promises.stat(path2);
      return { size: stats.size, mtimeMs: stats.mtimeMs, isDirectory: stats.isDirectory() };
    } catch {
      return null;
    }
  }
  /** Up to `length` bytes of a file from `position`, as UTF-8 (a cut character becomes U+FFFD). */
  async readFileRange(path2, position, length) {
    const handle = await loadFsModule().promises.open(path2, "r");
    try {
      const buffer = new Uint8Array(Math.max(0, length));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, Math.max(0, position));
      return new TextDecoder("utf-8").decode(buffer.subarray(0, bytesRead));
    } finally {
      await handle.close();
    }
  }
  /**
   * The rows of a key/value table of a SQLite file, opened read-only: every
   * row, or only those whose key is in `keys`. null when the file cannot be
   * read that way (no SQLite in this runtime, not a database, no such table).
   */
  readSqliteTable(path2, table, keys) {
    return Promise.resolve(this.readSqliteTableSync(path2, table, keys));
  }
  readSqliteTableSync(path2, table, keys) {
    const sqlite = loadSqliteModule();
    if (!sqlite || ![table.name, table.key, table.value].every((name) => SQLITE_IDENTIFIER.test(name))) return null;
    if (keys && keys.length === 0) return /* @__PURE__ */ new Map();
    try {
      const database = new sqlite.DatabaseSync(path2, { readOnly: true });
      try {
        const where = keys ? ` WHERE ${table.key} IN (${keys.map(() => "?").join(", ")})` : "";
        const rows = database.prepare(`SELECT ${table.key} AS k, ${table.value} AS v FROM ${table.name}${where}`).all(...keys ?? []);
        const result = /* @__PURE__ */ new Map();
        for (const row of rows) {
          const key = row["k"];
          const value = row["v"];
          if (typeof key !== "string") continue;
          if (typeof value === "string") {
            result.set(key, value);
          } else if (ArrayBuffer.isView(value)) {
            const bytes = new Uint8Array(value.byteLength);
            bytes.set(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
            result.set(key, bytes);
          }
        }
        return result;
      } finally {
        database.close();
      }
    } catch {
      return null;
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
  async listWorkspaceDirectory(rootPath, directoryPath = "") {
    assertWorkspacePath(rootPath, "Workspace root");
    if (directoryPath.includes("\0")) {
      throw new Error("Workspace directory must not contain NUL");
    }
    const fs2 = loadFsModule().promises;
    const path2 = loadPathModule();
    const resolvedRoot = path2.resolve(rootPath);
    const realRoot = await fs2.realpath(resolvedRoot);
    const rootStats = await fs2.stat(realRoot);
    if (!rootStats.isDirectory()) {
      throw new Error(`Workspace root is not a directory: ${rootPath}`);
    }
    const resolvedTarget = directoryPath ? path2.isAbsolute(directoryPath) ? path2.resolve(directoryPath) : path2.resolve(realRoot, directoryPath) : realRoot;
    if (!isPathInside(path2, realRoot, resolvedTarget)) {
      throw workspaceBoundaryError(directoryPath);
    }
    const realTarget = await fs2.realpath(resolvedTarget);
    if (!isPathInside(path2, realRoot, realTarget)) {
      throw workspaceBoundaryError(directoryPath);
    }
    const targetStats = await fs2.stat(realTarget);
    if (!targetStats.isDirectory()) {
      throw new Error(`Workspace path is not a directory: ${directoryPath}`);
    }
    const directoryEntries = await fs2.readdir(realTarget, {
      withFileTypes: true
    });
    const entries = [];
    for (const directoryEntry of directoryEntries) {
      if (WORKSPACE_EXCLUDED_NAMES.has(directoryEntry.name)) continue;
      const absolutePath = path2.join(realTarget, directoryEntry.name);
      try {
        const realChild = await fs2.realpath(absolutePath);
        if (!isPathInside(path2, realRoot, realChild)) continue;
        const childStats = await fs2.stat(realChild);
        const type = childStats.isDirectory() ? "folder" : childStats.isFile() ? "file" : null;
        if (type === null) continue;
        entries.push({
          name: directoryEntry.name,
          type,
          relativePath: path2.relative(realRoot, absolutePath),
          absolutePath
        });
      } catch {
      }
    }
    entries.sort((left, right) => {
      if (left.type !== right.type) return left.type === "folder" ? -1 : 1;
      return left.name.localeCompare(right.name);
    });
    return {
      rootPath: realRoot,
      directoryPath: path2.relative(realRoot, realTarget),
      entries
    };
  }
  /** Read one existing, canonical UTF-8 text file within a workspace. */
  async readWorkspaceFile(rootPath, filePath) {
    const fs2 = loadFsModule().promises;
    const path2 = loadPathModule();
    const validated = await validateWorkspaceFile(rootPath, filePath);
    assertWorkspaceFileSize(validated.stats.size);
    const bytes = await fs2.readFile(validated.realTarget);
    assertWorkspaceFileSize(bytes.byteLength);
    const content = decodeWorkspaceText(bytes);
    const finalStats = await fs2.stat(validated.realTarget);
    if (!finalStats.isFile()) {
      throw new Error(`Workspace path is not a file: ${filePath}`);
    }
    if (!versionsMatch(toWorkspaceFileVersion(validated.stats), toWorkspaceFileVersion(finalStats))) {
      throw new WorkspaceFileVersionConflictError();
    }
    return {
      rootPath: validated.realRoot,
      relativePath: path2.relative(validated.realRoot, validated.realTarget),
      absolutePath: validated.realTarget,
      content,
      version: toWorkspaceFileVersion(finalStats)
    };
  }
  /**
   * Save one existing workspace text file under an optimistic version lock.
   * The opened handle is checked again before its first write; creation is
   * impossible because `r+` requires the target to already exist.
   */
  async writeWorkspaceFile(rootPath, filePath, content, expectedVersion) {
    if (!Number.isFinite(expectedVersion.mtimeMs) || !Number.isFinite(expectedVersion.size) || expectedVersion.mtimeMs < 0 || expectedVersion.size < 0) {
      throw new Error("Workspace file version is invalid");
    }
    const bytes = encodeWorkspaceText(content);
    const validated = await validateWorkspaceFile(rootPath, filePath);
    const fs2 = loadFsModule().promises;
    const handle = await fs2.open(validated.realTarget, "r+");
    try {
      const openedStats = await handle.stat();
      if (!openedStats.isFile()) {
        throw new Error(`Workspace path is not a file: ${filePath}`);
      }
      if (!versionsMatch(expectedVersion, toWorkspaceFileVersion(openedStats))) {
        throw new WorkspaceFileVersionConflictError();
      }
      await handle.writeFile(bytes);
      await handle.truncate(bytes.byteLength);
    } finally {
      await handle.close();
    }
    return await this.readWorkspaceFile(rootPath, filePath);
  }
  isPtySupported() {
    const platform = this.getPlatform();
    if (!isPtyPlatformSupported(platform)) return false;
    if (platform !== "win32") return true;
    return this.conPtyVerdict?.supported === true;
  }
  getPtyTransport() {
    return this.getPlatform() === "win32" ? "conpty" : "script";
  }
  getWindowsBuildNumber() {
    if (this.getPlatform() !== "win32") return null;
    try {
      return parseWindowsBuildNumber(loadOsModule().release());
    } catch {
      return null;
    }
  }
  ensurePtyCapability() {
    if (this.getPlatform() !== "win32") return Promise.resolve();
    this.conPtyProbe ??= this.probeConPty().then((verdict) => {
      this.conPtyVerdict = verdict;
    });
    return this.conPtyProbe;
  }
  getPtyUnavailableReason() {
    return this.conPtyVerdict?.supported === false ? this.conPtyVerdict.reason : void 0;
  }
  /**
   * Run the host in probe mode: checks the build, PowerShell language mode,
   * Add-Type, the control pipe, and output relayed through a pseudo console.
   */
  probeConPty() {
    const build = this.getWindowsBuildNumber();
    if (build === null || build < MIN_CONPTY_WINDOWS_BUILD) {
      return Promise.resolve({
        supported: false,
        reason: `Windows build ${build ?? "unknown"} has no ConPTY (needs ${MIN_CONPTY_WINDOWS_BUILD} or later)`
      });
    }
    return new Promise((resolve) => {
      let settled = false;
      let stdout = "";
      let stderr = "";
      const settle = (verdict) => {
        if (settled) return;
        settled = true;
        resolve(verdict);
      };
      try {
        const env = { ...this.getBaseEnv(), ...buildConPtyHostEnv({ probe: true }) };
        const handle = this.spawnProcess({
          command: getWindowsPowerShellPath(env),
          args: [...CONPTY_HOST_POWERSHELL_ARGS],
          env,
          controlPipe: true
        });
        const timerId = stableTimeoutSource.setTimeout(() => {
          settle({ supported: false, reason: "the ConPTY probe timed out" });
          handle.kill("SIGKILL");
        }, CONPTY_PROBE_TIMEOUT_MS);
        handle.onStdout((text) => {
          if (stdout.length < 4096) stdout += text;
        });
        handle.onStderr((text) => {
          if (stderr.length < 4096) stderr += text;
        });
        handle.onExit((code) => {
          stableTimeoutSource.clearTimeout(timerId);
          if (code === 0 && stdout.includes(CONPTY_PROBE_OK_MARKER)) {
            settle({ supported: true });
            return;
          }
          const detail = stderr.trim().split(/\r?\n/u)[0] ?? "";
          settle({
            supported: false,
            reason: `the ConPTY probe exited with code ${code ?? "unknown"}` + (detail.length > 0 ? `: ${detail}` : "")
          });
        });
        handle.writeControl?.(encodeConPtyInputFrame(CONPTY_PROBE_INPUT));
      } catch (error) {
        settle({
          supported: false,
          reason: error instanceof Error ? error.message : String(error)
        });
      }
    });
  }
  buildPtyCommand(request) {
    const rows = sanitizeDimension(request.rows, 24);
    const cols = sanitizeDimension(request.cols, 80);
    const platform = this.getPlatform();
    if (platform === "win32") {
      if (/\.(?:bat|cmd)$/iu.test(request.binaryPath)) {
        throw new Error(
          `Terminal mode cannot launch a batch file directly: ${request.binaryPath}`
        );
      }
      return {
        command: getWindowsPowerShellPath(process.env),
        args: [...CONPTY_HOST_POWERSHELL_ARGS],
        env: buildConPtyHostEnv({
          commandLine: buildWindowsCommandLine(request.binaryPath, request.args),
          cols,
          rows,
          transcriptPath: request.transcriptPath,
          ...request.thenShell ? {
            thenShellCommandLine: buildWindowsCommandLine(
              this.getWindowsInteractiveShellPath(),
              [...WINDOWS_SHELL_ARGS]
            )
          } : {}
        })
      };
    }
    const sttyPreamble = `stty rows ${rows} cols ${cols} 2>/dev/null`;
    const ptyPreamble = `echo $$ > "$TASKCHUTE_AI_TTY_PATH.pid" 2>/dev/null; ${sttyPreamble}; tty > "$TASKCHUTE_AI_TTY_PATH" 2>/dev/null`;
    const ptySupervisor = PTY_SUPERVISOR;
    const brokerWatchdog = 'if [ "${TASKCHUTE_BROKER_WATCH_FD:-}" = "3" ]; then (IFS= read -r _ <&3; kill -9 0 2>/dev/null) & fi; ';
    const wrap = (scriptInvocation, stdinPump) => `${brokerWatchdog}${stdinPump} 2>/dev/null | { ${scriptInvocation}; st=$?; printf '${TERMINAL_EXIT_SENTINEL}%s\\n' "$st" >&2; kill -9 0 2>/dev/null; }`;
    if (platform === "darwin") {
      return {
        command: "/bin/sh",
        args: [
          "-c",
          wrap(
            `TASKCHUTE_AI_TTY_PATH="$0.tty" /usr/bin/script -q -F "$0" /bin/sh -c '${ptyPreamble}; ${ptySupervisor}' "$@"`,
            "cat"
          ),
          request.transcriptPath,
          request.binaryPath,
          ...request.args
        ]
      };
    }
    if (platform === "linux") {
      const execCommand = [request.binaryPath, ...request.args].map(shellQuote).join(" ");
      const restoreShell = 'if [ -n "${TASKCHUTE_ORIGINAL_SHELL:-}" ]; then SHELL=$TASKCHUTE_ORIGINAL_SHELL; export SHELL; else unset SHELL; fi; unset TASKCHUTE_ORIGINAL_SHELL';
      return {
        command: "/bin/sh",
        args: [
          "-c",
          wrap(
            `TASKCHUTE_ORIGINAL_SHELL=\${SHELL-}; export TASKCHUTE_ORIGINAL_SHELL; TASKCHUTE_AI_TTY_PATH="$0.tty" SHELL=/bin/sh /usr/bin/script -qefc ${shellQuote(
              `${restoreShell}; ${ptyPreamble}; ` + ptySupervisor.replace('"$0" "$@"', execCommand)
            )} "$0"`,
            LINUX_STDIN_PUMP
          ),
          request.transcriptPath,
          // Unused outer-shell positionals: the broker validates the real
          // executable/argv before spawn without attempting to re-parse the
          // nested quoted util-linux script program.
          request.binaryPath,
          ...request.args
        ]
      };
    }
    throw new TerminalUnsupportedError(platform);
  }
  resizePty(transcriptPath, cols, rows) {
    const normalizedCols = normalizeResizeDimension(cols);
    const normalizedRows = normalizeResizeDimension(rows);
    if (normalizedCols === null || normalizedRows === null) return false;
    const platform = this.getPlatform();
    const ttyFlag = platform === "darwin" ? "-f" : platform === "linux" ? "-F" : null;
    if (ttyFlag === null) return false;
    const ttyPath = readTtySidecar(transcriptPath);
    if (ttyPath === null || isTtyOwnerGone(transcriptPath)) return false;
    try {
      const childProcess = loadChildProcessModule();
      if (childProcess.execFileSync === void 0) return false;
      childProcess.execFileSync(
        "/bin/stty",
        [
          ttyFlag,
          ttyPath,
          "rows",
          String(normalizedRows),
          "cols",
          String(normalizedCols)
        ],
        { encoding: "utf8" }
      );
      return true;
    } catch {
      return false;
    }
  }
  readPtyTtyPath(transcriptPath) {
    if (!isGatewayTempFilePath(transcriptPath)) return Promise.resolve(null);
    return Promise.resolve(readTtySidecar(transcriptPath));
  }
  /** The ConPTY host's `<transcript>.fg`, or null while it is unavailable. */
  async readConPtyForeground(transcriptPath) {
    if (!isGatewayTempFilePath(transcriptPath)) return null;
    try {
      return await loadFsModule().promises.readFile(getForegroundSidecarPath(transcriptPath), "utf8");
    } catch {
      return null;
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
  makeTempFilePath(prefix) {
    const tempDir = loadOsModule().tmpdir().replace(/[\\/]+$/, "");
    const fs2 = loadFsModule();
    for (let attempt = 1; ; attempt += 1) {
      this.tempFileSequence += 1;
      const unique = `${Date.now().toString(36)}-${this.tempFileSequence}-${Math.random().toString(36).slice(2, 8)}`;
      const path2 = `${tempDir}/${sanitizeTempPrefix(prefix)}-${unique}.log`;
      try {
        fs2.writeFileSync(path2, "", { mode: 384, flag: "wx" });
        return path2;
      } catch (error) {
        if (error?.code !== "EEXIST") return path2;
        if (attempt >= MAX_TEMP_FILE_ATTEMPTS) {
          throw new Error("Could not create a temp file of this plugin");
        }
      }
    }
  }
  async readAndDeleteFile(path2) {
    if (!isGatewayTempFilePath(path2)) {
      throw new Error("Not a temp file of this plugin; left untouched");
    }
    const fs2 = loadFsModule().promises;
    try {
      const stats = await fs2.lstat(path2);
      if (!stats.isFile()) throw new Error("Not a regular file; not read");
      const size = stats.size;
      if (size <= MAX_TRANSCRIPT_READ_BYTES) {
        return await fs2.readFile(path2, "utf8");
      }
      return await readTranscriptTail(path2, size);
    } finally {
      const foreground = getForegroundSidecarPath(path2);
      for (const cleanupPath of [
        path2,
        getTtySidecarPath(path2),
        getTtyOwnerPath(path2),
        foreground,
        `${foreground}.tmp`
      ]) {
        try {
          await fs2.unlink(cleanupPath);
        } catch {
        }
      }
    }
  }
  cliExitFilePath(runId) {
    const tempDir = loadOsModule().tmpdir().replace(/[\\/]+$/, "");
    return `${tempDir}/${cliExitFileName(runId)}`;
  }
  createCliExitFile(path2) {
    if (!isCliExitFilePath(path2)) return false;
    try {
      loadFsModule().writeFileSync(path2, "", { mode: 384, flag: "wx" });
      return true;
    } catch {
      return false;
    }
  }
  async readCliExitFile(path2) {
    if (!isCliExitFilePath(path2)) throw new Error("Not a CLI exit file of this plugin; left untouched");
    const fs2 = loadFsModule().promises;
    const stats = await fs2.lstat(path2);
    if (!stats.isFile() || stats.size > 1024) throw new Error("Not a CLI exit file; not read");
    return await fs2.readFile(path2, "utf8");
  }
  async deleteCliExitFile(path2) {
    if (!isCliExitFilePath(path2)) return;
    await loadFsModule().promises.unlink(path2).catch(() => void 0);
  }
  primeLoginShellPath() {
    if (this.getPlatform() === "win32") {
      this.loginShellPathPrimed ??= Promise.resolve();
      return this.loginShellPathPrimed;
    }
    this.loginShellPathPrimed ??= Promise.resolve().then(() => this.captureLoginShellPath());
    return this.loginShellPathPrimed;
  }
  refreshLoginShellPath() {
    if (this.getPlatform() === "win32") return this.primeLoginShellPath();
    if (this.loginShellPathRefresh !== null) return this.loginShellPathRefresh;
    const operation = Promise.resolve().then(() => this.captureLoginShellPath()).finally(() => {
      if (this.loginShellPathRefresh === operation) {
        this.loginShellPathRefresh = null;
      }
    });
    this.loginShellPathRefresh = operation;
    this.loginShellPathPrimed ??= operation;
    return operation;
  }
  async captureLoginShellPath() {
    const command = `echo "${LOGIN_SHELL_PATH_MARKER}$PATH"`;
    for (const flag of [
      POSIX_INTERACTIVE_LOGIN_SHELL_FLAG,
      POSIX_LOGIN_SHELL_FLAG
    ]) {
      try {
        const result = await this.execCapture(
          this.getShellPath(),
          [flag, command],
          LOGIN_SHELL_PATH_TIMEOUT_MS
        );
        if (result.code !== 0 || result.timedOut) continue;
        const captured = extractMarkedPathLine(result.stdout);
        if (captured !== void 0) {
          this.loginShellPath = captured;
          return;
        }
      } catch {
      }
    }
  }
};

// src/features/ai-task/acp/AcpConnection.ts
var AcpRequestError = class extends Error {
  constructor(code, message, data) {
    super(message);
    this.code = code;
    this.data = data;
    this.name = "AcpRequestError";
  }
};
var CANCEL_REQUEST = "$/cancel_request";
var METHOD_NOT_FOUND = -32601;
var INTERNAL_ERROR = -32603;
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function toRequestError(error) {
  if (!isRecord(error)) return new AcpRequestError(INTERNAL_ERROR, "Unknown error");
  const { code, message, data } = error;
  const details = isRecord(data) && typeof data["details"] === "string" ? data["details"] : "";
  const text = typeof message === "string" ? message : "";
  return new AcpRequestError(
    typeof code === "number" ? code : INTERNAL_ERROR,
    code === INTERNAL_ERROR && details ? details : text || details || "Unknown error",
    data
  );
}
var AcpConnection = class {
  constructor(write, handlers) {
    this.write = write;
    this.handlers = handlers;
  }
  pending = /* @__PURE__ */ new Map();
  /** The agent's requests that are being answered, by their id. */
  answering = /* @__PURE__ */ new Map();
  nextId = 0;
  buffer = "";
  closedWith = null;
  /** Takes what the agent wrote to stdout, in chunks of any size. */
  receive(chunk) {
    let end = chunk.indexOf("\n");
    if (end === -1) {
      this.buffer += chunk;
      return;
    }
    let rest = chunk;
    let head = this.buffer;
    this.buffer = "";
    while (end !== -1) {
      const line = head + rest.slice(0, end);
      head = "";
      rest = rest.slice(end + 1);
      this.receiveLine(line);
      end = rest.indexOf("\n");
    }
    this.buffer = rest;
  }
  /** Aborted, the request fails with the signal's reason and the agent is told. */
  request(method, params, signal) {
    if (this.closedWith) return Promise.reject(this.closedWith);
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: (result) => resolve(result), reject });
      this.send({ id, method, params });
      signal?.addEventListener("abort", () => {
        if (!this.pending.delete(id)) return;
        this.notify(CANCEL_REQUEST, { requestId: id });
        reject(signal.reason);
      });
    });
  }
  notify(method, params) {
    this.send({ method, params });
  }
  /** Fails what is still waiting for an answer, and every request from now on. */
  close(error) {
    if (this.closedWith) return;
    this.closedWith = error;
    const waiting = Array.from(this.pending.values());
    this.pending.clear();
    for (const request of waiting) request.reject(error);
  }
  send(message) {
    if (this.closedWith) return;
    this.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}
`);
  }
  receiveLine(line) {
    if (this.closedWith || line.trim().length === 0) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (!isRecord(message)) return;
    const { id, method, params } = message;
    if (typeof method === "string") {
      if (id === void 0 || id === null) this.receiveNotification(method, params);
      else void this.answer(id, method, params);
      return;
    }
    if (typeof id !== "number") return;
    const request = this.pending.get(id);
    if (!request) return;
    this.pending.delete(id);
    if ("error" in message) request.reject(toRequestError(message["error"]));
    else request.resolve(message["result"]);
  }
  receiveNotification(method, params) {
    if (method === CANCEL_REQUEST) {
      if (isRecord(params)) this.answering.get(params["requestId"])?.abort();
      return;
    }
    try {
      this.handlers.onNotification(method, params);
    } catch (error) {
      console.error(`[AiTask] Failed to handle ${method}`, error);
    }
  }
  async answer(id, method, params) {
    const withdrawn = new AbortController();
    this.answering.set(id, withdrawn);
    try {
      const answer = this.handlers.onRequest(method, params, withdrawn.signal);
      if (answer === void 0) {
        this.send({ id, error: { code: METHOD_NOT_FOUND, message: `Method not found: ${method}` } });
        return;
      }
      this.send({ id, result: await answer ?? null });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.send({ id, error: { code: INTERNAL_ERROR, message } });
    } finally {
      this.answering.delete(id);
    }
  }
};

// src/features/ai-task/acp/AcpClient.ts
var PROTOCOL_VERSION = 1;
var AUTH_REQUIRED = -32e3;
var AUTH_MESSAGE = /api key is missing|not logged in|failed to authenticate/iu;
var STDERR_KEEP = 4e3;
var STOP_GRACE_MS = 3e3;
var AcpAuthRequiredError = class extends Error {
  constructor(message, methods) {
    super(message);
    this.methods = methods;
    this.name = "AcpAuthRequiredError";
  }
};
var AcpSignInCancelledError = class extends Error {
  constructor() {
    super("The sign-in was cancelled");
    this.name = "AcpSignInCancelledError";
  }
};
var AcpExitError = class extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
    this.name = "AcpExitError";
  }
};
var AcpClient = class {
  constructor(options) {
    this.options = options;
  }
  process = null;
  connection = null;
  signingIn = null;
  stderr = "";
  stopping = false;
  sessionId = null;
  /** While a conversation is being opened: what arrived about others than the current one. */
  early = null;
  openPermissions = /* @__PURE__ */ new Set();
  /** The turn was told to stop but has not ended yet. */
  cancelling = false;
  /** Messages the agent has not finished answering. */
  turns = 0;
  capabilities = {};
  methods = [];
  /** The settings of the session, such as its model. */
  configOptions = [];
  agentVersion;
  get currentSessionId() {
    return this.sessionId;
  }
  get isRunning() {
    return this.connection !== null;
  }
  /** What a message may hold besides text. */
  get promptCapabilities() {
    return this.capabilities.promptCapabilities ?? {};
  }
  get signInMethods() {
    return this.methods;
  }
  get canResume() {
    return Boolean(this.capabilities.loadSession || this.capabilities.sessionCapabilities?.resume);
  }
  /** Starts the process and agrees on the protocol. No conversation is open yet. */
  async start() {
    if (this.process) throw new Error("The agent is already started");
    const process2 = this.spawn([], {});
    const connection = new AcpConnection((line) => process2.writeStdin?.(line), {
      onRequest: (method, params, signal) => method === "session/request_permission" ? this.askPermission(params, signal) : void 0,
      onNotification: (method, params) => {
        if (method === "session/update") this.receiveUpdate(params);
      }
    });
    this.process = process2;
    this.connection = connection;
    let launchError;
    process2.onLaunchError?.((error) => {
      launchError = error.message;
    });
    process2.onStderr((text) => {
      this.stderr = (this.stderr + text).slice(-STDERR_KEEP);
    });
    process2.onStdout((text) => connection.receive(text));
    process2.onExit((code) => {
      const error = new AcpExitError(launchError ?? this.stderr.trim(), code);
      connection.close(error);
      this.settlePermissions();
      if (this.process !== process2) return;
      this.process = null;
      this.connection = null;
      if (!this.stopping) this.options.events.onExit(error);
    });
    const agent = await connection.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        auth: { terminal: true }
      },
      clientInfo: { name: "taskchute-plus", version: this.options.clientVersion }
    });
    this.capabilities = agent.agentCapabilities ?? {};
    this.methods = signInMethods(agent.authMethods ?? []);
    this.agentVersion = agent.agentInfo?.version;
  }
  /** Whether the agent is signed in, for one that can say so. */
  async authState() {
    if (!this.capabilities.auth?.status) return "unknown";
    const { state } = await this.request("auth/status", {});
    if (state === "authenticated" || state === "not_required") return "authenticated";
    return state === "unauthenticated" ? "unauthenticated" : "unknown";
  }
  /** Runs a sign-in until the browser is done with it. Fails with AcpSignInCancelledError when cancelled. */
  async signIn(method) {
    this.cancelSignIn();
    const cancelled = new AbortController();
    this.signingIn = cancelled;
    try {
      await (method.command ? this.runSignIn(method.command, cancelled.signal) : this.request("authenticate", { methodId: method.id }, cancelled.signal));
    } finally {
      if (this.signingIn === cancelled) this.signingIn = null;
    }
  }
  cancelSignIn() {
    this.signingIn?.abort(new AcpSignInCancelledError());
    this.signingIn = null;
  }
  async runSignIn(command, signal) {
    const process2 = this.spawn(command.args, command.env);
    let output = "";
    const collect = (text) => {
      output = (output + text).slice(-STDERR_KEEP);
    };
    process2.onStdout(collect);
    process2.onStderr(collect);
    await new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => {
        process2.kill("SIGTERM");
        reject(signal.reason);
      });
      process2.onExit((code) => {
        if (code === 0) resolve();
        else reject(new AcpExitError(readableEnd(output), code));
      });
    });
  }
  /** Opens a new conversation. The one before is ended once this one is there. */
  /** `meta` is what only this agent understands. */
  async newSession(meta) {
    return this.openSession(async () => {
      const session = await this.request("session/new", {
        cwd: this.options.cwd,
        mcpServers: [],
        ...meta ? { _meta: meta } : {}
      });
      return { id: session.sessionId, configOptions: session.configOptions };
    });
  }
  /**
   * Goes on with an earlier conversation, ending the one before. `replayed`
   * tells whether the agent sent what was said in it, through `onUpdate`,
   * before this resolved.
   */
  async resumeSession(sessionId, meta) {
    const replayed = Boolean(this.capabilities.loadSession);
    await this.openSession(async () => {
      const session = await this.request(
        replayed ? "session/load" : "session/resume",
        { sessionId, cwd: this.options.cwd, mcpServers: [], ...meta ? { _meta: meta } : {} }
      );
      return { id: sessionId, configOptions: session?.configOptions };
    });
    return { replayed };
  }
  /** Until `open` is done, the conversation before goes on as it was. */
  async openSession(open2) {
    const early = [];
    this.early = early;
    try {
      const { id, configOptions } = await open2();
      if (this.sessionId !== null && this.sessionId !== id) this.leaveSession(this.sessionId);
      this.sessionId = id;
      this.setConfig(configOptions);
      this.early = null;
      for (const update of early) this.receiveUpdate(update);
      return id;
    } finally {
      this.early = null;
    }
  }
  leaveSession(sessionId) {
    if (this.turns > 0) this.cancelTurn();
    this.cancelling = false;
    if (!this.capabilities.sessionCapabilities?.close) return;
    this.request("session/close", { sessionId }).catch(() => void 0);
  }
  /** Sends a message; resolves when the agent has finished its turn. */
  async prompt(prompt) {
    const sessionId = this.requireSession();
    this.cancelling = false;
    this.turns += 1;
    try {
      return (await this.request("session/prompt", { sessionId, prompt })).stopReason;
    } finally {
      this.turns -= 1;
      if (this.turns === 0) this.cancelling = false;
    }
  }
  /** Ends the current turn; `prompt` then resolves with 'cancelled'. */
  cancelTurn() {
    if (!this.connection || this.sessionId === null) return;
    this.cancelling = this.turns > 0;
    this.connection.notify("session/cancel", { sessionId: this.sessionId });
    this.settlePermissions();
  }
  async setConfigOption(configId, value) {
    const sessionId = this.requireSession();
    const { configOptions } = await this.request("session/set_config_option", {
      sessionId,
      configId,
      ...typeof value === "boolean" ? { type: "boolean", value } : { value }
    });
    if (sessionId === this.sessionId) this.setConfig(configOptions);
  }
  /** Ends the process. Nothing is reported through the events after this. */
  stop() {
    this.stopping = true;
    this.cancelSignIn();
    const process2 = this.process;
    this.process = null;
    this.connection?.close(new AcpExitError("", null));
    this.connection = null;
    this.settlePermissions();
    if (!process2) return;
    process2.kill("SIGTERM");
    const timer = stableTimeoutSource.setTimeout(() => process2.kill("SIGKILL"), STOP_GRACE_MS);
    process2.onExit(() => stableTimeoutSource.clearTimeout(timer));
  }
  spawn(args, env) {
    const { launch, cwd: cwd2, gateway: gateway2 } = this.options;
    return gateway2.spawnProcess({
      command: launch.command,
      args: [...launch.args, ...args],
      cwd: cwd2,
      env: { ...launch.env, ...env },
      // A sign-in command too: some give up when their input is closed.
      stdinMode: "pipe"
    });
  }
  receiveUpdate(notification) {
    if (this.stopping) return;
    if (notification.sessionId !== this.sessionId) {
      this.early?.push(notification);
      return;
    }
    const { update } = notification;
    if (update.sessionUpdate === "config_option_update") this.setConfig(update.configOptions);
    this.options.events.onUpdate(update);
  }
  async askPermission(request, withdrawn) {
    const cancelled = { outcome: "cancelled" };
    if (this.cancelling || request.sessionId !== this.sessionId) return { outcome: cancelled };
    const over = new AbortController();
    const settled = new Promise((resolve) => {
      over.signal.addEventListener("abort", () => resolve(cancelled));
    });
    withdrawn.addEventListener("abort", () => over.abort());
    this.openPermissions.add(over);
    try {
      return { outcome: await Promise.race([this.options.events.onPermission(request, over.signal), settled]) };
    } finally {
      this.openPermissions.delete(over);
    }
  }
  settlePermissions() {
    for (const permission of this.openPermissions) permission.abort();
  }
  setConfig(options) {
    if (!options) return;
    this.configOptions = options;
    this.options.events.onConfig?.(options);
  }
  async request(method, params, signal) {
    if (!this.connection) throw new AcpExitError("", null);
    try {
      return await this.connection.request(method, params, signal);
    } catch (error) {
      if (error instanceof AcpRequestError && (error.code === AUTH_REQUIRED || AUTH_MESSAGE.test(error.message))) {
        throw new AcpAuthRequiredError(error.message, this.methods);
      }
      throw error;
    }
  }
  requireSession() {
    if (this.sessionId === null) throw new Error("No conversation is open");
    return this.sessionId;
  }
};
function signInMethods(methods) {
  return methods.flatMap((method) => {
    if (method._meta && ("api-key" in method._meta || "gateway" in method._meta)) return [];
    if (/api key/iu.test(`${method.name} ${method.description ?? ""}`)) return [];
    const { id, name } = method;
    if ("type" in method && method.type === "terminal" && !method.args?.some((arg) => arg.includes("login"))) return [];
    return "type" in method && method.type === "terminal" ? [{ id, name, command: { args: method.args ?? [], env: method.env ?? {} } }] : [{ id, name }];
  });
}
var TERMINAL_COLOURS = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`, "gu");
function readableEnd(output) {
  return output.replace(TERMINAL_COLOURS, "").split("\n").map((line) => line.trim()).filter((line) => line.length > 0 && !/https?:\/\//u.test(line)).slice(-4).join("\n");
}

// src/features/ai-task/chat/unseen.ts
function unseen(text) {
  return `

<taskchute-context>
${text}
</taskchute-context>`;
}
var UNSEEN = /\s*<taskchute-context>[\s\S]*?<\/taskchute-context>/gu;
var UNSEEN_OR_CUT = /\s*<taskchute-context>[\s\S]*?(?:<\/taskchute-context>|$)/gu;
function withoutUnseen(text) {
  return text.replace(UNSEEN, "");
}
function withoutUnseenOrCut(text) {
  return text.replace(UNSEEN_OR_CUT, "");
}

// src/features/ai-task/chat/ChatTranscript.ts
var ChatTranscript = class {
  list = [];
  nextId = 1;
  /** Text that arrives next is added to this item rather than to a new one. */
  open = null;
  planId = null;
  constructor(shown = []) {
    this.list = shown.map((item) => item.kind === "permission" && item.answer === void 0 ? { ...item, answer: null } : item);
    this.nextId = Math.max(0, ...shown.map((item) => item.id)) + 1;
  }
  /** A new array after each change; an item that did not change stays the same object. */
  get items() {
    return this.list;
  }
  clear() {
    this.list = [];
    this.open = null;
    this.planId = null;
  }
  add(item) {
    const id = this.nextId++;
    this.list = [...this.list, { ...item, id }];
    this.open = null;
    return id;
  }
  /** Text that arrives after this starts a new item. */
  endText() {
    this.open = null;
  }
  /** The next plan is a new one instead of the last one's next state. */
  endPlan() {
    this.planId = null;
  }
  answerPermission(id, answer) {
    this.change(id, (item) => item.kind === "permission" ? { ...item, answer } : item);
  }
  /** Tool calls the agent will not report on any more. */
  failOpenTools() {
    this.list = this.list.map(
      (item) => item.kind === "tool" && (item.status === "pending" || item.status === "in_progress") ? { ...item, status: "failed" } : item
    );
  }
  /** The text of the last reply, when nothing came after it. */
  lastReply() {
    const last2 = this.list[this.list.length - 1];
    return last2?.kind === "reply" ? last2.text : void 0;
  }
  /** Removes the last reply, when nothing came after it. */
  takeLastReply() {
    if (this.lastReply() === void 0) return;
    this.list = this.list.slice(0, -1);
    this.open = null;
  }
  /** False when the update shows nothing. */
  apply(update) {
    switch (update.sessionUpdate) {
      case "user_message_chunk":
        return this.appendUser(update.content);
      case "agent_message_chunk":
        return this.appendReply(update.content);
      case "agent_thought_chunk":
        return update.content.type === "text" && this.appendText("thought", update.content.text);
      case "tool_call":
      case "tool_call_update":
        this.setTool(update);
        return true;
      case "plan":
        return this.setPlan(update.entries);
      default:
        return false;
    }
  }
  appendUser(content) {
    if (content.type === "text") {
      if (!this.appendText("user", content.text)) return false;
      const open3 = this.openItem();
      if (open3?.kind !== "user") return true;
      const text = withoutUnseen(open3.text);
      if (text !== open3.text) this.change(open3.id, () => ({ ...open3, text }));
      return true;
    }
    const uri = content.type === "resource_link" ? content.uri : content.type === "resource" ? content.resource.uri : void 0;
    if (uri === void 0) return false;
    const path2 = decodedPath(uri);
    const attachment = { kind: "note", path: path2, name: path2.slice(path2.lastIndexOf("/") + 1).replace(/\.md$/u, "") };
    const open2 = this.openItem();
    if (open2?.kind === "user") {
      this.change(open2.id, () => ({ ...open2, attachments: [...open2.attachments, attachment] }));
    } else {
      this.open = this.add({ kind: "user", text: "", attachments: [attachment] });
    }
    return true;
  }
  appendReply(content) {
    if (content.type === "text") return this.appendText("reply", content.text);
    if (content.type === "resource_link") return this.appendText("reply", `[${content.title ?? content.name}](${content.uri})`);
    if (content.type !== "image") return false;
    this.add({ kind: "image", mimeType: content.mimeType, data: content.data });
    return true;
  }
  appendText(kind, text) {
    if (text.length === 0) return false;
    const open2 = this.openItem();
    if (open2?.kind === kind) {
      this.change(open2.id, () => ({ ...open2, text: open2.text + text }));
      return true;
    }
    const id = this.add(kind === "user" ? { kind, text, attachments: [] } : { kind, text });
    this.open = id;
    return true;
  }
  setTool(update) {
    const known = this.list.find((item) => item.kind === "tool" && item.callId === update.toolCallId);
    if (known?.kind !== "tool") {
      this.add({
        kind: "tool",
        callId: update.toolCallId,
        title: update.title ?? "",
        toolKind: update.kind ?? "other",
        status: update.status ?? "pending",
        content: update.content ?? [],
        ...update.rawInput === void 0 ? {} : { input: update.rawInput }
      });
      return;
    }
    this.change(known.id, () => ({
      ...known,
      title: update.title ?? known.title,
      toolKind: update.kind ?? known.toolKind,
      status: update.status ?? known.status,
      content: update.content ?? known.content,
      ...update.rawInput === void 0 ? {} : { input: update.rawInput }
    }));
  }
  setPlan(entries) {
    const known = this.list.find((item) => item.id === this.planId);
    if (known?.kind === "plan") {
      this.change(known.id, () => ({ ...known, entries }));
      return true;
    }
    if (entries.length === 0) return false;
    this.planId = this.add({ kind: "plan", entries });
    return true;
  }
  openItem() {
    return this.open === null ? void 0 : this.list.find((item) => item.id === this.open);
  }
  change(id, next) {
    this.list = this.list.map((item) => item.id === id ? next(item) : item);
  }
};
function decodedPath(uri) {
  try {
    return decodeURIComponent(uri.replace(/^file:\/\//u, ""));
  } catch {
    return uri;
  }
}
function addEvents(transcript, events) {
  for (const event of events) {
    switch (event.kind) {
      case "user-text":
        transcript.add({ kind: "user", text: event.text, attachments: [] });
        break;
      case "assistant-text":
        transcript.add({ kind: "reply", text: event.text });
        break;
      case "tool-use":
        transcript.add({
          kind: "tool",
          callId: "",
          title: event.toolName,
          toolKind: "other",
          status: "completed",
          content: []
        });
        break;
      case "stderr":
        transcript.add({ kind: "notice", tone: "error", text: event.text });
        break;
      default:
        break;
    }
  }
}

// src/features/ai-task/types.ts
var AI_TASK_HOSTS = ["claude", "codex", "cursor", "antigravity"];

// src/features/ai-task/agents/windowsPaths.ts
function windowsJoin(root, ...parts) {
  if (root === void 0 || root.length === 0) return "";
  return [root, ...parts].map(
    (part, index) => index === 0 ? part.replace(/[\\/]+$/u, "") : part.replace(/^[\\/]+|[\\/]+$/gu, "")
  ).join("\\");
}

// src/features/ai-task/acp/acpPrograms.ts
function npmAdapter(command) {
  return {
    command,
    windows: {
      nativeExecutables: () => [],
      packageEntrypoints: (npmDirectory) => [
        windowsJoin(npmDirectory, "node_modules", "@agentclientprotocol", command, "dist", "index.js")
      ]
    }
  };
}
var ACP_PROGRAMS = {
  node: {
    command: "node",
    windows: {
      nativeExecutables: (dirs) => [
        windowsJoin(dirs.programFiles, "nodejs", "node.exe"),
        windowsJoin(dirs.localAppData, "Programs", "nodejs", "node.exe"),
        windowsJoin(dirs.userProfile, ".volta", "bin", "node.exe"),
        windowsJoin(dirs.userProfile, "scoop", "apps", "nodejs", "current", "node.exe")
      ],
      packageEntrypoints: () => []
    }
  },
  "claude-agent-acp": npmAdapter("claude-agent-acp"),
  "codex-acp": npmAdapter("codex-acp")
};

// node_modules/@lobehub/icons-static-svg/icons/claude-color.svg
var claude_color_default = '<svg height="1em" style="flex:none;line-height:1" viewBox="0 0 24 24" width="1em" xmlns="http://www.w3.org/2000/svg"><title>Claude</title><path d="M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z" fill="#D97757" fill-rule="nonzero"></path></svg>';

// src/features/ai-task/services/streams/LineSplitter.ts
var MAX_LINE_LENGTH = 4 * 1024 * 1024;
function stripTrailingCarriageReturn(line) {
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}
var LineSplitter = class {
  buffer = "";
  overflowing = false;
  /** Append a chunk and return every newly completed line */
  push(chunk) {
    const segments = chunk.split("\n");
    const trailing = segments.pop() ?? "";
    const completed = [];
    for (const segment of segments) {
      this.append(segment);
      completed.push(stripTrailingCarriageReturn(this.takeBuffer()));
    }
    this.append(trailing);
    return completed;
  }
  /** Return the remaining partial line (if any) and reset the buffer */
  flush() {
    const remainder = this.takeBuffer();
    if (remainder.length === 0) return [];
    return [stripTrailingCarriageReturn(remainder)];
  }
  append(segment) {
    if (this.overflowing || segment.length === 0) return;
    const capacity = MAX_LINE_LENGTH - this.buffer.length;
    if (segment.length <= capacity) {
      this.buffer += segment;
      return;
    }
    this.buffer += segment.slice(0, capacity);
    this.overflowing = true;
  }
  takeBuffer() {
    const line = this.buffer;
    this.buffer = "";
    this.overflowing = false;
    return line;
  }
};

// src/features/ai-task/services/streams/StreamJsonParser.ts
var EVENT_TEXT_LIMIT = 16 * 1024;
var EVENTS_PER_LINE_LIMIT = 256;
function isRecord2(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function asString(value) {
  return typeof value === "string" ? value : void 0;
}
function asFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : void 0;
}
function flattenSlice(slice) {
  return JSON.parse(JSON.stringify(slice));
}
function isLowSurrogate(code) {
  return code >= 56320 && code <= 57343;
}
function isHighSurrogate(code) {
  return code >= 55296 && code <= 56319;
}
function capTextTail(text) {
  if (text.length <= EVENT_TEXT_LIMIT) return flattenSlice(text);
  let start = text.length - EVENT_TEXT_LIMIT;
  if (isLowSurrogate(text.charCodeAt(start))) start += 1;
  const tail = flattenSlice(text.slice(start));
  return `\u2026[+${text.length - tail.length} chars truncated]
${tail}`;
}
function capOptionalTextTail(text) {
  return text === void 0 ? void 0 : capTextTail(text);
}
function capEventText(text) {
  return capTextTail(text);
}
var EVENT_FIELD_LIMIT = 512;
function capField(value) {
  if (value === void 0) return void 0;
  if (value.length <= EVENT_FIELD_LIMIT) return flattenSlice(value);
  let end = EVENT_FIELD_LIMIT;
  if (isHighSurrogate(value.charCodeAt(end - 1))) end -= 1;
  return flattenSlice(value.slice(0, end));
}
function capToolUseInput(input) {
  if (input === void 0) return void 0;
  let serialized;
  try {
    serialized = JSON.stringify(input);
  } catch {
    return "[tool input omitted: serialization failed]";
  }
  if (serialized === void 0) {
    return "[tool input omitted: not JSON-serializable]";
  }
  if (serialized.length <= EVENT_TEXT_LIMIT) {
    try {
      return JSON.parse(serialized);
    } catch {
      return "[tool input omitted: serialization could not be materialized]";
    }
  }
  let end = EVENT_TEXT_LIMIT;
  if (isHighSurrogate(serialized.charCodeAt(end - 1))) end -= 1;
  const head = flattenSlice(serialized.slice(0, end));
  return `${head}\u2026[+${serialized.length - head.length} chars truncated]`;
}
function appendLineEvent(accumulator, createEvent) {
  if (accumulator.events.length < EVENTS_PER_LINE_LIMIT - 1) {
    accumulator.events.push(createEvent());
    return;
  }
  accumulator.omittedCount += 1;
}
function finishLineEvents(accumulator) {
  if (accumulator.omittedCount > 0) {
    accumulator.events.push({
      kind: "elision",
      omittedCount: accumulator.omittedCount
    });
  }
  return accumulator.events;
}
function rawEvent(line) {
  return [{ kind: "raw", text: capTextTail(line) }];
}
function unhandledLabel(label) {
  return [{ kind: "raw", text: `[unhandled] ${label}` }];
}
function unhandledEvent(payload) {
  const type = capField(asString(payload["type"])) ?? "unknown";
  const subtype = capField(asString(payload["subtype"]));
  return unhandledLabel(subtype === void 0 ? type : `${type}/${subtype}`);
}
function tryParseRecord(line) {
  try {
    const parsed = JSON.parse(line);
    return isRecord2(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
function parseClaudeAssistant(payload) {
  const message = payload["message"];
  if (!isRecord2(message)) return null;
  const content = message["content"];
  if (!Array.isArray(content)) return null;
  const accumulator = { events: [], omittedCount: 0 };
  for (const block of content) {
    if (!isRecord2(block)) continue;
    if (block["type"] === "text") {
      const text = asString(block["text"]);
      if (text !== void 0) {
        appendLineEvent(accumulator, () => ({
          kind: "assistant-text",
          text: capTextTail(text)
        }));
      }
      continue;
    }
    if (block["type"] === "tool_use") {
      appendLineEvent(accumulator, () => ({
        kind: "tool-use",
        toolName: capField(asString(block["name"])) ?? "unknown",
        input: capToolUseInput(block["input"])
      }));
    }
  }
  return finishLineEvents(accumulator);
}
function extractToolResultText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return void 0;
  const parts = [];
  for (const item of content) {
    if (isRecord2(item) && item["type"] === "text") {
      const text = asString(item["text"]);
      if (text !== void 0) parts.push(text);
    }
  }
  return parts.length > 0 ? parts.join("\n") : void 0;
}
function parseClaudeUser(payload) {
  const message = payload["message"];
  if (!isRecord2(message)) return null;
  const content = message["content"];
  if (!Array.isArray(content)) return null;
  const accumulator = { events: [], omittedCount: 0 };
  for (const block of content) {
    if (!isRecord2(block) || block["type"] !== "tool_result") continue;
    appendLineEvent(accumulator, () => ({
      kind: "tool-result",
      text: capOptionalTextTail(extractToolResultText(block["content"])),
      isError: block["is_error"] === true
    }));
  }
  return finishLineEvents(accumulator);
}
function parseClaudeLine(line) {
  if (line.trim().length === 0) return [];
  const payload = tryParseRecord(line);
  if (!payload) return rawEvent(line);
  const type = payload["type"];
  if (type === "system" && payload["subtype"] === "init") {
    return [
      {
        kind: "init",
        sessionId: capField(asString(payload["session_id"])),
        model: capField(asString(payload["model"])),
        cliVersion: capField(asString(payload["claude_code_version"]))
      }
    ];
  }
  if (type === "assistant") {
    return parseClaudeAssistant(payload) ?? rawEvent(line);
  }
  if (type === "user") {
    return parseClaudeUser(payload) ?? rawEvent(line);
  }
  if (type === "result") {
    return [
      {
        kind: "result",
        subtype: capField(asString(payload["subtype"])),
        isError: payload["is_error"] === true,
        totalCostUsd: asFiniteNumber(payload["total_cost_usd"]),
        numTurns: asFiniteNumber(payload["num_turns"]),
        text: capOptionalTextTail(asString(payload["result"]))
      }
    ];
  }
  return unhandledEvent(payload);
}
function parseCodexCompletedItem(payload, line) {
  const item = payload["item"];
  if (!isRecord2(item)) return rawEvent(line);
  const itemType = asString(item["item_type"]) ?? asString(item["type"]);
  if (itemType === "agent_message") {
    const text = asString(item["text"]);
    if (text !== void 0) {
      return [{ kind: "assistant-text", text: capTextTail(text) }];
    }
    return rawEvent(line);
  }
  if (itemType === "command_execution") {
    const events = [
      {
        kind: "tool-use",
        toolName: "command_execution",
        input: capToolUseInput(item["command"])
      }
    ];
    const output = asString(item["aggregated_output"]);
    if (output !== void 0) {
      const exitCode = asFiniteNumber(item["exit_code"]);
      events.push({
        kind: "tool-result",
        text: capTextTail(output),
        isError: exitCode !== void 0 && exitCode !== 0
      });
    }
    return events;
  }
  return unhandledLabel(`item.completed/${capField(itemType) ?? "unknown"}`);
}
var BARE_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function parseCodexLine(line) {
  const trimmed = line.trim();
  if (trimmed.length === 0) return [];
  const payload = tryParseRecord(line);
  if (!payload) {
    if (BARE_UUID_PATTERN.test(trimmed)) {
      return [{ kind: "init", sessionId: capField(trimmed), model: void 0 }];
    }
    return rawEvent(line);
  }
  const type = payload["type"];
  if (type === "thread.started") {
    return [
      {
        kind: "init",
        sessionId: capField(asString(payload["thread_id"]) ?? asString(payload["session_id"])),
        model: capField(asString(payload["model"]))
      }
    ];
  }
  if (type === "turn.started" || type === "item.started" || type === "item.updated") {
    return [];
  }
  if (type === "item.completed") {
    return parseCodexCompletedItem(payload, line);
  }
  if (type === "turn.completed") {
    return [{ kind: "result", subtype: "turn.completed", isError: false }];
  }
  if (type === "turn.failed") {
    const error = payload["error"];
    return [
      {
        kind: "result",
        subtype: "turn.failed",
        isError: true,
        text: capOptionalTextTail(
          isRecord2(error) ? asString(error["message"]) : asString(error)
        )
      }
    ];
  }
  if (type === "error") {
    return [
      {
        kind: "result",
        subtype: "error",
        isError: true,
        text: capOptionalTextTail(asString(payload["message"]))
      }
    ];
  }
  return unhandledEvent(payload);
}
var CURSOR_TOOL_SUFFIX = "ToolCall";
function cursorToolCall(payload) {
  const toolCall = payload["tool_call"];
  if (!isRecord2(toolCall)) return null;
  for (const [key, value] of Object.entries(toolCall)) {
    if (!key.endsWith(CURSOR_TOOL_SUFFIX) || !isRecord2(value)) continue;
    return { name: key.slice(0, -CURSOR_TOOL_SUFFIX.length) || key, body: value };
  }
  return null;
}
function cursorToolResult(body) {
  const result = body["result"];
  const success = isRecord2(result) ? result["success"] : void 0;
  if (!isRecord2(success)) {
    const rejected = isRecord2(result) ? result["rejected"] : void 0;
    if (isRecord2(rejected)) {
      const reason = asString(rejected["reason"]);
      const command = asString(rejected["command"]) ?? "";
      return { kind: "tool-result", text: capTextTail(`Rejected: ${command}${reason ? ` (${reason})` : ""}`), isError: true };
    }
    const failure = isRecord2(result) ? result["error"] ?? result["failure"] : void 0;
    const message = isRecord2(failure) ? asString(failure["message"]) ?? asString(failure["error"]) : asString(failure);
    return { kind: "tool-result", text: capOptionalTextTail(message), isError: true };
  }
  const output = asString(success["interleavedOutput"]) || [asString(success["stdout"]), asString(success["stderr"])].filter((part) => part).join("\n") || asString(success["content"]);
  const exitCode = asFiniteNumber(success["exitCode"]);
  return {
    kind: "tool-result",
    text: capOptionalTextTail(output || void 0),
    isError: exitCode !== void 0 && exitCode !== 0
  };
}
function parseCursorLine(line) {
  if (line.trim().length === 0) return [];
  const payload = tryParseRecord(line);
  if (!payload) return rawEvent(line);
  const type = payload["type"];
  if (type === "system" && payload["subtype"] === "init") {
    return [
      {
        kind: "init",
        sessionId: capField(asString(payload["session_id"])),
        model: capField(asString(payload["model"]))
      }
    ];
  }
  if (type === "thinking" || type === "user") return [];
  if (type === "assistant") {
    return parseClaudeAssistant(payload) ?? rawEvent(line);
  }
  if (type === "tool_call") {
    const call = cursorToolCall(payload);
    if (!call) return unhandledEvent(payload);
    if (payload["subtype"] === "started") {
      return [{ kind: "tool-use", toolName: capField(call.name) ?? "unknown", input: capToolUseInput(call.body["args"]) }];
    }
    if (payload["subtype"] === "completed") return [cursorToolResult(call.body)];
    return unhandledEvent(payload);
  }
  if (type === "result") {
    return [
      {
        kind: "result",
        subtype: capField(asString(payload["subtype"])),
        isError: payload["is_error"] === true,
        text: capOptionalTextTail(asString(payload["result"]))
      }
    ];
  }
  return unhandledEvent(payload);
}

// src/features/ai-task/services/dispatchers/Dispatcher.ts
var STOP_GRACE_MS2 = 5e3;
var defaultGraceTimer = stableTimeoutSource;
var HeadlessCliDispatcher = class {
  constructor(gateway2, graceTimer = defaultGraceTimer) {
    this.gateway = gateway2;
    this.graceTimer = graceTimer;
  }
  /**
   * Create a per-run stdout line parser. Subclasses whose CLI streams
   * token-level deltas across multiple lines override this to maintain
   * per-run buffering and flush pending events on EOF.
   */
  createLineParser() {
    return { parseLine: (line) => this.parseLine(line) };
  }
  /**
   * Host-specific stderr noise filter. Lines reported as noise are dropped
   * instead of becoming stderr events (e.g. codex's stdin notice, printed
   * for any non-tty stdin including the /dev/null the gateway provides).
   */
  isNoiseStderrLine(line) {
    void line;
    return false;
  }
  start(request, callbacks) {
    const baseEnv = this.gateway.getBaseEnv();
    const env = request.envPatch !== void 0 && Object.keys(request.envPatch).length > 0 ? { ...baseEnv, ...request.envPatch } : baseEnv;
    const handle = this.gateway.spawnProcess({
      command: request.binaryPath,
      args: [...request.binaryArgsPrefix ?? [], ...this.buildArgs(request)],
      cwd: request.cwd,
      env
    });
    const stdoutSplitter = new LineSplitter();
    const stderrSplitter = new LineSplitter();
    const lineParser = this.createLineParser();
    let sawErrorResult = false;
    let lastErrorResultText;
    let stopRequested = false;
    let exited = false;
    let launchError;
    let killTimerHandle = null;
    const emitParsedEvents = (events) => {
      for (const event of events) {
        if (event.kind === "result" && event.isError) {
          sawErrorResult = true;
          lastErrorResultText = event.text;
        }
        callbacks.onEvent(event);
      }
    };
    const emitStdoutLine = (line) => {
      emitParsedEvents(lineParser.parseLine(line));
    };
    const emitStderrLine = (line) => {
      if (line.trim().length === 0) return;
      if (this.isNoiseStderrLine(line)) return;
      callbacks.onEvent({ kind: "stderr", text: capEventText(line) });
    };
    handle.onLaunchError?.((error) => {
      launchError = error;
    });
    handle.onStdout((text) => {
      for (const line of stdoutSplitter.push(text)) emitStdoutLine(line);
    });
    handle.onStderr((text) => {
      if (launchError !== void 0) return;
      for (const line of stderrSplitter.push(text)) emitStderrLine(line);
    });
    handle.onExit((code, signal) => {
      exited = true;
      if (killTimerHandle !== null) {
        this.graceTimer.clearTimeout(killTimerHandle);
        killTimerHandle = null;
      }
      if (stopRequested) {
        handle.kill("SIGKILL");
      }
      for (const line of stdoutSplitter.flush()) emitStdoutLine(line);
      emitParsedEvents(lineParser.flush?.() ?? []);
      for (const line of stderrSplitter.flush()) emitStderrLine(line);
      callbacks.onExit(
        resolveExitOutcome({
          code,
          signal,
          stopRequested,
          sawErrorResult,
          lastErrorResultText,
          launchError
        })
      );
    });
    return {
      pid: handle.pid,
      stop: () => {
        if (stopRequested || exited) return;
        stopRequested = true;
        handle.kill("SIGTERM");
        killTimerHandle = this.graceTimer.setTimeout(() => {
          killTimerHandle = null;
          handle.kill("SIGKILL");
        }, STOP_GRACE_MS2);
      },
      forceKill: () => {
        if (exited) return;
        stopRequested = true;
        handle.kill("SIGKILL");
      }
    };
  }
};
function resolveExitOutcome(input) {
  const {
    code,
    signal,
    stopRequested,
    sawErrorResult,
    lastErrorResultText,
    launchError
  } = input;
  if (stopRequested) {
    return { status: "stopped", exitCode: code, signal };
  }
  if (code === 0 && !sawErrorResult) {
    return { status: "succeeded", exitCode: code, signal };
  }
  if (launchError !== void 0) {
    return {
      status: "failed",
      exitCode: code,
      signal,
      errorMessage: launchError.message,
      launchError
    };
  }
  let errorMessage;
  if (sawErrorResult) {
    errorMessage = lastErrorResultText ?? "The CLI reported an error result";
  } else if (code === null) {
    errorMessage = `Process terminated by signal ${signal ?? "unknown"}`;
  } else {
    errorMessage = `Process exited with code ${code}`;
  }
  return { status: "failed", exitCode: code, signal, errorMessage };
}

// src/features/ai-task/services/dispatchers/StreamJsonDispatcher.ts
var StreamJsonDispatcher = class extends HeadlessCliDispatcher {
  constructor(gateway2, command, graceTimer) {
    super(gateway2, graceTimer);
    this.command = command;
  }
  buildArgs(request) {
    const resumeSessionId = request.resumeSessionId || void 0;
    return this.command.args({
      prompt: request.prompt,
      extraArgs: request.extraArgs ?? [],
      ...resumeSessionId ? { resumeSessionId } : {}
    });
  }
  parseLine(line) {
    return this.command.parseLine(line);
  }
  createLineParser() {
    return this.command.createParser?.() ?? super.createLineParser();
  }
};

// src/features/ai-task/sessions/AgentSessionTypes.ts
var SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
function isAgentSessionId(id) {
  return SESSION_ID.test(id);
}
function checkedSessionId(id) {
  if (!isAgentSessionId(id)) throw new Error("Not a valid session id");
  return id;
}
function joinSessionPath(home, ...parts) {
  const sep = home.includes("\\") && !home.includes("/") ? "\\" : "/";
  return [home.replace(/[\\/]+$/u, ""), ...parts].join(sep);
}

// src/features/ai-task/sessions/jsonLines.ts
var HEAD_BYTES = 64 * 1024;
var TAIL_BYTES = 256 * 1024;
function isRecord3(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function parseLines(text, dropFirst, dropLast) {
  const lines = text.split("\n");
  if (dropFirst) lines.shift();
  if (dropLast) lines.pop();
  const records = [];
  for (const line of lines) {
    if (line.trim().length === 0) continue;
    try {
      const parsed = JSON.parse(line);
      if (isRecord3(parsed)) records.push(parsed);
    } catch {
    }
  }
  return records;
}
async function readJsonLineEnds(fs2, path2, size) {
  if (size <= HEAD_BYTES + TAIL_BYTES) {
    const all = parseLines(await fs2.readRange(path2, 0, size), false, false);
    return { head: all, tail: all };
  }
  const head = parseLines(await fs2.readRange(path2, 0, HEAD_BYTES), false, true);
  const tail = parseLines(await fs2.readRange(path2, size - TAIL_BYTES, TAIL_BYTES), true, false);
  return { head, tail };
}
async function readSmallText(fs2, path2, maxBytes) {
  const stat = await fs2.stat(path2);
  if (!stat || stat.isDirectory || stat.size > maxBytes) return null;
  try {
    return await fs2.readRange(path2, 0, stat.size);
  } catch {
    return null;
  }
}
function preview(text, max = 240) {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}\u2026` : flat;
}

// src/features/ai-task/sessions/sessionSummary.ts
function folderName(cwd2) {
  return cwd2.replace(/[\\/]+$/u, "").split(/[\\/]/u).pop() || cwd2;
}
function lastMessage(lines, ...readers) {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    for (const read of readers) {
      const text = read(lines[index]);
      if (text !== void 0) return text;
    }
  }
  return void 0;
}
function sessionSummary(file, parts) {
  const [name, firstText, lastText] = [parts.name, parts.firstText, parts.lastText].map((text) => withoutUnseenOrCut(text ?? "").trim());
  const title = name || (firstText ? preview(firstText, 80) : parts.fallbackTitle);
  if (!title) return null;
  return {
    host: file.host,
    id: file.id,
    path: file.path,
    cwd: parts.cwd,
    title,
    ...firstText ? { firstText: preview(firstText) } : {},
    ...lastText ? { lastText: preview(lastText) } : {}
  };
}

// src/features/ai-task/sessions/sessionText.ts
var TEXT_CHUNK_BYTES = 1024 * 1024;
var encoder = new TextEncoder();
async function forEachJsonLine(fs2, path2, size, accept, onRecord, chunkBytes = TEXT_CHUNK_BYTES) {
  const handle = (line) => {
    if (line.length === 0 || !accept(line)) return;
    try {
      const parsed = JSON.parse(line);
      if (isRecord3(parsed)) onRecord(parsed);
    } catch {
    }
  };
  let position = 0;
  let length = chunkBytes;
  while (position < size) {
    const last2 = position + length >= size;
    const text = await fs2.readRange(path2, position, last2 ? size - position : length);
    if (last2) {
      for (const line of text.split("\n")) handle(line);
      return;
    }
    const end = text.lastIndexOf("\n");
    if (end < 0) {
      length *= 2;
      continue;
    }
    const complete = text.slice(0, end);
    for (const line of complete.split("\n")) handle(line);
    position += encoder.encode(complete).length + 1;
    length = chunkBytes;
  }
}
var LAST_LINE_CHUNK_BYTES = 64 * 1024;
var LAST_LINE_MAX_CHUNK_BYTES = 4 * 1024 * 1024;
async function lastJsonLine(fs2, path2, size, accept, pick, chunkBytes = LAST_LINE_CHUNK_BYTES) {
  let end = size;
  let length = chunkBytes;
  let skipping = false;
  while (end > 0) {
    const start = Math.max(0, end - length);
    const text = await fs2.readRange(path2, start, end - start);
    const cut = start > 0 ? text.indexOf("\n") : -1;
    if (start > 0 && cut < 0) {
      if (length < LAST_LINE_MAX_CHUNK_BYTES && !skipping) {
        length = Math.min(length * 2, LAST_LINE_MAX_CHUNK_BYTES);
      } else {
        skipping = true;
        end -= leastBytes(text);
      }
      continue;
    }
    const lines = text.slice(cut + 1).split("\n");
    if (skipping) {
      lines.pop();
      skipping = false;
    }
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const line = lines[index];
      if (line.length === 0 || !accept(line)) continue;
      try {
        const parsed = JSON.parse(line);
        const value = isRecord3(parsed) ? pick(parsed) : void 0;
        if (value !== void 0) return value;
      } catch {
      }
    }
    if (start === 0) return void 0;
    end -= leastBytes(text.slice(cut));
    length = Math.min(length * 2, LAST_LINE_MAX_CHUNK_BYTES);
  }
  return void 0;
}
function leastBytes(text) {
  let replaced = 0;
  for (let index = text.indexOf("\uFFFD"); index >= 0; index = text.indexOf("\uFFFD", index + 1)) replaced += 1;
  return encoder.encode(text).length - 2 * replaced;
}
function lineTime(line) {
  const value = line["timestamp"];
  const time = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(time) ? time : void 0;
}
function joinMessages(messages) {
  return messages.map((message) => withoutUnseenOrCut(message).trim()).filter((message) => message.length > 0).join("\n");
}

// src/features/ai-task/sessions/claudeSessions.ts
function userText(line) {
  if (line["type"] !== "user" || line["isMeta"] === true) return void 0;
  const message = line["message"];
  if (!isRecord3(message)) return void 0;
  const content = message["content"];
  const text = typeof content === "string" ? content : Array.isArray(content) ? content.filter((block) => isRecord3(block) && block["type"] === "text").map((block) => typeof block["text"] === "string" ? block["text"] : "").join("\n") : "";
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.startsWith("<")) return void 0;
  return trimmed;
}
function assistantText(line) {
  if (line["type"] !== "assistant") return void 0;
  const message = line["message"];
  if (!isRecord3(message) || !Array.isArray(message["content"])) return void 0;
  const text = message["content"].filter((block) => isRecord3(block) && block["type"] === "text").map((block) => typeof block["text"] === "string" ? block["text"] : "").join("\n").trim();
  return text.length > 0 ? text : void 0;
}
function mayBeMessage(raw) {
  return raw.includes('"type":"assistant"') || raw.includes('"type":"user"') && !raw.includes('"type":"tool_result"');
}
function messageOf(line) {
  return userText(line) ?? assistantText(line);
}
function lastString(lines, type, key) {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index];
    if (line["type"] === type && typeof line[key] === "string" && line[key].trim()) return line[key].trim();
  }
  return void 0;
}
async function conversationMessagesOf(fs2, file) {
  const messages = [];
  await forEachJsonLine(fs2, file.path, file.size, mayBeMessage, (line) => {
    const text = messageOf(line);
    if (text) messages.push(text);
  });
  return messages;
}
var claudeSessions = {
  async listFiles(fs2) {
    const home = fs2.homeDirectory();
    if (!home) return [];
    const root = joinSessionPath(home, ".claude", "projects");
    const files = [];
    for (const folder of await fs2.listEntries(root)) {
      if (!folder.isDirectory) continue;
      const dir = joinSessionPath(root, folder.name);
      for (const entry of await fs2.listEntries(dir)) {
        if (!entry.isFile || !entry.name.endsWith(".jsonl")) continue;
        const id = entry.name.slice(0, -".jsonl".length);
        if (!isAgentSessionId(id)) continue;
        const path2 = joinSessionPath(dir, entry.name);
        const stat = await fs2.stat(path2);
        if (!stat) continue;
        files.push({ host: "claude", id, path: path2, size: stat.size, mtimeMs: stat.mtimeMs });
      }
    }
    return files;
  },
  async lastMessageAt(fs2, file) {
    const time = await lastJsonLine(fs2, file.path, file.size, mayBeMessage, (line) => messageOf(line) ? lineTime(line) : void 0);
    return time ?? null;
  },
  async summarize(fs2, file) {
    const { head, tail } = await readJsonLineEnds(fs2, file.path, file.size);
    const all = [...head, ...tail];
    const cwd2 = all.map((line) => line["cwd"]).find((value) => typeof value === "string" && value.length > 0);
    if (!cwd2) return null;
    const firstText = head.map(userText).find((text) => text !== void 0);
    const name = lastString(tail, "custom-title", "customTitle") ?? lastString(head, "custom-title", "customTitle") ?? lastString(tail, "ai-title", "aiTitle") ?? lastString(head, "ai-title", "aiTitle");
    return sessionSummary(file, { cwd: cwd2, name, firstText, lastText: lastMessage(tail, assistantText, userText) });
  },
  async conversationText(fs2, file) {
    return joinMessages(await conversationMessagesOf(fs2, file));
  },
  conversationMessages: conversationMessagesOf,
  resumeArgs: (id) => ["--resume", checkedSessionId(id)]
};

// src/features/ai-task/agents/claude.ts
var EFFORT_PREFIX = "--effort=";
var claudeHeadless = {
  args: ({ prompt, extraArgs, resumeSessionId }) => [
    "-p",
    ...resumeSessionId ? ["--resume", resumeSessionId] : [],
    "--output-format",
    "stream-json",
    "--verbose",
    ...extraArgs,
    "--",
    prompt
  ],
  parseLine: parseClaudeLine
};
var claudeAgent = {
  id: "claude",
  label: { key: "addTask.aiAgentClaude", fallback: "Claude Code" },
  command: "claude",
  logo: claude_color_default,
  defaultModelDecidedBy: {
    key: "addTask.aiModelDefaultByClaude",
    fallback: "Claude Code picks one for your plan"
  },
  pathSetting: {
    key: "aiTaskClaudePath",
    name: { key: "settings.aiTask.claudePathName", fallback: "Claude CLI path (advanced fallback)" },
    desc: {
      key: "settings.aiTask.claudePathDesc",
      fallback: "Normally leave this empty: macOS, Linux, and Windows are auto-detected. Set a custom path only when detection fails. On Windows, do not select a command shim."
    }
  },
  windows: {
    nativeExecutables: (dirs) => [
      windowsJoin(dirs.userProfile, ".claude", "local", "claude.exe"),
      windowsJoin(dirs.localAppData, "Claude", "claude.exe"),
      windowsJoin(dirs.programFiles, "Claude", "claude.exe"),
      windowsJoin(dirs.programFilesX86, "Claude", "claude.exe"),
      windowsJoin(dirs.userProfile, ".local", "bin", "claude.exe"),
      windowsJoin(dirs.userProfile, ".volta", "bin", "claude.exe"),
      windowsJoin(dirs.userProfile, "scoop", "shims", "claude.exe"),
      windowsJoin(dirs.localAppData, "pnpm", "claude.exe")
    ],
    packageEntrypoints: (npmDirectory) => [
      windowsJoin(npmDirectory, "node_modules", "@anthropic-ai", "claude-code", "cli-wrapper.cjs"),
      windowsJoin(npmDirectory, "node_modules", "@anthropic-ai", "claude-code", "cli.js")
    ]
  },
  createDispatcher: (gateway2, graceTimer) => new StreamJsonDispatcher(gateway2, claudeHeadless, graceTimer),
  sessions: claudeSessions,
  // `--permission-mode manual` is spelled out so a manual task asks even when
  // the user's Claude settings default to another mode (2.1.295 lists
  // manual, auto, acceptEdits, bypassPermissions, dontAsk, plan).
  execModes: {
    manual: ["--permission-mode", "manual"],
    auto: ["--permission-mode", "auto"],
    "skip-permissions": ["--dangerously-skip-permissions"]
  },
  // Verified against the local CLI and the model documentation on 2026-07-13.
  // Claude Code has no command that lists models. Its aliases always mean the
  // newest version of each model (`--model opus`), so these never go stale.
  models: [
    { id: "fable", label: "Claude Fable" },
    { id: "opus", label: "Claude Opus" },
    { id: "sonnet", label: "Claude Sonnet" },
    { id: "haiku", label: "Claude Haiku" }
  ],
  // ~/.claude/settings.json `model`, or ANTHROPIC_MODEL. Without either,
  // Claude Code picks by the account's plan, which only it knows.
  async defaultModel(source) {
    const fromEnv = source.env["ANTHROPIC_MODEL"]?.trim();
    if (fromEnv) return fromEnv;
    if (!source.home) return null;
    const text = await source.readText(source.join(source.home, ".claude", "settings.json"));
    try {
      const settings = text ? JSON.parse(text) : null;
      const model = typeof settings === "object" && settings !== null ? settings["model"] : null;
      return typeof model === "string" && model.trim() ? model.trim() : null;
    } catch {
      return null;
    }
  },
  reasoning: {
    budgets: ["low", "medium", "high", "xhigh", "max"],
    ultraValue: "ultracode",
    ultraLabel: { key: "addTask.aiReasoningModeClaudeUltra", fallback: "Ultracode (parallel workflow)" },
    modesFor: (modelId, isUnlisted) => {
      if (modelId === "haiku" || modelId.startsWith("claude-haiku")) return ["automatic"];
      if (isUnlisted) return ["automatic", "specified"];
      return ["automatic", "specified", "ultra"];
    },
    effortArgs: (value) => [`${EFFORT_PREFIX}${value}`],
    effortAt: (args, index) => {
      const token = args[index];
      return token.startsWith(EFFORT_PREFIX) ? { length: 1, value: token.slice(EFFORT_PREFIX.length) } : null;
    }
  }
};

// node_modules/@lobehub/icons-static-svg/icons/openai.svg
var openai_default = '<svg fill="currentColor" fill-rule="evenodd" height="1em" style="flex:none;line-height:1" viewBox="0 0 24 24" width="1em" xmlns="http://www.w3.org/2000/svg"><title>OpenAI</title><path d="M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z"></path></svg>';

// src/features/ai-task/services/dispatchers/CodexDispatcher.ts
var APPROVAL_FLAG = "--ask-for-approval";
var APPROVAL_FLAG_SHORT = "-a";
function sanitizeExecExtraArgs(args) {
  const result = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === APPROVAL_FLAG || arg === APPROVAL_FLAG_SHORT) {
      const next = args[index + 1];
      if (next !== void 0 && !next.startsWith("-")) {
        index += 1;
      }
      continue;
    }
    if (arg.startsWith(`${APPROVAL_FLAG}=`)) continue;
    if (arg.startsWith(APPROVAL_FLAG_SHORT) && arg.length > APPROVAL_FLAG_SHORT.length) {
      continue;
    }
    result.push(arg);
  }
  return result;
}
var CodexDispatcher = class extends HeadlessCliDispatcher {
  buildArgs(request) {
    const resumeSessionId = request.resumeSessionId !== void 0 && request.resumeSessionId.length > 0 ? request.resumeSessionId : void 0;
    const args = ["exec"];
    if (resumeSessionId !== void 0) {
      args.push("resume", resumeSessionId);
    }
    args.push("--json");
    if (resumeSessionId === void 0 && request.cwd !== void 0 && request.cwd.length > 0) {
      args.push("--cd", request.cwd);
    }
    args.push("--skip-git-repo-check");
    args.push(...sanitizeExecExtraArgs(request.extraArgs ?? []));
    args.push("--", request.prompt);
    return args;
  }
  parseLine(line) {
    return parseCodexLine(line);
  }
  /**
   * codex prints this notice for ANY non-tty stdin — verified on-device with
   * codex 0.144.1 even though the gateway hands the child /dev/null — so it
   * is pure noise in the run log's stderr tail.
   */
  isNoiseStderrLine(line) {
    return line.trim() === "Reading additional input from stdin...";
  }
};

// src/features/ai-task/models/modelLines.ts
var VARIANT_WORDS = /* @__PURE__ */ new Set([
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "extra",
  "max",
  "fast",
  "thinking",
  "nothinking",
  "no",
  "1m"
]);
var VENDOR_WORDS = /* @__PURE__ */ new Set(["cursor"]);
var VERSION = /^\d+(?:\.\d+)*$/u;
function words(id) {
  return id.toLowerCase().split("-").filter((word) => word.length > 0);
}
function modelFamily(id) {
  return words(id).filter((word) => !VARIANT_WORDS.has(word)).join("-");
}
function modelLine(id) {
  const line = [];
  const version = [];
  for (const word of words(id)) {
    if (VERSION.test(word)) version.push(...word.split(".").map(Number));
    else if (!VARIANT_WORDS.has(word) && !VENDOR_WORDS.has(word)) line.push(word);
  }
  return { line: line.sort().join(" "), version };
}
function isNewer(left, right) {
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return false;
}
function newestPerLine(models, idOf) {
  const newest = /* @__PURE__ */ new Map();
  for (const model of models) {
    const { line, version } = modelLine(idOf(model));
    const kept = newest.get(line);
    if (!kept || isNewer(version, kept.version)) newest.set(line, { model, version });
  }
  const keep = new Set(Array.from(newest.values(), (entry) => entry.model));
  return models.filter((model) => keep.has(model));
}
function onePerFamily(models, idOf) {
  const families = /* @__PURE__ */ new Map();
  for (const model of models) {
    const family = modelFamily(idOf(model));
    const members = families.get(family);
    if (members) members.push(model);
    else families.set(family, [model]);
  }
  return Array.from(families.entries(), ([family, members]) => {
    const plain = members.find((model) => idOf(model).toLowerCase() === family);
    const medium = members.find((model) => words(idOf(model)).includes("medium") && !words(idOf(model)).includes("fast"));
    const notFast = members.find((model) => !words(idOf(model)).includes("fast"));
    return plain ?? medium ?? notFast ?? members[0];
  });
}
function withoutVariantWords(label) {
  const note = /\s*(\([^()]*\))\s*$/u.exec(label);
  const name = (note ? label.slice(0, note.index) : label).replace(/(\s+(?:1M|Low|Medium|High|Extra High|Max|None|Minimal|Fast|Thinking|No Thinking))+\s*$/iu, "").replace(/\s+/gu, " ").trim();
  return note ? `${name} ${note[1]}` : name;
}

// src/features/ai-task/sessions/codexSessions.ts
var ROLLOUT_ID = /^rollout-.+-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/u;
var INDEX_MAX_BYTES = 8 * 1024 * 1024;
function messageText(line, role) {
  if (line["type"] !== "response_item") return void 0;
  const payload = line["payload"];
  if (!isRecord3(payload) || payload["type"] !== "message" || payload["role"] !== role) return void 0;
  if (!Array.isArray(payload["content"])) return void 0;
  const text = payload["content"].filter((block) => isRecord3(block) && typeof block["text"] === "string").map((block) => block["text"]).join("\n").trim();
  if (text.length === 0 || role === "user" && text.startsWith("<")) return void 0;
  return text;
}
function mayBeMessage2(raw) {
  return raw.includes('"type":"response_item"') && raw.includes('"type":"message"');
}
function messageOf2(line) {
  return messageText(line, "user") ?? messageText(line, "assistant");
}
async function readThreadNames(fs2, home) {
  const names = /* @__PURE__ */ new Map();
  const text = await readSmallText(fs2, joinSessionPath(home, ".codex", "session_index.jsonl"), INDEX_MAX_BYTES);
  for (const line of text?.split("\n") ?? []) {
    try {
      const entry = JSON.parse(line);
      if (isRecord3(entry) && typeof entry["id"] === "string" && typeof entry["thread_name"] === "string") {
        names.set(entry["id"], entry["thread_name"]);
      }
    } catch {
    }
  }
  return names;
}
async function listDirectories(fs2, path2) {
  return (await fs2.listEntries(path2)).filter((entry) => entry.isDirectory).map((entry) => joinSessionPath(path2, entry.name));
}
async function conversationMessagesOf2(fs2, file) {
  const messages = [];
  await forEachJsonLine(fs2, file.path, file.size, mayBeMessage2, (line) => {
    const text = messageOf2(line);
    if (text) messages.push(text);
  });
  return messages;
}
function createCodexSessions() {
  let threadNames = /* @__PURE__ */ new Map();
  return {
    async listFiles(fs2) {
      const home = fs2.homeDirectory();
      if (!home) return [];
      threadNames = await readThreadNames(fs2, home);
      const files = [];
      for (const year of await listDirectories(fs2, joinSessionPath(home, ".codex", "sessions"))) {
        for (const month of await listDirectories(fs2, year)) {
          for (const day of await listDirectories(fs2, month)) {
            for (const entry of await fs2.listEntries(day)) {
              const match = entry.isFile ? ROLLOUT_ID.exec(entry.name) : null;
              if (!match) continue;
              const path2 = joinSessionPath(day, entry.name);
              const stat = await fs2.stat(path2);
              if (stat) files.push({ host: "codex", id: match[1], path: path2, size: stat.size, mtimeMs: stat.mtimeMs });
            }
          }
        }
      }
      return files;
    },
    async lastMessageAt(fs2, file) {
      const time = await lastJsonLine(fs2, file.path, file.size, mayBeMessage2, (line) => messageOf2(line) ? lineTime(line) : void 0);
      return time ?? null;
    },
    async summarize(fs2, file) {
      const { head, tail } = await readJsonLineEnds(fs2, file.path, file.size);
      const meta = head.find((line) => line["type"] === "session_meta");
      const payload = meta && isRecord3(meta["payload"]) ? meta["payload"] : void 0;
      const cwd2 = typeof payload?.["cwd"] === "string" ? payload["cwd"] : void 0;
      if (!cwd2) return null;
      const firstText = head.map((line) => messageText(line, "user")).find((text) => text !== void 0);
      return sessionSummary(file, {
        cwd: cwd2,
        name: threadNames.get(file.id),
        firstText,
        lastText: lastMessage(tail, (line) => messageText(line, "assistant"), (line) => messageText(line, "user"))
      });
    },
    async conversationText(fs2, file) {
      return joinMessages(await conversationMessagesOf2(fs2, file));
    },
    conversationMessages: conversationMessagesOf2,
    resumeArgs: (id) => ["resume", checkedSessionId(id)]
  };
}

// src/features/ai-task/agents/codex.ts
var EFFORT_PATTERN = /^model_reasoning_effort="([^"]+)"$/u;
function parseCodexModels(output) {
  const parsed = JSON.parse(output.slice(output.indexOf("{")));
  const models = parsed.models;
  if (!Array.isArray(models)) throw new Error("codex debug models: no models array");
  const listed = [];
  for (const model of models) {
    if (typeof model !== "object" || model === null) continue;
    const entry = model;
    if (entry["visibility"] !== "list" || typeof entry["slug"] !== "string") continue;
    const levels = Array.isArray(entry["supported_reasoning_levels"]) ? entry["supported_reasoning_levels"].map((level) => typeof level === "object" && level !== null ? level["effort"] : null).filter((effort) => typeof effort === "string") : void 0;
    listed.push({
      id: entry["slug"],
      label: typeof entry["display_name"] === "string" ? entry["display_name"] : entry["slug"],
      ...levels ? { reasoningLevels: levels } : {}
    });
  }
  if (listed.length === 0) throw new Error("codex debug models: no listed models");
  return newestPerLine(listed, (model) => model.id);
}
function configuredModel(toml) {
  for (const line of toml.split(/\r?\n/u)) {
    if (/^\s*\[/u.test(line)) break;
    const match = /^\s*model\s*=\s*"([^"]+)"/u.exec(line);
    if (match) return match[1];
  }
  return null;
}
function nativeCandidates(npmDirectory, dirs) {
  const targets = [
    { packageName: "codex-win32-x64", target: "x86_64-pc-windows-msvc" },
    { packageName: "codex-win32-arm64", target: "aarch64-pc-windows-msvc" }
  ];
  if (dirs.architecture.includes("arm64")) targets.reverse();
  const packageRoot = windowsJoin(npmDirectory, "node_modules", "@openai", "codex");
  const candidates = [];
  for (const target of targets) {
    const roots = [
      packageRoot,
      windowsJoin(npmDirectory, "node_modules", "@openai", target.packageName),
      windowsJoin(packageRoot, "node_modules", "@openai", target.packageName)
    ];
    for (const root of roots) {
      candidates.push(
        windowsJoin(root, "vendor", target.target, "bin", "codex.exe"),
        windowsJoin(root, "vendor", target.target, "codex", "codex.exe")
      );
    }
  }
  return candidates;
}
var codexAgent = {
  id: "codex",
  label: { key: "addTask.aiAgentCodex", fallback: "Codex" },
  command: "codex",
  logo: openai_default,
  defaultModelDecidedBy: {
    key: "addTask.aiModelDefaultByCodex",
    fallback: "Codex decides"
  },
  pathSetting: {
    key: "aiTaskCodexPath",
    name: { key: "settings.aiTask.codexPathName", fallback: "Codex CLI path (advanced fallback)" },
    desc: {
      key: "settings.aiTask.codexPathDesc",
      fallback: "Normally leave this empty: macOS, Linux, and Windows are auto-detected. Set a custom path only when detection fails. On Windows, do not select a command shim."
    }
  },
  windows: {
    nativeExecutables: () => [],
    packageEntrypoints: (npmDirectory, dirs) => [
      ...nativeCandidates(npmDirectory, dirs),
      windowsJoin(npmDirectory, "node_modules", "@openai", "codex", "bin", "codex.js")
    ]
  },
  createDispatcher: (gateway2) => new CodexDispatcher(gateway2),
  sessions: createCodexSessions(),
  // Both flags work in the terminal and in `codex exec` (verified on 0.150.1).
  // Manual is the CLI's own default: it asks before acting.
  execModes: {
    manual: [],
    auto: ["--approve-for-me"],
    "skip-permissions": ["--dangerously-bypass-approvals-and-sandbox"]
  },
  // The former "Full auto": never asks, failures go back to the model.
  legacyExecModes: [
    { mode: "auto", tokens: ["--ask-for-approval", "never", "--sandbox", "workspace-write"] }
  ],
  // Verified against the local CLI and the model documentation on 2026-07-13.
  models: [
    { id: "gpt-5.6-sol", label: "GPT-5.6 Sol" },
    { id: "gpt-5.6-terra", label: "GPT-5.6 Terra" },
    { id: "gpt-5.6-luna", label: "GPT-5.6 Luna" }
  ],
  modelList: { args: ["debug", "models"], parse: parseCodexModels },
  async defaultModel(source) {
    if (!source.home) return null;
    const toml = await source.readText(source.join(source.home, ".codex", "config.toml"));
    return toml ? configuredModel(toml) : null;
  },
  reasoning: {
    budgets: ["low", "medium", "high", "xhigh", "max"],
    ultraValue: "ultra",
    ultraLabel: { key: "addTask.aiReasoningModeCodexUltra", fallback: "Ultra (parallel delegation)" },
    // The CLI's own list says which models take Ultra. Without it (the
    // built-in list), Luna does not; a model the list does not know is not
    // promised Ultra.
    modesFor: (modelId, isUnlisted, levels) => {
      if (levels) return levels.includes("ultra") ? ["automatic", "specified", "ultra"] : ["automatic", "specified"];
      return modelId === "gpt-5.6-luna" || isUnlisted ? ["automatic", "specified"] : ["automatic", "specified", "ultra"];
    },
    // Codex parses --config values as TOML. Keep the quotes inside this argv
    // token so the effort is unambiguously a TOML string in both PTY and exec.
    effortArgs: (value) => ["--config", `model_reasoning_effort="${value}"`],
    effortAt: (args, index) => {
      const next = args[index + 1];
      if (args[index] !== "--config" || next === void 0) return null;
      if (!next.startsWith("model_reasoning_effort=")) return null;
      return { length: 2, value: EFFORT_PATTERN.exec(next)?.[1] };
    }
  }
};

// node_modules/@lobehub/icons-static-svg/icons/cursor.svg
var cursor_default = '<svg fill="currentColor" fill-rule="evenodd" height="1em" style="flex:none;line-height:1" viewBox="0 0 24 24" width="1em" xmlns="http://www.w3.org/2000/svg"><title>Cursor</title><path d="M22.106 5.68L12.5.135a.998.998 0 00-.998 0L1.893 5.68a.84.84 0 00-.419.726v11.186c0 .3.16.577.42.727l9.607 5.547a.999.999 0 00.998 0l9.608-5.547a.84.84 0 00.42-.727V6.407a.84.84 0 00-.42-.726zm-.603 1.176L12.228 22.92c-.063.108-.228.064-.228-.061V12.34a.59.59 0 00-.295-.51l-9.11-5.26c-.107-.062-.063-.228.062-.228h18.55c.264 0 .428.286.296.514z"></path></svg>';

// src/features/ai-task/sessions/cursorSessions.ts
var META_MAX_BYTES = 64 * 1024;
var MESSAGES_PER_END = 12;
var MESSAGE_ID_BYTES = 32;
var UNNAMED_CHAT = "New Agent";
var META_TABLE = { name: "meta", key: "key", value: "value" };
var BLOBS_TABLE = { name: "blobs", key: "id", value: "data" };
function toHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
function fromHex(hex) {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]*$/iu.test(hex)) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}
function parseJson(value) {
  if (value === void 0) return void 0;
  try {
    return JSON.parse(typeof value === "string" ? value : new TextDecoder("utf-8").decode(value));
  } catch {
    return void 0;
  }
}
function messageIdsOfRoot(root) {
  const ids = [];
  let offset = 0;
  const readVarint = () => {
    let value = 0;
    for (let shift = 0; offset < root.length && shift < 35; shift += 7) {
      const byte = root[offset] ?? 0;
      offset += 1;
      value += (byte & 127) * 2 ** shift;
      if (byte < 128) return value;
    }
    return null;
  };
  while (offset < root.length) {
    const tag = readVarint();
    if (tag === null) break;
    const field = Math.floor(tag / 8);
    const wireType = tag % 8;
    if (wireType === 0) {
      if (readVarint() === null) break;
    } else if (wireType === 2) {
      const length = readVarint();
      if (length === null || offset + length > root.length) break;
      if (field === 1 && length === MESSAGE_ID_BYTES) ids.push(toHex(root.subarray(offset, offset + length)));
      offset += length;
    } else if (wireType === 1) {
      offset += 8;
    } else if (wireType === 5) {
      offset += 4;
    } else {
      break;
    }
  }
  return ids;
}
function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => isRecord3(part) && part["type"] === "text" && typeof part["text"] === "string" ? part["text"] : "").filter((text) => text.trim().length > 0).join("\n");
}
function userQuery(text) {
  const match = /<user_query>([\s\S]*?)<\/user_query>/u.exec(text);
  const query = match?.[1]?.trim();
  return query && query.length > 0 ? query : void 0;
}
async function readChat(fs2, storePath) {
  if (!fs2.readSqliteTable) return null;
  const metaRows = await fs2.readSqliteTable(storePath, META_TABLE);
  const metaHex = metaRows ? Array.from(metaRows.values())[0] : void 0;
  const metaBytes = typeof metaHex === "string" ? fromHex(metaHex) : null;
  const meta = metaBytes ? parseJson(metaBytes) : void 0;
  if (!isRecord3(meta)) return null;
  const name = typeof meta["name"] === "string" && meta["name"].trim() !== "" ? meta["name"].trim() : void 0;
  const chat = { ...name && name !== UNNAMED_CHAT ? { name } : {}, ids: [] };
  const rootId = meta["latestRootBlobId"];
  if (typeof rootId !== "string") return chat;
  const root = (await fs2.readSqliteTable(storePath, BLOBS_TABLE, [rootId]))?.get(rootId);
  if (root instanceof Uint8Array) chat.ids = messageIdsOfRoot(root);
  return chat;
}
async function readMessages(fs2, storePath, ids) {
  const blobs = fs2.readSqliteTable ? await fs2.readSqliteTable(storePath, BLOBS_TABLE, ids) : null;
  if (!blobs) return [];
  return ids.map((id) => parseJson(blobs.get(id))).filter(isRecord3);
}
function wordsOf(message) {
  if (message["role"] === "user") return userQuery(textOf(message["content"]));
  if (message["role"] !== "assistant") return void 0;
  const text = textOf(message["content"]).trim();
  return text.length > 0 ? text : void 0;
}
async function readConversation(fs2, storePath) {
  const chat = await readChat(fs2, storePath);
  if (!chat) return {};
  const conversation = chat.name ? { name: chat.name } : {};
  const ids = chat.ids;
  const wanted = Array.from(/* @__PURE__ */ new Set([...ids.slice(0, MESSAGES_PER_END), ...ids.slice(-MESSAGES_PER_END)]));
  const messages = await readMessages(fs2, storePath, wanted);
  const first = messages.find((message) => message["role"] === "user" && wordsOf(message));
  if (first) conversation.firstText = wordsOf(first);
  const last2 = [...messages].reverse().find((message) => wordsOf(message));
  if (last2) conversation.lastText = wordsOf(last2);
  return conversation;
}
async function readMeta(fs2, file) {
  const text = await readSmallText(fs2, file.path, META_MAX_BYTES);
  if (text === null) return null;
  try {
    const meta = JSON.parse(text);
    return isRecord3(meta) && meta["schemaVersion"] === 1 ? meta : null;
  } catch {
    return null;
  }
}
function storePathOf(file) {
  return `${file.path.slice(0, -"meta.json".length)}store.db`;
}
async function conversationMessagesOf3(fs2, file) {
  const chat = await readChat(fs2, storePathOf(file));
  if (!chat) return null;
  const messages = await readMessages(fs2, storePathOf(file), chat.ids);
  return messages.map(wordsOf).filter((text) => text !== void 0);
}
var cursorSessions = {
  async listFiles(fs2) {
    const home = fs2.homeDirectory();
    if (!home) return [];
    const root = joinSessionPath(home, ".cursor", "chats");
    const files = [];
    for (const workspace of await fs2.listEntries(root)) {
      if (!workspace.isDirectory) continue;
      const workspaceDir = joinSessionPath(root, workspace.name);
      for (const chat of await fs2.listEntries(workspaceDir)) {
        if (!chat.isDirectory || !isAgentSessionId(chat.name)) continue;
        const path2 = joinSessionPath(workspaceDir, chat.name, "meta.json");
        const stat = await fs2.stat(path2);
        if (stat) files.push({ host: "cursor", id: chat.name, path: path2, size: stat.size, mtimeMs: stat.mtimeMs });
      }
    }
    return files;
  },
  async lastMessageAt(fs2, file) {
    const updatedAt = (await readMeta(fs2, file))?.["updatedAtMs"];
    return typeof updatedAt === "number" && Number.isFinite(updatedAt) ? updatedAt : null;
  },
  async summarize(fs2, file) {
    const meta = await readMeta(fs2, file);
    if (!meta || meta["hasConversation"] === false) return null;
    const cwd2 = typeof meta["cwd"] === "string" ? meta["cwd"] : void 0;
    if (!cwd2) return null;
    const { name, firstText, lastText } = await readConversation(fs2, storePathOf(file));
    return sessionSummary(file, { cwd: cwd2, name, firstText, lastText, fallbackTitle: folderName(cwd2) });
  },
  async conversationText(fs2, file) {
    const messages = await conversationMessagesOf3(fs2, file);
    return messages ? joinMessages(messages) : null;
  },
  conversationMessages: conversationMessagesOf3,
  resumeArgs: (id) => ["--resume", checkedSessionId(id)]
};

// src/features/ai-task/agents/cursor.ts
function parseCursorModels(output) {
  const rows = [];
  for (const raw of output.split(/\r?\n/u)) {
    const line = raw.replace(/\u200b|\u200c|\u200d|\ufeff/gu, "").trim();
    const at = line.indexOf(" - ");
    if (at <= 0) continue;
    const id = line.slice(0, at).trim();
    if (!/^[A-Za-z0-9._:/-]+$/u.test(id) || id === "auto") continue;
    rows.push({ id, label: withoutVariantWords(line.slice(at + 3).trim()) || id });
  }
  if (rows.length === 0) throw new Error("cursor-agent models: no models");
  return newestPerLine(onePerFamily(rows, (row) => row.id), (row) => row.id);
}
var VERSION_PATTERN = /^(\d{4})\.(\d{1,2})\.(\d{1,2})(?:-(\d{2})-(\d{2})-(\d{2}))?-[a-f0-9]+$/u;
function versionKey(name) {
  const match = VERSION_PATTERN.exec(name);
  if (!match) return null;
  const [, year, month, day, hour = "00", minute = "00", second = "00"] = match;
  return [year, month.padStart(2, "0"), day.padStart(2, "0"), hour, minute, second].join("");
}
function newestCursorVersionsFirst(names) {
  return names.map((name) => ({ name, key: versionKey(name) })).filter((entry) => entry.key !== null).sort((left, right) => left.key < right.key ? 1 : left.key > right.key ? -1 : 0).map((entry) => entry.name);
}
var cursorHeadless = {
  args: ({ prompt, extraArgs, resumeSessionId }) => [
    "-p",
    "--output-format",
    "stream-json",
    ...resumeSessionId ? ["--resume", resumeSessionId] : [],
    ...extraArgs,
    "--",
    prompt
  ],
  parseLine: parseCursorLine
};
var cursorAgent = {
  id: "cursor",
  label: { key: "addTask.aiAgentCursor", fallback: "Cursor" },
  command: "cursor-agent",
  logo: cursor_default,
  defaultModelDecidedBy: {
    key: "addTask.aiModelDefaultByCursor",
    fallback: "Cursor decides"
  },
  pathSetting: {
    key: "aiTaskCursorPath",
    name: { key: "settings.aiTask.cursorPathName", fallback: "Cursor CLI path (advanced fallback)" },
    desc: {
      key: "settings.aiTask.cursorPathDesc",
      fallback: "Normally leave this empty: macOS, Linux, and Windows are auto-detected. Set a custom path only when detection fails. On Windows, do not select a command shim."
    }
  },
  windows: {
    nativeExecutables: () => [],
    packageEntrypoints: () => [],
    versionedInstall: {
      roots: (dirs) => [windowsJoin(dirs.localAppData, "cursor-agent")],
      versionsFolder: (root) => windowsJoin(root, "versions"),
      newestFirst: newestCursorVersionsFirst,
      launch: (folder) => ({
        executable: windowsJoin(folder, "node.exe"),
        entrypoint: windowsJoin(folder, "index.js")
      })
    }
  },
  createDispatcher: (gateway2, graceTimer) => new StreamJsonDispatcher(gateway2, cursorHeadless, graceTimer),
  sessions: cursorSessions,
  // Without it, a folder not trusted yet makes the terminal ask first and a
  // headless run exit 1; works in both, not only with -p (verified on 2026.10.01).
  trustFolderArgs: ["--trust"],
  // Verified on 2026.10.01, headless: with no flag, shell commands are
  // refused; `--sandbox disabled` runs the commands on the user's Cursor
  // allowlist (`permissions.allow` in ~/.cursor/cli-config.json) on their
  // own and refuses the rest, the same on every OS; `--force` ("Run
  // Everything") allows anything not explicitly denied. `--sandbox enabled`
  // is not used: its sandbox needs macOS or Linux, and on Windows a headless
  // run exits ("Sandbox requires macOS or Linux").
  execModes: {
    manual: [],
    auto: ["--sandbox", "disabled"],
    "skip-permissions": ["--force"]
  },
  legacyExecModes: [{ mode: "skip-permissions", tokens: ["--yolo"] }],
  // Cursor's models change often, so none are built in: the list comes from
  // `cursor-agent models` (asks the account; a few seconds).
  models: [],
  modelList: { args: ["models"], parse: parseCursorModels },
  // ~/.cursor/cli-config.json: the model Cursor uses when none is given.
  async defaultModel(source) {
    if (!source.home) return null;
    const text = await source.readText(source.join(source.home, ".cursor", "cli-config.json"));
    try {
      const config = text ? JSON.parse(text) : null;
      const model = typeof config === "object" && config !== null ? config["model"] : null;
      if (typeof model !== "object" || model === null) return null;
      const name = model["displayName"] ?? model["modelId"];
      return typeof name === "string" && name.trim() ? name.trim() : null;
    } catch {
      return null;
    }
  },
  reasoning: null
};

// node_modules/@lobehub/icons-static-svg/icons/antigravity.svg
var antigravity_default = '<svg fill="currentColor" fill-rule="evenodd" height="1em" style="flex:none;line-height:1" viewBox="0 0 24 24" width="1em" xmlns="http://www.w3.org/2000/svg"><title>Antigravity</title><path d="M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z"></path></svg>';

// src/features/ai-task/services/streams/antigravityStream.ts
function stripSingleTrailingNewline(text) {
  return text.replace(/\r?\n$/u, "");
}
function parseAntigravityToolStep(step) {
  const state = asString(step["state"]);
  const toolInfo = isRecord2(step["tool_info"]) ? step["tool_info"] : void 0;
  const toolName = asString(step["tool_name"]) ?? asString(toolInfo?.["name"]);
  if (state === "ACTIVE") {
    return [
      {
        kind: "tool-use",
        toolName: capField(toolName) ?? "unknown",
        input: capToolUseInput(toolInfo?.["parameters"])
      }
    ];
  }
  if (state === "DONE" || state === "ERROR" || state === "FAILED" || state === "CANCELED" || state === "CANCELLED") {
    const errorText = asString(toolInfo?.["error"]);
    const outputText = asString(toolInfo?.["output"]);
    const isError = state !== "DONE" || errorText !== void 0 && errorText.length > 0;
    const text = isError ? errorText !== void 0 && errorText.length > 0 ? errorText : outputText : outputText;
    return [
      {
        kind: "tool-result",
        text: capOptionalTextTail(text),
        isError
      }
    ];
  }
  return unhandledLabel(`step_update/tool/${capField(state) ?? "unknown"}`);
}
function parseAntigravityNonAgentPayload(payload, line) {
  const event = asString(payload["event"]);
  if (event === "init") {
    const init = isRecord2(payload["init"]) ? payload["init"] : void 0;
    return [
      {
        kind: "init",
        sessionId: capField(
          asString(payload["conversation_id"]) ?? asString(init?.["conversation_id"])
        ),
        model: capField(asString(init?.["model"]) ?? asString(payload["model"]))
      }
    ];
  }
  if (event === "step_update") {
    const step = payload["step_update"];
    if (!isRecord2(step)) return rawEvent(line);
    const stepType = asString(step["step_type"]);
    if (stepType === "user_input" || stepType === "thinking") {
      return [];
    }
    if (stepType === "tool") {
      return parseAntigravityToolStep(step);
    }
    return unhandledLabel(`step_update/${capField(stepType) ?? "unknown"}`);
  }
  if (event === "result") {
    const result = payload["result"];
    if (!isRecord2(result)) return rawEvent(line);
    const status = asString(result["status"]);
    const errorText = asString(result["error"]);
    const response = asString(result["response"]);
    const isError = status !== "SUCCESS" || errorText !== void 0 && errorText.length > 0;
    const text = isError ? errorText !== void 0 && errorText.length > 0 ? errorText : response : response;
    return [
      {
        kind: "result",
        subtype: capField(status?.toLowerCase()),
        isError,
        numTurns: asFiniteNumber(result["num_turns"]),
        text: capOptionalTextTail(text)
      }
    ];
  }
  const label = capField(event) ?? capField(asString(payload["type"])) ?? "unknown";
  return unhandledLabel(label);
}
function createAntigravityStreamParser() {
  let activeStepIndex = null;
  let buffer = "";
  let truncatedChars = 0;
  const appendDelta = (delta) => {
    if (delta.length === 0) return;
    if (delta.length > EVENT_TEXT_LIMIT) {
      let start = delta.length - EVENT_TEXT_LIMIT;
      if (isLowSurrogate(delta.charCodeAt(start))) start += 1;
      truncatedChars += buffer.length + start;
      buffer = flattenSlice(delta.slice(start));
      return;
    }
    const combined = buffer + delta;
    if (combined.length <= EVENT_TEXT_LIMIT) {
      buffer = flattenSlice(combined);
      return;
    }
    let cut = combined.length - EVENT_TEXT_LIMIT;
    if (isLowSurrogate(combined.charCodeAt(cut))) cut += 1;
    truncatedChars += cut;
    buffer = flattenSlice(combined.slice(cut));
  };
  const flushBuffered = () => {
    if (activeStepIndex === null && buffer.length === 0 && truncatedChars === 0) {
      return [];
    }
    const raw = buffer;
    const dropped = truncatedChars;
    activeStepIndex = null;
    buffer = "";
    truncatedChars = 0;
    const stripped = stripSingleTrailingNewline(raw);
    if (dropped === 0 && stripped.trim().length === 0) {
      return [];
    }
    const flat = flattenSlice(stripped);
    const text = dropped > 0 ? `\u2026[+${dropped} chars truncated]
${flat}` : flat;
    return [{ kind: "assistant-text", text }];
  };
  return {
    parseLine(line) {
      if (line.trim().length === 0) return [];
      const payload = tryParseRecord(line);
      if (!payload) return [...flushBuffered(), ...rawEvent(line)];
      if (payload["event"] === "step_update") {
        const step = payload["step_update"];
        if (isRecord2(step) && asString(step["step_type"]) === "agent_response") {
          const stepIndex = asFiniteNumber(step["step_index"]) ?? -1;
          const state = asString(step["state"]);
          const rawDelta = asString(step["text_delta"]);
          const events = [];
          if (activeStepIndex !== null && activeStepIndex !== stepIndex) {
            events.push(...flushBuffered());
          }
          activeStepIndex = stepIndex;
          if (rawDelta !== void 0) {
            appendDelta(rawDelta);
          } else if (buffer.length === 0 && truncatedChars === 0 && state !== "ACTIVE") {
            const fallback = asString(step["content"]) ?? asString(step["text"]);
            if (fallback !== void 0) appendDelta(fallback);
          }
          if (state !== void 0 && state !== "ACTIVE") {
            events.push(...flushBuffered());
          }
          return events;
        }
      }
      return [...flushBuffered(), ...parseAntigravityNonAgentPayload(payload, line)];
    },
    flush() {
      return flushBuffered();
    }
  };
}
function parseAntigravityLine(line) {
  if (line.trim().length === 0) return [];
  const payload = tryParseRecord(line);
  if (!payload) return rawEvent(line);
  if (payload["event"] === "step_update") {
    const step = payload["step_update"];
    if (isRecord2(step) && asString(step["step_type"]) === "agent_response") {
      const state = asString(step["state"]);
      const text = asString(step["text_delta"]) ?? (state !== "ACTIVE" ? asString(step["content"]) ?? asString(step["text"]) : void 0);
      if (text === void 0) return [];
      const stripped = stripSingleTrailingNewline(text);
      if (stripped.trim().length === 0) return [];
      return [{ kind: "assistant-text", text: capTextTail(stripped) }];
    }
  }
  return parseAntigravityNonAgentPayload(payload, line);
}

// src/features/ai-task/sessions/antigravitySessions.ts
var SUMMARY_TABLE = "conversation_summaries";
var SUMMARY_KEY = "conversation_id";
var USER_REQUEST_PATTERN = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/gu;
var summaryTableCache = /* @__PURE__ */ new WeakMap();
function fileUriToPath(uri) {
  const trimmed = uri.trim();
  if (trimmed.length === 0) return null;
  if (!/^file:\/\//iu.test(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "file:") return null;
    const decoded = decodeURIComponent(parsed.pathname);
    if (/^\/[A-Za-z]:\//u.test(decoded)) {
      return decoded.slice(1);
    }
    if (parsed.host && parsed.host.toLowerCase() !== "localhost") {
      return `//${parsed.host}${decoded}`;
    }
    return decoded;
  } catch {
    return null;
  }
}
function parseAntigravityWorkspaceUri(raw) {
  if (typeof raw !== "string" || raw.trim().length === 0) return null;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        if (typeof entry !== "string") continue;
        const converted = fileUriToPath(entry);
        if (converted) return converted;
      }
      return null;
    }
    if (typeof parsed === "string") return fileUriToPath(parsed);
    return null;
  } catch {
    return fileUriToPath(raw);
  }
}
function userText2(line) {
  const type = line["type"];
  if (type !== "USER_INPUT" && type !== "user_input") return void 0;
  const source = line["source"];
  if (typeof source === "string" && source.startsWith("SYSTEM")) return void 0;
  const raw = line["content"];
  if (typeof raw !== "string") return void 0;
  let sawTag = false;
  for (const match of raw.matchAll(USER_REQUEST_PATTERN)) {
    sawTag = true;
    const candidate = match[1].trim();
    if (candidate.length === 0 || candidate.startsWith("Reason Network:")) continue;
    return candidate;
  }
  if (sawTag) return void 0;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.startsWith("<") || trimmed.startsWith("Reason Network:")) {
    return void 0;
  }
  return trimmed;
}
function assistantText2(line) {
  const type = line["type"];
  if (type !== "PLANNER_RESPONSE" && type !== "AGENT_RESPONSE" && type !== "agent_response") {
    return void 0;
  }
  const raw = line["content"];
  if (typeof raw !== "string") return void 0;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : void 0;
}
function decodeSqliteValue(value) {
  return typeof value === "string" ? value : new TextDecoder("utf-8").decode(value);
}
async function readSummaryTableColumn(fs2, dbPath, column) {
  const result = /* @__PURE__ */ new Map();
  if (!fs2.readSqliteTable) return result;
  try {
    const rows = await fs2.readSqliteTable(dbPath, {
      name: SUMMARY_TABLE,
      key: SUMMARY_KEY,
      value: column
    });
    if (!rows) return result;
    for (const [key, value] of rows.entries()) {
      result.set(key, decodeSqliteValue(value));
    }
    return result;
  } catch {
    return result;
  }
}
async function loadAllSummaryTables(fs2, dbPath) {
  const [workspaces, titles, previews, modifiedTimes] = await Promise.all([
    readSummaryTableColumn(fs2, dbPath, "workspace_uris"),
    readSummaryTableColumn(fs2, dbPath, "title"),
    readSummaryTableColumn(fs2, dbPath, "preview"),
    readSummaryTableColumn(fs2, dbPath, "last_modified_time")
  ]);
  return { workspaces, titles, previews, modifiedTimes };
}
async function getSummaryTables(fs2, dbPath) {
  if (!fs2.readSqliteTable) {
    return {
      workspaces: /* @__PURE__ */ new Map(),
      titles: /* @__PURE__ */ new Map(),
      previews: /* @__PURE__ */ new Map(),
      modifiedTimes: /* @__PURE__ */ new Map()
    };
  }
  const fingerprint = await summaryDbFingerprint(fs2, dbPath);
  if (fingerprint) {
    const cached = summaryTableCache.get(fs2);
    if (cached && cached.dbPath === dbPath && cached.fingerprint === fingerprint) {
      return cached.promise;
    }
    const promise = loadAllSummaryTables(fs2, dbPath);
    summaryTableCache.set(fs2, { dbPath, fingerprint, promise });
    return promise;
  }
  return loadAllSummaryTables(fs2, dbPath);
}
async function summaryDbFingerprint(fs2, dbPath) {
  const stat = await fs2.stat(dbPath).catch(() => null);
  if (!stat || stat.isDirectory) return null;
  const wal = await fs2.stat(`${dbPath}-wal`).catch(() => null);
  return [stat.size, stat.mtimeMs, wal?.size ?? -1, wal?.mtimeMs ?? -1].join(":");
}
function summaryDbPath(home) {
  return joinSessionPath(home, ".gemini", "antigravity-cli", "conversation_summaries.db");
}
async function conversationMessagesOf4(fs2, file) {
  let targetPath = file.path;
  let targetSize = file.size;
  if (/[\\/]transcript\.jsonl$/u.test(file.path)) {
    const fullPath = file.path.replace(/transcript\.jsonl$/u, "transcript_full.jsonl");
    const fullStat = await fs2.stat(fullPath).catch(() => null);
    if (fullStat && !fullStat.isDirectory) {
      targetPath = fullPath;
      targetSize = fullStat.size;
    }
  }
  const messages = [];
  try {
    await forEachJsonLine(
      fs2,
      targetPath,
      targetSize,
      (raw) => raw.includes('"USER_INPUT"') || raw.includes('"PLANNER_RESPONSE"') || raw.includes('"AGENT_RESPONSE"') || raw.includes('"user_input"') || raw.includes('"agent_response"'),
      (line) => {
        const text = userText2(line) ?? assistantText2(line);
        if (text) messages.push(text);
      }
    );
  } catch {
    return null;
  }
  return messages;
}
var antigravitySessions = {
  async listFiles(fs2) {
    const home = fs2.homeDirectory();
    if (!home) return [];
    const brainRoot = joinSessionPath(home, ".gemini", "antigravity-cli", "brain");
    const revision = await summaryDbFingerprint(fs2, summaryDbPath(home));
    const files = [];
    for (const entry of await fs2.listEntries(brainRoot)) {
      if (!entry.isDirectory || !isAgentSessionId(entry.name)) continue;
      const logsDir = joinSessionPath(brainRoot, entry.name, ".system_generated", "logs");
      let chosen = null;
      for (const name of ["transcript_full.jsonl", "transcript.jsonl"]) {
        const path2 = joinSessionPath(logsDir, name);
        const stat = await fs2.stat(path2);
        if (stat && !stat.isDirectory) {
          chosen = { path: path2, size: stat.size, mtimeMs: stat.mtimeMs };
          break;
        }
      }
      if (!chosen) continue;
      files.push({ host: "antigravity", id: entry.name, ...chosen, ...revision ? { revision } : {} });
    }
    return files;
  },
  async lastMessageAt(fs2, file) {
    const home = fs2.homeDirectory();
    if (!home) return null;
    const raw = (await getSummaryTables(fs2, summaryDbPath(home))).modifiedTimes.get(file.id);
    const time = raw ? Date.parse(raw) : Number.NaN;
    return Number.isFinite(time) ? time : null;
  },
  async summarize(fs2, file) {
    const home = fs2.homeDirectory();
    if (!home) return null;
    const tables = await getSummaryTables(fs2, summaryDbPath(home));
    const rawWorkspaces = tables.workspaces.get(file.id);
    const cwd2 = parseAntigravityWorkspaceUri(rawWorkspaces);
    if (!cwd2) return null;
    const dbTitle = tables.titles.get(file.id);
    const dbPreview = tables.previews.get(file.id);
    let firstText;
    let lastText;
    try {
      const { head, tail } = await readJsonLineEnds(fs2, file.path, file.size);
      firstText = head.map(userText2).find((text) => text !== void 0);
      lastText = lastMessage(tail, assistantText2, userText2);
    } catch {
    }
    return sessionSummary(file, {
      cwd: cwd2,
      name: dbTitle,
      firstText: firstText ?? (dbPreview?.trim() || void 0),
      lastText,
      fallbackTitle: folderName(cwd2)
    });
  },
  async conversationText(fs2, file) {
    const messages = await conversationMessagesOf4(fs2, file);
    return messages ? joinMessages(messages) : null;
  },
  conversationMessages: conversationMessagesOf4,
  resumeArgs: (id) => [`--resume=${checkedSessionId(id)}`]
};

// src/features/ai-task/agents/antigravity.ts
var EFFORT_PREFIX2 = "--effort=";
var ANTIGRAVITY_EFFORT_BUDGETS = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max"
];
var EFFORT_SUFFIX_PATTERN = /^(.+)-(none|low|medium|high|xhigh|max)$/iu;
var EFFORT_PARENS_PATTERN = /\s*\((?:None|Low|Medium|High|XHigh|Extra High|Max)\)\s*$/iu;
var ANSI_ESCAPE_PATTERN = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`, "gu");
var MODEL_ROW_PATTERN = /^([A-Za-z0-9][A-Za-z0-9._:/-]*)(?:\t+|\s{2,})(.+)$/u;
function cleanAntigravityModelLabel(rawLabel) {
  const withoutEffortParens = rawLabel.replace(EFFORT_PARENS_PATTERN, "").trim();
  return withoutVariantWords(withoutEffortParens) || rawLabel.trim();
}
function parseAntigravityModels(output) {
  const grouped = /* @__PURE__ */ new Map();
  for (const rawSegment of output.split(/[\r\n]+/u)) {
    const cleaned = rawSegment.replace(ANSI_ESCAPE_PATTERN, "").replace(/\u200b|\u200c|\u200d|\ufeff/gu, "").trim();
    if (cleaned.length === 0) continue;
    if (/^[\u2800-\u28ff]/u.test(cleaned)) continue;
    if (/^fetching available models/iu.test(cleaned)) continue;
    const match = MODEL_ROW_PATTERN.exec(cleaned);
    if (!match) continue;
    const rawId = match[1].trim();
    const rawLabel = match[2].trim();
    if (rawId.length === 0 || rawLabel.length === 0) continue;
    const effortMatch = EFFORT_SUFFIX_PATTERN.exec(rawId);
    if (effortMatch) {
      const baseId = effortMatch[1];
      const effort = effortMatch[2].toLowerCase();
      const existing2 = grouped.get(baseId);
      if (existing2) {
        existing2.levels.add(effort);
        existing2.hasEffortVariants = true;
      } else {
        grouped.set(baseId, {
          id: baseId,
          label: cleanAntigravityModelLabel(rawLabel) || baseId,
          levels: /* @__PURE__ */ new Set([effort]),
          hasEffortVariants: true
        });
      }
      continue;
    }
    const existing = grouped.get(rawId);
    if (!existing) {
      grouped.set(rawId, {
        id: rawId,
        label: rawLabel,
        levels: /* @__PURE__ */ new Set(),
        hasEffortVariants: false
      });
    }
  }
  const rows = Array.from(grouped.values(), (entry) => ({
    id: entry.id,
    label: entry.label,
    reasoningLevels: entry.hasEffortVariants ? ANTIGRAVITY_EFFORT_BUDGETS.filter((budget) => entry.levels.has(budget)) : []
  }));
  if (rows.length === 0) throw new Error("agy models: no models");
  return newestPerLine(rows, (model) => model.id);
}
var antigravityHeadless = {
  args: ({ prompt, extraArgs, resumeSessionId }) => [
    `-p=${prompt}`,
    "--output-format",
    "stream-json",
    ...resumeSessionId ? [`--resume=${resumeSessionId}`] : [],
    ...extraArgs
  ],
  parseLine: parseAntigravityLine,
  createParser: createAntigravityStreamParser
};
var antigravityAgent = {
  id: "antigravity",
  label: { key: "addTask.aiAgentAntigravity", fallback: "Antigravity" },
  command: "agy",
  logo: antigravity_default,
  homeBinDirs: [".gemini/bin"],
  interactivePromptArgs: (prompt) => [`-i=${prompt}`],
  settingsNote: {
    key: "settings.aiTask.antigravityNote",
    fallback: "use multiple models"
  },
  defaultModelDecidedBy: {
    key: "addTask.aiModelDefaultByAntigravity",
    fallback: "Antigravity decides"
  },
  pathSetting: {
    key: "aiTaskAntigravityPath",
    name: {
      key: "settings.aiTask.antigravityPathName",
      fallback: "Antigravity CLI path (advanced fallback)"
    },
    desc: {
      key: "settings.aiTask.antigravityPathDesc",
      fallback: "Normally leave this empty: macOS, Linux, and Windows are auto-detected. Set a custom path only when detection fails. On Windows, do not select a command shim."
    }
  },
  windows: {
    nativeExecutables: (dirs) => [
      windowsJoin(dirs.userProfile, ".local", "bin", "agy.exe"),
      windowsJoin(dirs.userProfile, ".gemini", "bin", "agy.exe"),
      // Where https://antigravity.google/cli/install.ps1 puts it.
      windowsJoin(dirs.localAppData, "agy", "bin", "agy.exe"),
      windowsJoin(dirs.localAppData, "Programs", "Antigravity", "agy.exe"),
      windowsJoin(dirs.localAppData, "Antigravity", "agy.exe"),
      windowsJoin(dirs.programFiles, "Antigravity", "agy.exe"),
      windowsJoin(dirs.programFilesX86, "Antigravity", "agy.exe"),
      windowsJoin(dirs.userProfile, "scoop", "shims", "agy.exe")
    ],
    packageEntrypoints: () => []
  },
  createDispatcher: (gateway2, graceTimer) => new StreamJsonDispatcher(gateway2, antigravityHeadless, graceTimer),
  sessions: antigravitySessions,
  execModes: {
    manual: [],
    auto: ["--mode", "auto"],
    "skip-permissions": ["--dangerously-skip-permissions"]
  },
  // Built-in fallback when `agy models` cannot be queried.
  models: [
    { id: "gemini-4-neon", label: "Gemini 4 Neon" },
    { id: "gemini-4-carbon", label: "Gemini 4 Carbon" },
    { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen" }
  ],
  modelList: { args: ["models"], parse: parseAntigravityModels },
  async defaultModel(source) {
    if (!source.home) return null;
    const text = await source.readText(
      source.join(source.home, ".gemini", "antigravity-cli", "settings.json")
    );
    try {
      const settings = text ? JSON.parse(text) : null;
      const model = typeof settings === "object" && settings !== null ? settings["model"] : null;
      return typeof model === "string" && model.trim() ? model.trim() : null;
    } catch {
      return null;
    }
  },
  reasoning: {
    budgets: ANTIGRAVITY_EFFORT_BUDGETS,
    modesFor: (modelId, _isUnlisted, levels) => {
      if (levels) {
        return levels.some(
          (level) => ANTIGRAVITY_EFFORT_BUDGETS.some((budget) => budget === level)
        ) ? ["automatic", "specified"] : ["automatic"];
      }
      if (modelId.toLowerCase().includes("orchestrator")) return ["automatic"];
      return ["automatic", "specified"];
    },
    effortArgs: (value) => ["--effort", value],
    effortAt: (args, index) => {
      const token = args[index];
      if (token.startsWith(EFFORT_PREFIX2)) {
        return { length: 1, value: token.slice(EFFORT_PREFIX2.length) };
      }
      if (token === "--effort") {
        const next = args[index + 1];
        if (next === void 0) return null;
        return { length: 2, value: next };
      }
      return null;
    }
  }
};

// src/features/ai-task/agents/index.ts
var AI_AGENTS = {
  claude: claudeAgent,
  codex: codexAgent,
  cursor: cursorAgent,
  antigravity: antigravityAgent
};
function mapAiAgents(pick) {
  const result = {};
  for (const host2 of AI_TASK_HOSTS) result[host2] = pick(AI_AGENTS[host2]);
  return result;
}

// src/features/ai-task/acp/acpAgents.ts
var ACP_AGENTS = {
  claude: {
    adapter: "claude-agent-acp",
    needsCli: true,
    // Older ones cannot take a session's settings over stdin.
    minCliVersion: "2.1.327",
    args: [],
    modes: { manual: "default", auto: "auto", "skip-permissions": "bypassPermissions" },
    replyOnly: {
      mode: "default",
      // One that is asked once is not kept: nobody goes on with it.
      meta: ({ isOnce }) => ({
        claudeCode: { options: { tools: [], strictMcpConfig: true, ...isOnce ? { persistSession: false } : {} } }
      })
    },
    signInStatus: {
      args: ["auth", "status"],
      read: ({ stdout }) => {
        const loggedIn = /"loggedIn"\s*:\s*(true|false)/u.exec(stdout)?.[1];
        return loggedIn === void 0 ? "unknown" : loggedIn === "true" ? "signedIn" : "signedOut";
      }
    }
  },
  codex: {
    adapter: "codex-acp",
    needsCli: false,
    args: [],
    modes: { manual: "workspace-write", auto: "agent", "skip-permissions": "agent-full-access" },
    replyOnly: { mode: "read-only" }
  },
  cursor: {
    needsCli: true,
    args: ["acp"],
    signInStatus: {
      args: ["status"],
      read: ({ stdout, stderr }) => {
        const output = `${stdout}
${stderr}`;
        if (/not logged in/iu.test(output)) return "signedOut";
        return /logged in/iu.test(output) ? "signedIn" : "unknown";
      }
    }
  },
  antigravity: {
    needsCli: true,
    args: ["acp"],
    signInStatus: {
      args: ["login", "--status"],
      read: ({ code }) => code === 0 ? "signedIn" : code === 1 ? "signedOut" : "unknown"
    }
  }
};
function getAcpAgent(host2) {
  return ACP_AGENTS[host2];
}

// src/features/ai-task/acp/acpSetup.ts
function isAcpReady(items) {
  return items.every(({ id, state }) => state.kind === "ok" || id === "signIn" && state.kind === "unknown");
}

// src/features/ai-task/config/AiTaskAdvancedOptions.ts
var AI_MODEL_PRESETS = mapAiAgents((agent) => agent.models);
var AI_REASONING_BUDGETS = mapAiAgents((agent) => agent.reasoning?.budgets ?? []);

// src/features/ai-task/config/AiTaskArgsCodec.ts
var AI_EXEC_MODE_IDS = ["manual", "auto", "skip-permissions"];
var AI_EXEC_MODE_LABELS = {
  manual: { labelKey: "addTask.aiExecModeManual", labelFallback: "Manual" },
  auto: { labelKey: "addTask.aiExecModeAuto", labelFallback: "Auto mode" },
  "skip-permissions": {
    labelKey: "addTask.aiExecModeSkipPermissions",
    labelFallback: "Skip permissions"
  }
};
var AI_EXEC_MODE_VARIANTS = mapAiAgents(
  (agent) => AI_EXEC_MODE_IDS.map((id) => ({ id, ...AI_EXEC_MODE_LABELS[id], tokens: agent.execModes[id] }))
);

// src/features/ai-task/chat/chatLaunchSettings.ts
var CATEGORIES = ["model", "thought_level", "mode"];
function choicesOf(option) {
  if (option.type !== "select") return [];
  return option.options.flatMap((entry) => "options" in entry ? entry.options : [entry]);
}
function nextSetting(options, wanted, tried) {
  for (const category of CATEGORIES) {
    const value = wanted[category];
    if (value === void 0 || tried.has(category)) continue;
    const setting = findSetting(options, category, value);
    if (setting) {
      if (setting.option.currentValue !== setting.value) return { category, id: setting.option.id, value: setting.value };
      continue;
    }
    const model = category === "model" ? options.find((option) => option.category === category) : void 0;
    if (model) return { category, id: model.id, value };
  }
  return null;
}
function missingSettings(options, wanted) {
  return CATEGORIES.filter((category) => {
    const value = wanted[category];
    return value !== void 0 && !findSetting(options, category, value);
  });
}
function findSetting(options, category, value) {
  for (const option of options) {
    if (option.category !== category) continue;
    const choices = choicesOf(option);
    const choice = choices.find((candidate) => candidate.value === value) ?? choices.find((candidate) => candidate.value.startsWith(`${value}[`));
    if (choice) return { option, value: choice.value };
  }
  const own = options.find((option) => option.id === value);
  return own && choicesOf(own).some((choice) => choice.value === "on") ? { option: own, value: "on" } : void 0;
}

// src/features/ai-task/chat/ChatConversation.ts
var AUTH_REPLY = /please run \/login|not logged in|invalid api key|oauth token (?:has )?expired/iu;
var AUTH_REPLY_LENGTH = 200;
var ChatConversation = class {
  constructor(deps) {
    this.deps = deps;
    this.transcript = new ChatTranscript(deps.shown);
    this.sessionId_ = deps.sessionId;
    const mode = deps.isReplyOnly ? getAcpAgent(deps.host).replyOnly?.mode : void 0;
    this.wantedSettings = { ...deps.settings, ...mode ? { mode } : {} };
    this.owesInstructions = deps.instructions !== void 0;
  }
  transcript;
  listeners = /* @__PURE__ */ new Set();
  client = null;
  phase_ = { kind: "idle" };
  queue_ = [];
  nextDraftId = 1;
  /** Sent, but the agent never got to see it: it goes first once the agent can. */
  unsent = null;
  sessionId_;
  /** Opened here, and nothing was sent to the agent in it. */
  isBlank = false;
  /** The instructions have not gone out yet. */
  owesInstructions = false;
  /** What happened beside the chat since the last message. */
  mentions = [];
  commands_ = [];
  options_ = [];
  /** Answers of the questions that are open, by the item that shows them. */
  questions = /* @__PURE__ */ new Map();
  /** The history is on screen already while a conversation is opened again. */
  muted = false;
  /** Bumped when the agent is started or left, so that what an earlier one still does is dropped. */
  generation = 0;
  /** The reply that is being written, for the log. */
  replyText = "";
  wantedSettings;
  /** The process ended while it was answering. */
  wasCutOff = false;
  ended = false;
  get host() {
    return this.deps.host;
  }
  get items() {
    return this.transcript.items;
  }
  get phase() {
    return this.phase_;
  }
  get queue() {
    return this.queue_;
  }
  get sessionId() {
    return this.sessionId_;
  }
  get commands() {
    return this.commands_;
  }
  /** What the user can choose: not the mode, where it may only answer. */
  get options() {
    return this.deps.isReplyOnly ? this.options_.filter(({ category }) => category !== "mode") : this.options_;
  }
  /** Whether it waits for the user: a question, a sign-in, or something to install. */
  get needsUser() {
    return this.questions.size > 0 || this.phase_.kind === "signIn" || this.phase_.kind === "setup" || this.phase_.kind === "interrupted";
  }
  onChange(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  /** Shows what a run whose process is gone left behind. */
  showEvents(events) {
    addEvents(this.transcript, events);
    this.phase_ = { kind: "ended" };
    this.changed();
  }
  /** Starts the agent and opens the conversation; `draft` is its first message. */
  start(draft) {
    if (draft) this.show(draft);
    this.unsent = draft ?? null;
    void this.open();
  }
  /** Sends a message, or keeps it until the agent is free. */
  send(draft) {
    if (this.ended || draft.text.trim().length === 0 && draft.attachments.length === 0) return;
    if (this.phase_.kind === "idle" && this.client) {
      this.show(draft);
      void this.run(draft);
      return;
    }
    this.queue_ = [...this.queue_, { ...draft, id: this.nextDraftId++ }];
    this.changed();
  }
  /** Tells the agent, with the next message, what the user does not see in it. */
  mention(text) {
    this.mentions.push(text);
  }
  /** Takes a message back that has not been sent. */
  unqueue(id) {
    const draft = this.queue_.find((queued) => queued.id === id);
    this.queue_ = this.queue_.filter((queued) => queued !== draft);
    this.changed();
    return draft;
  }
  /** Sends the first waiting message, after a stop or an error left them waiting. */
  sendQueued() {
    if (this.phase_.kind !== "idle" || !this.client) return;
    const [next, ...rest] = this.queue_;
    if (!next) return;
    this.queue_ = rest;
    this.show(next);
    void this.run(next);
  }
  /** Stops the reply that is being written; the conversation goes on. */
  stopReply() {
    if (this.phase_.kind === "working") this.client?.cancelTurn();
  }
  answer(itemId, optionId) {
    this.questions.get(itemId)?.({ outcome: "selected", optionId });
  }
  async setOption(id, value) {
    const option = this.options_.find((candidate) => candidate.id === id);
    try {
      await this.client?.setConfigOption(id, value);
      const category = option?.category;
      if (category === "model" || category === "thought_level" || category === "mode") {
        this.wantedSettings = { ...this.wantedSettings, [category]: value };
      }
    } catch (error) {
      this.addError(error);
    }
    this.changed();
  }
  /** Looks again at what the agent needs, and goes on when it is there. */
  async recheckSetup() {
    await this.checkSetup();
  }
  async signIn(method) {
    if (this.phase_.kind !== "signIn") return;
    const { methods } = this.phase_;
    const generation = this.generation;
    this.setPhase({ kind: "signIn", methods, state: "inBrowser" });
    try {
      if (!this.client) await this.startClient();
      await this.client?.signIn(method);
    } catch (error) {
      if (this.generation !== generation) return;
      if (error instanceof AcpSignInCancelledError) return;
      this.setPhase({ kind: "signIn", methods, state: "choosing", problem: { kind: "failed", message: messageOf3(error) } });
      return;
    }
    await this.recheckSignIn();
  }
  cancelSignIn() {
    if (this.phase_.kind !== "signIn") return;
    const { methods } = this.phase_;
    this.client?.cancelSignIn();
    this.setPhase({ kind: "signIn", methods, state: "choosing", problem: { kind: "cancelled" } });
  }
  /** After a sign-in outside the plugin. A running agent may hold on to being signed out, so it is started anew. */
  async recheckSignIn() {
    if (this.phase_.kind !== "signIn") return;
    const { methods } = this.phase_;
    this.setPhase({ kind: "signIn", methods, state: "checking" });
    await this.open({ checkingSignIn: true });
  }
  /** Goes on after the agent's process ended by itself; `text` asks it to, when it was in the middle of something. */
  goOn(text) {
    if (this.phase_.kind !== "interrupted") return;
    if (this.wasCutOff) {
      this.unsent = { text, attachments: [] };
      this.show(this.unsent);
      this.wasCutOff = false;
    }
    void this.open();
  }
  /** Ends the conversation and its process. */
  end() {
    if (this.ended) return;
    this.ended = true;
    this.finishReply();
    this.leaveClient();
    this.transcript.failOpenTools();
    this.setPhase({ kind: "ended" });
  }
  // --- opening ---
  async open({ checkingSignIn = false } = {}) {
    if (this.ended) return;
    this.leaveClient();
    const generation = this.generation;
    const current = () => this.generation === generation && !this.ended;
    if (!checkingSignIn) this.setPhase({ kind: "opening" });
    try {
      await this.startClient();
      if (!current()) return;
      if (await this.client?.authState() === "unauthenticated") {
        throw new AcpAuthRequiredError("", this.client?.signInMethods ?? []);
      }
      if (!current()) return;
      await this.openSession();
      if (!current()) return;
      await this.applySettings();
    } catch (error) {
      if (!current()) return;
      if (error instanceof AcpAuthRequiredError) {
        this.askSignIn(error, checkingSignIn);
      } else if (error instanceof AcpRequestError && this.client?.isRunning) {
        this.addError(error);
        this.leaveClient();
        this.setPhase({ kind: "interrupted", message: "" });
      } else {
        this.leaveClient();
        await this.checkSetup(error);
      }
      return;
    }
    if (!current()) return;
    const first = this.unsent;
    if (first) void this.run(first);
    else {
      this.setPhase({ kind: "idle" });
      this.sendQueued();
    }
  }
  async startClient() {
    const generation = this.generation;
    const launch = await this.deps.resolveLaunch();
    if (this.generation !== generation || this.ended) return;
    const events = {
      onUpdate: (update) => this.receive(client, update),
      onConfig: (options2) => {
        if (this.client !== client) return;
        this.options_ = options2;
        this.changed();
      },
      onPermission: (request, signal) => this.ask(client, request, signal),
      onExit: (error) => this.agentGone(client, error)
    };
    const options = { launch: { ...launch, env: { ...launch.env, ...this.deps.env } }, events };
    const client = this.deps.createClient?.(options) ?? new AcpClient({
      ...options,
      cwd: this.deps.cwd,
      clientVersion: this.deps.clientVersion,
      gateway: this.deps.gateway
    });
    this.client = client;
    await client.start();
  }
  async openSession() {
    const { client } = this;
    if (!client) return;
    const { host: host2, isReplyOnly, isOnce = false } = this.deps;
    const meta = isReplyOnly ? getAcpAgent(host2).replyOnly?.meta?.({ isOnce }) : void 0;
    if (this.sessionId_ === void 0 || this.isBlank) {
      this.isBlank = true;
      this.sessionId_ = await client.newSession(meta);
      this.deps.onEvent?.({ kind: "init", sessionId: this.sessionId_ });
      return;
    }
    const known = this.transcript.items.some((item) => item.kind === "reply" || item.kind === "tool");
    const waiting = this.unsent;
    if (!known) this.transcript.clear();
    this.muted = known;
    try {
      const { replayed } = await client.resumeSession(this.sessionId_, meta);
      if (this.client !== client) return;
      this.transcript.endText();
      this.transcript.endPlan();
      this.transcript.failOpenTools();
      if (!known) {
        if (!replayed) this.addNotice("notReplayed");
        if (waiting) this.show(waiting);
      }
      this.deps.onEvent?.({ kind: "init", sessionId: this.sessionId_ });
    } finally {
      this.muted = false;
    }
  }
  async applySettings() {
    const { client } = this;
    const tried = /* @__PURE__ */ new Set();
    const refused = /* @__PURE__ */ new Set();
    let next = client ? nextSetting(client.configOptions, this.wantedSettings, tried) : null;
    while (next && client && this.client === client) {
      tried.add(next.category);
      try {
        await client.setConfigOption(next.id, next.value);
      } catch (error) {
        if (!(error instanceof AcpRequestError)) throw error;
        refused.add(next.category);
      }
      next = nextSetting(client.configOptions, this.wantedSettings, tried);
    }
    if (!client || this.client !== client) return;
    const missing = /* @__PURE__ */ new Set([
      ...refused,
      ...missingSettings(client.configOptions, this.wantedSettings).filter((category) => !tried.has(category))
    ]);
    if (this.deps.isReplyOnly && missing.has("mode")) throw new Error("The agent cannot be kept from changing files");
    for (const category of missing) this.addNotice({ missing: category });
    this.wantedSettings = Object.fromEntries(
      Object.entries(this.wantedSettings).filter(([category]) => !missing.has(category))
    );
  }
  askSignIn(error, stillSignedOut) {
    this.setPhase({
      kind: "signIn",
      methods: error.methods,
      state: "choosing",
      ...stillSignedOut ? { problem: { kind: "stillSignedOut" } } : {}
    });
  }
  /** Says what is missing; when nothing is, the agent is started again. `cause` is why it did not start. */
  async checkSetup(cause) {
    const generation = this.generation;
    const show = (items2, checking) => {
      if (this.generation === generation && !this.ended) this.setPhase({ kind: "setup", items: items2, checking });
    };
    show(this.phase_.kind === "setup" ? this.phase_.items : [], true);
    let items;
    try {
      items = await this.deps.checkSetup((next) => show(next, true));
    } catch (error) {
      items = [];
      cause ??= error;
    }
    if (this.generation !== generation || this.ended) return;
    const signedOut = items.some(({ state }) => state.kind === "signedOut");
    const ready = items.length > 0 && (isAcpReady(items) || signedOut && items.every(({ state }) => state.kind === "ok" || state.kind === "signedOut"));
    if (!ready) {
      show(items, false);
      return;
    }
    if (cause !== void 0) {
      this.setPhase({ kind: "interrupted", message: messageOf3(cause) });
      return;
    }
    await this.open();
  }
  // --- a turn ---
  isCommand({ text }) {
    const name = /^\s*\/(\S+)/u.exec(text)?.[1];
    return name !== void 0 && this.commands_.some((command) => command.name === name);
  }
  /** Sends a message that is on screen already. */
  async run(draft) {
    const { client } = this;
    if (!client) return;
    this.unsent = draft;
    this.transcript.endPlan();
    this.replyText = "";
    this.setPhase({ kind: "working" });
    const wasBlank = this.isBlank;
    const owed = this.owesInstructions && !this.isCommand(draft);
    let reason;
    try {
      const prompt = await this.toPrompt(draft, client);
      if (owed) {
        const instructions = await this.deps.instructions?.();
        if (instructions) prompt.push({ type: "text", text: unseen(instructions) });
        this.owesInstructions = false;
      }
      if (this.mentions.length > 0 && !this.isCommand(draft)) {
        prompt.push({ type: "text", text: unseen(this.mentions.join("\n")) });
        this.mentions = [];
      }
      this.isBlank = false;
      reason = await client.prompt(prompt);
    } catch (error) {
      if (this.client !== client || error instanceof AcpExitError) return;
      this.finishReply();
      if (error instanceof AcpAuthRequiredError) {
        this.isBlank = wasBlank;
        this.owesInstructions ||= owed;
        this.askSignIn(error, false);
        return;
      }
      this.unsent = null;
      this.addError(error);
      this.deps.onEvent?.({ kind: "result", isError: true });
      this.setPhase({ kind: "idle" });
      return;
    }
    if (this.client !== client) return;
    if (await this.saysSignedOut(client)) {
      if (this.client !== client) return;
      this.transcript.takeLastReply();
      this.replyText = "";
      this.askSignIn(new AcpAuthRequiredError("", client.signInMethods), false);
      return;
    }
    if (this.client !== client) return;
    this.unsent = null;
    this.finishReply();
    this.transcript.failOpenTools();
    this.deps.onEvent?.({ kind: "result", subtype: reason, isError: false });
    if (reason === "cancelled") this.addNotice("stopped");
    else if (reason === "refusal") this.addNotice("refused");
    else if (reason === "max_tokens" || reason === "max_turn_requests") this.addNotice("limit");
    this.setPhase({ kind: "idle" });
    if (reason !== "cancelled") this.sendQueued();
  }
  /** Whether the reply only says that nobody is signed in; one that mentions it is an answer like any other. */
  async saysSignedOut(client) {
    const reply = this.transcript.lastReply()?.trim() ?? "";
    if (reply.length > AUTH_REPLY_LENGTH || !AUTH_REPLY.test(reply)) return false;
    const state = await client.authState().catch(() => "unknown");
    if (state !== "unknown") return state === "unauthenticated";
    const items = await this.deps.checkSetup(() => void 0).catch(() => []);
    return items.some(({ id, state: { kind } }) => id === "signIn" && kind === "signedOut");
  }
  async toPrompt(draft, client) {
    const blocks = draft.text ? [{ type: "text", text: draft.text }] : [];
    for (const attachment of draft.attachments) {
      if (attachment.kind === "image") {
        if (client.promptCapabilities.image) blocks.push({ type: "image", data: attachment.data, mimeType: attachment.mimeType });
        else this.addNotice("noImages");
        continue;
      }
      const uri = this.deps.noteUri(attachment.path);
      const name = attachment.path.slice(attachment.path.lastIndexOf("/") + 1);
      const text = client.promptCapabilities.embeddedContext ? await this.deps.readNote(attachment.path).catch(() => void 0) : void 0;
      blocks.push(
        text === void 0 ? { type: "resource_link", name, uri, mimeType: "text/markdown" } : { type: "resource", resource: { uri, text, mimeType: "text/markdown" } }
      );
    }
    return blocks;
  }
  receive(client, update) {
    if (this.client !== client) return;
    if (update.sessionUpdate === "available_commands_update") {
      this.commands_ = update.availableCommands;
      this.changed();
      return;
    }
    if (this.muted) return;
    if (this.phase_.kind === "working") this.log(update);
    if (this.transcript.apply(update)) this.changed();
  }
  log(update) {
    if (update.sessionUpdate === "agent_message_chunk") {
      if (update.content.type === "text") this.replyText += update.content.text;
      return;
    }
    if (update.sessionUpdate !== "tool_call") return;
    this.finishReply();
    this.deps.onEvent?.({ kind: "tool-use", toolName: update.title });
  }
  /** The log has one entry for each piece of text, not for each chunk. */
  finishReply() {
    this.transcript.endText();
    const text = this.replyText;
    this.replyText = "";
    if (text.trim().length > 0) this.deps.onEvent?.({ kind: "assistant-text", text });
  }
  async ask(client, request, signal) {
    if (this.client !== client) return { outcome: "cancelled" };
    this.finishReply();
    const { toolCall, options } = request;
    const known = this.items.find((item) => item.kind === "tool" && item.callId === toolCall.toolCallId);
    const tool = known?.kind === "tool" ? known : void 0;
    const id = this.transcript.add({
      kind: "permission",
      title: toolCall.title ?? tool?.title ?? "",
      content: toolCall.content ?? tool?.content ?? [],
      options
    });
    const answer = this.deps.isReplyOnly ? "reject_once" : this.deps.allowsEverything ? "allow_once" : void 0;
    const chosen = answer && options.find(({ kind }) => kind === answer);
    const outcome = chosen ? { outcome: "selected", optionId: chosen.optionId } : this.deps.isReplyOnly ? { outcome: "cancelled" } : await new Promise((resolve) => {
      this.questions.set(id, resolve);
      signal.addEventListener("abort", () => resolve({ outcome: "cancelled" }));
      this.changed();
    });
    this.questions.delete(id);
    this.transcript.answerPermission(id, outcome.outcome === "selected" ? outcome.optionId : null);
    this.changed();
    return outcome;
  }
  agentGone(client, error) {
    if (this.client !== client) return;
    const { kind } = this.phase_;
    if (kind === "opening" || kind === "signIn") return;
    this.wasCutOff = kind === "working";
    this.unsent = null;
    this.finishReply();
    this.leaveClient();
    this.transcript.failOpenTools();
    this.setPhase({ kind: "interrupted", message: error.message });
  }
  leaveClient() {
    this.generation += 1;
    const { client } = this;
    this.client = null;
    client?.stop();
  }
  show(draft) {
    this.transcript.add({ kind: "user", text: draft.text, attachments: draft.attachments });
    this.deps.onEvent?.({ kind: "user-text", text: draft.text });
    this.changed();
  }
  addNotice(notice) {
    this.transcript.add({ kind: "notice", tone: "info", text: this.deps.noticeText(notice) });
    this.changed();
  }
  addError(error) {
    const text = messageOf3(error);
    this.transcript.add({ kind: "notice", tone: "error", text });
    this.deps.onEvent?.({ kind: "stderr", text });
    this.changed();
  }
  setPhase(phase) {
    this.phase_ = phase;
    this.changed();
  }
  changed() {
    for (const listener of [...this.listeners]) listener();
  }
};
function messageOf3(error) {
  return error instanceof Error ? error.message : String(error);
}

// ../../../../Library/Application Support/orca/chat-scratch/ed3ec43db4dad513c298795619c67b5e/tc-ready.x7ixIkwo/opus-proof/slow-p1/bench/src/parent.ts
var fs = require("node:fs");
var os = require("node:os");
var path = require("node:path");
var { execFileSync } = require("node:child_process");
var g = globalThis;
g.window ??= globalThis;
var proc = g.process;
if (os.homedir() === os.userInfo().homedir) throw new Error("\u672C\u7269\u306E\u30DB\u30FC\u30E0");
var job = JSON.parse(fs.readFileSync(proc.argv[2], "utf8"));
var { host, adapter, cwd } = job;
var now = () => performance.now();
var sleep = (ms) => new Promise((r) => setTimeout(r, ms));
var round = (n) => Math.round(n * 10) / 10;
var HISTORY = /* @__PURE__ */ new Set(["user_message_chunk", "agent_message_chunk", "agent_thought_chunk", "tool_call", "tool_call_update", "plan"]);
var gateway = new NodeProcessGateway();
var alive = 0;
var mostAlive = 0;
function tapped(tap, splitBoot) {
  return {
    spawnProcess: (request) => {
      if (alive >= 4) throw new Error("\u30A2\u30C0\u30D7\u30BF\u30FC\u304C4\u3064\u52D5\u3044\u3066\u3044\u308B");
      const real = gateway.spawnProcess(request);
      alive += 1;
      mostAlive = Math.max(mostAlive, alive);
      tap.pid = real.pid;
      let held = null;
      let wrote = false;
      real.onExit(() => {
        alive -= 1;
        tap.exited = true;
      });
      return {
        pid: real.pid,
        onStdout: (cb) => real.onStdout((text) => {
          tap.chunks.push([now(), text]);
          if (held && text.includes('"id":"boot"')) {
            tap.bootAt = now();
            const waiting = held;
            held = null;
            for (const line of waiting) real.writeStdin?.(line);
          }
          cb(text);
        }),
        onStderr: (cb) => real.onStderr(cb),
        onExit: (cb) => real.onExit(cb),
        onLaunchError: (cb) => real.onLaunchError?.(cb),
        kill: (signal) => real.kill(signal),
        writeStdin: (line) => {
          tap.writes.push([now(), line.slice(0, 120)]);
          if (splitBoot && !wrote) {
            wrote = true;
            held = [line];
            real.writeStdin?.('{"jsonrpc":"2.0","id":"boot","method":"probe/boot","params":{}}\n');
            return;
          }
          if (held) held.push(line);
          else real.writeStdin?.(line);
        }
      };
    }
  };
}
function linesOf(tap, from = 0) {
  const lines = [];
  let rest = "";
  for (const [at, text] of tap.chunks.slice(from)) {
    const parts = (rest + text).split("\n");
    rest = parts.pop() ?? "";
    for (const part of parts) {
      if (!part.trim()) continue;
      try {
        lines.push({ at, bytes: part.length, message: JSON.parse(part) });
      } catch {
      }
    }
  }
  return lines;
}
var updatesOf = (lines) => lines.filter((l) => l.message.method === "session/update");
var historyOf = (lines) => updatesOf(lines).filter((l) => HISTORY.has(l.message.params.update.sessionUpdate));
function loadAnswer(tap, lines) {
  const sent = tap.writes.find(([, w]) => w.includes('"session/load"'))?.[1] ?? "";
  const id = Number(/"id":(\d+)/.exec(sent)?.[1] ?? -1);
  return lines.findIndex((l) => l.message.id === id && l.message.method === void 0);
}
var clientWith = (tap, onUpdate, options = {}) => new AcpClient({
  launch: { command: adapter, args: [], env: { ...gateway.getBaseEnv(), ...options.env } },
  cwd,
  clientVersion: "probe",
  gateway: tapped(tap, options.split ?? false),
  events: { onUpdate, onPermission: options.onPermission ?? (() => Promise.resolve({ outcome: "cancelled" })), onExit: () => void 0 }
});
var newTap = () => ({ chunks: [], writes: [], exited: false });
function processesOf(root) {
  if (root === void 0) return [];
  const text = execFileSync("ps", ["-axo", "pid=,ppid=,rss=,time=,command="], { encoding: "utf8", maxBuffer: 1 << 26 });
  const all = text.split("\n").flatMap((line) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    return m ? [{ pid: +m[1], ppid: +m[2], rss: +m[3], time: m[4], cmd: m[5] }] : [];
  });
  const found = [];
  const walk = (pid) => all.filter((p) => p.ppid === pid).forEach((p) => {
    found.push(p);
    walk(p.pid);
  });
  found.push(...all.filter((p) => p.pid === root));
  walk(root);
  const cpu = (p) => {
    if (proc.platform === "linux") {
      try {
        const stat = fs.readFileSync(`/proc/${p.pid}/stat`, "utf8").replace(/^.*\) /, "").split(" ");
        return (Number(stat[11]) + Number(stat[12])) * 10;
      } catch {
        return null;
      }
    }
    const m = /^(?:(\d+):)?(\d+):([\d.]+)$/.exec(p.time);
    return m ? Math.round((Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1e3) : null;
  };
  return found.map((p) => ({ role: /(claude-agent-acp|codex-acp)\/dist\/index\.js|fake-adapter/.test(p.cmd) ? "adapter" : /claude|codex/i.test(p.cmd) ? "cli" : "other", cpuMs: cpu(p), rssKb: p.rss }));
}
var projectFiles = (dir) => {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith(".jsonl")).map((e) => path.join(e.parentPath, e.name));
};
var recordRoots = () => [path.join(os.homedir(), ".claude", "projects"), path.join(os.homedir(), ".codex", "sessions")];
var fileOf = (sessionId) => recordRoots().flatMap(projectFiles).find((f) => path.basename(f).includes(sessionId));
var sizeOf = (sessionId) => {
  const f = fileOf(sessionId);
  return f ? fs.statSync(f).size : 0;
};
async function recordOne(conversation) {
  const tap = newTap();
  const live = new ChatTranscript();
  let sceneUpdates = 0;
  let sceneText = 0;
  const asked = [];
  const client = clientWith(tap, (u) => {
    if (HISTORY.has(u.sessionUpdate)) sceneUpdates += 1;
    if (u.sessionUpdate === "agent_message_chunk") sceneText += 1;
    if (!conversation.isLong) live.apply(u);
  }, {
    env: conversation.env,
    onPermission: (request) => {
      asked.push(String(request.toolCall?.title ?? "").slice(0, 120));
      const yes = request.options.find((o) => o.kind === "allow_once") ?? request.options.find((o) => o.kind === "allow_always");
      return Promise.resolve(yes ? { outcome: "selected", optionId: yes.optionId } : { outcome: "cancelled" });
    }
  });
  const result = { name: conversation.name, scenes: [], asked };
  const startedAt = now();
  try {
    await client.start();
    const sessionId = await client.newSession();
    result.sessionId = sessionId;
    if (job.mode) await client.setConfigOption("mode", job.mode);
    for (const [index, scene] of conversation.scenes.entries()) {
      if (conversation.isLong && index >= conversation.minTurns && (sizeOf(sessionId) >= conversation.minBytes || now() - startedAt > conversation.limitMs)) break;
      if (Date.now() > job.deadline) {
        result.failed = "\u6642\u9593\u5207\u308C";
        break;
      }
      sceneUpdates = 0;
      sceneText = 0;
      let end = "";
      if (!conversation.isLong) live.add({ kind: "user", text: String(scene.prompt.find((b) => b.type === "text")?.text ?? ""), attachments: [] });
      const turn = client.prompt(scene.prompt).then((r) => {
        end = `end:${r}`;
      }, (e) => {
        end = `error:${String(e.message).slice(0, 600)}`;
      });
      const limit = now() + 9e4;
      while (end === "" && now() < limit) {
        await sleep(scene.stop ? 50 : 10);
        const reached = scene.stop === "reply" ? sceneText > 0 : scene.stop ? fs.existsSync(scene.marker) : false;
        if (!reached) continue;
        await sleep(job.settleMs);
        if (scene.stop === "kill") {
          end = "killed";
          break;
        }
        client.cancelTurn();
        await Promise.race([turn, sleep(2e4)]);
        end ||= "not ended after cancel";
      }
      result.scenes.push({ key: conversation.isLong ? void 0 : scene.key, end: end || "timeout", updates: sceneUpdates });
      if (!end || end === "killed") break;
      if (end.startsWith("error") && conversation.isLong) {
        result.failed = end;
        break;
      }
    }
    await sleep(job.settleMs);
    result.turns = result.scenes.length;
    if (conversation.isLong) result.scenes = result.scenes.filter((s) => s.end !== "end:end_turn");
  } catch (error) {
    result.failed = String(error.message).slice(0, 1500);
  }
  client.stop();
  for (let i = 0; i < 80 && !tap.exited; i += 1) await sleep(100);
  if (result.sessionId) {
    result.bytes = sizeOf(result.sessionId);
    result.file = fileOf(result.sessionId);
  }
  if (!conversation.isLong) result.live = live.items;
  result.ms = Math.round(now() - startedAt);
  return result;
}
var reference = /* @__PURE__ */ new Map();
function sameAsReference(sessionId, lines) {
  const updates = historyOf(lines).map((l) => l.message.params);
  const foreign = updates.filter((u) => u.sessionId !== sessionId).length;
  if (foreign > 0) return { same: false, at: -1, got: `\u5225\u306E\u4F1A\u8A71\u306E\u66F4\u65B0 ${foreign} \u4EF6`, updates: updates.length };
  const texts = updates.map((u) => JSON.stringify(u.update));
  const joined = texts.join("\n");
  const known = reference.get(sessionId);
  if (known === void 0) {
    reference.set(sessionId, joined);
    return { same: true, updates: updates.length };
  }
  if (known === joined) return { same: true, updates: updates.length };
  const want = known.split("\n");
  const at = texts.findIndex((t, i) => t !== want[i]);
  return { same: false, at: at < 0 ? texts.length : at, got: texts[at]?.slice(0, 400), want: want[at < 0 ? texts.length : at]?.slice(0, 400), updates: updates.length };
}
async function open(sessionId, split, env) {
  const tap = newTap();
  const transcript = new ChatTranscript();
  const client = clientWith(tap, (u) => {
    transcript.apply(u);
  }, { split, env });
  const opening = { client, tap, transcript };
  last = opening;
  const wallStart = Date.now();
  const t0 = now();
  await client.start();
  const t1 = now();
  const auth = await client.authState();
  const t2 = now();
  await client.resumeSession(sessionId);
  const t3 = now();
  const items = transcript.items;
  const lines = linesOf(tap);
  const history = historyOf(lines);
  const answered = lines[loadAnswer(tap, lines)]?.at ?? t3;
  return {
    opening,
    times: {
      wallStart,
      auth,
      boot: tap.bootAt === void 0 ? null : round(tap.bootAt - t0),
      initialize: tap.bootAt === void 0 ? round(t1 - t0) : round(t1 - tap.bootAt),
      authStatus: round(t2 - t1),
      load: round(answered - t2),
      apply: round(t3 - answered),
      total: round(t3 - t0),
      firstUpdate: history[0] ? round(history[0].at - t0) : null,
      lastUpdate: history.length > 0 ? round(history[history.length - 1].at - t0) : null,
      updates: history.length,
      updateBytes: history.reduce((sum, l) => sum + l.bytes, 0),
      items: items.length
    }
  };
}
var last = null;
async function closed(opening) {
  if (!opening) return;
  opening.client.stop();
  for (let i = 0; i < 100 && !opening.tap.exited; i += 1) await sleep(50);
}
async function measureStep(step) {
  if (step.kind === "dropCaches") {
    if (!job.canDropCaches) return { skipped: true };
    if (proc.platform === "darwin") execFileSync("sudo", ["-n", "purge"], { stdio: "ignore" });
    else {
      execFileSync("sync");
      execFileSync("sudo", ["-n", "sh", "-c", "echo 3 > /proc/sys/vm/drop_caches"], { stdio: "ignore" });
    }
    return {};
  }
  if (step.kind === "open") {
    const { opening, times } = await open(step.sessionId, step.split !== false, step.env);
    const processes = processesOf(opening.tap.pid);
    await sleep(step.after ?? 0);
    const check = sameAsReference(step.sessionId, linesOf(opening.tap));
    await closed(opening);
    return { ...times, processes, check };
  }
  if (step.kind === "switchWait") {
    const each = [];
    const seen = [];
    const checks = [];
    const t0 = now();
    for (const sessionId of step.sessionIds) {
      const t = now();
      seen[seen.length - 1]?.client.stop();
      const { opening } = await open(sessionId, false);
      each.push(round(now() - t));
      seen.push(opening);
      checks.push(sameAsReference(sessionId, linesOf(opening.tap)).same);
    }
    const total = round(now() - t0);
    for (const o of seen) await closed(o);
    return { each, total, checks };
  }
  if (step.kind === "switchFast") {
    const t0 = now();
    let before = null;
    const seen = [];
    let result = null;
    let lastClick = 0;
    for (const [index, sessionId] of step.sessionIds.entries()) {
      before?.client.stop();
      lastClick = now();
      const opened = open(sessionId, false);
      before = last;
      seen.push(last);
      if (index < step.sessionIds.length - 1) {
        opened.catch(() => void 0);
        await sleep(step.gapMs);
      } else result = await opened;
    }
    const end = now();
    for (const o of seen) await closed(o);
    return { fromLastClick: round(end - lastClick), fromFirstClick: round(end - t0), items: result.times.items };
  }
  if (step.kind === "oneProcess") {
    const { opening } = await open(step.sessionIds[0], false);
    const memory = [processesOf(opening.tap.pid)];
    const loads = [];
    try {
      for (let r = 0; r < step.rounds; r += 1) {
        for (const [index, sessionId] of step.sessionIds.entries()) {
          if (r === 0 && index === 0) continue;
          const from = opening.tap.chunks.length;
          opening.transcript.clear();
          const t = now();
          await opening.client.resumeSession(sessionId);
          const ms = round(now() - t);
          const lines = linesOf(opening.tap, from);
          const history = historyOf(lines);
          loads.push({ round: r, name: step.names[index], ms, firstUpdate: history[0] ? round(history[0].at - t) : null, lastUpdate: history.length ? round(history[history.length - 1].at - t) : null, items: opening.transcript.items.length, check: sameAsReference(sessionId, lines) });
        }
      }
    } catch (error) {
      loads.push({ failed: String(error.message).slice(0, 500) });
    }
    memory.push(processesOf(opening.tap.pid));
    await closed(opening);
    return { loads, memory };
  }
  if (step.kind === "sessionRead") {
    const tap = newTap();
    const client = clientWith(tap, () => void 0);
    last = { client, tap, transcript: new ChatTranscript() };
    const t0 = now();
    await client.start();
    const started = round(now() - t0);
    const reads = [];
    try {
      for (let r = 0; r < step.rounds; r += 1) {
        for (const [index, sessionId] of step.sessionIds.entries()) {
          const from = tap.chunks.length;
          const t = now();
          await client.request("_session/read", { sessionId, cwd });
          const at = now();
          const lines = linesOf(tap, from);
          const transcript = new ChatTranscript();
          const a = now();
          for (const { message } of updatesOf(lines)) transcript.apply(message.params.update);
          reads.push({ round: r, name: step.names[index], ms: round(at - t), sinceSpawn: round(at - t0), apply: round(now() - a), items: transcript.items.length, check: sameAsReference(sessionId, lines) });
        }
      }
    } catch (error) {
      reads.push({ failed: String(error.message).slice(0, 500) });
    }
    const processes = processesOf(tap.pid);
    await closed(last);
    return { started, reads, processes };
  }
  if (step.kind === "readFile") {
    const file = fileOf(step.sessionId);
    const whole = [];
    const tail = [];
    let lines = 0;
    let tailLines = 0;
    for (let i = 0; i < step.times; i += 1) {
      const t = now();
      const all = (await fs.promises.readFile(file, "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l));
      whole.push(round(now() - t));
      lines = all.length;
      const u = now();
      const handle = await fs.promises.open(file, "r");
      const { size } = await handle.stat();
      const from = Math.max(0, size - 256 * 1024);
      const buffer = Buffer.alloc(size - from);
      await handle.read(buffer, 0, buffer.length, from);
      await handle.close();
      const cut = buffer.toString("utf8").split("\n");
      if (from > 0) cut.shift();
      tailLines = cut.filter(Boolean).map((l) => JSON.parse(l)).length;
      tail.push(round(now() - u));
    }
    return { bytes: fs.statSync(file).size, lines, tailLines, whole, tail };
  }
  throw new Error(`\u77E5\u3089\u306A\u3044\u4ED5\u4E8B ${step.kind}`);
}
async function golden(sessionId) {
  const tap = newTap();
  const conversation = new ChatConversation({
    host,
    cwd,
    clientVersion: "probe",
    gateway: tapped(tap, false),
    sessionId,
    resolveLaunch: () => Promise.resolve({ command: adapter, args: [], env: gateway.getBaseEnv() }),
    checkSetup: () => Promise.resolve([]),
    noteUri: (p) => `file://${cwd}/${p}`,
    readNote: () => Promise.reject(new Error("\u4F7F\u308F\u306A\u3044")),
    noticeText: (notice) => JSON.stringify(notice)
  });
  conversation.start();
  const limit = now() + 6e4;
  while (conversation.phase.kind === "opening" && now() < limit) await sleep(20);
  await sleep(job.settleMs);
  const lines = linesOf(tap);
  const answer = loadAnswer(tap, lines);
  const updates = lines.flatMap((l, i) => l.message.method === "session/update" ? [{ ...i > answer ? { afterResponse: true } : {}, sessionId: l.message.params.sessionId, update: l.message.params.update }] : []);
  const result = { phase: conversation.phase, items: conversation.items, updates };
  conversation.end();
  for (let i = 0; i < 100 && !tap.exited; i += 1) await sleep(50);
  return result;
}
function rebuilt(updates) {
  const transcript = new ChatTranscript();
  for (const { update, afterResponse } of updates) if (!afterResponse) transcript.apply(update);
  transcript.endText();
  transcript.endPlan();
  transcript.failOpenTools();
  return transcript.items;
}
var save = (value) => {
  fs.writeFileSync(`${job.out}.tmp`, JSON.stringify(value));
  fs.renameSync(`${job.out}.tmp`, job.out);
};
void (async () => {
  if (job.op === "record") {
    const results = [];
    for (const conversation of job.conversations) {
      results.push(await recordOne(conversation));
      save(results);
      const { live, file, ...short } = results[results.length - 1];
      console.log(`\u9332\u308A ${JSON.stringify(short).slice(0, 700)}`);
    }
  } else if (job.op === "measure") {
    const results = [];
    for (const step of job.steps) {
      if (Date.now() > job.deadline) {
        results.push({ step, failed: "\u6642\u9593\u5207\u308C" });
        save({ results, mostAlive });
        continue;
      }
      let result;
      try {
        result = await measureStep(step);
      } catch (error) {
        result = { failed: String(error.message).slice(0, 800) };
        await closed(last);
      }
      results.push({ step, ...result });
      save({ results, mostAlive });
      console.log(`\u8A08\u6E2C ${step.kind} ${step.name ?? ""} ${result.failed ?? result.total ?? ""}`);
    }
  } else if (job.op === "golden") {
    const results = {};
    for (const { name, sessionId } of job.conversations) {
      try {
        results[name] = await golden(sessionId);
      } catch (error) {
        results[name] = { failed: String(error.message).slice(0, 800) };
      }
      save(results);
    }
  } else if (job.op === "rebuild") {
    save(Object.fromEntries(Object.entries(job.updates).map(([name, updates]) => [name, rebuilt(updates)])));
  }
  proc.exit(0);
})().catch((e) => {
  console.error(e);
  proc.exit(1);
});
