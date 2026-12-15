import { execFileSync, spawn } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import type { AddressInfo } from "node:net"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { TASK_FOLDER, openTaskChute, rowState, taskRow, todayKey } from "../../helpers/aiTask"

// beta.5 feedback ①, on a real Windows desktop with nothing replaced: the
// Web viewer is on, and the page is served here, so each visit tells who
// asked for it. "Open in Obsidian" is fetched by Obsidian's own Web viewer;
// "Open in default browser" goes to Windows, and the default browser fetches
// it. Windows only: it opens a real browser window.

interface Visit {
  path: string
  userAgent: string
}

async function startServer(): Promise<{ base: string; visits: Visit[]; close: () => void }> {
  const visits: Visit[] = []
  const server = http.createServer((req, res) => {
    if (req.url && !req.url.startsWith("/favicon")) {
      visits.push({ path: req.url, userAgent: req.headers["user-agent"] ?? "" })
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
    res.end(`<!doctype html><meta charset="utf-8"><title>TaskChute open-in check</title><h1>${req.url}</h1>`)
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address() as AddressInfo
  return { base: `http://127.0.0.1:${port}`, visits, close: () => server.close() }
}

async function createTask(page: Page, file: string, url: string, openIn: "obsidian" | "browser"): Promise<void> {
  const today = await todayKey(page)
  const lines = [
    "---",
    "tags:",
    "  - task",
    `target_date: "${today}"`,
    "task_actions:",
    "  - type: open_url",
    `    url: ${url}`,
    ...(openIn === "browser" ? ["    open_in: browser"] : []),
    "---",
    "",
  ]
  await page.evaluate(
    async ([target, data]) => {
      const vault = window.app.vault as unknown as {
        getAbstractFileByPath(path: string): unknown
        createFolder(path: string): Promise<unknown>
        create(path: string, data: string): Promise<unknown>
      }
      const folder = target.slice(0, target.lastIndexOf("/"))
      if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder).catch(() => undefined)
      await vault.create(target, data)
    },
    [file, lines.join("\n")] as const,
  )
  await page.waitForFunction((p) => {
    const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: unknown } | null } }
    return !!app.metadataCache.getCache(p)?.frontmatter
  }, file)
}

const webViewerTabs = (page: Page) =>
  page.evaluate(() => {
    const workspace = window.app.workspace as unknown as { getLeavesOfType(type: string): unknown[] }
    return workspace.getLeavesOfType("webviewer").length
  })

test("on Windows, 'Open in default browser' reaches the real browser while the Web viewer is on", async ({ obsidian }) => {
  test.skip(process.platform !== "win32", "opens a real browser window (Windows)")
  const { page } = obsidian
  const server = await startServer()
  try {
    await page.evaluate(async () => {
      const app = window.app as unknown as {
        internalPlugins: { getPluginById(id: string): { enable(save: boolean): Promise<void> } | null }
      }
      await app.internalPlugins.getPluginById("webviewer")?.enable(true)
    })
    const inObsidian = `${TASK_FOLDER}/In Obsidian.md`
    const inBrowser = `${TASK_FOLDER}/In browser.md`
    await createTask(page, inObsidian, `${server.base}/obsidian`, "obsidian")
    await createTask(page, inBrowser, `${server.base}/browser`, "browser")
    await openTaskChute(page)

    // Open in Obsidian: the Web viewer takes it, and Obsidian itself fetches the page.
    await taskRow(page, inObsidian).locator(".play-stop-button").click()
    await expect.poll(() => rowState(taskRow(page, inObsidian))).toBe("running")
    await expect.poll(() => webViewerTabs(page), { timeout: 15_000 }).toBe(1)
    await expect.poll(() => server.visits.filter((v) => v.path === "/obsidian").length, { timeout: 15_000 }).toBeGreaterThan(0)
    const obsidianVisit = server.visits.find((v) => v.path === "/obsidian")!
    console.log(`[open-in] Obsidian: ${obsidianVisit.userAgent}`)

    // Open in default browser: Windows hands it to the default browser; no new Web viewer tab.
    await openTaskChute(page)
    await taskRow(page, inBrowser).locator(".play-stop-button").click()
    await expect.poll(() => server.visits.filter((v) => v.path === "/browser").length, { timeout: 30_000 }).toBeGreaterThan(0)
    const browserVisit = server.visits.find((v) => v.path === "/browser")!
    console.log(`[open-in] default browser: ${browserVisit.userAgent}`)
    // The browser is not Obsidian: a different client fetched it, and no new Web viewer tab opened.
    expect(browserVisit.userAgent).not.toBe(obsidianVisit.userAgent)
    expect(browserVisit.userAgent).not.toContain("Electron")
    expect(await webViewerTabs(page)).toBe(1)
  } finally {
    server.close()
  }
})

/**
 * Window titles of the default browser's process, found from the https
 * handler in the registry (Edge, Chrome, Firefox, …). Empty when it is not running.
 */
