import fs from "node:fs"
import path from "node:path"
import { isDeepStrictEqual } from "node:util"
import type { Page } from "@playwright/test"
import { test, expect } from "../../fixtures"
import { PLUGIN_ID } from "../../obsidian/paths"
import { launchObsidian } from "../../obsidian/tc266-e5055-launch"

interface SanitizedError {
  name: string | null
  code: string | null
  syscall: string | null
  errno: number | null
  kind: string
  message: string
}

interface AbstractFileObservation {
  kind: "null" | "TFolder" | "TFile" | "error"
  isNull: boolean
  ctor: string | null
  path: string | null
  childrenCount: number | null
  childNames: string[] | null
  error?: SanitizedError
}

type ExistsObservation =
  | { ok: true; value: boolean; rawType: string }
  | { ok: false; error: SanitizedError }

type StatObservation =
  | { ok: true; isNull: true; type: null; size: null }
  | { ok: true; isNull: false; type: string | null; size: number | null }
  | { ok: false; error: SanitizedError }

type ListObservation =
  | {
      ok: true
      files: string[]
      folders: string[]
      filesCount: number
      foldersCount: number
      entryCount: number
    }
  | { ok: false; error: SanitizedError }

interface PathProbeResult {
  abstractFile: AbstractFileObservation
  exists: ExistsObservation
  stat: StatObservation
  list: ListObservation
}

interface PageProbeSnapshot {
  layoutReady: boolean
  pluginLoaded: boolean
  inMemoryFolderNames: Record<string, string> | null
  paths: Record<string, PathProbeResult>
}

interface LiveAbstractEntry {
  path?: string
  name?: string
  children?: Array<{ name: string }>
}

interface LiveAdapter {
  basePath: string
  exists(normalizedPath: string): Promise<boolean>
  stat(normalizedPath: string): Promise<{ type: string; ctime: number; mtime: number; size: number } | null>
  list(normalizedPath: string): Promise<{ files: string[]; folders: string[] }>
}

interface LiveVault {
  adapter: LiveAdapter
  getAbstractFileByPath(normalizedPath: string): LiveAbstractEntry | null
}

const DATA_REL = `.obsidian/plugins/${PLUGIN_ID}/data.json`
const LOG_REL = "TaskChute/Log"
const LOGS_REL = "TaskChute/Logs"
const MONTH = "2025-10"
const DATE = `${MONTH}-01`
const SNAPSHOT_NAME = `${MONTH}-tasks.json`

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function baseSettingsJson(): string {
  return JSON.stringify({
    locationMode: "vaultRoot",
    specifiedFolder: "",
    folderNames: {
      task: "Tasks",
      project: "Projects",
      review: "Reviews",
      goal: "Goals",
    },
  })
}

function sampleSnapshotJson(): string {
  return JSON.stringify({
    taskExecutions: {},
    dailySummary: {},
    meta: { revision: 0, processedCursor: {} },
  })
}

function sampleDeltaJsonl(device: string, index: number): string {
  return (
    JSON.stringify({
      schemaVersion: 1,
      op: "upsert",
      entryId: `${device}:1`,
      deviceId: device,
      monthKey: MONTH,
      dateKey: DATE,
      recordedAt: `${DATE}T08:00:00.000Z`,
      payload: {
        instanceId: `instance-${index}`,
        taskId: `tc-task-${index}`,
        taskTitle: `Sample ${index}`,
        startTime: "08:00",
        stopTime: "08:30",
        durationSec: 1800 + index,
      },
    }) + "\n"
  )
}

function writeFilledLogDir(vaultDir: string, relDir: string, device: string, index: number): void {
  const targetDir = path.join(vaultDir, relDir)
  const inboxDir = path.join(targetDir, "inbox", device)
  fs.mkdirSync(inboxDir, { recursive: true })
  fs.writeFileSync(path.join(targetDir, SNAPSHOT_NAME), sampleSnapshotJson())
  fs.writeFileSync(path.join(inboxDir, `${MONTH}.jsonl`), sampleDeltaJsonl(device, index))
}

function cleanupLogSpecialState(vaultDir: string): void {
  const logDir = path.join(vaultDir, LOG_REL)
  try {
    const lst = fs.lstatSync(logDir)
    if (lst.isSymbolicLink()) {
      fs.unlinkSync(logDir)
    } else if (lst.isDirectory()) {
      fs.chmodSync(logDir, 0o755)
    }
  } catch {
    // ENOENT: path does not exist
  }
}

