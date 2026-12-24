import { execFileSync, spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { Worker } from "node:worker_threads"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import {
  OUT,
  PIECE,
  type PluginData,
  PROBE,
  PROBE_DATA,
  PROBE_FILES,
  VERSION,
  kindOf,
  readIfThere,
  reload,
  save,
  takeErrors,
} from "./lev715-shared"

// LEV-715: how Obsidian's saveData() writes the settings file, how long the file is not whole meanwhile, and what a
// reload in the middle of it leaves.

test.use({ seedVault: PROBE_FILES })

/** Settings of a given size, the same length each time. saveOften() makes the same ones in the window. */
const textOf = (rows: number) =>
  JSON.stringify({ rows: Array.from({ length: rows }, (_, i) => `row ${String(i).padStart(6, "0")}`) }, null, 2)

interface Seen {
  /** Each time the file was not whole: for how long, and the smallest size met. -1 ms: still so at the end. */
  gaps: { ms: number; smallest: number }[]
  looks: number
  longestBetweenLooksMs: number
}

const WATCHER = `
const { parentPort, workerData } = require("node:worker_threads")
const fs = require("node:fs")
const { file, whole, stop } = workerData
const gaps = []
let from = 0, smallest = whole, looks = 0, last = performance.now(), longest = 0
while (Atomics.load(stop, 0) === 0) {
  let size = -1
  try { size = fs.statSync(file).size } catch {}
  const now = performance.now()
  looks += 1
  if (now - last > longest) longest = now - last
  last = now
  if (size !== whole) {
    if (!from) { from = now; smallest = size } else if (size < smallest) smallest = size
  } else if (from) { gaps.push({ ms: now - from, smallest }); from = 0 }
}
if (from) gaps.push({ ms: -1, smallest })
parentPort.postMessage({ gaps, looks, longestBetweenLooksMs: longest })`

/** Looks at the size of the file over and over, in a thread of its own. */
async function watchSize(file: string, whole: number, during: () => Promise<void>): Promise<Seen> {
  const stop = new Int32Array(new SharedArrayBuffer(4))
  const worker = new Worker(WATCHER, { eval: true, workerData: { file, whole, stop } })
  const answer = new Promise<Seen>((resolve, reject) => {
    worker.once("message", resolve)
    worker.once("error", reject)
  })
  await new Promise((resolve) => worker.once("online", resolve))
  try {
    await during()
  } finally {
    Atomics.store(stop, 0, 1)
  }
  return answer
}

/** Saves one after the other. `busyMs`: the window has work in pieces of that length all the while, as at a start. */
function saveOften(page: Page, rows: number, times: number, busyMs: number): Promise<number[]> {
  return page.evaluate(
    async ({ id, rows, times, busyMs }) => {
      const plugin = window.app.plugins.plugins[id] as PluginData
      const data = { rows: Array.from({ length: rows }, (_, i) => `row ${String(i).padStart(6, "0")}`) }
      let isBusy = busyMs > 0
      const channel = new MessageChannel()
      channel.port1.onmessage = () => {
        const end = performance.now() + busyMs
        while (performance.now() < end) {
          // Work.
        }
        if (isBusy) channel.port2.postMessage(0)
      }
      if (isBusy) channel.port2.postMessage(0)
      const took: number[] = []
      for (let i = 0; i < times; i += 1) {
        const from = performance.now()
        await plugin.saveData(data)
        took.push(performance.now() - from)
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      isBusy = false
      return took
    },
    { id: PROBE, rows, times, busyMs },
  )
}

function spread(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b)
  const at = (share: number) =>
    sorted.length === 0 ? null : Number(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))].toFixed(3))
  return { count: sorted.length, median: at(0.5), p95: at(0.95), max: at(1) }
}

test("time a save", async ({ obsidian }) => {
  test.setTimeout(180_000)
  const { page, vaultDir } = obsidian
  const file = path.join(vaultDir, PROBE_DATA)
  const results: unknown[] = []
  for (const { rows, times, busyMs } of [
    { rows: 50, times: 200, busyMs: 0 },
    { rows: 1_000, times: 200, busyMs: 0 },
    { rows: 20_000, times: 100, busyMs: 0 },
    { rows: 50, times: 60, busyMs: 30 },
    { rows: 1_000, times: 60, busyMs: 30 },
    { rows: 50, times: 20, busyMs: 200 },
  ]) {
    await saveOften(page, rows, 1, 0)
    const { size, ino } = fs.statSync(file)
    const asExpected = readIfThere(file) === textOf(rows)
    let took: number[] = []
    const seen = await watchSize(file, size, async () => {
      took = await saveOften(page, rows, times, busyMs)
    })
    results.push({
      bytes: size,
      times,
      busyMs,
      asExpected,
      sameInode: fs.statSync(file).ino === ino,
      savesSeenNotWhole: seen.gaps.length,
      notWholeMs: spread(seen.gaps.map((gap) => gap.ms)),
      smallestSeen: [...new Set(seen.gaps.map((gap) => gap.smallest))].slice(0, 5),
      saveDataMs: spread(took),
      looks: seen.looks,
      longestBetweenLooksMs: Number(seen.longestBetweenLooksMs.toFixed(3)),
    })
  }
  save("write-time", { results, console: takeErrors(obsidian) })
})

