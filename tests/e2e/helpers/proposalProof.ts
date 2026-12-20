import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../fixtures"
import { OBSIDIAN_VERSION, pluginArtifactsDir, PLUGIN_ID } from "../obsidian/paths"
import { obsidianVersionString } from "../obsidian/version"
import { openTaskChute } from "./aiTask"

export async function proof(page: Page, step: string, state: object = {}) {
  const dir = test.info().outputPath("proof")
  fs.mkdirSync(dir, { recursive: true })
  const prefix = path.join(dir, step)
  await page.screenshot({ path: prefix + ".png" })
  fs.writeFileSync(prefix + ".json", JSON.stringify({
    test: test.info().title, step, state, screen: await page.locator("body").ariaSnapshot(),
  }, null, 2))
}

export async function doctor(page: Page, vaultDir: string) {
  const version = await obsidianVersionString(page)
  expect(version).toBe(OBSIDIAN_VERSION)
  const plugin = path.join(vaultDir, ".obsidian", "plugins", PLUGIN_ID)
  for (const name of ["main.js", "manifest.json", "styles.css"]) {
    expect(fs.readFileSync(path.join(plugin, name)).equals(fs.readFileSync(path.join(pluginArtifactsDir(), name))), name).toBe(true)
  }
  await openTaskChute(page)
  await expect(page.locator(".taskchute-view-root .add-task-button")).toBeVisible()
  await proof(page, "00-ready", { version, plugin: PLUGIN_ID })
}
