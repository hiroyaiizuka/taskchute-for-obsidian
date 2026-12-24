import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"

// Measuring only. Writes when each window opens and closes and what the vault window threw,
// with everything the DevTools protocol knows of it. Changes nothing in the page.
export async function recordWindows(page: Page, workDir: string): Promise<void> {
  const file = process.env.LEV749_EVENTS
  if (!file) return
  const name = path.basename(path.dirname(workDir))
  const write = (kind: string, more: Record<string, unknown> = {}) =>
    fs.appendFileSync(file, `${JSON.stringify({ at: Date.now(), cell: process.env.LEV749_CELL, name, kind, ...more })}\n`)
  const zone = await page.evaluate(() => {
    const now = new Date()
    const local = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, "0")).join("-")
    return { local, utc: now.toISOString(), zone: Intl.DateTimeFormat().resolvedOptions().timeZone }
  })
  write("start", { ...zone, tz: process.env.TZ, sha: process.env.LEV749_SHA })
  let n = 0
  page.context().on("page", (other: Page) => {
    const id = ++n
    write("window-open", { id, url: other.url() })
    other.on("close", () => write("window-close", { id }))
    other.on("pageerror", (error) => write("other-window-error", { id, text: String(error.stack ?? error.message) }))
  })
  page.on("console", (message) => {
    const said = /^\[lev749\] (\d+) (\S+) (.*)/.exec(message.text())
    if (said) write("node", { at: Number(said[1]), id: said[2], what: said[3] })
  })
  const cdp = await page.context().newCDPSession(page)
  cdp.on("Runtime.exceptionThrown", (event) => write("exception", { event }))
  cdp.on("Runtime.executionContextCreated", ({ context }) =>
    write("context-created", { id: context.id, origin: context.origin, aux: context.auxData }))
  cdp.on("Runtime.executionContextDestroyed", (event) => write("context-destroyed", { id: event.executionContextId }))
  await cdp.send("Runtime.enable")
}
