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

// ../../../../Library/Application Support/orca/chat-scratch/ed3ec43db4dad513c298795619c67b5e/tc-ready.x7ixIkwo/opus-proof/405-p1/scripts/stub/obsidian.js
var require_obsidian = __commonJS({
  "../../../../Library/Application Support/orca/chat-scratch/ed3ec43db4dad513c298795619c67b5e/tc-ready.x7ixIkwo/opus-proof/405-p1/scripts/stub/obsidian.js"(exports2, module2) {
    module2.exports = { Platform: { isDesktop: true, isMacOS: true, isLinux: false, isWin: false } };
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
var import_obsidian3 = __toESM(require_obsidian());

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
var import_obsidian = __toESM(require_obsidian());
function isPtyPlatformSupported(platform) {
  return platform === "darwin" || platform === "linux" || platform === "win32";
}

// src/features/ai-task/services/windows/ConPtyControlFrames.ts
var CONPTY_FRAME_INPUT = 1;
var CONPTY_FRAME_RESIZE = 2;
var CONPTY_FRAME_HEADER_BYTES = 5;
function encodeConPtyInputFrame(text2) {
  const payload = encodeUtf8(text2);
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
function encodeUtf8(text2) {
  const bytes = [];
  for (let index = 0; index < text2.length; index += 1) {
    let codePoint = text2.charCodeAt(index);
    if (codePoint >= 55296 && codePoint <= 56319) {
      const next = index + 1 < text2.length ? text2.charCodeAt(index + 1) : 0;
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
var import_obsidian2 = __toESM(require_obsidian());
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
  return pwshCandidates(env).find((path) => exists(path)) ?? getWindowsPowerShellPath(env);
}

// src/features/ai-task/services/NodeProcessGateway.ts
var DESKTOP_ONLY_GATEWAY = "The AI task gateway is desktop only.";
var CONPTY_PROBE_TIMEOUT_MS = 3e4;
var TerminalUnsupportedError = class extends Error {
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
      const { command: command2, args } = windowsBirthTokenCommand(pid);
      childProcess.execFile(
        command2,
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
      const { command: command2, args } = windowsBirthTokenCommand(pid);
      const value2 = childProcess.execFileSync(
        command2,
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
function isTtyDevicePath(path) {
  return path.startsWith("/dev/") && !path.includes("\0") && !/[\r\n]/.test(path);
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
async function readTranscriptTail(path, fileSize) {
  const handle = await loadFsModule().promises.open(path, "r");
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
function isCliExitFilePath(path) {
  const tempDir = loadOsModule().tmpdir().replace(/[\\/]+$/, "");
  if (!path.startsWith(`${tempDir}/`)) return false;
  return CLI_EXIT_FILE_NAME_PATTERN.test(path.slice(tempDir.length + 1));
}
function isGatewayTempFilePath(path) {
  const tempDir = loadOsModule().tmpdir().replace(/[\\/]+$/, "");
  if (!path.startsWith(`${tempDir}/`)) return false;
  return /^[A-Za-z0-9._-]+-[0-9a-z]+-[0-9]+-[0-9a-z]{0,6}\.log$/.test(
    path.slice(tempDir.length + 1)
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
    const command2 = `${systemRoot.replace(/[\\/]+$/u, "")}\\System32\\taskkill.exe`;
    const child = loadChildProcessModule().spawn(command2, args, {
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
    const command2 = `${systemRoot.replace(/[\\/]+$/u, "")}\\System32\\taskkill.exe`;
    childProcess.execFileSync(command2, args, { encoding: "utf8" });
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
function assertWorkspacePath(path, label) {
  if (path.includes("\0")) throw new Error(`${label} must not contain NUL`);
  if (path.trim().length === 0) throw new Error(`${label} must not be empty`);
}
function workspaceBoundaryError(path) {
  return new Error(`Path is outside the workspace root: ${path}`);
}
async function validateWorkspaceFile(rootPath, filePath) {
  assertWorkspacePath(rootPath, "Workspace root");
  assertWorkspacePath(filePath, "Workspace file");
  const fs2 = loadFsModule().promises;
  const path = loadPathModule();
  const resolvedRoot = path.resolve(rootPath);
  const realRoot = await fs2.realpath(resolvedRoot);
  const rootStats = await fs2.stat(realRoot);
  if (!rootStats.isDirectory()) {
    throw new Error(`Workspace root is not a directory: ${rootPath}`);
  }
  const resolvedTarget = path.isAbsolute(filePath) ? path.resolve(filePath) : path.resolve(resolvedRoot, filePath);
  if (!isPathInside(path, resolvedRoot, resolvedTarget) && !isPathInside(path, realRoot, resolvedTarget)) {
    throw workspaceBoundaryError(filePath);
  }
  const realTarget = await fs2.realpath(resolvedTarget);
  if (!isPathInside(path, realRoot, realTarget)) {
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
    this.loginShellPath = null;
    this.loginShellPathPrimed = null;
    this.loginShellPathRefresh = null;
    this.tempFileSequence = 0;
    /** The ConPTY probe runs once; its verdict is final for the session. */
    this.conPtyProbe = null;
    this.conPtyVerdict = null;
    /**
     * Only processes spawned directly by this renderer gateway are registered.
     * Broker-owned PTYs are spawned inside TerminalSessionBrokerSource and
     * never enter this map, so a renderer exit cannot destroy reload-persistent
     * sessions.
     */
    this.rendererOwnedProcesses = /* @__PURE__ */ new Map();
    this.rendererExitReaperInstalled = false;
    this.rendererExitReaper = () => {
      this.reapRendererOwnedProcessesForExit();
    };
  }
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
        const text2 = decodeChunk(chunk);
        for (const callback of stdoutCallbacks) callback(text2);
      });
      child.stderr?.on("data", (chunk) => {
        const text2 = decodeChunk(chunk);
        for (const callback of stderrCallbacks) callback(text2);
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
  execCapture(command2, args, timeoutMs, envPatch) {
    return new Promise((resolve) => {
      const env = { ...this.getBaseEnv(), ...envPatch ?? {} };
      const handle = this.spawnProcess({ command: command2, args, env });
      let stdout = "";
      let stderr = "";
      let timedOut = false;
      const timerId = stableTimeoutSource.setTimeout(() => {
        timedOut = true;
        handle.kill("SIGKILL");
      }, timeoutMs);
      handle.onStdout((text2) => {
        stdout += text2;
      });
      handle.onStderr((text2) => {
        stderr += text2;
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
    return resolveWindowsInteractiveShell(process.env, (path) => {
      try {
        loadFsModule().accessSync(path);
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
  async isFile(path) {
    try {
      return (await loadFsModule().promises.stat(path)).isFile();
    } catch {
      return false;
    }
  }
  /** Names of the folders directly inside `path`; empty when it cannot be read. */
  async listDirectoryNames(path) {
    try {
      const entries = await loadFsModule().promises.readdir(path, { withFileTypes: true });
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
  async listEntries(path) {
    try {
      const entries = await loadFsModule().promises.readdir(path, { withFileTypes: true });
      return entries.map((entry) => ({ name: entry.name, isFile: entry.isFile(), isDirectory: entry.isDirectory() }));
    } catch {
      return [];
    }
  }
  /** Size and last change of a path, or null when it does not exist. */
  async statPath(path) {
    try {
      const stats = await loadFsModule().promises.stat(path);
      return { size: stats.size, mtimeMs: stats.mtimeMs, isDirectory: stats.isDirectory() };
    } catch {
      return null;
    }
  }
  /** Up to `length` bytes of a file from `position`, as UTF-8 (a cut character becomes U+FFFD). */
  async readFileRange(path, position, length) {
    const handle = await loadFsModule().promises.open(path, "r");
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
  readSqliteTable(path, table, keys) {
    return Promise.resolve(this.readSqliteTableSync(path, table, keys));
  }
  readSqliteTableSync(path, table, keys) {
    const sqlite = loadSqliteModule();
    if (!sqlite || ![table.name, table.key, table.value].every((name) => SQLITE_IDENTIFIER.test(name))) return null;
    if (keys && keys.length === 0) return /* @__PURE__ */ new Map();
    try {
      const database = new sqlite.DatabaseSync(path, { readOnly: true });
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
    const path = loadPathModule();
    const resolvedRoot = path.resolve(rootPath);
    const realRoot = await fs2.realpath(resolvedRoot);
    const rootStats = await fs2.stat(realRoot);
    if (!rootStats.isDirectory()) {
      throw new Error(`Workspace root is not a directory: ${rootPath}`);
    }
    const resolvedTarget = directoryPath ? path.isAbsolute(directoryPath) ? path.resolve(directoryPath) : path.resolve(realRoot, directoryPath) : realRoot;
    if (!isPathInside(path, realRoot, resolvedTarget)) {
      throw workspaceBoundaryError(directoryPath);
    }
    const realTarget = await fs2.realpath(resolvedTarget);
    if (!isPathInside(path, realRoot, realTarget)) {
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
      const absolutePath = path.join(realTarget, directoryEntry.name);
      try {
        const realChild = await fs2.realpath(absolutePath);
        if (!isPathInside(path, realRoot, realChild)) continue;
        const childStats = await fs2.stat(realChild);
        const type = childStats.isDirectory() ? "folder" : childStats.isFile() ? "file" : null;
        if (type === null) continue;
        entries.push({
          name: directoryEntry.name,
          type,
          relativePath: path.relative(realRoot, absolutePath),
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
      directoryPath: path.relative(realRoot, realTarget),
      entries
    };
  }
  /** Read one existing, canonical UTF-8 text file within a workspace. */
  async readWorkspaceFile(rootPath, filePath) {
    const fs2 = loadFsModule().promises;
    const path = loadPathModule();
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
      relativePath: path.relative(validated.realRoot, validated.realTarget),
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
        handle.onStdout((text2) => {
          if (stdout.length < 4096) stdout += text2;
        });
        handle.onStderr((text2) => {
          if (stderr.length < 4096) stderr += text2;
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
      const path = `${tempDir}/${sanitizeTempPrefix(prefix)}-${unique}.log`;
      try {
        fs2.writeFileSync(path, "", { mode: 384, flag: "wx" });
        return path;
      } catch (error) {
        if (error?.code !== "EEXIST") return path;
        if (attempt >= MAX_TEMP_FILE_ATTEMPTS) {
          throw new Error("Could not create a temp file of this plugin");
        }
      }
    }
  }
  async readAndDeleteFile(path) {
    if (!isGatewayTempFilePath(path)) {
      throw new Error("Not a temp file of this plugin; left untouched");
    }
    const fs2 = loadFsModule().promises;
    try {
      const stats = await fs2.lstat(path);
      if (!stats.isFile()) throw new Error("Not a regular file; not read");
      const size = stats.size;
      if (size <= MAX_TRANSCRIPT_READ_BYTES) {
        return await fs2.readFile(path, "utf8");
      }
      return await readTranscriptTail(path, size);
    } finally {
      const foreground = getForegroundSidecarPath(path);
      for (const cleanupPath of [
        path,
        getTtySidecarPath(path),
        getTtyOwnerPath(path),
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
  createCliExitFile(path) {
    if (!isCliExitFilePath(path)) return false;
    try {
      loadFsModule().writeFileSync(path, "", { mode: 384, flag: "wx" });
      return true;
    } catch {
      return false;
    }
  }
  async readCliExitFile(path) {
    if (!isCliExitFilePath(path)) throw new Error("Not a CLI exit file of this plugin; left untouched");
    const fs2 = loadFsModule().promises;
    const stats = await fs2.lstat(path);
    if (!stats.isFile() || stats.size > 1024) throw new Error("Not a CLI exit file; not read");
    return await fs2.readFile(path, "utf8");
  }
  async deleteCliExitFile(path) {
    if (!isCliExitFilePath(path)) return;
    await loadFsModule().promises.unlink(path).catch(() => void 0);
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
    const command2 = `echo "${LOGIN_SHELL_PATH_MARKER}$PATH"`;
    for (const flag of [
      POSIX_INTERACTIVE_LOGIN_SHELL_FLAG,
      POSIX_LOGIN_SHELL_FLAG
    ]) {
      try {
        const result = await this.execCapture(
          this.getShellPath(),
          [flag, command2],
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
  const text2 = typeof message === "string" ? message : "";
  return new AcpRequestError(
    typeof code === "number" ? code : INTERNAL_ERROR,
    code === INTERNAL_ERROR && details ? details : text2 || details || "Unknown error",
    data
  );
}
var AcpConnection = class {
  constructor(write, handlers) {
    this.write = write;
    this.handlers = handlers;
    this.pending = /* @__PURE__ */ new Map();
    /** The agent's requests that are being answered, by their id. */
    this.answering = /* @__PURE__ */ new Map();
    this.nextId = 0;
    this.buffer = "";
    this.closedWith = null;
  }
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
    this.process = null;
    this.connection = null;
    this.signingIn = null;
    this.stderr = "";
    this.stopping = false;
    this.sessionId = null;
    /** While a conversation is being opened: what arrived about others than the current one. */
    this.early = null;
    this.openPermissions = /* @__PURE__ */ new Set();
    /** The turn was told to stop but has not ended yet. */
    this.cancelling = false;
    /** Messages the agent has not finished answering. */
    this.turns = 0;
    this.capabilities = {};
    this.methods = [];
    /** The settings of the session, such as its model. */
    this.configOptions = [];
  }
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
    process2.onStderr((text2) => {
      this.stderr = (this.stderr + text2).slice(-STDERR_KEEP);
    });
    process2.onStdout((text2) => connection.receive(text2));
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
    const { state: state2 } = await this.request("auth/status", {});
    if (state2 === "authenticated" || state2 === "not_required") return "authenticated";
    return state2 === "unauthenticated" ? "unauthenticated" : "unknown";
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
  async runSignIn(command2, signal) {
    const process2 = this.spawn(command2.args, command2.env);
    let output = "";
    const collect = (text2) => {
      output = (output + text2).slice(-STDERR_KEEP);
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
  async openSession(open) {
    const early = [];
    this.early = early;
    try {
      const { id, configOptions } = await open();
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
    const { launch, cwd, gateway: gateway2 } = this.options;
    return gateway2.spawnProcess({
      command: launch.command,
      args: [...launch.args, ...args],
      cwd,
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

// ../../../../Library/Application Support/orca/chat-scratch/ed3ec43db4dad513c298795619c67b5e/tc-ready.x7ixIkwo/opus-proof/405-p1/scripts/parent-actions.ts
var fs = require("node:fs");
var os = require("node:os");
var w = globalThis;
w.window ??= globalThis;
var proc = globalThis.process;
var [, , command, modeJson, state, text, vault, readyFile] = proc.argv;
if (os.homedir() === os.userInfo().homedir) throw new Error("real home");
var report = (value) => {
  fs.writeFileSync(readyFile + ".tmp", JSON.stringify(value));
  fs.renameSync(readyFile + ".tmp", readyFile);
};
var gateway = new NodeProcessGateway();
var updates = 0;
var asked = [];
var client = new AcpClient({
  launch: { command, args: [], env: gateway.getBaseEnv() },
  cwd: vault,
  clientVersion: "probe",
  gateway,
  events: {
    onUpdate: () => {
      updates += 1;
    },
    onPermission: (request) => {
      asked.push(String(request.toolCall?.title ?? "").slice(0, 200));
      const once = request.options.find((o) => o.kind === "allow_once");
      if (state === "permission" || !once) return new Promise(() => void 0);
      return Promise.resolve({ outcome: "selected", optionId: once.optionId });
    },
    onExit: (e) => report({ failed: `adapter exit ${e.code}: ${e.message.slice(0, 1500)}` })
  }
});
var sleep = (ms) => new Promise((r) => setTimeout(r, ms));
var toolLines = () => Math.max(0, ...fs.readdirSync(vault).filter((f) => f.startsWith("written-by-tool")).map((f) => fs.readFileSync(`${vault}/${f}`, "utf8").split("\n").length - 1));
proc.stdin.on("data", (data) => {
  client.stop();
  if (String(data).includes("quit")) proc.exit(0);
});
void (async () => {
  await client.start();
  const sessionId = await client.newSession();
  const mode = JSON.parse(modeJson);
  if (mode) await client.setConfigOption("mode", mode);
  let promptError;
  if (text) client.prompt([{ type: "text", text }]).then((r) => {
    promptError ??= `turn ended: ${r}`;
  }, (e) => {
    promptError = String(e.message).slice(0, 800);
  });
  const reached = () => state === "idle" || (state === "permission" ? asked.length > 0 : toolLines() >= 3);
  const limit = Date.now() + 4e4;
  while (!reached() && !promptError && Date.now() < limit) await sleep(50);
  if (state === "idle") await sleep(2e3);
  if (!reached()) return report({ failed: `state not reached: ${promptError ?? "timeout"}`, updates, asked });
  report({ sessionId, updates, asked });
})().catch((e) => report({ failed: String(e.message).slice(0, 1500), updates, asked }));
