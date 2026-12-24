import fs from "node:fs"
import path from "node:path"

export const OUT = process.env.LEV715_OUT ?? "."
/** base: before the fix. fix: with it. */
export const PIECE = process.env.PIECE ?? "local"
export const FIXED = PIECE === "fix"
export const VERSION = process.env.TASKCHUTE_E2E_OBSIDIAN_VERSION ?? "default"

export const PLUGIN = "plugins/taskchute-plus"
export const FILE = "data.json"
export const COPY = "data-backup.json"

export function readIfThere(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
    throw error
  }
}

/** What a settings file holds, in a word or two. */
export function kindOf(text: string | null): "missing" | "empty" | "cut short" | "readable" {
  if (text === null) return "missing"
  if (text === "") return "empty"
  try {
    JSON.parse(text)
    return "readable"
  } catch {
    return "cut short"
  }
}

export function parsed<T>(text: string | null): T | null {
  try {
    return JSON.parse(text ?? "null") as T | null
  } catch {
    return null
  }
}

/** Out of the way rather than deleted. */
export function putAway(file: string): void {
  if (fs.existsSync(file)) fs.renameSync(file, `${file}.away-${Date.now()}`)
}

export function save(name: string, result: object): void {
  fs.writeFileSync(
    path.join(OUT, `${PIECE}-${VERSION}-${name}.json`),
    `${JSON.stringify({ piece: PIECE, version: VERSION, ...result }, null, 2)}\n`,
  )
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
