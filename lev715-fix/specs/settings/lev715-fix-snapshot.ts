import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { PLUGIN } from "./lev715-fix-shared"

interface Entry {
  /** The content of a file, or "folder". */
  is: string
  size: number
  mtimeMs: number
  /** Moves with every write and rename, also with one that puts the mtime back. */
  ctimeMs: number
}

/** Every file and folder of the vault but what Obsidian keeps for itself: .obsidian without this plugin's folder. */
export type Snapshot = Record<string, Entry>

const OWN = `.obsidian/${PLUGIN}`

export function snapshot(vaultDir: string): Snapshot {
  const all: Snapshot = {}
  const add = (relative: string) => {
    const full = path.join(vaultDir, relative)
    const stat = fs.statSync(full)
    const { size, mtimeMs, ctimeMs } = stat
    if (relative === "" || relative === OWN || relative.startsWith(`${OWN}/`) || !relative.startsWith(".obsidian")) {
      all[relative || "."] = stat.isDirectory()
        ? { is: "folder", size: 0, mtimeMs, ctimeMs }
        : { is: createHash("sha256").update(fs.readFileSync(full)).digest("hex").slice(0, 16), size, mtimeMs, ctimeMs }
    }
    if (stat.isDirectory()) for (const name of fs.readdirSync(full)) add(relative === "" ? name : `${relative}/${name}`)
  }
  add("")
  return all
}

export interface Change {
  path: string
  what: "made" | "gone" | "content" | "written again, the same"
  /** When, counted from the moment the new page began. Below zero it was the page before. Null: gone, so not known. */
  afterNewPageMs: number | null
}

export function changes(from: Snapshot, to: Snapshot, newPageAt: number): Change[] {
  const found: Change[] = []
  for (const name of new Set([...Object.keys(from), ...Object.keys(to)])) {
    const [was, is] = [from[name], to[name]]
    if (was && is && was.is === is.is && was.mtimeMs === is.mtimeMs && was.ctimeMs === is.ctimeMs) continue
    found.push({
      path: name,
      what: !was ? "made" : !is ? "gone" : was.is !== is.is ? "content" : "written again, the same",
      afterNewPageMs: is ? Math.round(is.ctimeMs - newPageAt) : null,
    })
  }
  return found
}
