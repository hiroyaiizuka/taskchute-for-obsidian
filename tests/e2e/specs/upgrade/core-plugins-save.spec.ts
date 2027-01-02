import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID } from "../../helpers/aiTask"
import type { ObsidianSession } from "../../obsidian/launch"

// For LEV-864 only, never to be merged. It changes nothing and judges nothing.
//
// On a Mac a window read core-plugins.json empty: "Unexpected end of JSON input",
// in a test that reloads the window as soon as Obsidian is open. The vault of a
// test starts without that file. So: who writes it, when, and is that write cut off
// by the reload? With TaskChute switched on, and with it switched off. Later a
// window on Linux read appearance.json half-written, so every settings file is
// watched, and one way reloads a vault that has them all.
//
// Each round prints "[core] {...}" and each test ends with "[core sum] {...}".

const ROUNDS = Number(process.env.TASKCHUTE_E2E_CORE_ROUNDS ?? 30)
const LOAD_MS = 20_000
/** How long Obsidian holds a save of core-plugins.json back. */
const HELD_MS = 500
const MARKS = "tc864-marks"
const RELOAD_BEFORE = "tc864-reload-before"

const WAYS = {
  /** As goals/edit-goal.spec.ts: into the phone layout, which reloads the window, as soon as it is open. */
  "as soon as it is open": { phone: true },
  /** A reload asked for a little before the write falls due, 2 ms earlier each round. */
  "about when the file is written": { phone: false },
  /** The same reload, once Obsidian has finished its saves. */
  "once the settings are saved": { phone: false },
  /** No file is taken away, and a broken one stays as it is. The reload comes 0 to 1150 ms after the window is open. */
  "again and again": { phone: false },
} as const
type Way = keyof typeof WAYS

