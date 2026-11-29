import { execFileSync, spawn } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import path from "node:path"
import { TASK_FOLDER, openTaskChute, rowState, taskRow } from "../../helpers/aiTask"
import { expect, test } from "../fixtures"
import { createNotes } from "../helpers"

// LEV-338: the open_url action really opens the OS browser. Nothing is
// faked here: Obsidian hands the URL to the OS, and the default browser
// requests it from a small server this test runs, which counts the visits.
// The browser window's rectangle of the desktop is filmed with ffmpeg's
// gdigrab, so the recording shows only it — not the rest of the desktop.
// (Filming the window by title gives black frames: the browser draws with
// the GPU.) Windows only.

const HUMAN = "朝会"
const humanPath = `${TASK_FOLDER}/${HUMAN}.md`
const PAGE_TITLE = "TaskChute action check"

function localDateKey(): string {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

async function startMeetingServer(): Promise<{ url: string; visits: () => number; close: () => void }> {
  let visits = 0
  const server = http.createServer((req, res) => {
    if (req.url?.startsWith("/meet")) visits += 1
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
    res.end(
      `<!doctype html><meta charset="utf-8"><title>${PAGE_TITLE}</title>` +
        `<body style="font:28px/1.6 sans-serif;display:grid;place-items:center;height:90vh;margin:0;background:#f4f2ff">` +
        `<div style="text-align:center"><div style="font-size:64px">⚡</div>` +
        `<div>TaskChute の「朝会」を開始したので、このページが開きました</div>` +
        `<div style="font-size:18px;color:#666">このテストのために手元で動かしているページです</div></div></body>`,
    )
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address() as AddressInfo
  return { url: `http://127.0.0.1:${port}/meet`, visits: () => visits, close: () => server.close() }
}

interface WindowRect {
  x: number
  y: number
  width: number
  height: number
}

// Finds the browser window showing our page, brings it to the front and
// reports its rectangle in physical pixels (the process is made DPI-aware
// first, so the numbers match what gdigrab's desktop capture sees).
const FIND_WINDOW_PS1 = `
param([string]$Needle)
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class TcWin {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
}
"@
[TcWin]::SetProcessDPIAware() | Out-Null
$p = Get-Process | Where-Object { $_.MainWindowTitle -like "*$Needle*" } | Select-Object -First 1
if (-not $p) { exit 0 }
$h = $p.MainWindowHandle
[TcWin]::ShowWindow($h, 9) | Out-Null
[TcWin]::SetForegroundWindow($h) | Out-Null
Start-Sleep -Milliseconds 400
$r = New-Object TcWin+RECT
[TcWin]::GetWindowRect($h, [ref]$r) | Out-Null
"$($r.L) $($r.T) $($r.R - $r.L) $($r.B - $r.T)"
`

/** The on-screen rectangle of the browser window showing our page, or null. */
function findBrowserWindow(scriptFile: string): WindowRect | null {
  const out = execFileSync(
    "powershell.exe",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptFile, "-Needle", PAGE_TITLE],
    { encoding: "utf8" },
  ).trim()
  const parts = out.split(/\s+/).map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null
  const [x, y, width, height] = parts
  // A maximised window reaches a few pixels past the screen edge.
  return { x: Math.max(0, x), y: Math.max(0, y), width: width - Math.max(0, -x) * 2, height: height - Math.max(0, -y) }
}

/**
 * Films that rectangle of the desktop for `seconds`. Only the browser window
 * is in the picture; the rest of the desktop is not recorded.
 */
function filmRect(rect: WindowRect, seconds: number, file: string): Promise<void> {
  const even = (n: number) => Math.floor(n / 2) * 2
  return new Promise((resolve, reject) => {
    const ffmpeg = spawn(
      "ffmpeg",
      [
        "-y", "-loglevel", "error",
        "-f", "gdigrab", "-framerate", "15", "-t", String(seconds),
        "-offset_x", String(rect.x), "-offset_y", String(rect.y),
        "-video_size", `${even(rect.width)}x${even(rect.height)}`,
        "-i", "desktop",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart", file,
      ],
      { stdio: "inherit" },
    )
    ffmpeg.on("error", reject)
    ffmpeg.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}`))))
  })
}

test("task-actions-browser", async ({ obsidian, recorder }, testInfo) => {
  test.skip(process.platform !== "win32", "films the real browser window with gdigrab (Windows)")
  const { page } = obsidian
  const server = await startMeetingServer()
  try {
    await createNotes(page, {
      [humanPath]: [
        "---",
        "tags:",
        "  - task",
        `target_date: "${localDateKey()}"`,
        "task_actions:",
        "  - type: open_url",
        `    url: ${server.url}`,
        "---",
        "",
      ].join("\n"),
    })
    await page.evaluate(() => {
      const workspace = window.app.workspace as unknown as { leftSplit?: { collapse?: () => void } }
      workspace.leftSplit?.collapse?.()
    })
    await openTaskChute(page)
    const human = taskRow(page, humanPath)
    await expect.poll(() => rowState(human)).toBe("idle")
    await expect(human.locator(".task-actions-badge")).toBeVisible()

    await recorder.start("「朝会」には、URL を開くアクションが付いている", {
      sub: "差し替えなし。URL は、このテストが手元で動かしているページ",
      say: "朝会には、URL を開くアクションが付いています。今回は何も差し替えていません。開く URL は、このテストが手元で動かしているページです。",
    })
    await recorder.hover(human.locator(".task-actions-badge"))

    await recorder.chapter("① ▶ で朝会を開始する", {
      sub: "Windows の既定のブラウザが開き、ページにアクセスが 1 回届く",
    })
    await recorder.click(human.locator(".play-stop-button"))
    await expect.poll(() => rowState(human)).toBe("running")
    await expect.poll(server.visits, { timeout: 30_000 }).toBe(1)
    const scriptFile = testInfo.outputPath("find-window.ps1")
    fs.mkdirSync(path.dirname(scriptFile), { recursive: true })
    fs.writeFileSync(scriptFile, FIND_WINDOW_PS1)
    let rect: WindowRect | null = null
    await expect
      .poll(() => (rect = findBrowserWindow(scriptFile)), { timeout: 30_000 })
      .not.toBeNull()
    const dir = path.join("e2e-results", "recordings", "task-actions-browser")
    fs.mkdirSync(dir, { recursive: true })
    const filming = filmRect(rect!, 6, path.join(dir, "browser-window.mp4"))
    await recorder.caption("① ▶ で朝会を開始する", {
      sub: `ブラウザからアクセスが届いた（${server.visits()} 回）。ブラウザの画面は別の録画にある`,
      say: "ブラウザが開き、ページにアクセスが 1 回届きました。ブラウザの画面は、別に録画しています。",
    })
    await filming

    await recorder.chapter("② 朝会を停止する", { sub: "停止では何も開かない。アクセスは 1 回のまま" })
    await recorder.click(human.locator(".play-stop-button"))
    await expect.poll(() => rowState(human)).toBe("done")
    await recorder.pause(1500)
    expect(server.visits()).toBe(1)
  } finally {
    server.close()
  }
})