const DEFAULT_BROWSER_TITLES_SCRIPT = [
  "$progId = (Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice' -ErrorAction SilentlyContinue).ProgId",
  "if ($progId) {",
  "  $command = (Get-ItemProperty \"Registry::HKEY_CLASSES_ROOT\\$progId\\shell\\open\\command\" -ErrorAction SilentlyContinue).'(default)'",
  "  $exe = if ($command -match '^\\s*\"([^\"]+)\"') { $Matches[1] } else { ($command -split '\\s+')[0] }",
  "  $name = [System.IO.Path]::GetFileNameWithoutExtension($exe)",
  "  if ($name) { Get-Process -Name $name -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle } | ForEach-Object { $_.MainWindowTitle } }",
  "}",
  "exit 0",
].join("\n")

function defaultBrowserWindowTitles(): string[] {
  const out = execFileSync("powershell.exe", ["-NoProfile", "-Command", DEFAULT_BROWSER_TITLES_SCRIPT], { encoding: "utf8" })
  return out.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
}

/** Whether the Zoom desktop app is installed (per user, or for all users). */
function zoomInstalled(): boolean {
  const candidates = [
    path.join(process.env.APPDATA ?? "", "Zoom", "bin", "Zoom.exe"),
    path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Zoom", "bin", "Zoom.exe"),
    path.join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Zoom", "bin", "Zoom.exe"),
  ]
  return candidates.some((file) => fs.existsSync(file))
}

/**
 * Watches for Zoom.exe started with a command line containing `needle` — what
 * Windows runs for a zoommtg: link. The process may hand the link to a Zoom
 * already running and exit at once, so it is polled every 150 ms.
 */
function watchZoomLaunch(needle: string, seconds: number): { ready: () => boolean; seen: () => boolean; stop: () => void } {
  const file = path.join(os.tmpdir(), `zoom-launch-${Date.now()}.txt`)
  const readyFile = `${file}.ready`
  const script = `Set-Content -Path '${readyFile}' -Value ok; $end=(Get-Date).AddSeconds(${seconds}); while((Get-Date) -lt $end){ $hit = Get-CimInstance Win32_Process -Filter "Name='Zoom.exe'" | Where-Object { $_.CommandLine -like '*${needle}*' } | Select-Object -First 1; if($hit){ Set-Content -Path '${file}' -Value $hit.CommandLine; break }; Start-Sleep -Milliseconds 150 }`
  const child = spawn("powershell.exe", ["-NoProfile", "-Command", script], { stdio: "ignore" })
  return { ready: () => fs.existsSync(readyFile), seen: () => fs.existsSync(file), stop: () => child.kill() }
}

test("on Windows, a Zoom web link set to the default browser opens Zoom's page in the browser", async ({ obsidian }) => {
  test.skip(process.platform !== "win32", "opens a real browser window (Windows)")
  const { page } = obsidian
  const task = `${TASK_FOLDER}/Zoom web link.md`
  await createTask(page, task, "https://zoom.us/j/123456789", "browser")
  await openTaskChute(page)
  const zoomTitles = () => defaultBrowserWindowTitles().filter((title) => /zoom/i.test(title))
  const before = zoomTitles().length
  await taskRow(page, task).locator(".play-stop-button").click()
  await expect.poll(() => zoomTitles().length, { timeout: 30_000 }).toBeGreaterThan(before)
  // Only the Zoom windows: the rest are whatever else the person has open.
  console.log(`[open-in] Zoom windows in the default browser: ${zoomTitles().join(" | ")}`)
  expect(await webViewerTabs(page)).toBe(0)
})

for (const openIn of ["browser", "obsidian"] as const) {
  test(`on Windows, a zoommtg: link set to ${openIn === "browser" ? "the default browser" : "Obsidian"} reaches the Zoom app`, async ({ obsidian }) => {
    test.skip(process.platform !== "win32", "launches the real Zoom app (Windows)")
    test.skip(!zoomInstalled(), "needs the Zoom app")
    const { page } = obsidian
    await page.evaluate(async () => {
      const app = window.app as unknown as {
        internalPlugins: { getPluginById(id: string): { enable(save: boolean): Promise<void> } | null }
      }
      await app.internalPlugins.getPluginById("webviewer")?.enable(true)
    })
    const confno = `9${Date.now() % 100000000}`
    const task = `${TASK_FOLDER}/Zoom app link ${openIn}.md`
    await createTask(page, task, `zoommtg://zoom.us/join?confno=${confno}`, openIn)
    await openTaskChute(page)
    const watch = watchZoomLaunch(confno, 40)
    try {
      await expect.poll(watch.ready, { timeout: 15_000 }).toBe(true)
      await taskRow(page, task).locator(".play-stop-button").click()
      await expect.poll(watch.seen, { timeout: 25_000 }).toBe(true)
    } finally {
      watch.stop()
    }
    console.log(`[open-in] zoommtg (${openIn}): Zoom.exe started with the link`)
  })
}
