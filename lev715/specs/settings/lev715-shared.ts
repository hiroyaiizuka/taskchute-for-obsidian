import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { PLUGIN_ID } from "../../helpers/aiTask"
import type { ObsidianSession } from "../../obsidian/launch"

export const OUT = process.env.LEV715_OUT ?? "."
export const PIECE = process.env.PIECE ?? "local"
export const VERSION = process.env.TASKCHUTE_E2E_OBSIDIAN_VERSION ?? "default"

export const DATA = `.obsidian/plugins/${PLUGIN_ID}/data.json`
export const PROBE = "lev715-probe"
export const PROBE_DATA = `.obsidian/plugins/${PROBE}/data.json`

/** A plugin that does nothing but say what loadData() gave it as it started. */
export const PROBE_FILES: Record<string, string> = {
  ".obsidian/community-plugins.json": JSON.stringify([PLUGIN_ID, PROBE]),
  [`.obsidian/plugins/${PROBE}/manifest.json`]: JSON.stringify({
    id: PROBE,
    name: "LEV-715 probe",
    version: "1.0.0",
    minAppVersion: "1.0.0",
    description: "For a test.",
    author: "test",
    isDesktopOnly: true,
  }),
  [`.obsidian/plugins/${PROBE}/main.js`]: `
module.exports = class extends require("obsidian").Plugin {
  async onload() {
    try { const value = await this.loadData(); this.first = value === null ? "null" : typeof value }
    catch (error) { this.first = "threw " + error.name }
  }
}`,
}

export interface PluginData {
  loadData(): Promise<unknown>
  saveData(data: unknown): Promise<void>
  first?: string
  onExternalSettingsChange?: () => void
}

/** What a file holds, in a word or two. */
export function kindOf(text: string | null, whole: string): string {
  if (text === null) return "missing"
  if (text === "") return "empty"
  if (text === whole) return "whole"
  try {
    return JSON.parse(text) === null ? "null" : "other settings"
  } catch {
    return "cut short"
  }
}

export function readIfThere(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8")
  } catch {
    return null
  }
}

/** Out of the way rather than deleted. */
export function putAway(file: string): void {
  if (fs.existsSync(file)) fs.renameSync(file, `${file}.away-${Date.now()}`)
}

export function save(name: string, result: unknown): void {
  fs.writeFileSync(path.join(OUT, `${PIECE}-${VERSION}-${name}.json`), `${JSON.stringify(result, null, 2)}\n`)
}

/** The errors so far. A broken settings file is what these scenes are about, so it does not fail them. */
export function takeErrors(obsidian: ObsidianSession): string[] {
  return obsidian.errors.splice(0)
}

export async function reload(page: Page, plugin: string): Promise<void> {
  await page.reload()
  await page.waitForFunction(
    (id) => window.app?.workspace?.layoutReady === true && !!window.app.plugins.plugins[id],
    plugin,
    { timeout: 60_000 },
  )
}
