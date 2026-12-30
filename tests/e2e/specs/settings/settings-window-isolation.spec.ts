import fs from "node:fs"
import path from "node:path"
import type { ConsoleMessage, Page, WebError } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { type LaunchOptions, launchObsidian } from "../../obsidian/launch"
import { PLUGIN_ID } from "../../obsidian/paths"

type Edition = "baseline" | "merged" | "legacy"
type Phase = "before_open" | "while_open" | "while_closing" | "after_return" | "teardown"
type ObserverMode = "with-observer" | "without-observer"

interface RedactedErrorEvent {
  seq: number
  atMs: number
  windowRole: "main" | "popout" | "unknown"
  winId: number | null
  docGeneration: number | null
  phase: Phase
  cycle: number
  kind: "console.error" | "pageerror" | "crash"
  message: string
  stack: string
  topOrigin: string
}

interface JudgeHelper {
  OPEN_CLOSE_CYCLES: number
  launchesPerCondition: Record<Edition, number>
  redactDiagnosticText: (
    raw: string,
    options?: {
      vaultPaths?: string[]
      homePaths?: string[]
      workPaths?: string[]
      redactLongHex?: boolean
    },
  ) => string
  extractTopOrigin: (
    redactedStack: string,
    redactedLocation?: { url?: string; lineNumber?: number; columnNumber?: number },
  ) => string
}

// eslint-disable-next-line @typescript-eslint/no-require-imports -- shared CJS redactor & verdict module
const judge = require(
  process.env.TC554_JUDGE_PATH ||
    path.resolve(__dirname, "../../../../.github/tc554-settings-window-judge.cjs"),
) as JudgeHelper

const EDITION = ((process.env.TC554_SETTINGS_EDITION || "merged").trim() as Edition)
const { OPEN_CLOSE_CYCLES } = judge
const LAUNCHES_PER_CONDITION = judge.launchesPerCondition[EDITION]
const DATA_FILE = `.obsidian/plugins/${PLUGIN_ID}/data.json`
const SAMPLE_PROJECT_NOTE = "---\nstatus: todo\n---\n"

type ExtendedLaunchOptions = LaunchOptions & {
  beforeRestore?: (vaultDir: string) => void
}

interface ProofWindow {
  proof?: {
    events: Array<{
      event: string
      ms: number
      n?: number
      saved?: boolean | null
      name?: string
      target?: string
      trusted?: boolean
      leaving?: boolean
      names?: Record<string, string>
      minutes?: number
    }>
    prior: { doc: number; events: Array<Record<string, unknown>> } | null
    doc: number
    waiting: Record<string, () => void>
    capabilities?: {
      beginStartupFolderCheck?: boolean
      chooseFolderName?: boolean
      resolveGroupFolderPath?: boolean
    }
    plugin?: {
      settings: Record<string, unknown>
      loadData(): Promise<Record<string, unknown>>
    }
    pm?: {
      leaving?: boolean
      startupCheck?: { deferred?: unknown }
      getProjectFolderPath?: () => string | null
      resolveGroupFolderPath?: (kind: string) => Promise<string | null>
    }
    answer?: Promise<string | null>
  }
}

function emitRecord(record: Record<string, unknown>): void {
  const out = process.env.TC554_SETTINGS_RECORDS?.trim()
  if (!out) return
  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.appendFileSync(out, `${JSON.stringify(record)}\n`)
}

function observerSourcePath(): string {
  return (
    process.env.TC554_OBSERVER_SOURCE?.trim() ||
    path.resolve(__dirname, "../../../../.github/tc554-settings-observer.cjs")
  )
}