interface Mark {
  /** Milliseconds since 1970, so the marks of two windows can be compared. */
  at: number
  what: string
  stack?: string
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** Writes down, in every window from now on, who asks for a save of the settings and when a settings file is written. */
function watchSaves(page: Page): Promise<unknown> {
  return page.addInitScript(
    ([marksKey, reloadKey, held]) => {
      const now = () => performance.timeOrigin + performance.now()
      const mark = (what: string, withStack = false) => {
        // The names of the functions only, and the plugin a call came through.
        const stack = withStack
          ? (new Error().stack ?? "")
              .split("\n")
              .slice(3, 12)
              .map((line) => `${/at (\S+) \(/.exec(line)?.[1] ?? "?"}${line.includes("plugin:") ? ` in ${/plugin:[\w-]+/.exec(line)?.[0]}` : ""}`)
              .join(" < ")
          : undefined
        const marks = JSON.parse(localStorage.getItem(marksKey) ?? "[]") as unknown[]
        // Written at once, so it outlives this window.
        localStorage.setItem(marksKey, JSON.stringify([...marks, { at: now(), what, stack }]))
      }
      mark("window")
      window.addEventListener("pagehide", () => mark("left"))
      type Request = (() => unknown) & { run: unknown; cancel: unknown }
      type Store = { requestSaveConfig?: Request }
      interface App {
        plugins?: Store
        internalPlugins?: Store
        vault?: Store & { adapter?: { fsPromises?: { writeFile: (...args: unknown[]) => Promise<void> } } }
      }
      const timer = window.setInterval(() => {
        const { plugins, internalPlugins, vault } = (window as unknown as { app?: App }).app ?? {}
        const files = vault?.adapter?.fsPromises
        if (!plugins?.requestSaveConfig || !internalPlugins?.requestSaveConfig || !vault?.requestSaveConfig || !files) return
        window.clearInterval(timer)
        mark("watching")
        for (const [name, store] of Object.entries({ "community-plugins": plugins, "core-plugins": internalPlugins, "app and appearance": vault })) {
          const request = store.requestSaveConfig!
          let first = true
          store.requestSaveConfig = Object.assign(
            function (this: unknown) {
              mark(`asked ${name}`, first)
              const before = localStorage.getItem(reloadKey)
              if (name === "core-plugins" && first && before !== null) {
                localStorage.removeItem(reloadKey)
                window.setTimeout(() => {
                  mark("reload")
                  window.location.reload()
                }, held - Number(before))
              }
              first = false
              return request.call(this)
            },
            { run: request.run, cancel: request.cancel },
          )
        }
        const { writeFile } = files
        files.writeFile = async function (...args: unknown[]) {
          const name = /\.obsidian[\\/]([a-z-]+)\.json$/.exec(String(args[0]))?.[1]
          if (!name || name === "workspace") return writeFile.apply(this, args)
          mark(`begin ${name}`, true)
          await writeFile.apply(this, args)
          mark(`end ${name}`)
        }
      }, 1)
    },
    [MARKS, RELOAD_BEFORE, HELD_MS] as const,
  )
}

const windowNow = (page: Page) => page.evaluate(() => performance.timeOrigin)

/** Until another window than `old` is there, with its plugins. False when it does not come. */
function nextWindow(page: Page, old: number, withPlugin: boolean): Promise<boolean> {
  return page
    .waitForFunction(
      ([before, id, wanted]) => performance.timeOrigin !== before && window.app?.workspace?.layoutReady === true && (!wanted || Boolean(window.app.plugins?.plugins?.[id])),
      [old, PLUGIN_ID, withPlugin] as const,
      { timeout: LOAD_MS },
    )
    .then(
      () => true,
      () => false,
    )
}

/** Lets Obsidian finish its saves: the ones it holds back are run, and a read waits for one under way. */
function finishSaves(page: Page): Promise<void> {
  return page.evaluate(async () => {
    const app = window.app as unknown as {
      [store: string]: { requestSaveConfig: { run(): Promise<void> | undefined } }
    } & { vault: { configDir: string; adapter: { exists(path: string): Promise<boolean>; read(path: string): Promise<string> } } }
    for (let round = 0; round < 20; round += 1) {
      const begun = ["plugins", "internalPlugins", "vault"].flatMap((store) => app[store].requestSaveConfig.run() ?? [])
      await Promise.all(begun)
      const file = `${app.vault.configDir}/core-plugins.json`
      if (await app.vault.adapter.exists(file)) await app.vault.adapter.read(file)
      if (round > 0 && begun.length === 0) return
    }
  })
}

function stateOf(file: string): "none" | "empty" | "broken" | "whole" {
  if (!fs.existsSync(file)) return "none"
  const text = fs.readFileSync(file, "utf8")
  if (text === "") return "empty"
  try {
    JSON.parse(text)
    return "whole"
  } catch {
    return "broken"
  }
}

/** Every settings file that is there. One that is cut short may stay so until Obsidian saves it again. */
function settingsFiles(vaultDir: string): Record<string, string> {
  const dir = path.join(vaultDir, ".obsidian")
  return Object.fromEntries(["app", "appearance", "core-plugins", "community-plugins"].map((name) => [name, stateOf(path.join(dir, `${name}.json`))]))
}

/** Looks at the file about every millisecond, from outside Obsidian. */
function watchFile(file: string): () => string[] {
  const seen: string[] = []
  const begun = Date.now()
  let last = ""
  let over = false
  void (async () => {
    while (!over) {
      let state: string
      try {
        state = stateOf(file)
      } catch {
        state = "locked"
      }
      if (state !== last) seen.push(`${Date.now() - begun} ${state}`)
      last = state
      await sleep(1)
    }
  })()
  return () => {
    over = true
    return seen
  }
}

async function round(obsidian: ObsidianSession, way: Way, turn: number, withPlugin: boolean): Promise<Record<string, unknown>> {
  const { page, vaultDir } = obsidian
  const file = path.join(vaultDir, ".obsidian", "core-plugins.json")
  const { phone } = WAYS[way]

  // A window that opens a vault without the file.
  if (way !== "again and again") await finishSaves(page)
  await sleep(50)
  const filesBefore = settingsFiles(vaultDir)
  if (way !== "again and again") fs.rmSync(file, { force: true })
  const before = 2 * turn
  const marksSoFar = await page.evaluate(
    ([marks, reload, ms]) => {
      const soFar = JSON.parse(localStorage.getItem(marks) ?? "[]") as Mark[]
      localStorage.removeItem(marks)
      if (ms === null) localStorage.removeItem(reload)
      else localStorage.setItem(reload, String(ms))
      return soFar
    },
    [MARKS, RELOAD_BEFORE, way === "about when the file is written" ? before : null] as const,
  )
  obsidian.errors.splice(0)
  obsidian.consoleLines.splice(0)
  const first = await windowNow(page)
  const seen = watchFile(file)
  await page.reload()
  await nextWindow(page, first, withPlugin)

  // The reload in question. In the second way the window asks for it by itself.
  const marksNow = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "[]") as Mark[], MARKS)
  if (way === "about when the file is written") {
    const reloaded = async () => (await marksNow().catch(() => [])).filter(({ what }) => what === "window").length > 1
    for (const until = Date.now() + 5_000; !(await reloaded()) && Date.now() < until; ) await sleep(50)
    // Nobody was seen to ask for the save.
    if (!(await reloaded())) await page.evaluate(() => window.location.reload()).catch(() => undefined)
  } else {
    if (way === "once the settings are saved") await finishSaves(page)
    if (way === "again and again") await sleep((turn * 50) % 1_200)
    await page
      .evaluate((toPhone) => {
        if (toPhone) (window.app as unknown as { emulateMobile(on: boolean): void }).emulateMobile(true)
        else window.location.reload()
      }, phone)
      .catch(() => undefined)
  }
  const second = (await marksNow().catch(() => [])).filter(({ what }) => what === "window")[0]?.at ?? first
  const loaded = await page
    .waitForFunction(
      ([key]) => (JSON.parse(localStorage.getItem(key) ?? "[]") as { what: string }[]).filter(({ what }) => what === "window").length > 1 && window.app?.workspace?.layoutReady === true,
      [MARKS] as const,
      { timeout: LOAD_MS },
    )
    .then(
      () => true,
      () => false,
    )
  await sleep(300)

  const marks = await marksNow()
  const windows = marks.filter(({ what }) => what === "window")
  const leaves = marks.find(({ what, at }) => what === "left" && at > second)?.at
  const inFirst = marks.filter(({ at }) => at >= windows[0].at && (windows[1] === undefined || at < windows[1].at))
  const since = (mark: Mark | undefined): number | null => (mark === undefined ? null : Math.round(mark.at - windows[0].at))
  const asked = inFirst.find(({ what }) => what === "asked core-plugins")
  const begin = inFirst.find(({ what }) => what === "begin core-plugins")
  const end = inFirst.find(({ what }) => what === "end core-plugins")
  // The round before ended in the window this one reloads first.
  const latest = marksSoFar.filter(({ what }) => what === "window").pop()?.at ?? Infinity
  const inOld = [...marksSoFar.filter(({ at }) => at >= latest), ...marks.filter(({ at }) => at < windows[0].at)]
  const unended = (some: Mark[]) => some.filter(({ what }) => what.startsWith("begin ") && !some.some((other) => other.what === what.replace("begin", "end"))).map(({ what }) => what.slice(6))
  const cut = unended(inFirst)
  const stacks = Object.fromEntries(marks.flatMap(({ what, stack }) => (stack === undefined ? [] : [[what, stack]])))
  const errors = obsidian.errors.splice(0).map((error) => error.split("\n")[0])
  const stack = obsidian.consoleLines.find((line) => line.startsWith("[pageerror]"))
  const result = {
    way,
    taskchute: withPlugin,
    round: turn,
    // In milliseconds since the window that had no file began.
    watching: since(inFirst.find(({ what }) => what === "watching")),
    asked: since(asked),
    begin: since(begin),
    end: since(end),
    left: leaves === undefined ? null : Math.round(leaves - windows[0].at),
    atLeaving: begin === undefined ? (asked === undefined ? "nothing asked" : "held back") : end === undefined ? "being written" : "written",
    /** What the window was still writing as it was left. */
    cut,
    cutByFirstReload: unended(inOld),
    saves: inFirst.filter(({ what }) => /^(asked|begin|end) /.test(what)).map((mark) => `${since(mark)} ${mark.what}`),
    nextWindowWrites: marks.filter(({ what, at }) => windows[1] !== undefined && at >= windows[1].at && what.startsWith("begin ")).map(({ what }) => what.slice(6)),
    file: seen(),
    filesBefore,
    filesAfter: settingsFiles(vaultDir),
    loaded,
    errors,
    ...(stack === undefined ? {} : { stack: stack.split("\n").slice(0, 6).map((line) => line.trim().slice(0, 90)) }),
    ...(turn === 0 || errors.length > 0 ? { stacks } : {}),
  }
  console.log(`[core] ${JSON.stringify(result)}`)

  if (way === "again and again") return result
  // Back to a window that has all its settings.
  const old = await windowNow(page)
  await finishSaves(page).catch(() => undefined)
  if (phone) {
    await page.evaluate(() => (window.app as unknown as { emulateMobile(on: boolean): void }).emulateMobile(false)).catch(() => undefined)
    await nextWindow(page, old, withPlugin)
  } else if (stateOf(file) !== "whole") {
    // An empty file stays as it is; without it Obsidian writes a new one.
    fs.rmSync(file, { force: true })
    await page.reload()
    await nextWindow(page, old, withPlugin)
  }
  return result
}

