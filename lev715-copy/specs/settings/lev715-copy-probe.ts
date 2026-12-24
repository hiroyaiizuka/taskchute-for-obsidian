import fs from "node:fs"
import path from "node:path"

export const OUT = process.env.LEV715_OUT ?? "."
export const VERSION = process.env.TASKCHUTE_E2E_OBSIDIAN_VERSION ?? "default"

export const PROBE = "lev715-copy-probe"
/** What the copy is called in the device storage (L). */
export const KEY = "lev715-copy"
export const DATA = `.obsidian/plugins/${PROBE}/data.json`
/** The copy beside the settings file (F). */
export const BACKUP = `.obsidian/plugins/${PROBE}/data.backup.json`

/** Where a copy is kept before the settings are saved: L, F, or one after the other. */
export type Use = "L" | "F" | "LF"

/** The methods of the made-up plugin below. */
export interface Probe {
  /** What loadData() gave as the plugin started. */
  first?: string
  /** Keeps a copy, starts the save and does not wait for it. `at` is when the call that keeps the copy had returned. */
  once(n: number, bytes: number, use: Use): Promise<{ at: number; saving: Promise<void> }>
  /** Copy and save, again and again, until something ends it. */
  loop(from: number, bytes: number, use: Use, busyMs: number): Promise<void>
}

// It notes each step outside the vault with a call that has reached the kernel by the time it returns, so the notes
// outlive a SIGKILL: B before the copy, L and F once that copy is kept, S as the save starts, D when it is done.
const MAIN = `
const fs = require("fs")
const path = require("path")
const KEY = ${JSON.stringify(KEY)}
const BACKUP = ${JSON.stringify(BACKUP)}
module.exports = class extends require("obsidian").Plugin {
  async onload() {
    this.notes = fs.openSync(path.join(this.app.vault.adapter.basePath, "..", path.basename(this.app.vault.adapter.basePath) + ".notes"), "a")
    try { const value = await this.loadData(); this.first = value === null ? "null" : typeof value }
    catch (error) { this.first = "threw " + error.name }
  }
  onunload() { fs.closeSync(this.notes) }
  note(word, n) { fs.writeSync(this.notes, word + " " + n + " " + Date.now() + "\\n") }
  made(n, bytes) {
    const rows = []
    for (let size = 0; size < bytes; size += 24) rows.push("row " + String(rows.length).padStart(6, "0"))
    return { n, rows, end: n }
  }
  async once(n, bytes, use) {
    const data = this.made(n, bytes)
    this.note("B", n)
    if (use.includes("L")) { this.app.saveLocalStorage(KEY, data); this.note("L", n) }
    if (use.includes("F")) { await this.app.vault.adapter.write(BACKUP, JSON.stringify(data, null, 2)); this.note("F", n) }
    const at = Date.now()
    this.note("S", n)
    const saving = this.saveData(data).then(() => this.note("D", n))
    return { at, saving }
  }
  async loop(from, bytes, use, busyMs) {
    if (busyMs > 0) {
      const channel = new MessageChannel()
      channel.port1.onmessage = () => {
        const end = performance.now() + busyMs
        while (performance.now() < end) {}
        channel.port2.postMessage(0)
      }
      channel.port2.postMessage(0)
    }
    for (let n = from; ; n += 1) await (await this.once(n, bytes, use)).saving
  }
}
`

/** The files of a vault with nothing but the made-up plugin in it. */
export const VAULT_FILES: Record<string, string> = {
  "Example.md": "A made-up note.\n",
  ".obsidian/app.json": JSON.stringify({ nativeMenus: false }),
  ".obsidian/community-plugins.json": JSON.stringify([PROBE]),
  [`.obsidian/plugins/${PROBE}/manifest.json`]: JSON.stringify({
    id: PROBE,
    name: "LEV-715 copy probe",
    version: "1.0.0",
    minAppVersion: "1.0.0",
    description: "For a test.",
    author: "test",
    isDesktopOnly: true,
  }),
  [`.obsidian/plugins/${PROBE}/main.js`]: MAIN,
}

/** What a store holds: the number of the settings in it, or why there is none. */
export type Held = number | "missing" | "empty" | "cut short" | "null" | "other"

export function heldIn(text: string | null | undefined): Held {
  if (text === null || text === undefined) return "missing"
  if (text === "") return "empty"
  let value: { n?: unknown; end?: unknown } | null
  try {
    value = JSON.parse(text) as typeof value
  } catch {
    return "cut short"
  }
  if (value === null) return "null"
  return typeof value.n === "number" && value.end === value.n ? value.n : "other"
}

function readIfThere(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
    throw error
  }
}

export interface OnDisk {
  F: Held
  data: Held
}

export const onDisk = (vaultDir: string): OnDisk => ({
  F: heldIn(readIfThere(path.join(vaultDir, BACKUP))),
  data: heldIn(readIfThere(path.join(vaultDir, DATA))),
})

export interface Steps {
  /** The last step that was noted, e.g. "S 12". */
  last: string | null
  /** The newest settings whose save was started, and whose save was done. */
  started: number | null
  done: number | null
}

/** What the plugin had come to, among the settings numbered `from` and up. */
export function stepsSince(vaultDir: string, from: number): Steps {
  const lines = (readIfThere(`${vaultDir}.notes`) ?? "")
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split(" "))
    .filter(([, n]) => Number(n) >= from)
  const newest = (word: string) => {
    const found = lines.filter(([w]) => w === word).at(-1)
    return found ? Number(found[1]) : null
  }
  return { last: lines.at(-1)?.slice(0, 2).join(" ") ?? null, started: newest("S"), done: newest("D") }
}

export function save(name: string, result: object): void {
  fs.writeFileSync(path.join(OUT, `${VERSION}-${name}.json`), `${JSON.stringify({ version: VERSION, ...result }, null, 2)}\n`)
}