function attachContextErrorMonitor(
  mainPage: Page,
  redactPaths: { vaultDir: string; homeDir: string; workDir: string },
) {
  const ctx = mainPage.context()
  const pages = new Map<Page, { role: "main" | "popout"; winId: number; docGeneration: number }>()
  const errors: RedactedErrorEvent[] = []
  const unsubs: Array<() => void> = []
  const originMs = performance.now()
  let phase: Phase = "before_open"
  let cycle = 0

  const redact = (raw: string) =>
    judge.redactDiagnosticText(raw, {
      vaultPaths: [redactPaths.vaultDir],
      homePaths: [redactPaths.homeDir],
      workPaths: [redactPaths.workDir],
      redactLongHex: true,
    })

  const listen = <T>(
    target: { on(ev: string, fn: (arg: T) => void): void; off(ev: string, fn: (arg: T) => void): void },
    ev: string,
    fn: (arg: T) => void,
  ) => {
    target.on(ev, fn)
    unsubs.push(() => target.off(ev, fn))
  }

  const registerPage = (p: Page) => {
    if (pages.has(p)) return
    const info: { role: "main" | "popout"; winId: number; docGeneration: number } = {
      role: p === mainPage ? "main" : "popout",
      winId: pages.size,
      docGeneration: 1,
    }
    pages.set(p, info)
    listen(p as unknown as { on(ev: string, fn: (arg: unknown) => void): void; off(ev: string, fn: (arg: unknown) => void): void }, "framenavigated", (frame) => {
      if (frame === p.mainFrame()) {
        info.docGeneration += 1
      }
    })
    listen(p as unknown as { on(ev: string, fn: (arg: unknown) => void): void; off(ev: string, fn: (arg: unknown) => void): void }, "crash", () => {
      errors.push({
        seq: errors.length,
        atMs: Math.round((performance.now() - originMs) * 10) / 10,
        windowRole: info.role,
        winId: info.winId,
        docGeneration: info.docGeneration,
        phase,
        cycle,
        kind: "crash",
        message: "Renderer page crashed",
        stack: "",
        topOrigin: "unknown",
      })
    })
  }

  registerPage(mainPage)
  listen(ctx as unknown as { on(ev: string, fn: (arg: Page) => void): void; off(ev: string, fn: (arg: Page) => void): void }, "page", registerPage)

  listen(ctx as unknown as { on(ev: string, fn: (arg: WebError) => void): void; off(ev: string, fn: (arg: WebError) => void): void }, "weberror", (webErr) => {
    const p = webErr.page()
    if (p) registerPage(p)
    const info = p ? pages.get(p) : undefined
    const err = webErr.error()
    const msg = redact(err?.message || String(err ?? "pageerror"))
    const stk = redact(err?.stack || "")
    const topOrigin = judge.extractTopOrigin(stk)
    errors.push({
      seq: errors.length,
      atMs: Math.round((performance.now() - originMs) * 10) / 10,
      windowRole: info?.role ?? "unknown",
      winId: info?.winId ?? null,
      docGeneration: info?.docGeneration ?? null,
      phase,
      cycle,
      kind: "pageerror",
      message: msg,
      stack: stk,
      topOrigin,
    })
  })

  listen(ctx as unknown as { on(ev: string, fn: (arg: ConsoleMessage) => void): void; off(ev: string, fn: (arg: ConsoleMessage) => void): void }, "console", (msg) => {
    if (msg.type() !== "error") return
    const p = msg.page()
    if (p) registerPage(p)
    const info = p ? pages.get(p) : undefined
    const loc = msg.location()
    const redactedText = redact(msg.text())
    const redactedUrl = loc?.url ? redact(loc.url) : ""
    const topOrigin = judge.extractTopOrigin("", {
      url: redactedUrl,
      lineNumber: loc?.lineNumber,
      columnNumber: loc?.columnNumber,
    })
    errors.push({
      seq: errors.length,
      atMs: Math.round((performance.now() - originMs) * 10) / 10,
      windowRole: info?.role ?? "unknown",
      winId: info?.winId ?? null,
      docGeneration: info?.docGeneration ?? null,
      phase,
      cycle,
      kind: "console.error",
      message: redactedText,
      stack: topOrigin !== "unknown" ? `at ${topOrigin}` : "",
      topOrigin,
    })
  })

  return {
    setPhase(nextPhase: Phase, nextCycle?: number) {
      phase = nextPhase
      if (typeof nextCycle === "number") cycle = nextCycle
    },
    errorCount() {
      return errors.length
    },
    snapshotErrors(): RedactedErrorEvent[] {
      return [...errors]
    },
    detach() {
      for (const off of unsubs.splice(0)) off()
    },
  }
}

function writeVaultFile(vault: string, relFile: string, content: string): void {
  const dest = path.join(vault, relFile)
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.writeFileSync(dest, content)
}

function installObserverPlugin(vault: string, scenarioName: string): void {
  writeVaultFile(
    vault,
    ".obsidian/plugins/tc-observer/manifest.json",
    JSON.stringify({
      id: "tc-observer",
      name: "TC Observer",
      author: "Test",
      description: "Disposable",
      minAppVersion: "1.0.0",
      version: "1.0.0",
    }),
  )
  writeVaultFile(
    vault,
    ".obsidian/plugins/tc-observer/main.js",
    fs.readFileSync(observerSourcePath(), "utf8").replace("SCENARIO", scenarioName),
  )
}

async function openAndCloseSettingsPopoutOnce(
  mainPage: Page,
  monitor: ReturnType<typeof attachContextErrorMonitor>,
  cycleIndex: number,
  whileOpenAction?: (preferencesPage: Page) => Promise<void>,
): Promise<{ distinctPopout: boolean; closedCleanly: boolean; delta: number }> {
  const beforeCount = monitor.errorCount()
  monitor.setPhase("while_open", cycleIndex)

  const popupPromise = mainPage.context().waitForEvent("page", { timeout: 5_000 }).catch(() => null)
  await mainPage.evaluate((id) => {
    window.app.setting.open()
    window.app.setting.openTabById(id)
  }, PLUGIN_ID)

  const preferences = await popupPromise
  const distinctPopout = Boolean(preferences && preferences !== mainPage)
  if (!preferences || !distinctPopout) {
    throw new Error(`Settings did not open in a distinct popout window on cycle ${cycleIndex}`)
  }
  await preferences.waitForLoadState()

  await mainPage.waitForFunction((id) => {
    const tab = window.app.setting.activeTab as
      | { id?: string; containerEl?: HTMLElement }
      | undefined
    return (
      tab?.id === id &&
      Boolean(tab.containerEl?.isConnected) &&
      (tab.containerEl?.querySelectorAll(".setting-item").length ?? 0) > 0
    )
  }, PLUGIN_ID)

  if (whileOpenAction) {
    await whileOpenAction(preferences)
  }

  monitor.setPhase("while_closing", cycleIndex)
  await mainPage.evaluate(() => window.app.setting.close())
  await expect.poll(() => preferences.isClosed(), { timeout: 10_000 }).toBe(true)

  monitor.setPhase("after_return", cycleIndex)
  const closedCleanly = preferences.isClosed()
  const afterCount = monitor.errorCount()
  return {
    distinctPopout,
    closedCleanly,
    delta: afterCount - beforeCount,
  }
}

