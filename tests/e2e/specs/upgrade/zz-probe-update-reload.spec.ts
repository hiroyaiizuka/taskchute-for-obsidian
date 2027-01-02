import fs from "node:fs"
import path from "node:path"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, activateProLicense, enableAiTasks, openTaskChute } from "../../helpers/aiTask"
import { botView, makeBot } from "../../helpers/bots"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"
import { THIS_MANAGER, installAndReload, releasedMainJs } from "../../helpers/pluginUpdate"
import { pluginArtifactsDir } from "../../obsidian/paths"

// Not to be merged. Once, a window did not reload after an update from beta.19
// (update-from-chat-release.spec.ts:193). This runs the same steps ten times and
// writes down which of these it was:
//   reloaded                  as it should
//   a: nothing to let go of   the old manager was gone when this build started
//   b: never asked            the old manager was there, and no reload was asked for
//   c: asked, did not happen  the page is alive and was not reloaded
//   d: window lost            the page crashed or closed
// The page writes to a file of its own, line by line, so what it did last is known
// when it is gone.

const RUNS = 10
const OLD = { version: "3.2.0-beta.19", manager: 14 }
/** As long as the spec that failed waited. */
const IN_TIME_MS = 30_000
/** Obsidian's saves are waited for up to 60 seconds before the reload. */
const AT_MOST_MS = 80_000

test.use({ isolatedHome: true })

interface Line {
  at: number
  from: "page" | "test"
  what: string
  data?: unknown
}

interface State {
  slot: { manager: unknown; isOld: boolean; disposed: boolean; sameApp: boolean; timer: boolean; generation: unknown; unloading: unknown } | null
  oldDisposed: boolean | null
  plugin: { manager: unknown; hasOld: boolean; active: unknown; deferred: unknown; hasSettings: boolean } | null
  notices: string[]
}

type ProbeWindow = Window & {
  __probe?: { log(what: string, data?: unknown): void; state(): State }
}

const chat = (page: Page): Locator => botView(page).locator(".ai-chat")
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

function within<T>(work: Promise<T>, ms: number): Promise<T | string> {
  return Promise.race([
    work.catch((error: unknown) => `failed: ${String(error).split("\n")[0]}`),
    sleep(ms).then(() => `no answer in ${ms} ms`),
  ])
}

/** Puts the spies into the page that still runs the old version. Returns the pid of its process. */
function watchInside(page: Page, file: string): Promise<number> {
  return page.evaluate(
    ([id, target]) => {
      type Manager = Record<string, unknown> & { isDisposed(): boolean }
      type Slot = { app: unknown; manager: Manager; releaseTimer: unknown; generation: unknown; rendererUnloading: unknown }
      type Save = { run?: () => unknown }
      const need = (window as unknown as { require: (name: string) => unknown }).require
      const files = need("fs") as { appendFileSync(file: string, text: string): void }
      const log = (what: string, data?: unknown): void => {
        files.appendFileSync(target, `${JSON.stringify({ at: Date.now(), from: "page", what, data })}\n`)
      }
      const slotNow = () => (window as unknown as Record<string, Slot | undefined>)["__taskchutePlusAiTaskRuntimeLeaseV1__"]
      const old = slotNow()?.manager
      const state = (): State => {
        const slot = slotNow()
        const plugin = window.app.plugins.plugins[id] as
          | { aiTaskManager?: Manager; aiTaskLifecycleActive?: unknown; reloadDeferred?: unknown; settings?: unknown }
          | undefined
        return {
          slot: slot
            ? {
                manager: slot.manager.runtimeApiVersion,
                isOld: slot.manager === old,
                disposed: slot.manager.isDisposed(),
                sameApp: slot.app === window.app,
                timer: slot.releaseTimer !== null,
                generation: slot.generation,
                unloading: slot.rendererUnloading,
              }
            : null,
          oldDisposed: old ? old.isDisposed() : null,
          plugin: plugin
            ? {
                manager: plugin.aiTaskManager?.runtimeApiVersion ?? null,
                hasOld: plugin.aiTaskManager !== undefined && plugin.aiTaskManager === old,
                active: plugin.aiTaskLifecycleActive,
                deferred: plugin.reloadDeferred,
                hasSettings: plugin.settings !== undefined,
              }
            : null,
          notices: Array.from(document.querySelectorAll(".notice"), (notice) => notice.textContent ?? ""),
        }
      }
      ;(window as ProbeWindow).__probe = { log, state }

      for (const name of ["dispose", "disposeAndWait", "prepareForRendererReload"]) {
        const original = old?.[name]
        if (!old || typeof original !== "function") continue
        old[name] = (...args: unknown[]): unknown => {
          log(`old manager: ${name}`)
          return Reflect.apply(original, old, args) as unknown
        }
      }

      const commands = window.app.commands
      const run = commands.executeCommandById.bind(commands)
      commands.executeCommandById = (command) => {
        if (command !== "app:reload") return run(command)
        log("reload asked", state())
        const result = run(command)
        log("reload command returned", result)
        return result
      }

      const stores = window.app as unknown as Record<string, { requestSaveConfig?: Save } | undefined>
      for (const name of ["plugins", "internalPlugins", "vault"]) {
        const save = stores[name]?.requestSaveConfig
        const original = save?.run
        if (!save || !original) {
          log(`save of ${name}: nothing to watch`)
          continue
        }
        save.run = () => {
          const result = Reflect.apply(original, save, [])
          if (result) {
            log(`save of ${name}: begun`)
            Promise.resolve(result).then(
              () => log(`save of ${name}: done`),
              (error: unknown) => log(`save of ${name}: failed`, String(error)),
            )
          }
          return result
        }
      }

      for (const name of ["beforeunload", "pagehide", "unload"]) window.addEventListener(name, () => log(`window: ${name}`))
      let last = ""
      window.setInterval(() => {
        const now = JSON.stringify(state())
        if (now === last) return
        last = now
        log("state", JSON.parse(now))
      }, 50)
      return (need("process") as { pid: number }).pid
    },
    [PLUGIN_ID, file] as const,
  )
}

