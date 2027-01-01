import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks, openTaskChute } from "../../helpers/aiTask"
import { botView } from "../../helpers/bots"
import { writeFakeAgent } from "../../helpers/fakeAgent"

test.use({ isolatedHome: true, language: "ja" })

test("project threads show only this project's ordinary chat and keep the central draft when returning to the list", async ({ obsidian: { page }, home }) => {
  const other = { name: "会報", prompt: "次号の特集は？", reply: "受講者の体験談を掲載しましょう。" }
  const course = { name: "講座サイト", prompt: "視聴期限は？", reply: "受講開始から90日です。" }
  const central = { prompt: "公開前の確認事項は？", reply: "申込フォームの動作を確認しましょう。" }
  const draft = "申込完了メールの文面も確認したいです。"
  const agent = writeFakeAgent(home!, {
    readable: true,
    answersTo: Object.fromEntries([other, course, central].map(({ prompt, reply }) => [prompt, reply])),
  })
  await enableAiTasks(page, agent.cli)
  await page.setViewportSize({ width: 1440, height: 900 })
  await openTaskChute(page)
  await page.locator('.taskchute-view-root [data-screen="bots"]').click()
  const view = botView(page)
  const row = (name: string) => view.locator(".bot-view__row[data-project]", { hasText: name })
  const modal = page.locator(".project-edit-modal")
  for (const { name, prompt } of [other, course]) {
    await view.locator(".bot-view__heading").getByRole("button", { name: "プロジェクトを作成", exact: true }).click()
    await modal.locator(".project-edit-title").fill(name)
    await modal.getByRole("button", { name: "作成", exact: true }).click()
    await expect(modal).toBeHidden()
    const project = await row(name).getAttribute("data-project")
    if (!project) throw new Error("Missing project note")
    // Use the ordinary chat pane's session entry point, without opening a second pane.
    await page.evaluate(async ({ id, project, prompt }) => {
      const { aiTaskManager } = window.app.plugins.plugins[id] as {
        aiTaskManager: {
          startAgentSession(options: { host: "claude"; cwd: string; name: string; project: string; prompt: string }): Promise<unknown>
        }
      }
      await aiTaskManager.startAgentSession({ host: "claude", cwd: window.app.vault.adapter.basePath, name: "", project, prompt })
    }, { id: PLUGIN_ID, project, prompt })
    await expect.poll(() => agent.messages(), { timeout: 20_000 }).toContainEqual(expect.stringContaining(prompt))
  }

  const chat = view.locator(".project-conversation")
  const input = chat.getByRole("textbox")
  const log = chat.getByRole("log")
  const toggle = view.locator(".bot-view__threads-toggle")
  const panel = view.locator(".bot-view__side .tc-threads")
  const list = panel.locator(".tc-threads__list")
  const open = list.locator(".tc-threads__open")
  const detail = panel.locator(".tc-threads__detail")
  const capture = (name: string) => view.screenshot({ path: test.info().outputPath(name + ".png"), animations: "disabled" })
  function expectExchanges(turns: { prompt: string }[]) {
    expect(agent.starts().length).toBe(turns.length)
    expect(agent.messages()).toEqual(turns.map(({ prompt }) => expect.stringContaining(prompt)))
  }
  async function showThreads() {
    await expect(toggle).toHaveAttribute("aria-expanded", /^(true|false)$/)
    if (await toggle.getAttribute("aria-expanded") === "false") {
      await expect(toggle).toBeVisible()
      await toggle.click()
    }
  }
  async function expectList(thread: typeof course) {
    await expect(list).toBeVisible()
    await expect(open).toHaveCount(1)
    await expect(open).toBeVisible()
    await expect(open.locator(".tc-threads__name")).toHaveText(thread.prompt)
    await expect(open.locator(".tc-threads__summary")).toHaveText(thread.reply)
    await expect(panel).not.toContainText(draft)
  }

  await row(other.name).locator(".bot-view__open").click()
  await expect(chat.locator("strong")).toHaveText(other.name)
  await showThreads()
  await expectList(other)
  expectExchanges([other, course])
  if (await toggle.isVisible()) await open.press("Escape")

  await row(course.name).locator(".bot-view__open").click()
  await expect(chat.locator("strong")).toHaveText(course.name)
  await expect(log).toBeEmpty()
  expectExchanges([other, course])
  await input.fill(central.prompt)
  await chat.getByRole("button", { name: "送信", exact: true }).click()
  await expect(log.locator(".ai-chat__item")).toHaveText([central.prompt, central.reply])
  await expect(chat.getByRole("button", { name: "停止", exact: true })).toBeHidden()
  await input.fill(draft)
  await showThreads()
  await expectList(course)
  await expect(input).toHaveValue(draft)
  await capture("threads-list")
  expectExchanges([other, course, central])

  await open.click()
  await expect(list).toBeHidden()
  await expect(detail.locator(".tc-threads__title")).toHaveText(course.prompt)
  await expect(detail.locator(".tc-threads__entry > div")).toHaveText([course.prompt, course.reply])
  await expect(detail.locator(".tc-threads__history")).toBeVisible()
  await expect(panel).not.toContainText(other.reply)
  await expect(panel).not.toContainText(central.reply)
  await expect(panel).not.toContainText(draft)
  await expect(input).toHaveValue(draft)
  await capture("threads-detail")

  await detail.getByRole("button", { name: "一覧に戻る", exact: true }).click()
  await expect(detail).toHaveCount(0)
  await expectList(course)
  await expect(input).toHaveValue(draft)
  await expect(log.locator(".ai-chat__item")).toHaveText([central.prompt, central.reply])
  await capture("threads-returned")
  expectExchanges([other, course, central])
})