test.describe(`Settings popout window error isolation (${EDITION})`, () => {
  // Scenario A: Settings popout open/close x5 per launch, both with and without observer, on all 3 editions.
  for (const observerMode of ["with-observer", "without-observer"] as const satisfies readonly ObserverMode[]) {
    for (let runIndex = 1; runIndex <= LAUNCHES_PER_CONDITION; runIndex += 1) {
      test(`Scenario A [${EDITION}] (${observerMode}, launch ${runIndex} of ${LAUNCHES_PER_CONDITION}): ${OPEN_CLOSE_CYCLES} settings popout open/close cycles`, async ({
        home,
      }, testInfo) => {
        test.setTimeout(120_000)
        const exe = process.env.TASKCHUTE_E2E_OBSIDIAN
        if (!home || !exe) throw new Error("Isolated home and Obsidian executable are required")

        const workDir = testInfo.outputPath("vault-run")
        const withObserver = observerMode === "with-observer"
        const options: ExtendedLaunchOptions = {
          workDir,
          home,
          obsidianExecutable: exe,
          language: "en",
          ldLibraryPath: process.env.TASKCHUTE_E2E_LD_LIBRARY_PATH ?? "",
          appAsar: process.env.TASKCHUTE_E2E_APP_ASAR ?? "",
          seedVault: {
            [DATA_FILE]: JSON.stringify({
              locationMode: "specifiedFolder",
              specifiedFolder: "Preparation",
            }),
          },
          beforeRestore(vault: string) {
            const seed = JSON.parse(fs.readFileSync(path.join(vault, DATA_FILE), "utf8")) as Record<string, unknown>
            writeVaultFile(
              vault,
              DATA_FILE,
              JSON.stringify({
                ...seed,
                folderNames: { task: "Tasks", log: "Logs", review: "Reviews" },
                locationMode: "vaultRoot",
                specifiedFolder: "",
                projectsFolder: "",
                projectTitlePrefix: "",
                projectBoardView: "board",
                defaultReminderMinutes: 37,
              }),
            )
            writeVaultFile(vault, "TaskChute/Tasks/Sample.md", "# Sample\n")
            writeVaultFile(vault, "TaskChute/Project/Course.md", SAMPLE_PROJECT_NOTE)
            writeVaultFile(vault, "TaskChute/Projects/Other.md", SAMPLE_PROJECT_NOTE)
            writeVaultFile(vault, "TaskChute/Logs/sample.txt", "sample")
            writeVaultFile(vault, "TaskChute/Reviews/sample.txt", "sample")
            if (withObserver) {
              installObserverPlugin(vault, "choice")
              writeVaultFile(vault, ".obsidian/community-plugins.json", JSON.stringify(["tc-observer", PLUGIN_ID]))
            } else {
              writeVaultFile(vault, ".obsidian/community-plugins.json", JSON.stringify([PLUGIN_ID]))
            }
          },
        }

        const session = await launchObsidian(options)
        let monitor: ReturnType<typeof attachContextErrorMonitor> | undefined
        let popoutOpenedAndClosedOk = false
        let flowAssertionsOk = false
        let preCancelStatus = "not-run"
        let postChoiceStatus = "not-run"
        let failureDetail: string | null = null
        const cycleDeltas: Array<{ cycle: number; delta: number }> = []

        const readDiskData = () =>
          JSON.parse(fs.readFileSync(path.join(session.vaultDir, DATA_FILE), "utf8")) as {
            folderNames?: Record<string, string>
            defaultReminderMinutes?: number
            projectBoardView?: string
          }

        try {
          await session.reopen()
          const page = session.page
          monitor = attachContextErrorMonitor(page, {
            vaultDir: session.vaultDir,
            homeDir: home,
            workDir,
          })

          const initialDocOrigin = await page.evaluate(() => performance.timeOrigin)
          const version = await page.evaluate(() =>
            (window as unknown as { require(m: "electron"): { ipcRenderer: { sendSync(ch: string): string } } })
              .require("electron")
              .ipcRenderer.sendSync("version"),
          )
          expect(version).toBe("1.13.7")

          // Wait for startup folder check to settle without calling any mutating getter on baseline.
          if (withObserver) {
            await page.waitForFunction(() =>
              Boolean((window as unknown as ProofWindow).proof?.events.some((e) => e.event === "finish")),
            )
          } else {
            await page.waitForFunction((id) => {
              const plugin = window.app.plugins.plugins[id] as
                | {
                    pathManager?: {
                      peekGroupFolderPath?: (kind: string) => string | null
                      hasConflictingFolders?: (kind: string) => boolean
                    }
                  }
                | undefined
              const pm = plugin?.pathManager
              if (!pm) return false
              if (typeof pm.peekGroupFolderPath !== "function") return window.app.workspace.layoutReady
              return (
                pm.peekGroupFolderPath("task") === "TaskChute/Tasks" &&
                pm.peekGroupFolderPath("log") === "TaskChute/Logs" &&
                pm.peekGroupFolderPath("review") === "TaskChute/Reviews" &&
                Boolean(pm.hasConflictingFolders?.("project"))
              )
            }, PLUGIN_ID)
          }

          const hasResolveChoiceApi = await page.evaluate((id) => {
            const plugin = window.app.plugins.plugins[id] as
              | { pathManager?: { resolveGroupFolderPath?: unknown } }
              | undefined
            return typeof plugin?.pathManager?.resolveGroupFolderPath === "function"
          }, PLUGIN_ID)

          // 1. Pre-settings folder choice cancel (skipped and recorded as "無い" on baseline 544e72b6).
          if (!hasResolveChoiceApi) {
            preCancelStatus = "無い"
          } else {
            expect(readDiskData().folderNames?.project).toBeUndefined()
            await page.evaluate((id) => {
              const plugin = window.app.plugins.plugins[id] as {
                pathManager: { resolveGroupFolderPath(kind: string): Promise<string | null> }
              }
              ;(window as unknown as { __tcChoiceAnswer?: Promise<string | null> }).__tcChoiceAnswer =
                plugin.pathManager.resolveGroupFolderPath("project")
            }, PLUGIN_ID)
            await expect(page.locator('[data-folder-choice="Project"]')).toBeVisible()
            await page.locator(".modal-container button.mod-cancel").click()
            const cancelAnswer = await page.evaluate(
              () => (window as unknown as { __tcChoiceAnswer?: Promise<string | null> }).__tcChoiceAnswer ?? null,
            )
            expect(cancelAnswer).toBeNull()
            expect(readDiskData().folderNames?.project).toBeUndefined()
            if (withObserver) {
              const savedOnCancel = await page.evaluate(
                () => Boolean((window as unknown as ProofWindow).proof?.events.some((e) => e.event === "saveData")),
              )
              expect(savedOnCancel).toBe(false)
            }
            preCancelStatus = "ok"
          }

          // 2. Repeat settings popout open -> render check -> API close -> closed check 5 times.
          for (let cycle = 1; cycle <= OPEN_CLOSE_CYCLES; cycle += 1) {
            const res = await openAndCloseSettingsPopoutOnce(page, monitor, cycle)
            expect(res.distinctPopout).toBe(true)
            expect(res.closedCleanly).toBe(true)
            cycleDeltas.push({ cycle, delta: res.delta })

            const docCheck = await page.evaluate((id) => {
              const plugin = window.app.plugins.plugins[id] as
                | { pathManager?: { leaving?: boolean } }
                | undefined
              return {
                docOrigin: performance.timeOrigin,
                leaving: Boolean(plugin?.pathManager?.leaving),
              }
            }, PLUGIN_ID)
            expect(docCheck.docOrigin).toBe(initialDocOrigin)
            expect(docCheck.leaving).toBe(false)
          }
          popoutOpenedAndClosedOk = true

          // 3. Post-settings Project choice + Project board check (skipped as "無い" on baseline).
          if (!hasResolveChoiceApi) {
            postChoiceStatus = "無い"
            const reread = await page.evaluate(async (id) => {
              const plugin = window.app.plugins.plugins[id] as {
                loadData(): Promise<{ folderNames?: Record<string, string>; defaultReminderMinutes?: number }>
              }
              return plugin.loadData()
            }, PLUGIN_ID)
            const disk = readDiskData()
            expect(disk.defaultReminderMinutes).toBe(37)
            expect(reread.defaultReminderMinutes).toBe(37)
          } else {
            await page.evaluate((id) => {
              const plugin = window.app.plugins.plugins[id] as {
                pathManager: { resolveGroupFolderPath(kind: string): Promise<string | null> }
              }
              ;(window as unknown as { __tcChoiceAnswer?: Promise<string | null> }).__tcChoiceAnswer =
                plugin.pathManager.resolveGroupFolderPath("project")
            }, PLUGIN_ID)
            await expect(page.locator('[data-folder-choice="Project"]')).toBeVisible()
            await page.locator('[data-folder-choice="Project"]').click()
            const chosenAnswer = await page.evaluate(
              () => (window as unknown as { __tcChoiceAnswer?: Promise<string | null> }).__tcChoiceAnswer ?? null,
            )
            expect(chosenAnswer).toBe("TaskChute/Project")
            expect(readDiskData().folderNames?.project).toBe("Project")

            await page.evaluate(async () => {
              const ws = window.app.workspace as unknown as {
                getLeaf(kind: "tab"): { setViewState(st: { type: string; active: boolean }): Promise<void> }
              }
              await ws.getLeaf("tab").setViewState({ type: "taskchute-project-board", active: true })
            })
            await expect(page.locator(".project-board-card__title")).toHaveText(["Course"])
            expect(fs.readFileSync(path.join(session.vaultDir, "TaskChute/Projects/Other.md"), "utf8")).toBe(
              SAMPLE_PROJECT_NOTE,
            )
            expect(fs.readFileSync(path.join(session.vaultDir, "TaskChute/Project/Course.md"), "utf8")).toBe(
              SAMPLE_PROJECT_NOTE,
            )

            const reread = await page.evaluate(async (id) => {
              const plugin = window.app.plugins.plugins[id] as {
                loadData(): Promise<{ folderNames?: Record<string, string>; defaultReminderMinutes?: number }>
              }
              return plugin.loadData()
            }, PLUGIN_ID)
            const disk = readDiskData()
            expect(disk.folderNames).toEqual({
              task: "Tasks",
              log: "Logs",
              review: "Reviews",
              project: "Project",
            })
            expect(disk.defaultReminderMinutes).toBe(37)
            expect(reread.folderNames).toEqual(disk.folderNames)
            expect(reread.defaultReminderMinutes).toBe(37)
            postChoiceStatus = "ok"
          }

          // Passive 500ms tail in `after_return` before teardown so late errors are captured in `after_return`.
          await page.waitForTimeout(500)
          flowAssertionsOk = true
        } catch (err) {
          failureDetail = judge.redactDiagnosticText(err instanceof Error ? err.message : String(err), {
            vaultPaths: [session.vaultDir],
            homePaths: [home],
            workPaths: [workDir],
          })
          throw err
        } finally {
          monitor?.setPhase("teardown")
          const capturedErrors = monitor?.snapshotErrors() ?? []
          emitRecord({
            scenario: "A",
            edition: EDITION,
            observerMode,
            runIndex,
            popoutOpenedAndClosedOk,
            flowAssertionsOk,
            preCancelStatus,
            postChoiceStatus,
            cycleDeltas,
            errors: capturedErrors,
            failureDetail,
          })
          monitor?.detach()
          await session.close()
        }
      })
    }
  }

  // Scenario B: Manual settings save via real UI input in the settings popout window (baseline & merged).
  if (EDITION === "baseline" || EDITION === "merged") {
    test(`Scenario B [${EDITION}]: changing defaultReminderMinutes from 37 to 45 via settings popout UI input`, async ({
      home,
    }, testInfo) => {
      test.setTimeout(120_000)
      const exe = process.env.TASKCHUTE_E2E_OBSIDIAN
      if (!home || !exe) throw new Error("Isolated home and Obsidian executable are required")

      const workDir = testInfo.outputPath("vault-run-b")
      const untouchedExpected = {
        folderNames: { task: "Tasks", log: "Logs", review: "Reviews" },
        locationMode: "vaultRoot",
        specifiedFolder: "",
        projectsFolder: "",
        projectTitlePrefix: "PRJ-",
        projectBoardView: "board",
      }

      const options: ExtendedLaunchOptions = {
        workDir,
        home,
        obsidianExecutable: exe,
        language: "en",
        ldLibraryPath: process.env.TASKCHUTE_E2E_LD_LIBRARY_PATH ?? "",
        appAsar: process.env.TASKCHUTE_E2E_APP_ASAR ?? "",
        seedVault: {
          [DATA_FILE]: JSON.stringify({
            locationMode: "specifiedFolder",
            specifiedFolder: "Preparation",
          }),
        },
        beforeRestore(vault: string) {
          const seed = JSON.parse(fs.readFileSync(path.join(vault, DATA_FILE), "utf8")) as Record<string, unknown>
          writeVaultFile(
            vault,
            DATA_FILE,
            JSON.stringify({
              ...seed,
              ...untouchedExpected,
              defaultReminderMinutes: 37,
            }),
          )
          writeVaultFile(vault, "TaskChute/Tasks/Sample.md", "# Sample\n")
          writeVaultFile(vault, "TaskChute/Logs/sample.txt", "sample")
          writeVaultFile(vault, "TaskChute/Reviews/sample.txt", "sample")
          installObserverPlugin(vault, "manual-settings")
          writeVaultFile(vault, ".obsidian/community-plugins.json", JSON.stringify(["tc-observer", PLUGIN_ID]))
        },
      }

      const session = await launchObsidian(options)
      let monitor: ReturnType<typeof attachContextErrorMonitor> | undefined
      let popoutOpenedAndClosedOk = false
      let untouchedPreserved = false
      let ok = false
      let saveDataDuringEdit = 0
      let saveDataAfterClose = 0
      let saveDataMinutesSequence: number[] = []
      let openLoadDataMinutes: number | null = null
      let openDiskMinutes: number | null = null
      let closedLoadDataMinutes: number | null = null
      let closedDiskMinutes: number | null = null
      let delayedLoadDataMinutes: number | null = null
      let delayedDiskMinutes: number | null = null
      let reopenedLoadDataMinutes: number | null = null
      let reopenedDiskMinutes: number | null = null
      const capturedErrors: RedactedErrorEvent[] = []
      let failureDetail: string | null = null

      const readDisk = () =>
        JSON.parse(fs.readFileSync(path.join(session.vaultDir, DATA_FILE), "utf8")) as Record<string, unknown>

      const matchesUntouched = (obj: Record<string, unknown>): boolean =>
        JSON.stringify({
          folderNames: obj.folderNames,
          locationMode: obj.locationMode,
          specifiedFolder: obj.specifiedFolder,
          projectsFolder: obj.projectsFolder,
          projectTitlePrefix: obj.projectTitlePrefix,
          projectBoardView: obj.projectBoardView,
        }) === JSON.stringify(untouchedExpected)

      try {
        await session.reopen()
        const page = session.page
        monitor = attachContextErrorMonitor(page, {
          vaultDir: session.vaultDir,
          homeDir: home,
          workDir,
        })

        await page.waitForFunction(() =>
          Boolean((window as unknown as ProofWindow).proof?.events.some((e) => e.event === "finish")),
        )

        const saveCountBefore = await page.evaluate(
          () => ((window as unknown as ProofWindow).proof?.events ?? []).filter((e) => e.event === "saveData").length,
        )

        let countAfterUiEdit = saveCountBefore
        const res = await openAndCloseSettingsPopoutOnce(page, monitor, 1, async (preferences) => {
          const advRow = preferences
            .locator(".setting-item")
            .filter({ has: preferences.locator(".setting-item-name", { hasText: /^Advanced settings$/ }) })
            .first()
          await expect(advRow).toBeVisible()
          await advRow.click()

          const reminderRow = preferences
            .locator(".setting-item")
            .filter({
              has: preferences.locator(".setting-item-name", { hasText: "Default reminder time (minutes)" }),
            })
            .first()
          await expect(reminderRow).toBeVisible()
          const input = reminderRow.locator("input").first()
          await expect(input).toBeVisible()
          await expect(input).toHaveValue("37")

          await input.click()
          await input.selectText()
          await preferences.keyboard.type("45", { delay: 30 })
          await input.press("Tab")

          await expect
            .poll(() => readDisk().defaultReminderMinutes, { timeout: 10_000 })
            .toBe(45)

          // Wait until all saveData calls started so far have recorded `done`.
          await page.waitForFunction(() => {
            const evs = (window as unknown as ProofWindow).proof?.events ?? []
            const starts = evs.filter((e) => e.event === "saveData").length
            const dones = evs.filter((e) => e.event === "done").length
            return starts > 0 && starts === dones
          })

          const openSnap = await page.evaluate(
            async ([id, startIdx]) => {
              const evs = ((window as unknown as ProofWindow).proof?.events ?? []).filter((e) => e.event === "saveData")
              const editEvs = evs.slice(startIdx)
              const plugin = window.app.plugins.plugins[id] as {
                loadData(): Promise<Record<string, unknown>>
              }
              const loaded = await plugin.loadData()
              return {
                totalSaves: evs.length,
                duringEdit: editEvs.length,
                seq: editEvs.map((e) => Number(e.minutes)),
                loaded,
              }
            },
            [PLUGIN_ID, saveCountBefore] as const,
          )

          countAfterUiEdit = openSnap.totalSaves
          saveDataDuringEdit = openSnap.duringEdit
          saveDataMinutesSequence = openSnap.seq
          const diskWhileOpen = readDisk()
          openLoadDataMinutes = Number(openSnap.loaded.defaultReminderMinutes)
          openDiskMinutes = Number(diskWhileOpen.defaultReminderMinutes)

          expect(saveDataDuringEdit).toBeGreaterThanOrEqual(1)
          expect(openLoadDataMinutes).toBe(45)
          expect(openDiskMinutes).toBe(45)
          expect(matchesUntouched(openSnap.loaded)).toBe(true)
          expect(matchesUntouched(diskWhileOpen)).toBe(true)
        })

        expect(res.distinctPopout).toBe(true)
        expect(res.closedCleanly).toBe(true)
        popoutOpenedAndClosedOk = true

        // Re-read after the settings popout window has closed.
        const closedSnap = await page.evaluate(
          async ([id, afterEditCount]) => {
            const evs = ((window as unknown as ProofWindow).proof?.events ?? []).filter((e) => e.event === "saveData")
            const plugin = window.app.plugins.plugins[id] as {
              settings: Record<string, unknown>
              loadData(): Promise<Record<string, unknown>>
            }
            const loaded = await plugin.loadData()
            return {
              afterCloseSaves: evs.length - afterEditCount,
              loaded,
              live: plugin.settings,
            }
          },
          [PLUGIN_ID, countAfterUiEdit] as const,
        )

        const diskAfterClose = readDisk()
        saveDataAfterClose = closedSnap.afterCloseSaves
        closedLoadDataMinutes = Number(closedSnap.loaded.defaultReminderMinutes)
        closedDiskMinutes = Number(diskAfterClose.defaultReminderMinutes)

        expect(closedLoadDataMinutes).toBe(45)
        expect(closedDiskMinutes).toBe(45)
        expect(Number(closedSnap.live.defaultReminderMinutes)).toBe(45)
        untouchedPreserved =
          matchesUntouched(closedSnap.loaded) &&
          matchesUntouched(diskAfterClose) &&
          matchesUntouched(closedSnap.live)
        expect(untouchedPreserved).toBe(true)

        const readPersisted = async () => {
          const loaded = await session.page.evaluate(async (id) => {
            const plugin = window.app.plugins.plugins[id] as { loadData(): Promise<Record<string, unknown>> }
            return plugin.loadData()
          }, PLUGIN_ID)
          const disk = readDisk()
          untouchedPreserved = untouchedPreserved && matchesUntouched(loaded) && matchesUntouched(disk)
          return { loaded: Number(loaded.defaultReminderMinutes), disk: Number(disk.defaultReminderMinutes) }
        }

        await page.waitForTimeout(500)
        const delayed = await readPersisted()
        delayedLoadDataMinutes = delayed.loaded
        delayedDiskMinutes = delayed.disk
        expect(delayed).toEqual({ loaded: 45, disk: 45 })
        expect(untouchedPreserved).toBe(true)

        capturedErrors.push(...monitor.snapshotErrors())
        monitor.detach()
        monitor = undefined
        // The launcher invokes beforeRestore on every reopen. Never reseed the saved settings.
        delete options.beforeRestore
        await session.reopen()
        monitor = attachContextErrorMonitor(session.page, { vaultDir: session.vaultDir, homeDir: home, workDir })
        await session.page.waitForFunction(() =>
          Boolean((window as unknown as ProofWindow).proof?.events.some((e) => e.event === "finish")),
        )
        const reopened = await readPersisted()
        reopenedLoadDataMinutes = reopened.loaded
        reopenedDiskMinutes = reopened.disk
        expect(reopened).toEqual({ loaded: 45, disk: 45 })
        expect(untouchedPreserved).toBe(true)
        ok = true
      } catch (err) {
        failureDetail = judge.redactDiagnosticText(err instanceof Error ? err.message : String(err), {
          vaultPaths: [session.vaultDir],
          homePaths: [home],
          workPaths: [workDir],
        })
        throw err
      } finally {
        monitor?.setPhase("teardown")
        emitRecord({
          scenario: "B",
          edition: EDITION,
          ok,
          popoutOpenedAndClosedOk,
          untouchedPreserved,
          saveDataDuringEdit,
          saveDataMinutesSequence,
          openLoadDataMinutes,
          openDiskMinutes,
          saveDataAfterClose,
          closedLoadDataMinutes,
          closedDiskMinutes,
          delayedLoadDataMinutes,
          delayedDiskMinutes,
          reopenedLoadDataMinutes,
          reopenedDiskMinutes,
          errors: [...capturedErrors, ...(monitor?.snapshotErrors() ?? [])],
          failureDetail,
        })
        monitor?.detach()
        await session.close()
      }
    })
  }

  // Scenario C: No auto-save after beforeunload (`reload`), and completion in the next document (merged only).
  if (EDITION === "merged") {
    test("Scenario C [merged]: suppresses automatic folder-name saves after beforeunload and completes them in the next document", async ({
      home,
    }, testInfo) => {
      test.setTimeout(120_000)
      const exe = process.env.TASKCHUTE_E2E_OBSIDIAN
      if (!home || !exe) throw new Error("Isolated home and Obsidian executable are required")

      const workDir = testInfo.outputPath("vault-run-c")
      const options: ExtendedLaunchOptions = {
        workDir,
        home,
        obsidianExecutable: exe,
        language: "en",
        ldLibraryPath: process.env.TASKCHUTE_E2E_LD_LIBRARY_PATH ?? "",
        appAsar: process.env.TASKCHUTE_E2E_APP_ASAR ?? "",
        seedVault: {
          [DATA_FILE]: JSON.stringify({
            locationMode: "specifiedFolder",
            specifiedFolder: "Preparation",
          }),
        },
        beforeRestore(vault: string) {
          const seed = JSON.parse(fs.readFileSync(path.join(vault, DATA_FILE), "utf8")) as Record<string, unknown>
          // Exact old `stage1 reload` vault setup: `review` is unremembered, `Logs` is not yet created (`slow = true`).
          writeVaultFile(
            vault,
            DATA_FILE,
            JSON.stringify({
              ...seed,
              folderNames: { task: "Tasks", log: "Logs" },
              locationMode: "vaultRoot",
              specifiedFolder: "",
              projectsFolder: "",
              projectTitlePrefix: "",
              projectBoardView: "board",
              defaultReminderMinutes: 37,
            }),
          )
          writeVaultFile(vault, "TaskChute/Tasks/Sample.md", "# Sample\n")
          writeVaultFile(vault, "TaskChute/Project/Course.md", SAMPLE_PROJECT_NOTE)
          writeVaultFile(vault, "TaskChute/Reviews/sample.txt", "sample")
          installObserverPlugin(vault, "reload")
          writeVaultFile(vault, ".obsidian/community-plugins.json", JSON.stringify(["tc-observer", PLUGIN_ID]))
        },
      }

      const session = await launchObsidian(options)
      let monitor: ReturnType<typeof attachContextErrorMonitor> | undefined
      let noSaveAfterBeforeUnload = false
      let completedInNextDoc = false
      let saveDataInNextDoc = 0
      let ok = false
      let failureDetail: string | null = null

      try {
        await session.reopen()
        const page = session.page
        monitor = attachContextErrorMonitor(page, {
          vaultDir: session.vaultDir,
          homeDir: home,
          workDir,
        })

        await page.waitForFunction(() => {
          const p = (window as unknown as ProofWindow).proof
          return Boolean(p?.waiting.logs && p.waiting.save)
        })

        const held = await page.evaluate(() => {
          const p = (window as unknown as ProofWindow).proof!
          return {
            doc: p.doc,
            saveCalls: p.events.filter((e) => e.event === "saveData").length,
          }
        })
        expect(held.saveCalls).toBe(1)

        await page.evaluate(() => (window as unknown as ProofWindow).proof!.waiting.logs())
        await page.waitForFunction(() => {
          const p = (window as unknown as ProofWindow).proof
          return (
            Boolean(p?.events.some((e) => e.event === "joining")) &&
            Boolean(p?.pm?.startupCheck?.deferred)
          )
        })

        const joined = await page.evaluate(() => {
          const p = (window as unknown as ProofWindow).proof!
          return {
            saveCalls: p.events.filter((e) => e.event === "saveData").length,
            finished: p.events.some((e) => e.event === "finish"),
            liveNames: p.plugin?.settings.folderNames as Record<string, string> | undefined,
            deferred: Boolean(p.pm?.startupCheck?.deferred),
          }
        })
        expect(joined.saveCalls).toBe(1)
        expect(joined.finished).toBe(false)
        expect(joined.liveNames?.review).toBe("Reviews")
        expect(joined.deferred).toBe(true)

        await page.reload()
        await page.waitForFunction(() =>
          Boolean((window as unknown as ProofWindow).proof?.events.some((e) => e.event === "finish")),
        )

        const next = await page.evaluate(async () => {
          const p = (window as unknown as ProofWindow).proof!
          const reread = await p.plugin!.loadData()
          return {
            doc: p.doc,
            prior: p.prior,
            events: p.events,
            waitingKeys: Object.keys(p.waiting),
            liveNames: p.plugin?.settings.folderNames,
            liveMinutes: p.plugin?.settings.defaultReminderMinutes,
            rereadNames: reread.folderNames,
            rereadMinutes: reread.defaultReminderMinutes,
          }
        })

        expect(next.doc).not.toBe(held.doc)
        expect(next.prior?.doc).toBe(held.doc)
        const oldEvents = (next.prior?.events ?? []) as Array<{
          event?: string
          trusted?: boolean
          leaving?: boolean
        }>
        const boundary = oldEvents.findIndex(
          (e) => e.event === "beforeunload" && e.trusted === true && e.leaving === true,
        )
        expect(boundary).toBeGreaterThan(0)
        noSaveAfterBeforeUnload = !oldEvents
          .slice(boundary)
          .some((e) => e.event === "saveData" || e.event === "saveSettings")
        expect(noSaveAfterBeforeUnload).toBe(true)
        expect(oldEvents.some((e) => e.event === "unload" || e.event === "pagehide")).toBe(true)

        const disk = JSON.parse(fs.readFileSync(path.join(session.vaultDir, DATA_FILE), "utf8")) as {
          folderNames?: Record<string, string>
          defaultReminderMinutes?: number
        }
        const expectedNames = {
          task: "Tasks",
          log: "Logs",
          review: "Reviews",
          project: "Project",
        }
        expect(disk.folderNames).toEqual(expectedNames)
        expect(disk.defaultReminderMinutes).toBe(37)
        expect(next.rereadNames).toEqual(expectedNames)
        expect(next.rereadMinutes).toBe(37)
        expect(next.liveNames).toEqual(expectedNames)
        expect(next.liveMinutes).toBe(37)

        const only = (name: string) => next.events.filter((e) => e.event === name)
        expect(only("begin")).toHaveLength(1)
        expect(next.waitingKeys).toHaveLength(0)
        expect(only("finish").map((e) => e.saved)).toEqual([true])
        expect(only("saveData")).toHaveLength(1)
        expect(only("saveSettings")).toHaveLength(1)
        expect(only("done")).toHaveLength(1)
        expect(only("injectEIO")).toHaveLength(0)

        saveDataInNextDoc = only("saveData").length
        completedInNextDoc = true
        await page.waitForTimeout(500)
        ok = true
      } catch (err) {
        failureDetail = judge.redactDiagnosticText(err instanceof Error ? err.message : String(err), {
          vaultPaths: [session.vaultDir],
          homePaths: [home],
          workPaths: [workDir],
        })
        throw err
      } finally {
        monitor?.setPhase("teardown")
        emitRecord({
          scenario: "C",
          edition: EDITION,
          ok,
          noSaveAfterBeforeUnload,
          completedInNextDoc,
          saveDataInNextDoc,
          errors: monitor?.snapshotErrors() ?? [],
          failureDetail,
        })
        monitor?.detach()
        await session.close()
      }
    })
  }
})
