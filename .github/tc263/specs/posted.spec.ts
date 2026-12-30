import { test, expect } from "../../fixtures"
import { enableAiTasks, openTaskChute } from "../../helpers/aiTask"
import { writeFakeAgent } from "../../helpers/fakeAgent"
import { button, panel, change } from "./common"
import { texts, expected, seed, intact, disk, read } from "./samples"
import { record, step } from "./trace"

test.use({ seedVault: seed })
test("tc263 posted project", async ({obsidian,home}) => {
  const {page,vaultDir} = obsidian
  const toggle = page.locator(".bot-view").locator(button)
  const input = page.locator(panel).locator("textarea")
  const posts = page.locator(panel).locator(".taskchute-comment-text")
  const switchAndRead = async (value: boolean) => {
    await change(page,"projectCommentsEnabled",value)
    step("immediate-read")
    const values = { ...await read(page), disk:disk(vaultDir) }
    record("readback", { value,...values })
    for (const current of Object.values(values)) expect.soft(current).toMatchObject(expected(value))
  }
  await page.setViewportSize({width:1440,height:900})
  await enableAiTasks(page,writeFakeAgent(home!).cli)
  await openTaskChute(page)
  await page.locator('.taskchute-view-root [data-screen="bots"]').click()
  await page.locator(".bot-view__row",{hasText:"Course site"}).click()
  await expect(toggle).toHaveCount(1)
  await expect(toggle).toBeHidden()
  await page.evaluate(() => {
    for (const kind of ["click","input"]) document.addEventListener(kind, e => {
      if (e.isTrusted && e.target instanceof Element && e.target.closest(".project-screen-frame")) console.info("tc263:" + kind)
    },true)
  })
  await switchAndRead(true)
  step("button-request")
  await toggle.click()
  step("fill-request")
  await input.fill("Draft")
  await expect(posts).toHaveText(texts)
  record("first", { posts:2 })
  await switchAndRead(false)
  await expect(toggle).toBeHidden()
  await expect(page.locator(panel)).toHaveCount(0)
  await switchAndRead(true)
  step("reopen")
  await toggle.click()
  await expect(input).toHaveValue("Draft")
  await expect(posts).toHaveText(texts)
  await input.press("End")
  await input.pressSequentially(" continued")
  await expect(input).toHaveValue("Draft continued")
  record("postCheck",{posts:2,draft:true,continued:true,notes:intact(vaultDir)})
  expect(intact(vaultDir)).toBe(true)
})
