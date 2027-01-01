import type { Page } from "@playwright/test"
import type { App } from "obsidian"
import { expect, test } from "../../fixtures"
import { enableAiTasks, openTaskChute } from "../../helpers/aiTask"
import { botView } from "../../helpers/bots"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"

test.use({ isolatedHome: true, language: "ja" })

const sections = [
  ["公開前の確認", "募集ページをスマートフォンで開く", "講座名と開始日を申込画面と照合する"],
  ["申し込みの流れ", "見本の申込書で必須欄を確認する", "二重に登録されないことを確かめる"],
  ["受講期間の設定", "初回ログインの日付を記録する", "視聴期限を受講開始から90日後に設定する"],
  ["動画の再生", "最初のレッスンを字幕付きで再生する", "途中で閉じて続きから再開する"],
  ["教材の配布", "演習用の資料をダウンロードする", "配布した資料の例題を解いてみる"],
  ["案内メール", "申込完了メールの件名を確認する", "本文から初回の受講ページを開く"],
  ["問い合わせ対応", "よくある質問に視聴期限を載せる", "問い合わせフォームの受付時間を確認する"],
  ["公開日の進行", "受付開始と同時に募集ページを公開する", "最初の申し込みが台帳に反映されることを確認する"],
]
const end = "最後に、確認した日付と担当を記録しましょう。"
const chunks = sections.map(([title, first, second], index) => [
  `## ${title}`, "", `- ${first}`, `- ${second}`, "",
  ...(index === 2 ? ["```text", "access_days = 90", "```", ""] : []),
  ...(index === sections.length - 1 ? ["| 時刻 | 作業 |", "| --- | --- |", "| 9時 | 受付開始 |", "| 10時 | 登録確認 |", "", end] : []),
  "",
].join("\n") + "\n")

async function observeParentRename(page: Page) {
  const observation = await page.evaluate(async () => {
    const { vault, fileManager } = window.app as unknown as App
    const from = "rename-sample-" + crypto.randomUUID()
    const to = from + "-renamed"
    const folder = await vault.createFolder(from)
    const note = await vault.create(from + "/sample.md", "見本ノート")
    const order: string[] = []
    const ref = vault.on("rename", (file, oldPath) => {
      if (file === folder || oldPath === from) order.push("parent")
      if (file === note || oldPath === from + "/sample.md") order.push("note")
    })
    try {
      await fileManager.renameFile(folder, to)
      // Keep listening after renameFile resolves, including when the child emits no event.
      await new Promise(resolve => window.setTimeout(resolve, 750))
      return {
        order,
        parent: order.filter(event => event === "parent").length,
        note: order.filter(event => event === "note").length,
        moved: !!vault.getFileByPath(to + "/sample.md") && !vault.getFileByPath(from + "/sample.md"),
      }
    } finally {
      vault.offref(ref)
    }
  })
  console.log("TC310_PARENT_RENAME", JSON.stringify(observation))
  expect(observation.moved).toBe(true)
}

test("central project stream keeps formatted blocks visible through the last line", async ({ obsidian: { page }, home }) => {
  const parts = chunks.flatMap((chunk, i) => [chunk, ...Array.from({ length: i === chunks.length - 1 ? 0 : 22 },
    (_, n) => `確認項目 ${i + 1} / ${n + 1} ${sections[i][0]}の結果を担当者と共有します。\n\n`)])
  const turns = parts.flatMap((part, i) => i ? [{ waitMs: 12 }, reply(part)] : [reply(part)])
  console.log("TC310_STREAM_CHUNKS", parts.length, "interval_ms", 12)
  const agent = writeFakeAgent(home!, { turns: [turns] })
  await enableAiTasks(page, agent.cli)
  await openTaskChute(page)
  await page.locator('.taskchute-view-root [data-screen="bots"]').click()
  const view = botView(page)
  const project = "講座サイト"
  await view.locator(".bot-view__heading").getByRole("button", { name: "プロジェクトを作成", exact: true }).click()
  const modal = page.locator(".project-edit-modal")
  await modal.locator(".project-edit-title").fill(project)
  await modal.getByRole("button", { name: "作成", exact: true }).click()
  await expect(modal).toBeHidden()
  await view.locator(".bot-view__row[data-project]", { hasText: project }).locator(".bot-view__open").click()
  const chat = view.locator(".project-conversation")
  const send = chat.getByRole("button", { name: "送信", exact: true })
  const prompt = "講座の公開までに確認することを、手順と当日の予定にまとめて。"
  await chat.getByRole("textbox").fill(prompt)
  await observeParentRename(page)
  await expect(chat.getByRole("textbox")).toHaveValue(prompt)
  await expect(send).toBeInViewport()

  const observer = await page.evaluateHandle(() => {
    let handle = 0
    let previous: string[] = []
    const stages = new Set<number>()
    const stats = { frames: 0, lost: 0, raw: 0, firstBadMs: 0 }
    function sample() {
      const body = document.querySelector<HTMLElement>('.project-conversation [data-kind="reply"] .ai-chat__reply')
      const visible = body?.getClientRects().length && getComputedStyle(body).visibility === "visible"
      const headings = visible ? body.querySelectorAll("h2").length : 0
      if (headings || previous.length) {
        stats.frames++
        // Each chunk adds complete blocks, so all previously drawn blocks must stay in order.
        const blocks = visible ? Array.from(body.querySelectorAll("h2, li, pre code, tbody td"), el => el.textContent?.trim() ?? "") : []
        if (previous.some((text, i) => blocks[i] !== text)) stats.lost++
        else previous = blocks
        if (visible && /## |```|\| --- |^- /m.test(body.innerText)) stats.raw++
        if (!stats.firstBadMs && (stats.lost || stats.raw)) stats.firstBadMs = Date.now()
        if (headings) stages.add(headings)
      }
      handle = requestAnimationFrame(sample)
    }
    handle = requestAnimationFrame(sample)
    return () => {
      cancelAnimationFrame(handle)
      return { ...stats, stages: Array.from(stages) }
    }
  })
  console.log("TC310_STREAM_SEND_MS", Date.now())
  await send.click()
  const body = chat.getByRole("log").locator('[data-kind="reply"] .ai-chat__reply')
  const last = body.getByText(end, { exact: true })
  await expect(last).toBeVisible({ timeout: 20_000 })
  await expect(chat.getByRole("button", { name: "停止", exact: true })).toBeHidden()
  const stats = await observer.evaluate(async stop => {
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    return stop()
  })
  console.log("TC310_STREAM_READY_MS", Date.now(), JSON.stringify(stats))
  await expect(body.locator("h2")).toHaveText(sections.map(([title]) => title))
  await expect(body.locator("li")).toHaveText(sections.flatMap(([, first, second]) => [first, second]))
  await expect(body.locator("pre code")).toHaveText("access_days = 90")
  await expect(body.locator("tbody td")).toHaveText(["9時", "受付開始", "10時", "登録確認"])
  await expect(last).toBeInViewport()
  expect(agent.messages()).toEqual([expect.stringContaining(prompt)])
  expect(stats.stages).toContain(sections.length)
  expect(stats.stages.length).toBeGreaterThan(2)
  expect(stats).toMatchObject({ lost: 0, raw: 0 })
})
