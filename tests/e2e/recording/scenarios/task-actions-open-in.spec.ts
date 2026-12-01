import http from "node:http"
import type { AddressInfo } from "node:net"
import type { Page } from "@playwright/test"
import { TASK_FOLDER, openTaskChute, rowState, taskRow } from "../../helpers/aiTask"
import { expect, test } from "../fixtures"
import { createNotes } from "../helpers"

// LEV-338 feedback ①: with Obsidian's Web viewer on, a task's URL action
// opened the link inside Obsidian, so a Zoom link never reached the Zoom
// app. Recorded twice with this file, before and after the fix:
//
//   task-actions-open-in-before – the build before the fix: no "where to
//     open" choice, and the link opens in a Web viewer tab.
//   task-actions-open-in        – the fix: choose "いつものブラウザで開く",
//     and the link goes to the OS instead.
//
// The Web viewer is the real core plugin and the page is a real one served
// by this test. Only the hand-off to the OS (Electron's shell.openExternal)
// is replaced, so no browser opens on the recording machine; each URL it
// gets is shown in a box at the top right.

const HUMAN = "朝会"
const humanPath = `${TASK_FOLDER}/${HUMAN}.md`

function localDateKey(): string {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

async function startMeetingServer(): Promise<{ url: string; close: () => void }> {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
    res.end(
      `<!doctype html><meta charset="utf-8"><title>会議のページ</title>` +
        `<body style="font:24px/1.6 sans-serif;display:grid;place-items:center;height:90vh;margin:0;background:#eef4ff">` +
        `<div style="text-align:center"><div style="font-size:56px">🎥</div>` +
        `<div>会議のページ（Zoom の代わり）</div>` +
        `<div style="font-size:16px;color:#666">このテストが手元で動かしているページです</div></div></body>`,
    )
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address() as AddressInfo
  return { url: `http://127.0.0.1:${port}/j/123456789`, close: () => server.close() }
}

async function enableWebViewer(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const app = window.app as unknown as {
      internalPlugins: { getPluginById(id: string): { enable(save: boolean): Promise<void> } | null }
    }
    await app.internalPlugins.getPluginById("webviewer")?.enable(true)
  })
}

/** Stands in for the OS: records what would have gone to the default browser. */
async function recordExternalUrls(page: Page): Promise<void> {
  await page.evaluate(() => {
    const external: string[] = []
    ;(window as unknown as { __externalUrls: string[] }).__externalUrls = external
    const box = document.createElement("div")
    document.body.appendChild(box)
    Object.assign(box.style, {
      position: "fixed",
      right: "16px",
      top: "96px",
      zIndex: "10000",
      padding: "8px 12px",
      borderRadius: "8px",
      background: "rgba(20, 20, 28, 0.9)",
      color: "#fff",
      font: "13px/1.5 sans-serif",
      display: "none",
    })
    const electron = (window as unknown as { require: (id: string) => unknown }).require(
      "electron",
    ) as { shell: { openExternal: (url: string) => Promise<void> } }
    electron.shell.openExternal = (url: string) => {
      external.push(url)
      box.style.display = "block"
      box.textContent = `OS（いつものブラウザ）に渡した URL（${external.length} 回）: ${url}`
      return Promise.resolve()
    }
  })
}

const externalUrls = (page: Page) =>
  page.evaluate(() => (window as unknown as { __externalUrls: string[] }).__externalUrls)

const webViewerTabs = (page: Page) =>
  page.evaluate(() => {
    const workspace = window.app.workspace as unknown as { getLeavesOfType(type: string): unknown[] }
    return workspace.getLeavesOfType("webviewer").length
  })

async function setUp(page: Page, url: string): Promise<void> {
  await enableWebViewer(page)
  await createNotes(page, {
    [humanPath]: [
      "---",
      "tags:",
      "  - task",
      `target_date: "${localDateKey()}"`,
      "task_actions:",
      "  - type: open_url",
      `    url: ${url}`,
      "---",
      "",
    ].join("\n"),
  })
  await page.evaluate(() => {
    const workspace = window.app.workspace as unknown as { leftSplit?: { collapse?: () => void } }
    workspace.leftSplit?.collapse?.()
  })
  await openTaskChute(page)
  await recordExternalUrls(page)
  await expect.poll(() => rowState(taskRow(page, humanPath))).toBe("idle")
}