function readDataJsonFolderNames(vaultDir: string): Record<string, string> | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(vaultDir, DATA_REL), "utf8")) as {
      folderNames?: Record<string, string>
    }
    return parsed.folderNames ?? null
  } catch {
    return null
  }
}

function redactHostText(text: string, vaultDir: string): string {
  const normalizedVault = vaultDir.replace(/\\/g, "/")
  return text
    .split(vaultDir)
    .join("<VAULT>")
    .split(normalizedVault)
    .join("<VAULT>")
    .replace(/\/(?:tmp|home|Users|var|private)[^\s'":,)]*/g, "<PATH>")
}

function emitObservation(entry: Record<string, unknown>): void {
  const out = process.env.TC266_OBSERVATIONS
  if (!out) throw new Error("TC266_OBSERVATIONS is required")
  fs.appendFileSync(out, JSON.stringify(entry) + "\n")
}

function appendResultLine(line: string): void {
  const out = process.env.TC266_RESULT
  if (!out) throw new Error("TC266_RESULT is required")
  fs.appendFileSync(out, line + "\n")
}

function formatProbeBrief(p: PathProbeResult): string {
  const abs =
    p.abstractFile.kind === "TFolder"
      ? `TFolder(children=${p.abstractFile.childrenCount})`
      : p.abstractFile.kind
  const ex = p.exists.ok ? String(p.exists.value) : `ERR(${p.exists.error.kind})`
  const st = p.stat.ok
    ? p.stat.isNull
      ? "null"
      : `{type:${p.stat.type}}`
    : `ERR(${p.stat.error.kind})`
  const ls = p.list.ok
    ? `ok(files=${p.list.filesCount},folders=${p.list.foldersCount},total=${p.list.entryCount})`
    : `ERR(${p.list.error.kind})`
  return `abstract=${abs} exists=${ex} stat=${st} list=${ls}`
}

async function probeInObsidian(
  page: Page,
  targetPaths: string[],
  triggerWriteMode?: "empty" | "filled",
): Promise<PageProbeSnapshot> {
  return page.evaluate(
    async ({ paths, pluginId, writeMode }) => {
      if (writeMode) {
        const writer = (window as unknown as { tc266ExternalWrite?: (m: string) => Promise<void> })
          .tc266ExternalWrite
        if (!writer) throw new Error("tc266ExternalWrite binding missing")
        await writer(writeMode)
      }

      const vault = window.app.vault as unknown as LiveVault
      const basePath = vault.adapter.basePath
      const normalizedBase = basePath.replace(/\\/g, "/")

      const redact = (raw: string): string =>
        raw
          .split(basePath)
          .join("<VAULT>")
          .split(normalizedBase)
          .join("<VAULT>")
          .replace(/\/(?:tmp|home|Users|var|private)[^\s'":,)]*/g, "<PATH>")

      const sanitize = (err: unknown): SanitizedError => {
        const obj = (typeof err === "object" && err !== null ? err : {}) as {
          name?: unknown
          code?: unknown
          syscall?: unknown
          errno?: unknown
          message?: unknown
        }
        const name = typeof obj.name === "string" ? obj.name : null
        const code = typeof obj.code === "string" ? obj.code : null
        const syscall = typeof obj.syscall === "string" ? obj.syscall : null
        const errno = typeof obj.errno === "number" ? obj.errno : null
        const kind = [code ?? name ?? "UnknownError", syscall].filter(Boolean).join(":")
        const rawMsg = typeof obj.message === "string" ? obj.message : String(err)
        return { name, code, syscall, errno, kind, message: redact(rawMsg) }
      }

      // Capture synchronous getAbstractFileByPath for every requested path first,
      // before awaiting any asynchronous adapter I/O.
      const syncAbstract: Record<string, AbstractFileObservation> = {}
      for (const p of paths) {
        try {
          const entry = vault.getAbstractFileByPath(p)
          if (entry === null) {
            syncAbstract[p] = {
              kind: "null",
              isNull: true,
              ctor: null,
              path: null,
              childrenCount: null,
              childNames: null,
            }
          } else if (Array.isArray(entry.children)) {
            syncAbstract[p] = {
              kind: "TFolder",
              isNull: false,
              ctor: (entry as object).constructor?.name ?? "TFolder",
              path: entry.path ?? p,
              childrenCount: entry.children.length,
              childNames: entry.children.map((c) => c.name).sort(),
            }
          } else {
            syncAbstract[p] = {
              kind: "TFile",
              isNull: false,
              ctor: (entry as object).constructor?.name ?? "TAbstractFile",
              path: entry.path ?? p,
              childrenCount: null,
              childNames: null,
            }
          }
        } catch (err) {
          syncAbstract[p] = {
            kind: "error",
            isNull: false,
            ctor: null,
            path: null,
            childrenCount: null,
            childNames: null,
            error: sanitize(err),
          }
        }
      }

      const results: Record<string, PathProbeResult> = {}
      for (const p of paths) {
        const existsPromise: Promise<ExistsObservation> = vault.adapter
          .exists(p)
          .then((v): ExistsObservation => ({ ok: true, value: Boolean(v), rawType: typeof v }))
          .catch((e: unknown): ExistsObservation => ({ ok: false, error: sanitize(e) }))

        const statPromise: Promise<StatObservation> = vault.adapter
          .stat(p)
          .then((v): StatObservation =>
            v === null
              ? { ok: true, isNull: true, type: null, size: null }
              : {
                  ok: true,
                  isNull: false,
                  type: v.type ?? null,
                  size: typeof v.size === "number" ? v.size : null,
                },
          )
          .catch((e: unknown): StatObservation => ({ ok: false, error: sanitize(e) }))

        const listPromise: Promise<ListObservation> = vault.adapter
          .list(p)
          .then((v): ListObservation => {
            const files = [...(v.files ?? [])].sort()
            const folders = [...(v.folders ?? [])].sort()
            return {
              ok: true,
              files,
              folders,
              filesCount: files.length,
              foldersCount: folders.length,
              entryCount: files.length + folders.length,
            }
          })
          .catch((e: unknown): ListObservation => ({ ok: false, error: sanitize(e) }))

        const [exists, stat, list] = await Promise.all([existsPromise, statPromise, listPromise])
        results[p] = {
          abstractFile: syncAbstract[p],
          exists,
          stat,
          list,
        }
      }

      const plugin = window.app?.plugins?.plugins?.[pluginId] as
        | { settings?: { folderNames?: Record<string, string> } }
        | undefined

      return {
        layoutReady: Boolean(window.app?.workspace?.layoutReady),
        pluginLoaded: Boolean(plugin),
        inMemoryFolderNames: plugin?.settings?.folderNames
          ? { ...plugin.settings.folderNames }
          : null,
        paths: results,
      }
    },
    { paths: targetPaths, pluginId: PLUGIN_ID, writeMode: triggerWriteMode },
  )
}

test("tc266 e5055 real adapter observations", async ({ home }, info) => {
  if (!home || !process.env.TASKCHUTE_E2E_OBSIDIAN) {
    throw new Error("isolated home and Obsidian executable required")
  }

  let restoreMode: "none" | "eacces" | "both-filled-unset" | "data-late" = "none"
  let eaccesNodePrecheck: {
    logFilesOnDiskBeforeChmod: boolean
    logsFilesOnDiskBeforeChmod: boolean
    nodeStatIsDirectoryUnder000: boolean
    nodeReaddirErrorCodeUnder000: string | null
  } | null = null

  const options: {
    workDir: string
    home: string
    language: "en"
    obsidianExecutable: string
    ldLibraryPath: string
    appAsar: string
    seedVault: Record<string, string | null>
    allowUnreadyStartupMs?: number
    beforeRestore(vaultDir: string): void
  } = {
    workDir: info.outputPath("e5055"),
    home,
    language: "en" as const,
    obsidianExecutable: process.env.TASKCHUTE_E2E_OBSIDIAN,
    ldLibraryPath: process.env.TASKCHUTE_E2E_LD_LIBRARY_PATH ?? "",
    appAsar: process.env.TASKCHUTE_E2E_APP_ASAR ?? "",
    seedVault: {
      [DATA_REL]: baseSettingsJson(),
      "TaskChute/Tasks/Sample.md": "---\ntags: [task]\n---\n",
      "TaskChute/Reviews/Sample.md": "# Review\n",
      [`${LOGS_REL}/${SNAPSHOT_NAME}`]: sampleSnapshotJson(),
      [`${LOGS_REL}/inbox/sample-b/${MONTH}.jsonl`]: sampleDeltaJsonl("sample-b", 1),
    },
    beforeRestore(vaultDir: string) {
      cleanupLogSpecialState(vaultDir)
      if (restoreMode === "eacces") {
        fs.writeFileSync(path.join(vaultDir, DATA_REL), baseSettingsJson())
        writeFilledLogDir(vaultDir, LOG_REL, "sample-a", 0)
        writeFilledLogDir(vaultDir, LOGS_REL, "sample-b", 1)
        const logDir = path.join(vaultDir, LOG_REL)
        const logsDir = path.join(vaultDir, LOGS_REL)
        const logFilesBefore =
          fs.existsSync(path.join(logDir, SNAPSHOT_NAME)) &&
          fs.existsSync(path.join(logDir, "inbox", "sample-a", `${MONTH}.jsonl`))
        const logsFilesBefore =
          fs.existsSync(path.join(logsDir, SNAPSHOT_NAME)) &&
          fs.existsSync(path.join(logsDir, "inbox", "sample-b", `${MONTH}.jsonl`))

        fs.chmodSync(logDir, 0o000)

        const statIsDir = fs.statSync(logDir).isDirectory()
        let readdirCode: string | null = null
        try {
          fs.readdirSync(logDir)
        } catch (err) {
          readdirCode = (err as NodeJS.ErrnoException).code ?? "UNKNOWN"
        }
        eaccesNodePrecheck = {
          logFilesOnDiskBeforeChmod: logFilesBefore,
          logsFilesOnDiskBeforeChmod: logsFilesBefore,
          nodeStatIsDirectoryUnder000: statIsDir,
          nodeReaddirErrorCodeUnder000: readdirCode,
        }
      } else if (restoreMode === "both-filled-unset") {
        fs.writeFileSync(path.join(vaultDir, DATA_REL), baseSettingsJson())
        writeFilledLogDir(vaultDir, LOG_REL, "sample-a", 0)
        writeFilledLogDir(vaultDir, LOGS_REL, "sample-b", 1)
      } else if (restoreMode === "data-late") {
        fs.rmSync(path.join(vaultDir, LOG_REL), { recursive: true, force: true })
        writeFilledLogDir(vaultDir, LOGS_REL, "sample-b", 1)
        fs.writeFileSync(path.join(vaultDir, DATA_REL), baseSettingsJson())
      }
    },
  }

  const s = await launchObsidian(options)
  let errorCursor = 0
  const consumeConsoleErrors = (): string[] => {
    const slice = s.errors.slice(errorCursor).map((line) => redactHostText(line, s.vaultDir))
    errorCursor = s.errors.length
    return slice
  }

  try {
    const obsidianVersion = await s.page.evaluate(() => {
      try {
        const req = (window as unknown as { require?: (id: string) => { ipcRenderer?: { sendSync?: (ch: string) => unknown } } }).require
        const v = req?.("electron")?.ipcRenderer?.sendSync?.("version")
        if (typeof v === "string" && v.length > 0) return v
      } catch {
        // Fallback below
      }
      return navigator.userAgent
    })
    emitObservation({ stage: "meta", obsidianVersion })
    appendResultLine(`obsidianRuntime=${obsidianVersion}`)

    // =========================================================================
    // Condition 1: truly-absent (TaskChute/Logs filled on disk, TaskChute/Log absent)
    // =========================================================================
    await sleep(1500)
    expect(fs.existsSync(path.join(s.vaultDir, LOG_REL))).toBe(false)
    expect(fs.existsSync(path.join(s.vaultDir, LOGS_REL, SNAPSHOT_NAME))).toBe(true)
    const diskFolderNames1 = readDataJsonFolderNames(s.vaultDir)
    const snap1 = await probeInObsidian(s.page, [LOG_REL, LOGS_REL])
    emitObservation({
      stage: "1.truly-absent",
      errorSource: "real-os",
      diskDataJsonFolderNames: diskFolderNames1,
      inMemoryFolderNames: snap1.inMemoryFolderNames,
      layoutReady: snap1.layoutReady,
      consoleErrors: consumeConsoleErrors(),
      paths: snap1.paths,
    })
    appendResultLine(
      `1.truly-absent [real-os] Log(${formatProbeBrief(snap1.paths[LOG_REL])}) Logs(${formatProbeBrief(snap1.paths[LOGS_REL])}) dataJson.log=${diskFolderNames1?.log ?? "unset"}`,
    )

    // =========================================================================
    // Condition 2: external-empty-folder & external-filled-before-index (no JS mock)
    // =========================================================================
    await s.page.exposeFunction("tc266ExternalWrite", (mode: string) => {
      if (mode === "empty") {
        fs.mkdirSync(path.join(s.vaultDir, LOG_REL), { recursive: true })
      } else if (mode === "filled") {
        writeFilledLogDir(s.vaultDir, LOG_REL, "sample-a", 0)
      } else {
        throw new Error(`Unexpected write mode: ${mode}`)
      }
    })

    // 2a: external-empty-folder immediately after fs.mkdirSync and after watcher settle
    const snap2EmptyBefore = await probeInObsidian(s.page, [LOG_REL], "empty")
    const emptyIndexed = await s.page
      .waitForFunction(
        (p) => (window.app.vault as unknown as LiveVault).getAbstractFileByPath(p) !== null,
        LOG_REL,
        { timeout: 2500 },
      )
      .then(() => true)
      .catch(() => false)
    const snap2EmptyAfter = await probeInObsidian(s.page, [LOG_REL])
    emitObservation({
      stage: "2a.external-empty-folder",
      errorSource: "real-os",
      emptyIndexedByWatcher: emptyIndexed,
      beforeIndex: snap2EmptyBefore.paths[LOG_REL],
      afterWatcherSettle: snap2EmptyAfter.paths[LOG_REL],
      consoleErrors: consumeConsoleErrors(),
    })
    appendResultLine(
      `2a.external-empty-before-index [real-os] Log(${formatProbeBrief(snap2EmptyBefore.paths[LOG_REL])})`,
    )
    appendResultLine(
      `2a.external-empty-after-settle [real-os] indexed=${emptyIndexed} Log(${formatProbeBrief(snap2EmptyAfter.paths[LOG_REL])})`,
    )

    // Remove empty folder and wait for vault index + disk to clear before 2b
    fs.rmSync(path.join(s.vaultDir, LOG_REL), { recursive: true, force: true })
    await expect
      .poll(async () => {
        const cur = await probeInObsidian(s.page, [LOG_REL])
        return cur.paths[LOG_REL].abstractFile.isNull &&
          cur.paths[LOG_REL].exists.ok &&
          cur.paths[LOG_REL].exists.value === false
      })
      .toBe(true)

    // 2b & 2c: external-filled-before-index (right after Node fs write) and after watcher index
    const snap2FilledBefore = await probeInObsidian(s.page, [LOG_REL], "filled")
    await s.page.waitForFunction(
      (p) => {
        const entry = (window.app.vault as unknown as LiveVault).getAbstractFileByPath(p)
        return Boolean(entry && Array.isArray(entry.children) && entry.children.length >= 2)
      },
      LOG_REL,
      { timeout: 15000 },
    )
    const snap2FilledAfter = await probeInObsidian(s.page, [LOG_REL])
    const emptyEntryCount = snap2EmptyBefore.paths[LOG_REL].list.ok
      ? snap2EmptyBefore.paths[LOG_REL].list.entryCount
      : -1
    const filledBeforeEntryCount = snap2FilledBefore.paths[LOG_REL].list.ok
      ? snap2FilledBefore.paths[LOG_REL].list.entryCount
      : -1
    const emptyVsFilledDistinguishable = emptyEntryCount === 0 && filledBeforeEntryCount > 0

    emitObservation({
      stage: "2b.external-filled-before-and-after-index",
      errorSource: "real-os",
      beforeIndex: snap2FilledBefore.paths[LOG_REL],
      afterIndex: snap2FilledAfter.paths[LOG_REL],
      emptyEntryCount,
      filledBeforeEntryCount,
      emptyVsFilledDistinguishable,
      consoleErrors: consumeConsoleErrors(),
    })
    appendResultLine(
      `2b.external-filled-before-index [real-os] Log(${formatProbeBrief(snap2FilledBefore.paths[LOG_REL])})`,
    )
    appendResultLine(
      `2c.external-filled-after-index [real-os] Log(${formatProbeBrief(snap2FilledAfter.paths[LOG_REL])}) emptyVsFilledDistinguishable=${emptyVsFilledDistinguishable}`,
    )

    // =========================================================================
    // Condition 3: real-os-eacces-reopen (chmod 0o000 before reopen, no JS injection)
    //   3a: cold reopen with chmod 0o000 on TaskChute/Log before Obsidian starts
    //   3b: live layoutReady===true with chmod 0o000 on filled TaskChute/Log + plugin reload
    // =========================================================================
    restoreMode = "eacces"
    options.allowUnreadyStartupMs = 6000
    try {
      await s.reopen()
      restoreMode = "none"
      options.allowUnreadyStartupMs = undefined
      expect(eaccesNodePrecheck).toEqual({
        logFilesOnDiskBeforeChmod: true,
        logsFilesOnDiskBeforeChmod: true,
        nodeStatIsDirectoryUnder000: true,
        nodeReaddirErrorCodeUnder000: "EACCES",
      })
      await sleep(1500)
      const diskFolderNames3a = readDataJsonFolderNames(s.vaultDir)
      const snap3a = await probeInObsidian(s.page, [LOG_REL, LOGS_REL])
      fs.chmodSync(path.join(s.vaultDir, LOG_REL), 0o755)
      const logFilesIntactAfter3a =
        fs.existsSync(path.join(s.vaultDir, LOG_REL, SNAPSHOT_NAME)) &&
        fs.existsSync(path.join(s.vaultDir, LOG_REL, "inbox", "sample-a", `${MONTH}.jsonl`))
      expect(logFilesIntactAfter3a).toBe(true)

      const autoSavedLogsOn3a = diskFolderNames3a?.log === "Logs"
      emitObservation({
        stage: "3a.real-os-eacces-reopen",
        errorSource: "real-os",
        nodePrecheck: eaccesNodePrecheck,
        layoutReady: snap3a.layoutReady,
        pluginLoaded: snap3a.pluginLoaded,
        diskDataJsonFolderNames: diskFolderNames3a,
        inMemoryFolderNames: snap3a.inMemoryFolderNames,
        autoSavedLogsToDataJson: autoSavedLogsOn3a,
        logFilesIntactAfterChmodRestore: logFilesIntactAfter3a,
        consoleErrors: consumeConsoleErrors(),
        consoleTail: s.consoleLines.slice(-15).map((line) => redactHostText(line, s.vaultDir)),
        paths: snap3a.paths,
      })
      appendResultLine(
        `3a.real-os-eacces-reopen [real-os] layoutReady=${snap3a.layoutReady} pluginLoaded=${snap3a.pluginLoaded} Log(${formatProbeBrief(snap3a.paths[LOG_REL])}) Logs(${formatProbeBrief(snap3a.paths[LOGS_REL])}) dataJson.log=${diskFolderNames3a?.log ?? "unset"} autoSavedLogs=${autoSavedLogsOn3a}`,
      )
    } finally {
      restoreMode = "none"
      options.allowUnreadyStartupMs = undefined
      cleanupLogSpecialState(s.vaultDir)
    }

    // Reopen cleanly with both Log and Logs 0o755 + filled and folderNames.log unset,
    // then test 3b: real OS 0o000 while Obsidian is running (layoutReady === true) and plugin starts.
    restoreMode = "both-filled-unset"
    await s.reopen({ killed: true })
    restoreMode = "none"
    await sleep(1500)
    // Drain any previous console errors before 3b
    consumeConsoleErrors()

    try {
      await s.page.evaluate(async (id) => {
        const plugins = window.app.plugins as typeof window.app.plugins & {
          enablePlugin(pluginId: string): Promise<void>
        }
        await plugins.disablePlugin(id)
      }, PLUGIN_ID)

      // Sub-test 3b-existing-indexed: TaskChute/Log was already indexed when chmod 0o000 occurs,
      // vs 3b-external-unreadable: TaskChute/Log is created filled + chmod 0o000 before watcher scans children.
      fs.rmSync(path.join(s.vaultDir, LOG_REL), { recursive: true, force: true })
      await expect
        .poll(async () => (await probeInObsidian(s.page, [LOG_REL])).paths[LOG_REL].abstractFile.isNull)
        .toBe(true)

      fs.writeFileSync(path.join(s.vaultDir, DATA_REL), baseSettingsJson())
      writeFilledLogDir(s.vaultDir, LOG_REL, "sample-a", 0)
      fs.chmodSync(path.join(s.vaultDir, LOG_REL), 0o000)
      await sleep(600)

      await s.page.evaluate(async (id) => {
        const plugins = window.app.plugins as typeof window.app.plugins & {
          enablePlugin(pluginId: string): Promise<void>
        }
        await plugins.enablePlugin(id)
      }, PLUGIN_ID)
      await sleep(1500)

      const diskFolderNames3b = readDataJsonFolderNames(s.vaultDir)
      const snap3b = await probeInObsidian(s.page, [LOG_REL, LOGS_REL])
      fs.chmodSync(path.join(s.vaultDir, LOG_REL), 0o755)
      const logFilesIntactAfter3b =
        fs.existsSync(path.join(s.vaultDir, LOG_REL, SNAPSHOT_NAME)) &&
        fs.existsSync(path.join(s.vaultDir, LOG_REL, "inbox", "sample-a", `${MONTH}.jsonl`))
      expect(logFilesIntactAfter3b).toBe(true)

      const autoSavedLogsOn3b = diskFolderNames3b?.log === "Logs"
      emitObservation({
        stage: "3b.real-os-eacces-live-plugin-start",
        errorSource: "real-os",
        layoutReady: snap3b.layoutReady,
        pluginLoaded: snap3b.pluginLoaded,
        diskDataJsonFolderNames: diskFolderNames3b,
        inMemoryFolderNames: snap3b.inMemoryFolderNames,
        autoSavedLogsToDataJson: autoSavedLogsOn3b,
        logFilesIntactAfterChmodRestore: logFilesIntactAfter3b,
        consoleErrors: consumeConsoleErrors(),
        paths: snap3b.paths,
      })
      appendResultLine(
        `3b.real-os-eacces-live-plugin-start [real-os] layoutReady=${snap3b.layoutReady} pluginLoaded=${snap3b.pluginLoaded} Log(${formatProbeBrief(snap3b.paths[LOG_REL])}) Logs(${formatProbeBrief(snap3b.paths[LOGS_REL])}) dataJson.log=${diskFolderNames3b?.log ?? "unset"} autoSavedLogs=${autoSavedLogsOn3b}`,
      )
    } finally {
      cleanupLogSpecialState(s.vaultDir)
    }

    // =========================================================================
    // Condition 4: real-os-eloop (self-referential symlink TaskChute/Log -> Log)
    // =========================================================================
    const logAbsPath = path.join(s.vaultDir, LOG_REL)
    fs.rmSync(logAbsPath, { recursive: true, force: true })
    await expect
      .poll(async () => {
        const cur = await probeInObsidian(s.page, [LOG_REL])
        return cur.paths[LOG_REL].abstractFile.isNull
      })
      .toBe(true)

    try {
      fs.symlinkSync("Log", logAbsPath)
      const isSymlink = fs.lstatSync(logAbsPath).isSymbolicLink()
      let nodeStatCode: string | null = null
      let nodeReaddirCode: string | null = null
      try {
        fs.statSync(logAbsPath)
      } catch (err) {
        nodeStatCode = (err as NodeJS.ErrnoException).code ?? "UNKNOWN"
      }
      try {
        fs.readdirSync(logAbsPath)
      } catch (err) {
        nodeReaddirCode = (err as NodeJS.ErrnoException).code ?? "UNKNOWN"
      }
      expect({ isSymlink, nodeStatCode, nodeReaddirCode }).toEqual({
        isSymlink: true,
        nodeStatCode: "ELOOP",
        nodeReaddirCode: "ELOOP",
      })

      await sleep(600)
      const snap4 = await probeInObsidian(s.page, [LOG_REL])
      fs.unlinkSync(logAbsPath)

      emitObservation({
        stage: "4.real-os-eloop",
        errorSource: "real-os",
        nodePrecheck: { isSymlink, nodeStatCode, nodeReaddirCode },
        consoleErrors: consumeConsoleErrors(),
        paths: snap4.paths,
      })
      appendResultLine(`4.real-os-eloop [real-os] Log(${formatProbeBrief(snap4.paths[LOG_REL])})`)
    } finally {
      cleanupLogSpecialState(s.vaultDir)
    }

    // =========================================================================
    // Condition 5: injected-error (separate stage from real OS returns 3 & 4)
    // =========================================================================
    writeFilledLogDir(s.vaultDir, LOG_REL, "sample-a", 0)
    await s.page.waitForFunction(
      (p) => {
        const entry = (window.app.vault as unknown as LiveVault).getAbstractFileByPath(p)
        return Boolean(entry && Array.isArray(entry.children) && entry.children.length >= 2)
      },
      LOG_REL,
      { timeout: 15000 },
    )

    // 5a: adapter.list temporarily rejects with EBUSY while adapter.stat stays real
    await s.page.evaluate((target) => {
      const adapter = (window.app.vault as unknown as LiveVault).adapter as LiveAdapter & {
        __origStat?: LiveAdapter["stat"]
        __origList?: LiveAdapter["list"]
      }
      adapter.__origStat = adapter.stat
      adapter.__origList = adapter.list
      const origList = adapter.list.bind(adapter)
      adapter.list = async (p: string) => {
        if (p === target) {
          throw Object.assign(new Error(`EBUSY: resource busy or locked, scandir '<VAULT>/${p}'`), {
            code: "EBUSY",
            errno: -16,
            syscall: "scandir",
          })
        }
        return origList(p)
      }
    }, LOG_REL)

    let snap5a: PageProbeSnapshot
    let snap5b: PageProbeSnapshot
    try {
      snap5a = await probeInObsidian(s.page, [LOG_REL])

      // 5b: both adapter.stat and adapter.list temporarily reject with EIO
      await s.page.evaluate((target) => {
        const adapter = (window.app.vault as unknown as LiveVault).adapter as LiveAdapter & {
          __origStat?: LiveAdapter["stat"]
          __origList?: LiveAdapter["list"]
        }
        const origStat = adapter.__origStat!.bind(adapter)
        const origList = adapter.__origList!.bind(adapter)
        adapter.stat = async (p: string) => {
          if (p === target) {
            throw Object.assign(new Error(`EIO: i/o error, stat '<VAULT>/${p}'`), {
              code: "EIO",
              errno: -5,
              syscall: "stat",
            })
          }
          return origStat(p)
        }
        adapter.list = async (p: string) => {
          if (p === target) {
            throw Object.assign(new Error(`EIO: i/o error, scandir '<VAULT>/${p}'`), {
              code: "EIO",
              errno: -5,
              syscall: "scandir",
            })
          }
          return origList(p)
        }
      }, LOG_REL)

      snap5b = await probeInObsidian(s.page, [LOG_REL])
    } finally {
      const restoredIdentity = await s.page.evaluate(() => {
        const adapter = (window.app.vault as unknown as LiveVault).adapter as LiveAdapter & {
          __origStat?: LiveAdapter["stat"]
          __origList?: LiveAdapter["list"]
        }
        if (adapter.__origStat) adapter.stat = adapter.__origStat
        if (adapter.__origList) adapter.list = adapter.__origList
        const ok = adapter.stat === adapter.__origStat && adapter.list === adapter.__origList
        delete adapter.__origStat
        delete adapter.__origList
        return ok
      })
      expect(restoredIdentity).toBe(true)
    }

    const snap5Restored = await probeInObsidian(s.page, [LOG_REL])
    expect(snap5Restored.paths[LOG_REL].list.ok).toBe(true)
    emitObservation({
      stage: "5.injected-error",
      errorSource: "injected-js",
      injectedListEbusy: snap5a.paths[LOG_REL],
      injectedStatAndListEio: snap5b.paths[LOG_REL],
      restoredVerification: snap5Restored.paths[LOG_REL],
      consoleErrors: consumeConsoleErrors(),
    })
    appendResultLine(
      `5a.injected-list-ebusy [injected-js] Log(${formatProbeBrief(snap5a.paths[LOG_REL])})`,
    )
    appendResultLine(
      `5b.injected-stat-and-list-eio [injected-js] Log(${formatProbeBrief(snap5b.paths[LOG_REL])})`,
    )
    appendResultLine(
      `5c.injected-restored [real-os] Log(${formatProbeBrief(snap5Restored.paths[LOG_REL])})`,
    )

    // =========================================================================
    // Condition 6: data-late (TaskChute/Log has not arrived on disk yet; compare to 1.truly-absent)
    // =========================================================================
    restoreMode = "data-late"
    await s.reopen()
    restoreMode = "none"
    await sleep(1500)
    expect(fs.existsSync(path.join(s.vaultDir, LOG_REL))).toBe(false)
    const diskFolderNames6Before = readDataJsonFolderNames(s.vaultDir)
    const snap6Before = await probeInObsidian(s.page, [LOG_REL, LOGS_REL])
    const identicalToTrulyAbsent = isDeepStrictEqual(
      snap6Before.paths[LOG_REL],
      snap1.paths[LOG_REL],
    )
    expect(identicalToTrulyAbsent).toBe(true)

    // Deliver the late-arriving TaskChute/Log files afterward to confirm the scenario
    writeFilledLogDir(s.vaultDir, LOG_REL, "sample-a", 0)
    await s.page.waitForFunction(
      (p) => {
        const entry = (window.app.vault as unknown as LiveVault).getAbstractFileByPath(p)
        return Boolean(entry && Array.isArray(entry.children) && entry.children.length >= 2)
      },
      LOG_REL,
      { timeout: 15000 },
    )
    const snap6After = await probeInObsidian(s.page, [LOG_REL])

    emitObservation({
      stage: "6.data-late",
      errorSource: "real-os",
      identicalToTrulyAbsent,
      diskDataJsonFolderNamesBeforeArrival: diskFolderNames6Before,
      beforeArrival: snap6Before.paths,
      afterLateArrival: snap6After.paths[LOG_REL],
      consoleErrors: consumeConsoleErrors(),
    })
    appendResultLine(
      `6a.data-late-before-arrival [real-os] Log(${formatProbeBrief(snap6Before.paths[LOG_REL])}) identicalToTrulyAbsent=${identicalToTrulyAbsent} dataJson.log=${diskFolderNames6Before?.log ?? "unset"}`,
    )
    appendResultLine(
      `6b.data-late-after-arrival [real-os] Log(${formatProbeBrief(snap6After.paths[LOG_REL])})`,
    )
  } finally {
    cleanupLogSpecialState(s.vaultDir)
    await s.close()
  }
})