/** installAndReload of helpers/pluginUpdate.ts, with a line before and after each step. */
async function update(page: Page, vaultDir: string): Promise<void> {
  fs.copyFileSync(path.join(pluginArtifactsDir(), "main.js"), path.join(vaultDir, ".obsidian", "plugins", PLUGIN_ID, "main.js"))
  await page.evaluate(async (id) => {
    const probe = (window as ProbeWindow).__probe!
    const plugins = window.app.plugins as unknown as {
      disablePlugin(id: string): Promise<void>
      enablePlugin(id: string): Promise<void>
    }
    probe.log("before the stop", probe.state())
    await plugins.disablePlugin(id)
    probe.log("after the stop", probe.state())
    const starting = plugins.enablePlugin(id)
    probe.log("start called", probe.state())
    await starting
    probe.log("after the start", probe.state())
  }, PLUGIN_ID)
  await page.waitForFunction((id) => Boolean(window.app.plugins.plugins[id]), PLUGIN_ID)
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function crashDumps(dir: string): string[] {
  return fs.readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".dmp"))
}

function managerNumber(page: Page): Promise<number | undefined> {
  return page.evaluate((id) => {
    const plugin = window.app.plugins.plugins[id] as { aiTaskManager?: { runtimeApiVersion?: number } }
    return plugin.aiTaskManager?.runtimeApiVersion
  }, PLUGIN_ID)
}

