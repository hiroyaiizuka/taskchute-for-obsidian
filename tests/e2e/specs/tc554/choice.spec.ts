import fs from "node:fs"
import path from "node:path"
import { expect, test } from "../../fixtures"
import { add, choice, chooser, closeSettings, day, disk, draft, input, posts, preferences,
  reopenDay, retained, seed, settings, start } from "./common"
import { held, install, release } from "./gates"
import { expectedConsole, record, step } from "./trace"

test.use({ seedVault: seed })
test.describe.configure({ timeout: 120000 })

// 0f080324: the first Add clears the draft and shows a post even after Cancel.
test("C1 day comment waits for another Add after cancel and Log", async ({ obsidian: s }) => {
  const date = await start(s)
  const p = s.page
  const panel = await day(p)
  await input(panel).fill(draft)
  step("cancel")
  await add(panel).click()
  await chooser(p).getByRole("button", { name: "Cancel", exact: true }).click()
  await expect(chooser(p)).toHaveCount(0)
  await retained(panel, "C1")
  await expect(p.locator(".notice").filter({ hasText: "still in the input" })).toBeVisible()
  await settings(s)
  await disk(s, date, "Log", [])
  step("choose Log")
  await add(panel).click()
  await choice(p, "Log").click()
  await expect(p.locator(".notice").filter({ hasText: "not been added yet" })).toBeVisible()
  await settings(s, "Log")
  await retained(panel, "C1")
  await disk(s, date, "Log", [])
  const capture = async (name: string) => {
    if (process.env.TC_GROUP !== "comments-linux") return
    const dir = process.env.TC_REPORT!
    const text = await p.evaluate(() => document.body.innerText + "\n" +
      Array.from(document.querySelectorAll("textarea"), el => el.value).join("\n"))
    fs.appendFileSync(path.join(dir, "dom-check.txt"), text + "\n")
    await p.screenshot({ path: path.join(dir, name + ".png") })
  }
  await capture("draft")
  step("post once")
  await add(panel).click()
  await expect(posts(panel)).toHaveText([draft])
  await expect(input(panel)).toHaveValue("")
  await disk(s, date, "Log", [draft])
  await capture("posted")
  await reopenDay(s, date, "Log", [draft])
})

// 0f080324: the draft is gone before saveData even returns.
test("C3 Add during a rejected settings save keeps the draft for retry", async ({ obsidian: s }) => {
  const date = await start(s)
  const p = s.page
  const panel = await day(p)
  await install(p, "reject")
  await input(panel).fill(draft)
  await add(panel).click()
  await choice(p, "Log").click()
  await held(p)
  await add(panel).click()
  await retained(panel, "C3")
  await disk(s, date, "Log", [])
  step("reject-save")
  await release(p)
  await expect(p.locator(".notice").filter({ hasText: "still in the input" })).toBeVisible()
  expect(expectedConsole()).toHaveLength(1)
  step("retry")
  await settings(s)
  await retained(panel, "C3")
  await disk(s, date, "Log", [])
  await add(panel).click()
  await choice(p, "Logs").click()
  await settings(s, "Logs")
  await expect(p.locator(".notice").filter({ hasText: "not been added yet" })).toBeVisible()
  await retained(panel, "C3")
  await disk(s, date, "Logs", [])
  await add(panel).click()
  await expect(posts(panel)).toHaveText([draft])
  await disk(s, date, "Logs", [draft])
  await reopenDay(s, date, "Logs", [draft])
})

// Positive control: while Log is still saving the open dropdown can pick Logs.
test("C3b switch to Logs before the first save completes", async ({ obsidian: s }) => {
  const date = await start(s)
  const p = s.page
  const panel = await day(p)
  const { prefs, select } = await preferences(p)
  await install(p, "switch")
  await input(panel).fill(draft)
  await select.selectOption("Log")
  await held(p)
  await add(panel).click()
  await retained(panel, "C3b")
  await disk(s, date, "Log", [])
  await select.selectOption("Logs")
  await settings(s, "Logs")
  await release(p)
  const notices = () => Promise.all([p, prefs].map(page =>
    page.locator(".notice:visible").filter({ hasText: "not been added yet" }).count()))
  await expect.poll(async () => (await notices()).reduce((a, b) => a + b, 0)).toBe(1)
  const counts = await notices()
  record("notice location", { counts })
  step("dismiss notice")
  const notice = [p, prefs][counts.indexOf(1)].locator(".notice").filter({ hasText: "not been added yet" })
  await notice.click()
  await expect(notice).toHaveCount(0)
  step("close settings")
  await closeSettings(p, prefs)
  await settings(s, "Logs")
  await retained(panel, "C3b")
  await disk(s, date, "Logs", [])
  await add(panel).click()
  await disk(s, date, "Logs", [draft])
  await reopenDay(s, date, "Logs", [draft])
})