for (const withPlugin of [true, false]) {
  for (const way of Object.keys(WAYS) as Way[]) {
    test(`core-plugins.json, TaskChute ${withPlugin ? "on" : "off"}, the window reloads ${way}`, async ({ obsidian }) => {
      test.setTimeout(900_000)
      const { page } = obsidian
      page.setDefaultTimeout(LOAD_MS)
      if (!withPlugin) {
        await page.evaluate((id) => (window.app.plugins as unknown as { disablePluginAndSave(id: string): Promise<void> }).disablePluginAndSave(id), PLUGIN_ID)
        await finishSaves(page)
      }
      // What the launch itself left behind: it reloads the window too, before this test begins.
      console.log(`[core launch] ${JSON.stringify({ taskchute: withPlugin, errors: obsidian.errors.map((error) => error.split("\n")[0]) })}`)
      await watchSaves(page)
      const results: Record<string, unknown>[] = []
      const rounds = way === "again and again" ? 2 * ROUNDS : ROUNDS
      for (let turn = 0; turn < rounds; turn += 1) results.push(await round(obsidian, way, turn, withPlugin))
      if (!withPlugin) expect(await page.evaluate((id) => Boolean(window.app.plugins.plugins[id]), PLUGIN_ID), "TaskChute stays off").toBe(false)

      const count = (key: string) => {
        const counts: Record<string, number> = {}
        for (const result of results) counts[String(result[key])] = (counts[String(result[key])] ?? 0) + 1
        return counts
      }
      const failed = results.filter(({ errors }) => (errors as string[]).length > 0)
      console.log(
        `[core sum] ${JSON.stringify({ way, taskchute: withPlugin, rounds: results.length, failed: failed.length, atLeaving: count("atLeaving"), cut: results.filter(({ cut }) => (cut as string[]).length > 0).length, cutByFirstReload: results.filter(({ cutByFirstReload }) => (cutByFirstReload as string[]).length > 0).map((result) => result.round), failedWithCut: failed.map(({ cut }) => cut), failedRounds: failed.map((result) => result.round), leftBroken: results.filter(({ filesAfter }) => Object.values(filesAfter as Record<string, string>).some((state) => state === "empty" || state === "broken")).map((result) => result.round), errors: [...new Set(failed.flatMap(({ errors }) => errors as string[]))] })}`,
      )
      // Without these the run says nothing.
      if (way !== "again and again") expect(results.filter(({ asked, begin }) => asked !== null || begin !== null).length, "a save of core-plugins.json was seen").toBeGreaterThan(0)
      obsidian.errors.splice(0)
    })
  }
}