for (let run = 1; run <= RUNS; run += 1) {
  test(`update from ${OLD.version} with a Home chat, run ${run}`, async ({ obsidian, home }, testInfo) => {
    test.setTimeout(240_000)
    const { page, vaultDir } = obsidian
    const file = testInfo.outputPath("page.jsonl")
    fs.writeFileSync(file, "")
    const seen: Line[] = []
    const note = (what: string, data?: unknown): void => {
      seen.push({ at: Date.now(), from: "test", what, data })
    }

    // The same steps as the test that failed.
    const agent = writeFakeAgent(home!, { readable: true, turns: [[reply("The build has started")]] })
    await installAndReload(page, vaultDir, await releasedMainJs(OLD.version))
    await enableAiTasks(page, agent.cli)
    expect(await managerNumber(page)).toBe(OLD.manager)
    await makeBot(page)
    await page.evaluate(async (id) => {
      const plugin = window.app.plugins.plugins[id] as { bots: { runner: { stopHere(): Promise<void> } } }
      await plugin.bots.runner.stopHere()
    }, PLUGIN_ID)
    await page.setViewportSize({ width: 1920, height: 900 })
    await chat(page).locator(".ai-chat__tab.is-home").getByRole("tab").click()
    const input = chat(page).locator("textarea.ai-chat__input")
    await input.fill("How are things?")
    await input.press("Enter")
    await expect(chat(page).locator(".ai-chat__reply")).toHaveText("The build has started", { timeout: 20_000 })
    await expect(chat(page).locator(".ai-chat__working")).toHaveCount(0)

    // What happens to the window, seen from outside it.
    let reloads = 0
    let isLost = false
    page.on("domcontentloaded", () => {
      reloads += 1
      note("domcontentloaded")
    })
    page.on("crash", () => {
      isLost = true
      note("page: crash")
    })
    page.on("close", () => {
      isLost = true
      note("page: close")
    })
    page.on("console", (message) => note("console", `[${message.type()}] ${message.text().slice(0, 200)}`))
    page.context().on("page", (opened) => note("another page", opened.url()))
    const browser = page.context().browser()!
    browser.on("disconnected", () => note("Obsidian: disconnected"))
    const cdp = await browser.newBrowserCDPSession()
    cdp.on("Target.targetCrashed", (event) => note("target crashed", event))
    cdp.on("Target.targetDestroyed", (event) => note("target destroyed", event))
    cdp.on("Target.targetCreated", ({ targetInfo }) => note("target created", { id: targetInfo.targetId, type: targetInfo.type, url: targetInfo.url }))
    await within(cdp.send("Target.setDiscoverTargets", { discover: true }), 5_000)
    const processes = () => within(cdp.send("SystemInfo.getProcessInfo").then(({ processInfo }) => processInfo.map(({ type, id }) => `${type} ${id}`)), 5_000)
    const pid = await watchInside(page, file)
    note("processes before", { page: pid, all: await processes() })

    const begun = Date.now()
    await update(page, vaultDir).catch((error: unknown) => note("the update call was cut off", String(error).split("\n")[0]))
    await activateProLicense(page).catch((error: unknown) => note("the license call was cut off", String(error).split("\n")[0]))
    note("license set")

    const lookInside = async (when: string): Promise<void> => {
      note(when, {
        reloads,
        isClosed: page.isClosed(),
        isConnected: browser.isConnected(),
        pageProcessAlive: isAlive(pid),
        processes: await processes(),
        pages: browser.contexts().flatMap((context) => context.pages().map((other) => other.url())),
        state: await within(page.evaluate(() => (window as ProbeWindow).__probe?.state() ?? "a new document"), 5_000),
        screenshot: await within(page.screenshot({ timeout: 5_000 }).then((shot) => `${shot.length} bytes`), 6_000),
        crashDumps: crashDumps(testInfo.outputPath("run", "config")),
      })
    }
    while (reloads === 0 && !isLost && Date.now() - begun < IN_TIME_MS) await sleep(50)
    const isInTime = reloads > 0
    if (!isInTime) {
      // Another window may open in the place of a lost one.
      if (isLost) await sleep(5_000)
      await lookInside(isLost ? "after the window was lost" : "not reloaded in time")
      while (reloads === 0 && !isLost && Date.now() - begun < AT_MOST_MS) await sleep(50)
      await lookInside("at the end")
    }

    const inside = fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Line)
    const stopped = inside.find(({ what }) => what === "after the stop")?.data as State | undefined
    const wasAsked = inside.some(({ what }) => what === "reload asked")
    const isOldThere = stopped?.slot?.isOld === true && !stopped.slot.disposed
    let outcome = "b: never asked"
    if (isInTime) outcome = "reloaded"
    else if (reloads > 0) outcome = "reloaded, but late"
    else if (isLost || !isAlive(pid)) outcome = "d: window lost"
    else if (!isOldThere) outcome = "a: nothing to let go of"
    else if (wasAsked) outcome = "c: asked, did not happen"

    // Which version runs afterwards: in the reloaded window, or once Obsidian was opened again.
    const runAfterwards = async (): Promise<number | undefined> => {
      if (reloads === 0) await obsidian.reopen({ killed: true })
      await obsidian.page.waitForFunction(
        (id) => Boolean(window.app?.workspace?.layoutReady && window.app.plugins?.plugins?.[id]),
        PLUGIN_ID,
        { timeout: 30_000 },
      )
      await enableAiTasks(obsidian.page, agent.cli)
      await openTaskChute(obsidian.page)
      return managerNumber(obsidian.page)
    }
    const after = await within(runAfterwards(), 60_000)
    note("manager afterwards", after)

    const lines = [...inside, ...seen].sort((left, right) => left.at - right.at)
    const at = (what: string): number | null => {
      const line = lines.find((other) => other.what === what)
      return line ? line.at - begun : null
    }
    const text = lines
      .map(({ at: time, from, what, data }) => `${String(time - begun).padStart(7)} ${from} ${what}${data === undefined ? "" : ` ${JSON.stringify(data)}`}`)
      .join("\n")
    await testInfo.attach("probe", { body: text, contentType: "text/plain" })
    console.log(
      [
        `[probe] run=${run} outcome="${outcome}" asked=${wasAsked} manager afterwards=${String(after)}`,
        `after the stop: slot=${JSON.stringify(stopped?.slot ?? null)}`,
        `ms: stop=${at("before the stop")} start=${at("start called")} asked=${at("reload asked")} pagehide=${at("window: pagehide")} loaded=${at("domcontentloaded")}`,
      ].join(" | "),
    )
    if (outcome !== "reloaded") console.log(text)
    expect(after, "the manager that runs afterwards").toBe(THIS_MANAGER)
    expect(outcome).toBe("reloaded")
  })
}