const OPENING = {
  title: "「朝会」には、会議の URL を開くアクションが付いている。Web viewer はオン",
  sub: "会議のページは手元のページで代用。OS に渡すところだけ差し替え、右上に表示する",
  say: "朝会には、会議の URL を開くアクションが付いています。Obsidian の Web viewer はオンです。会議のページは手元のページで代用し、OS に渡すところだけを差し替えて、右上に表示します。",
}

async function openActionsModal(page: Page, recorder: { click: (l: ReturnType<Page["locator"]>) => Promise<void> }) {
  const human = taskRow(page, humanPath)
  await recorder.click(human.locator(".settings-task-button"))
  await recorder.click(page.locator(".task-settings-tooltip .tooltip-item", { hasText: "アクション" }))
  const modal = page.locator(".modal.task-actions-modal")
  await expect(modal).toBeVisible()
  return modal
}

test("task-actions-open-in-before", async ({ obsidian, recorder }) => {
  const { page } = obsidian
  const server = await startMeetingServer()
  try {
    await setUp(page, server.url)
    await recorder.start(`直す前：${OPENING.title}`, { sub: OPENING.sub, say: `直す前です。${OPENING.say}` })

    await recorder.chapter("① ⚙ →「アクション」を開く", { sub: "URL を開く場所を選ぶ欄がない" })
    const modal = await openActionsModal(page, recorder)
    await expect(modal.locator(".task-actions-url")).toHaveValue(server.url)
    expect(await modal.locator(".task-actions-open-in").count()).toBe(0)
    await recorder.pause(1500)
    await recorder.click(modal.getByRole("button", { name: "キャンセル" }))
    await expect(modal).toHaveCount(0)

    await recorder.chapter("② ▶ で朝会を開始する", {
      sub: "会議の URL が Obsidian の中の Web viewer で開く。OS には渡らないので、Zoom アプリは起動しない",
    })
    const human = taskRow(page, humanPath)
    await recorder.click(human.locator(".play-stop-button"))
    await expect.poll(() => rowState(human)).toBe("running")
    await expect.poll(() => webViewerTabs(page), { timeout: 15_000 }).toBe(1)
    await recorder.pause(3000)
    expect(await externalUrls(page)).toEqual([])
  } finally {
    server.close()
  }
})

test("task-actions-open-in", async ({ obsidian, recorder }) => {
  const { page } = obsidian
  const server = await startMeetingServer()
  try {
    await setUp(page, server.url)
    await recorder.start(`直した後：${OPENING.title}`, { sub: OPENING.sub, say: `直した後です。${OPENING.say}` })

    await recorder.chapter("① ⚙ →「アクション」を開く", {
      sub: "URL の横に、開く場所の欄がある。最初は「Obsidian で開く」",
    })
    const modal = await openActionsModal(page, recorder)
    const openIn = modal.locator(".task-actions-open-in")
    await expect(openIn).toHaveValue("obsidian")
    await recorder.hover(openIn)
    await recorder.pause(2000)

    await recorder.chapter("② 「いつものブラウザで開く」を選んで保存する", {
      sub: "ノートには open_in: browser が書かれる",
    })
    await recorder.click(openIn)
    await openIn.selectOption("browser")
    await expect(openIn).toHaveValue("browser")
    await recorder.pause(2000)
    await recorder.click(modal.getByRole("button", { name: "保存" }))
    await expect(modal).toHaveCount(0)
    await expect
      .poll(() =>
        page.evaluate((p) => {
          const app = window.app as unknown as {
            metadataCache: { getCache(path: string): { frontmatter?: Record<string, unknown> } | null }
          }
          return app.metadataCache.getCache(p)?.frontmatter?.["task_actions"]
        }, humanPath),
      )
      .toEqual([{ type: "open_url", url: server.url, open_in: "browser" }])

    await recorder.chapter("③ ▶ で朝会を開始する", {
      sub: "Web viewer は開かず、URL は OS に渡る。Zoom のリンクなら Zoom アプリが受け取る",
    })
    const human = taskRow(page, humanPath)
    await recorder.click(human.locator(".play-stop-button"))
    await expect.poll(() => rowState(human)).toBe("running")
    await expect.poll(() => externalUrls(page)).toEqual([server.url])
    await recorder.pause(3000)
    expect(await webViewerTabs(page)).toBe(0)
  } finally {
    server.close()
  }
})