test("system calls of a save", async ({ obsidian }) => {
  test.setTimeout(90_000)
  const { page, vaultDir } = obsidian
  await saveOften(page, 1_000, 1, 0)
  const config = path.join(path.dirname(vaultDir), "config")
  const pids = execFileSync("pgrep", ["-f", "--", `--user-data-dir=${config}`], { encoding: "utf8" }).trim().split("\n")
  const raw = path.join(path.dirname(vaultDir), "strace.txt")
  const calls = "open,openat,creat,write,pwrite64,writev,rename,renameat,renameat2,truncate,ftruncate,fsync,fdatasync,close,unlink,unlinkat"
  const tracer = spawn(
    "sudo",
    ["strace", "-f", "-ttt", "-T", "-y", "-s", "24", "-o", raw, "-e", `trace=${calls}`, ...pids.flatMap((pid) => ["-p", pid])],
    { stdio: "ignore" },
  )
  const ended = new Promise((resolve) => tracer.once("exit", resolve))
  await page.waitForTimeout(3_000)
  await saveOften(page, 1_000, 5, 0)
  await page.waitForTimeout(500)
  execFileSync("sudo", ["pkill", "-INT", "-x", "strace"])
  await ended
  execFileSync("sudo", ["chmod", "a+r", raw])
  // Only what was done to the made-up settings file.
  const lines = fs
    .readFileSync(raw, "utf8")
    .split("\n")
    .filter((line) => line.includes(PROBE))
    .map((line) => line.split(vaultDir).join("(vault)"))
  fs.writeFileSync(path.join(OUT, `${PIECE}-${VERSION}-write-strace.txt`), `${lines.join("\n")}\n`)
  takeErrors(obsidian)
  expect(lines.length).toBeGreaterThan(0)
})

for (const busyMs of [0, 30]) {
  test(`reload in the middle of a save, busy ${busyMs}`, async ({ obsidian }) => {
    test.setTimeout(240_000)
    const { page, vaultDir } = obsidian
    const file = path.join(vaultDir, PROBE_DATA)
    const rows = 1_000
    const whole = textOf(rows)
    const left: Record<string, number> = {}
    const read: Record<string, number> = {}
    const later: Record<string, number> = {}
    const rounds = 20
    for (let round = 0; round < rounds; round += 1) {
      fs.writeFileSync(file, whole)
      await page.evaluate(
        ({ id, rows, busyMs }) => {
          const plugin = window.app.plugins.plugins[id] as PluginData
          const data = { rows: Array.from({ length: rows }, (_, i) => `row ${String(i).padStart(6, "0")}`) }
          const channel = new MessageChannel()
          channel.port1.onmessage = () => {
            const end = performance.now() + busyMs
            while (performance.now() < end) {
              // Work.
            }
            channel.port2.postMessage(0)
          }
          if (busyMs > 0) channel.port2.postMessage(0)
          void (async () => {
            for (;;) await plugin.saveData(data)
          })()
        },
        { id: PROBE, rows, busyMs },
      )
      await page.waitForTimeout(100 + round * 7)
      await reload(page, PROBE)
      const kind = kindOf(readIfThere(file), whole)
      left[kind] = (left[kind] ?? 0) + 1
      const first = await page.evaluate((id) => (window.app.plugins.plugins[id] as PluginData).first ?? "?", PROBE)
      read[first] = (read[first] ?? 0) + 1
      if (kind !== "whole") {
        // Whether anything finishes it once the window that was writing is gone.
        await page.waitForTimeout(1_000)
        const after = kindOf(readIfThere(file), whole)
        later[after] = (later[after] ?? 0) + 1
      }
    }
    save(`write-reload-busy-${busyMs}`, {
      rounds,
      fileAfterReload: left,
      firstLoadData: read,
      brokenOnesASecondLater: later,
      console: [...new Set(takeErrors(obsidian))].slice(0, 5),
    })
  })
}
